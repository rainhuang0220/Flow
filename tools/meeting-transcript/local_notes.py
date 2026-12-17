"""Hosted meeting recordings. Segment on the capture clock before asking MOSS."""
from __future__ import annotations

import hashlib
import json
import os
import secrets
from pathlib import Path
import subprocess
from select_minutes import review_draft, revision_ids
import sys
import tempfile
import wave

from record import transcript_rows

RATE = 16000
MAX_FRAMES = RATE * 600
MAX_PART = RATE * 25
MAX_BODY = MAX_FRAMES * 2 + 256 * 1024
BASE = Path(__file__).resolve().parent


def positive(n):
    return type(n) is int and 0 < n < 2**53


def label(s):
    return isinstance(s, str) and 0 < len(s) <= 160 and s.isprintable() and s == s.strip()


def unpack(body):
    if not 4 < len(body) <= MAX_BODY:
        raise ValueError('size')
    size = int.from_bytes(body[:4], 'little')
    if not 0 < size <= 250_000:
        raise ValueError('header')
    header = json.loads(body[4:4+size].decode('utf8'))
    pcm = memoryview(body)[4+size:]
    if not isinstance(header, dict) or header.get('format') != 'flow-hosted-1' or header.get('consent') is not True:
        raise ValueError('format or consent')
    if not label(header.get('localPeerId')):
        raise ValueError('local peer')
    turns = header.get('turns')
    if not isinstance(turns, list) or not 1 <= len(turns) <= 512:
        raise ValueError('turns')
    if not positive(header.get('frames')) or header['frames'] > MAX_FRAMES or len(pcm) != header['frames'] * 2:
        raise ValueError('duration')
    if hashlib.sha256(pcm).hexdigest() != header.get('pcmSha256'):
        raise ValueError('pcm mismatch')
    last, gen, owner = 0, -1, None
    peers, tracks, names, receivers = {}, {}, {}, {}
    for t in turns:
        if not isinstance(t, dict):
            raise ValueError('turn')
        a, b, pid, g = (t.get(k) for k in ('first', 'end', 'participantId', 'floorGen'))
        peer, name, track = (t.get(k) for k in ('peerId', 'displayName', 'trackId'))
        if type(a) is not int or not positive(b) or not last <= a < b <= header['frames']:
            raise ValueError('range')
        if not positive(pid) or not positive(t.get('floorParticipantId')) or pid != t['floorParticipantId']:
            raise ValueError('holder')
        if type(g) is not int or not 0 <= g < 2**53 or g < gen or (g == gen and owner != pid):
            raise ValueError('stale grant')
        if not all(map(label, (peer, track, name))) or name.startswith('未标注-'):
            raise ValueError('label')
        if (peers.setdefault(peer, pid) != pid or tracks.setdefault(track, peer) != peer
                or names.setdefault(pid, (peer, name)) != (peer, name)):
            raise ValueError('conflicting source')
        if t.get('origin') == 'remote':
            ssrc = track[len(peer)+1:]
            if (peer == header.get('localPeerId') or t.get('streamId') != peer
                    or not label(t.get('receiverTrackId'))
                    or receivers.setdefault(t['receiverTrackId'], peer) != peer
                    or not track.startswith(peer + '-')
                    or not ssrc.isascii() or not ssrc.isdigit() or len(ssrc) > 10 or int(ssrc) > 0xffffffff):
                raise ValueError('stream')
        elif t.get('origin') != 'local' or peer != header.get('localPeerId'):
            raise ValueError('local')
        last, gen, owner = b, g, pid
    return header, pcm


