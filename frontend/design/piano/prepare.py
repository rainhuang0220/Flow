"""Optional asset regeneration. See README.md for sources and dependencies."""
import base64
from collections import defaultdict
import json
from pathlib import Path
import subprocess
import sys

import mido
import numpy as np

sources = Path(sys.argv[1])
output = Path(__file__).parent
pieces = [
    ('satie', '萨蒂', '第二号裸体舞曲', 64),
    ('chopin', '肖邦', 'B 小调圆舞曲', 126),
    ('debussy', '德彪西', '第一号阿拉伯风格曲', 104)
]


def read_notes(name):
    score = mido.MidiFile(sources / (name + '.mid'))
    notes = []
    for hand, track in enumerate(score.tracks[1:]):
        tick = 0
        down = {}
        for msg in track:
            tick += msg.time
            if msg.type == 'note_on' and msg.velocity:
                down[msg.note] = tick, msg.velocity
            elif msg.type in ('note_off', 'note_on') and msg.note in down:
                start, velocity = down.pop(msg.note)
                notes.append((start / score.ticks_per_beat, msg.note,
                              (tick-start) / score.ticks_per_beat, velocity, hand))
    length = max(sum(m.time for m in tr) for tr in score.tracks) / score.ticks_per_beat
    if name == 'chopin':
        # The encoded MIDI plays both endings in sequence. Repeat bars 33–63.
        repeat = [(q+96, *n) for q, *n in notes if 97 <= q < 190]
        notes = [(q + (93 if q >= 193 else 0), *n) for q, *n in notes] + repeat
        length += 93
    return sorted(notes), length


