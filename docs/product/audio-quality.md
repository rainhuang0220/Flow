# Meeting audio, 2026-12-08

Measured on this MacBook Pro before any code change. Chrome 158.0.8127.108.
Nothing in these captures was played back through the speakers. A 440 Hz tone
was not used, and no one listened to a call afterwards. Windows, Android, and
headphones were not in the room.

## What the code was already doing

The live path does not play the local microphone. The level meter connects an
analyser and stops there. Screen share asks for no audio. Each remote person
has one unmuted `<audio>` element; the video and the local share preview are
muted. The transcription graph, which would otherwise touch the speakers
through a gain of zero, is not started. Mute in an open meeting sets
`track.enabled = false`. Leaving or closing a hosted microphone stops the
track. The SFU forwards each published track once and removes it when that
peer leaves.

BlackHole and the aggregate device are not special-cased.

## Quiet-room captures

Native CoreAudio, no browser, about ten seconds:

| Input | RMS | dBFS | Peak | Strongest tone |
| --- | --- | --- | --- | --- |
| MacBook Pro microphone | 0.015909 | -36.0 | 0.199 | 328 Hz |
| BlackHole 2ch | 0 | digital zero | 0 | none |
| Aggregate device | 0 | digital zero | 0 | none |

BlackHole and the aggregate device are silent when nothing is routed into
them. That is the expected state, not a meeting bug.

Chrome, same quiet stretch, microphone graph ended at a gain of zero.
`echoCancellation`, `noiseSuppression`, and `autoGainControl` were reported
by `getSettings()` exactly as requested, except `voiceIsolation`, which stayed
false when requested. `channelCount` was already 1 without being requested.
`echoReturnLoss` existed and read -30, with enhancement 0.18 dB, while the
remote track was received and not played. That is not an echo measurement.

Default input, six seconds each:

| Constraints | RMS | dBFS | Peak | Strongest tone |
| --- | --- | --- | --- | --- |
| AEC + NS + AGC, the old default | 0.007136 | -42.9 | 0.102 | 94 Hz |
| AEC only | 0.003002 | -50.5 | 0.036 | 94 Hz |
| AEC + NS, AGC off | 0.002790 | -51.1 | 0.040 | 94 Hz |
| AEC + AGC, NS off | 0.064517 | -23.8 | 0.908 | 258 Hz |
| all off | 0.011391 | -38.9 | 0.383 | 117 Hz |
| old default plus `channelCount: { ideal: 1 }` | 0.142261 | -16.9 | 1.000 | 375 Hz, peak/median 539, a few clipped samples |
| AEC + NS + mono, AGC off | 0.005156 | -45.8 | 0.079 | 281 Hz |

The explicit built-in microphone, which is the device a person selects by
name, five seconds:

| Constraints | RMS | dBFS | Peak |
| --- | --- | --- | --- |
| AEC + NS + AGC | 0.097976 | -20.2 | 0.978 |
| AEC + NS, AGC off | 0.038093 | -28.4 | 0.336 |
| AEC off, NS off, AGC off | 0.036963 | -28.6 | 0.586 |

Automatic gain on that microphone pushed a quiet room close to full scale.
Adding an explicit mono channel count on top of automatic gain produced a
steady tone at 375 Hz. The product does not request a channel count, and it
now requests automatic gain off. Echo cancellation stays on.

RNNoise, same explicit microphone, AEC on, browser noise suppression off,
automatic gain off, AudioContext 48000 Hz, five seconds, still not played:

| | RMS | dBFS | Peak |
| --- | --- | --- | --- |
| After the worklet | 0.000512 | -65.8 | 0.006 |

That is the quiet-floor comparison only. Nobody spoke, so this does not show
whether the suppressor dulls a voice. Enhanced denoise is optional for that
reason. The recommended path is the browser's own echo cancellation and noise
suppression, with automatic gain left off.

## What is still unmeasured

A call with two people. Speakers versus headphones. Echo return while the far
end is actually playing. Windows. Android and the WeChat browser. Speech,
including a quiet voice, through RNNoise. Those are the remaining listening
checks.