def transcribe(audio, out, model, t):
    # Only this turn's PCM goes into the WAV. diarization labels never name users.
    source = 'flow-hosted'
    mapping = out/'map.json'
    with wave.open(str(audio), 'rb') as f:
        duration = round(f.getnframes() * 1000 / RATE)
    turn = {k: t[k] for k in ('peerId', 'displayName', 'participantId', 'floorGen', 'floorParticipantId')}
    mapping.write_text(json.dumps(dict(source=source, audioSha256=hashlib.sha256(audio.read_bytes()).hexdigest(),
                                       turns=[dict(turn, startMs=0, endMs=duration)])), encoding='utf8')
    result = subprocess.run([sys.executable, str(BASE/'cli.py'), 'transcribe',
        '--audio', str(audio), '--journal', str(out/'meeting.jsonl'), '--speaker-map', str(mapping),
        '--model-dir', str(model), '--python', sys.executable, '--threads', '3', '--actor', '主持人', '--source', source],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if result.returncode:
        return []
    return transcript_rows(out/'transcript.jsonl')


def assemble(header, pcm, model, recognize=transcribe):
    rows = []

    def gap(a, b, why):
        if b > a:
            rows.append(dict(kind='gap', startMs=a, endMs=b, text=why, speaker=''))

    def sample_gap(first, end, why):
        if first >= end:
            return
        # Even a half-millisecond tail must remain visible in sample space.
        rows.append(dict(kind='gap', startMs=ms(first), endMs=ms(end),
                         firstFrame=first, endFrame=end, text=why, speaker=''))

    def ms(frame):
        return round(frame * 1000 / RATE)

    cursor = 0
    for t in header['turns']:
        sample_gap(cursor, t['first'], '没有可确认的发言音轨')
        cursor = t['end']
        for first in range(t['first'], cursor, MAX_PART):
            end = min(first + MAX_PART, cursor)
            data = pcm[2*first:2*end]
            if end-first < RATE//4 or not any(data):
                sample_gap(first, end, '片段过短或无信号')
                continue
            with tempfile.TemporaryDirectory(prefix='flow-turn-') as folder:
                audio = Path(folder)/'turn.wav'
                with wave.open(str(audio), 'wb') as f:
                    f.setparams((1, 2, RATE, 0, 'NONE', ''))
                    f.writeframes(data)
                try:
                    part = recognize(audio, audio.parent, model, t)
                except (OSError, ValueError, KeyError, subprocess.SubprocessError):
                    part = []
            # Work on the absolute clock. Rounding the relative duration can
            # differ from the rounded absolute endpoint by one millisecond.
            base, stop = ms(first), ms(end)
            covered = base
            expected = f"{t['displayName']}（#{t['participantId']}）"
            candidates = []
            for row in part:
                a, b = row.get('startMs'), row.get('endMs')
                if (type(a) is not int or type(b) is not int or not 0 <= a < b <= ms(end-first)
                        or row.get('kind') not in ('segment', 'gap')
                        or not isinstance(row.get('text'), str) or not row['text'].strip()):
                    continue
                item = dict(row, startMs=base+a, endMs=min(stop, base+b))
                if item['startMs'] >= item['endMs']:
                    continue
                if item['kind'] == 'gap':
                    item['speaker'] = ''
                elif item.get('speaker') == expected:
                    item.update({k:t[k] for k in ('participantId','floorGen','peerId','trackId')})
                else:
                    item['speaker'] = '未标注'
                candidates.append(item)
            for item in sorted(candidates, key=lambda r: r['startMs']):
                gap(covered, item['startMs'], '此段未能转写')
                rows.append(item)
                covered = max(covered, item['endMs'])
            gap(covered, stop, '此段未能转写')
    sample_gap(cursor, header['frames'], '没有可确认的发言音轨')
    return [dict(row, id=f's{i}') for i, row in enumerate(rows, 1)]


def process(body, moss, qwen, output_dir=None):
    header, pcm = unpack(body)
    if type(header.get('saveLocal', False)) is not bool:
        raise ValueError('invalid export option')
    archive = header.get('saveLocal', False)
    if archive and output_dir is None:
        raise ValueError('local export unavailable')
    reply = infer(body, header, pcm, moss, qwen)
    if archive:
        # No audio or credentials. Only the operator chooses the directory.
        # A failed optional export must leave the in-page transcript intact.
        try:
            with tempfile.TemporaryDirectory(dir=output_dir) as work:
                temp = Path(work)/'report'
                with temp.open('x', encoding='utf8') as f:
                    os.chmod(temp, 0o600)
                    json.dump(reply, f, ensure_ascii=False, indent=2)
                    f.flush()
                    os.fsync(f.fileno())
                dest = Path(output_dir)/('Flow-' + secrets.token_hex(12) + '.json')
                os.link(temp, dest)
                reply['saved'] = dest.name
        except OSError:
            reply['saved'] = None
    return reply


def infer(body, header, pcm, moss, qwen):
    rows = assemble(header, pcm, moss)
    speech = [row for row in rows if row['kind'] == 'segment']
    reply = dict(rows=rows, highlights=[], pcmSha256=header['pcmSha256'],
                 captureSha256=hashlib.sha256(body).hexdigest(), summary='unavailable')
    return summarize(speech, reply, qwen)


def summarize(speech, reply, qwen):
    rows = reply['rows']
    if not speech:
        return reply
    revisions = revision_ids(speech)
    if revisions:
        # A former proposal may look like a final decision if extracted
        # alone. Show jump targets only, with all surrounding text intact.
        reply.update(summary='review', reviewIds=revisions)
        return reply
    # A failed summary must never cost the user a completed transcript.
    try:
        if callable(qwen):
            summary = qwen(speech)
        else:
            p = subprocess.run([sys.executable, str(BASE/'select_minutes.py'), str(qwen)],
                               input=json.dumps(speech), text=True, capture_output=True, timeout=600)
            summary = json.loads(p.stdout) if not p.returncode else None
    except (ValueError, OSError, subprocess.SubprocessError, RuntimeError):
        return reply
    selected = summary.get('selected') if isinstance(summary, dict) else None
    if not isinstance(selected, list) or not selected or not all(isinstance(i, str) for i in selected):
        return reply
    evidence = [r for r in speech if r['id'] in selected]
    if len(evidence) != len(selected) or len(set(selected)) != len(selected):
        return reply
    reply.update(summary='extractive', highlights=[r['id'] for r in evidence])
    if len(speech) <= 12 and not any(r['text'] == '此段未能转写' for r in rows):
        draft = review_draft(summary.get('draft'), speech)
        if draft and review_draft(draft, evidence):
            reply.update(summary='draft', draft=draft)
    return reply