def compile_piece(name, artist, title, bpm):
    notes, length = read_notes(name)
    # A single tempo map drives note starts, releases and every visible cue.
    q = np.arange(int(length))
    bar = (q-1)/3 if name == 'chopin' else q/(3 if name == 'satie' else 4)
    beat = 60 / bpm * (1 + .038*np.sin(bar*np.pi/4) + .019*np.cos(bar*np.pi/2))
    if name == 'chopin':
        beat *= np.take([1.046, .955, .999], (q-1) % 3)
    if name == 'debussy':
        beat *= np.interp(q, [0, 145, 160, 202, 220, 262, 290], [1, 1, 1.12, 1.14, .97, .97, 1])
    beat *= 1 + .48*np.clip((q+10-length)/9, 0, 1)**2
    timeline = np.r_[0, np.cumsum(beat*1000)]
    def ms(at):
        return round(float(np.interp(at, np.arange(len(timeline)), timeline)))

    chords = defaultdict(dict)
    for at, key, dur, vel, hand in notes:
        # Hands occasionally share a unison (Debussy). Sound it once
        # as accompaniment even if the melody gesture is missed.
        if key in chords[at]:
            prev, _, other = chords[at][key]
            dur, hand = max(prev, dur), max(other, hand)
        chords[at][key] = dur, vel, hand
    events, markers, onsets = [], [], []
    last_jump = -3000
    for at, chord in chords.items():
        time = ms(at)
        top = max((k for k, (_, _, h) in chord.items() if not h), default=None)
        for key, (dur, vel, hand) in chord.items():
            melody = key == top and not hand
            if name == 'satie':
                level = 66 if hand else (84 if key >= 71 else 56) + .13*(vel-70)
                pedal = 2.65 if hand else 1.55
            elif name == 'chopin':
                level = (54 if key < 51 else 39) if hand else 40 + vel*.46 + 6*melody
                pedal = 1.64 if hand and key < 51 else .55
            else:
                level = (51 if hand else 56) + 12*melody + 5*at.is_integer()
                pedal = 1.44 if hand else 1.06
            level += 5*np.sin(at*.17) - 3*np.cos(at*.081)
            level *= 1-.27*max(0, (at+8-length)/8)
            end = min(at + max(dur*.96, pedal), length)
            events.append([time, key, ms(end)-time, round(level), hand])
            if melody:
                onsets.append(len(events)-1)
        # Cue only the upper staff. The lower staff never needs an input.
        if top is None or time < 400:
            continue
        dur = chord[top][0]
        gap = time - markers[-1][0] if markers else time
        # A close note after a jump belongs to the same melodic phrase.
        # This changes the number of gestures, never the playback tempo.
        if gap < (1050 if markers and markers[-1][3] else 515):
            continue
        if name == 'satie':
            accent = top >= 71 or time-last_jump > 4800
            spacing = 2800
        elif name == 'chopin':
            if at % 3 not in (0, 1, 1.5) and gap < 820:
                continue
            accent = top >= 74
            spacing = 2250
        else:
            if not at.is_integer() and top < 77 and gap < 800:
                continue
            accent = top >= 75 or (top >= 65 and time-last_jump > 3800)
            spacing = 2150
        jump = bool(markers and accent and gap >= 560 and time-last_jump >= spacing)
        if jump:
            last_jump = time
        # Compact the register into the nine staff positions. Use the actual
        # note value to choose a flag, solid quarter or open half-note head.
        value = 8 if dur < .85 else 4 if dur < 1.85 else 2
        markers.append((time, len(onsets)-1, value, jump))

    # Every notehead stores its source event index. Group short, evenly
    # spaced figures under one beam, with a single decision on the first key.
    cues = []
    last_run = -3000
    for i, (time, start, value, jump) in enumerate(markers):
        limit = markers[i+1][0] if i+1 < len(markers) else ms(length)
        indices = [onsets[start]]
        if value == 8 and (jump or time-last_run > 1900):
            for event in onsets[start+1:start+3]:
                at = events[event][0]
                gap = at-events[indices[-1]][0]
                if at > limit-155 or not 155 <= gap <= 300:
                    break
                if len(indices) == 2 and abs(gap-(events[indices[1]][0]-time)) > 28:
                    break
                indices.append(event)
        if len(indices) > 1:
            last_run = time
        keys = [events[n][1] for n in indices]
        # Fit each melodic contour to the same nine staff positions.
        center = (min(keys)+max(keys))/2
        steps = [round((center-68)/4 + (key-center)/2) for key in keys]
        shift = max(0, max(steps)-4) + min(0, min(steps)+4)
        steps = [max(-4, min(4, step-shift)) for step in steps]
        height = 85+steps[0]*6 if jump else 0
        cues.append([height, [[n, step, value] for n, step in zip(indices, steps)]])
    duration = ms(length)+1350
    print(name, duration, len(events), len(cues), sum(bool(m[0]) for m in cues), sum(len(m[1]) for m in cues))
    return dict(id=name, artist=artist, title=title, duration=duration, notes=events, cues=cues)


def sample(key):
    rate = 32000
    fmt = ['-f', 'f32le', '-ar', str(rate), '-ac', '1']
    cmd = ['ffmpeg', '-v', 'error']
    raw = subprocess.check_output(cmd + ['-i', str(sources / f'{key}.mp3'),
                                         '-af', 'pan=mono|c0=c0', *fmt, '-'])
    wave = np.frombuffer(raw, dtype='<f4')
    start = max(0, np.argmax(abs(wave) > .004) - int(.002*rate))
    seconds = 4.9 if key < 51 else 3.9 if key < 78 else 3.15
    wave = wave[start:start+int(rate*seconds)].copy()
    wave *= min(.89 / abs(wave).max(), .135 / np.sqrt(np.mean(wave[:4000]**2)))
    wave[-16000:] *= np.linspace(1, 0, 16000)**2
    mp3 = subprocess.check_output(cmd + [*fmt, '-i', '-', '-codec:a', 'libmp3lame',
                                        '-b:a', '64k', '-f', 'mp3', '-'], input=wave.tobytes())
    return base64.b64encode(mp3).decode()


def save(filename, variable, data):
    js = json.dumps(data, separators=(',', ':'), ensure_ascii=False)
    (output / filename).write_text(f'const {variable} = {js}\n', encoding='utf-8')


save('scores.js', 'pianoScores', [compile_piece(*p) for p in pieces])
save('bank.js', 'pianoKeys', {k: sample(k) for k in range(27, 94, 3)})
