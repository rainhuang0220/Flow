"""Synthetic sample clock, transcript and loopback pairing regressions. No model loads."""
import hashlib
import http.client
import json
from pathlib import Path
import subprocess
import threading
import tempfile
from unittest import TestCase, mock
import wave

import local_notes as notes
from select_minutes import review_draft
from serve_notes import Companion


def source(pid, gen, start):
    meta = dict(participantId=pid, floorParticipantId=pid, displayName='小林', floorGen=gen,
                first=start, end=start + 8000)
    if pid == 7:
        return dict(meta, origin='local', peerId='host', trackId='mic')
    return dict(meta, origin='remote', peerId='guest', streamId='guest',
                trackId='guest-234', receiverTrackId='browser-id')


def capture():
    return dict(format='flow-hosted-1', consent=True, frames=32000, localPeerId='host',
                turns=[source(7, 1, 0), source(11, 2, 9600), source(7, 3, 22400)])


def pack(header):
    pcm = b''.join(bytes([i+1, 0]) * 8000 for i in range(4))
    encoded = json.dumps(dict(header, pcmSha256=hashlib.sha256(pcm).hexdigest())).encode()
    return len(encoded).to_bytes(4, 'little') + encoded + pcm


def row(start, end, pid=7):
    return dict(kind='segment', speaker=f'小林（#{pid}）', startMs=start, endMs=end, text='回归测试')


class LocalNotes(TestCase):
    def test_isolated_audio_and_unattributed_gaps(self):
        paths = []
        def recognize(audio, out, model, turn):
            paths.append(audio)
            with wave.open(str(audio)) as w:
                self.assertEqual(w.getnframes(), 8000)
                self.assertEqual(w.getframerate(), notes.RATE)
                self.assertEqual(w.readframes(1), bytes([len(paths), 0]))
            return [row(0, 500, turn['participantId'])]

        rows = notes.assemble(*notes.unpack(pack(capture())), None, recognize)
        self.assertEqual([r.get('participantId') for r in rows], [7, None, 11, None, 7, None])
        self.assertEqual([r['endMs'] for r in rows], [500, 600, 1100, 1400, 1900, 2000])
        self.assertFalse(any(p.exists() for p in paths))

    def test_reject_wrong_length_and_corruption(self):
        data = pack(capture())
        for invalid in (data[:-1], data + b'x', data[:-1] + b'x', data[:3], b'\xff'*5):
            with self.assertRaises(ValueError):
                notes.unpack(invalid)

    def test_consent_and_origin(self):
        for fields in (dict(consent=1), dict(localPeerId=None), dict(format='other'), dict(turns=[])):
            with self.assertRaises(ValueError):
                notes.unpack(pack(dict(capture(), **fields)))

    def test_conflicting_bindings(self):
        for fields in (dict(floorGen=1), dict(floorParticipantId=7), dict(first=7999),
                       dict(streamId='host'), dict(trackId='guest-4294967296'),
                       dict(trackId='guest-bad'), dict(origin='local'), dict(displayName='a\nb'),
                       dict(peerId='host'), dict(receiverTrackId=None), dict(participantId=True)):
            header = capture()
            header['turns'][1].update(fields)
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                notes.unpack(pack(header))

    def test_sparse_and_out_of_range_rows(self):
        header = capture()
        header['turns'] = header['turns'][:1]
        for part in ([row(15, 300)], [row(700, 850)], [row(-10, 500)], [row(0, 600)], []):
            with self.subTest(part=part):
                rows = notes.assemble(*notes.unpack(pack(header)), None, lambda *_: part)
                self.assertEqual(rows[0]['startMs'], 0)
                self.assertEqual(rows[-1]['endMs'], 2000)
                for a, b in zip(rows, rows[1:]):
                    self.assertEqual(a['endMs'], b['startMs'])
                for r in rows:
                    self.assertLess(r['startMs'], r['endMs'])
                    if r['kind'] == 'segment':
                        self.assertLessEqual(r['endMs'], 500)

    def test_model_label_cannot_override_captured_identity(self):
        rows = notes.assemble(*notes.unpack(pack(capture())), None, lambda *_: [row(0, 500, 99)])
        self.assertFalse(any('99' in r['speaker'] or 'participantId' in r for r in rows))

    def test_half_millisecond_tail_survives_display_rounding(self):
        frames = notes.MAX_PART + 8
        turns = [dict(source(7, 1, 0), end=frames)]
        rows = notes.assemble(dict(frames=frames, turns=turns), b'\x01\x00'*frames,
                              None, lambda *_: [row(0, 25000)])
        self.assertEqual(rows[-1]['kind'], 'gap')
        self.assertEqual((rows[-1]['firstFrame'], rows[-1]['endFrame']), (400000, 400008))

    def test_repeated_windows(self):
        frames = notes.MAX_PART + notes.RATE
        turns = [dict(source(7, 1, 0), end=frames)]
        def recognize(audio, *_):
            with wave.open(str(audio)) as w:
                return [row(0, w.getnframes()//16)]
        rows = notes.assemble(dict(frames=frames, turns=turns), b'\x01\x00'*frames, None, recognize)
        self.assertEqual([(r['startMs'], r['endMs']) for r in rows], [(0, 25000), (25000, 26000)])

    def test_archive_requires_two_opt_ins_and_contains_no_audio(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(notes, 'assemble', return_value=[]):
            target = Path(folder)
            body = pack(dict(capture(), saveLocal=True))
            with self.assertRaises(ValueError):
                notes.process(body, None, None)
            notes.process(pack(capture()), None, None, target)
            self.assertEqual(list(target.iterdir()), [])
            result = notes.process(body, None, None, target)
            path = target/result.pop('saved')
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            self.assertEqual(json.loads(path.read_text()), result)
            self.assertEqual(result['captureSha256'], hashlib.sha256(body).hexdigest())
            self.assertNotIn('pcm', result)
            missing = notes.process(body, None, None, target/'absent')
            self.assertIsNone(missing['saved'])
            self.assertIn('rows', missing)

    def test_review(self):
        for original, draft in [('预算十二万，改为十万', '预算十二万'), ('星期五发布', '星期三发布'),
                                ('同意', 'http://x'), ('先做测试', '先做测试\n署名')]:
            self.assertIsNone(review_draft(draft, [dict(text=original)]))
        self.assertEqual(review_draft('准备测试', [dict(text='准备测试')]), '准备测试')

    def test_minutes_failure_preserves_transcript(self):
        rows = [dict(row(0, 500), id='s1')]
        with mock.patch.object(notes, 'assemble', return_value=rows):
            for out in ('bad', '{}', 'null', '{"selected":["s99"]}', '{"selected":"s1"}'):
                with self.subTest(out=out), mock.patch.object(
                    subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, out)):
                    result = notes.process(pack(capture()), None, Path('qwen'))
                    self.assertEqual(result['rows'], rows)
                    self.assertEqual(result['highlights'], [])
                    self.assertEqual(result['summary'], 'unavailable')


class Pairing(TestCase):
    def test_exact_origin(self):
        for origin in ('http://example.com', 'https://example.com/path', 'https://user@example.com'):
            with self.assertRaises(ValueError):
                Companion(origin, None)

    def test_local_only(self):
        origin = 'https://flow.example'
        run = mock.Mock(return_value={})
        with Companion(origin, run) as server:
            self.assertEqual(server.server_address[0], '127.0.0.1')
            thread = threading.Thread(target=server.serve_forever, args=(.01,))
            thread.start()
            def check(method, status, **extra):
                client = http.client.HTTPConnection(*server.server_address, timeout=2)
                try:
                    headers = {'Origin':origin, 'Content-Type':'application/octet-stream',
                               'X-Flow-Key':server.key, **extra}
                    client.request(method, '/minutes', body=b'12345', headers=headers)
                    res = client.getresponse()
                    self.assertEqual(res.status, status)
                    if headers['Origin'] != origin:
                        self.assertIsNone(res.getheader('Access-Control-Allow-Origin'))
                    res.read()
                finally:
                    client.close()
            try:
                check('OPTIONS', 204)
                check('POST', 403, Origin='https://other.example')
                check('POST', 403, Host='other.example')
                check('POST', 403, **{'X-Flow-Key':'bad'})
                with server.busy:
                    check('POST', 409)
                run.assert_not_called()
                check('POST', 200)
                run.assert_called_once_with(b'12345')
            finally:
                server.shutdown()
                thread.join()
