# Browser AEC reference

Written 2026-12-08. Echo is not fixed. Nothing here is a new measurement.
After deploy 6094538: Windows echo still about 40/100; on Mac the idle howl
is gone after automatic gain was turned off, but a sharp sustained howl plus
strong echo starts after a sentence, and speech is not clear enough. That is
a listen report, not an ERLE. `docs/product/audio-quality.md` read
`echoReturnLoss` -30 and enhancement 0.18 dB while the remote track was
received and not played. That note already says this is not an echo
measurement.

## Where the render reference comes from

The page does not pass a render buffer into `getUserMedia`. WebRTC's audio
processing module takes capture in `ProcessStream` and the played far-end in
`ProcessReverseStream`. It sits next to the HAL, on linear PCM of about 10 ms.
A new call is `Initialize()`. Delay is `set_stream_delay_ms`. Config changes
during processing can reset submodules. Echo cancellation stays off until
`echo_canceller.enabled` is set.
https://webrtc.googlesource.com/src/+/refs/heads/main/api/audio/audio_processing.h

Chromium picks the canceller in `EchoCanceller::From`
(`media_stream_audio_processor_options.cc`, commit 8060ef53, 2025-07-22).
`false` is `kDisabled`. Boolean `true` is `kBrowserDecides`, then
`GetPreferredAec`. `"remote-only"` is `kPeerConnection`. `"all"` is
`GetSystemWideAec`.

`GetPreferredAec` uses loopback only when that mode is forced on. Otherwise:
platform canceller if the device exposes `ECHO_CANCELLER`, else chrome-wide
AEC if that feature is on, else peer-connection. Chrome-wide AEC is on by
default (`kChromeWideEchoCancellation`, change d12c0126, 2025-04-25).
Boolean `true` does not mean loopback. `GetSystemWideAec` returns
`kLoopbackBased` when `IsSystemLoopbackAsAecReferenceEnabled()` (default
since commit 0137d6b5, 2025-08-28), else a platform canceller. The flag
comment says the loopback covers all processes, not only Chrome. The April
2025 build was Windows and Mac. Issue 513765687 (2026-05-16) says Linux does
not offer `"all"` unless system-wide AEC exists, and `exact: "all"` then
fails with `OverconstrainedError`.

What each type actually taps:

- Peer-connection (`"remote-only"`). `media_stream_audio_processing_layout.cc`
  says "Run APM locally to only remove PeerConnection playout." Playout
  arrives as `OnPlayoutData` and goes to `AnalyzeReverseStream`
  (`media_stream_audio_processor.cc`). The sink is the WebRTC renderer
  (`webrtc_audio_device_impl.cc`). It is not an arbitrary Web Audio node.
- Chrome-wide. The reference is Chrome output on one device. Commit
  a2aea75 (2023-02-07) says the default output is that device until a
  PeerConnection stream is the source of an HTML media element (then that
  element's sink is the reference device) or `AudioContext.setSinkId()` is
  called. A context that never calls `setSinkId` does not take over. The
  commit says that is so a default context does not break peer-connection
  echo cancellation.
- Loopback (`"all"` when the feature applies). `SystemLoopbackListener`
  opens a system loopback and forwards it as `OnPlayoutData` (d12c0126).
  That is the OS mix, including other apps, not a Web Audio graph.
- Platform. The OS canceller, on a device that advertises one. The files
  above do not say the page's graph is the reference. The OS hears the
  endpoint it is attached to.

Feeding the far-end into a Web Audio graph does not automatically become
the AEC reference. None of these sources register `AudioNode`s as
`ProcessReverseStream`. A silent graph is not in a device mix or a
loopback. A playing graph is included only by a mode that listens to that
output, and only as the samples that reached the device. The older
peer-connection tap was WebRTC playout only, which is why a local
`RTCPeerConnection` loopback was used to make Web Audio visible to it.
Chrome-wide and loopback changed which output is tapped. They did not add
a JS reference argument.

AEC3, called directly, stores render audio in `AnalyzeRender` and aligns it
with `render_delay_buffer`, `render_delay_controller`,
`echo_path_delay_estimator`, and `matched_filter`. `aec3_common.h` allows
full-band 16, 32, or 48 kHz, a 160-sample frame, a 64-sample block (4 ms at
16 kHz), and a render queue of 100 frames. `clockdrift_detector` and
`dominant_nearend_detector` sit beside the filter.
https://webrtc.googlesource.com/src/+/refs/heads/main/modules/audio_processing/aec3/

## What Flow does with that

Facts in this tree:

- `audioCaptureConstraints` (`frontend/src/utils/mic-preference.js`)
  requests boolean `echoCancellation: true`, `noiseSuppression: true`
  except in denoise mode, and `autoGainControl: false`. No `channelCount`.
  `getSettings()` returning `true` does not say which canceller ran.
- Standard send (`frontend/src/utils/audio-chain.js`) keeps the raw
  `getUserMedia` track when no `AudioContext` can run. When one is running,
  it inserts only a `GainNode` after that capture, then a
  `MediaStreamDestination`. That gain ducks samples the browser has already
  processed. It does not cancel echo and it does not open a second
  microphone. Denoise inserts RNNoise before the same gain. Neither graph
  is played.
  The only WASM audio module in the repo is RNNoise. There is no AEC3 or
  Speex WASM build.
- Remote audio is one unmuted HTML audio element per peer
  (`playback-routes.js`). Video, local share, and fullscreen stay muted so
  the same remote stream is not played twice. `setSinkId` is only a
  capability probe (`capabilities.js`); nothing sets a sink. Speaker mute
  and watch mode set the element muted at volume 0. `howlGain` can lower
  volume.
- The SFU skips a track's own publisher
  (`sfu/internal/router/router.go`, `id != publisher.ID`). The echo is
  other people's audio in this machine's speakers, not this machine's own
  RTP coming back.
- The local mic is not played. Transcription writes a zero output and uses
  sink gain 0 (`playback-routes.js`).

Those facts do not by themselves starve the reference. The HTML audio
element is what the 2023 commit uses to select the reference device, Flow
never calls `setSinkId`, and the denoise context is the kind that commit
says must not override the device. The denoise graph is not played, so it
is not a render reference.

What can starve or mislead it:

- Fact: if the remote element is not playing (not started, paused,
  autoplay-blocked, speaker-muted, watch mode, or volume 0), the playout
  tap and the loopback have no meeting far-end. The quiet-room
  `echoReturnLoss` was taken in that state.
- Guess, unchecked on the failing machines: the output device is not the
  transducer the mic hears (playback versus communications device,
  headphones selected while the laptop speakers still emit, or a virtual
  device). The canceller then subtracts the wrong mix.
- Not a guess: routing the far-end through Web Audio and treating that
  graph as the reference would be wrong.

## Constraint values

The W3C Candidate Recommendation of 19 November 2026
(https://www.w3.org/TR/mediacapture-streams/) defines
`EchoCancellationModeEnum` as `"all"` and `"remote-only"` only. `"all"`
must try to remove every sound the system is playing, including
notifications and screen readers. `"remote-only"` must try to remove
incoming `MediaStreamTrack`s from `RTCPeerConnection`s, and should include
the ones this page is playing. `false` cancels nothing. `true` lets the UA
choose, must cancel at least as much as `"remote-only"`, and should try
to cancel as much as `"all"`.

Chromium accepts those two strings. `GetUserMediaEchoCancellationModes`
went from experimental to stable on 2025-08-29 (commit b08014c8, bug
428856440). `"system"` is not a value. `echoCancellationType` of
`"browser"` or `"system"` was removed in 2019 (commit 9491e763, bug
953653). `"remote-only"` is compiled out of the capability list on Android
and iOS. `"all"` is offered only when `IsSystemWideAecAvailable` is true.
An `exact` value the browser does not offer rejects `getUserMedia`.

Do not change the request this round. Boolean `true` already means "at
least the remote tracks," and no listen shows `kBrowserDecides` picked
wrong. `"remote-only"` would drop whatever platform or chrome-wide
canceller is running. `"all"` asks for system loopback, fails closed where
that does not exist, and cancels every local sound. A later trial, if any,
should use `{ ideal: "remote-only" }` and on rejection, or if
`getSettings()` does not report that string, open again with boolean
`true`. Do not send `exact`. Do not send `"system"`.

## Why a second AEC is not the default

A second canceller needs the samples that reached the speaker, time-aligned
with the mic: `ProcessReverseStream`, or Speex's `play` argument. The remote
`MediaStreamTrack` is pre-speaker. It has neither the device delay, the OS
volume, nor the mix. The browser canceller, when it runs, has already
consumed a reference the page cannot read back. WebRTC says to put the
module next to the HAL. A send-path worklet is past that, and denoise is
also past RNNoise. The residual is not a clean delayed copy of the track
the page still holds. Both filters adapt from the pair they are given, so
in doubletalk the second one can treat near-end speech as echo. AEC3's
`dominant_nearend_detector` is how the first canceller handles doubletalk,
not a reason to stack another.

Speex is the same contract. `speex_echo_cancellation` takes the microphone
and "the signal played to the speaker". `speex_echo_playback` /
`speex_echo_capture` try to absorb sound-card delay "but it could be off".
The recommended tail is about 100-500 ms; delay beyond it is not cancelled
(https://www.speex.org/docs/manual/speex-manual/node7.html,
`include/speex/speex_echo.h`).

The Mac report is a sustained howl plus echo, which is not what a second
linear filter is for. Espressif's howling suppressor
(https://github.com/espressif/esp-adf-libs/blob/master/esp_audio_effects/docs/README_HOWL.md)
finds a narrow stable peak (PAPR, PHPR, PNPR, optional IMSD) and applies
notches plus a gain cut. It takes no render reference. It is ESP-IDF, not
in this repo, and one listen is not a reason to add it. RNNoise stays a
noise suppressor.

## What vendoring would require

Do not vendor WebRTC AEC3 or SpeexDSP this round. Both are BSD (WebRTC
headers; SpeexDSP `COPYING` is three-clause BSD). The license is not the
blocker. No maintained WASM build of either is in the repo. Even with a
build, both APIs require all of the following before they cancel anything:

- Reference: samples sent to the speaker (`AnalyzeRender` /
  `ProcessReverseStream`, Speex `play`). The page does not have the
  post-sink, post-volume mix.
- Delay: AEC3's render delay buffer, matched filter, and
  `set_stream_delay_ms` when known. Speex `filter_length` about 100-500 ms.
  A short filter aimed at the wrong time does not converge.
- Sample rate: AEC3 full-band is only 16, 32, or 48 kHz. The outer APM
  accepts 8 kHz to 384 kHz, but both streams must share a clock.
  `speex_echo_state_init` leaves `sampling_rate` at 8000 (`libspeexdsp/mdf.c`)
  until `SPEEX_ECHO_SET_SAMPLING_RATE`. Unset, a 48 kHz stream is wrong.
- Drift: AEC3's clock-drift detector exists because the clocks move. RTP
  versus the mic is two clocks again.
- Doubletalk: adaptation has to change when the near end talks. A
  far-end-only synthetic test does not show that.
- Bounded buffers: AEC3's render queue is 100 frames. An unbounded queue
  adds delay until the filter aims at the wrong time.
- Reset: `AudioProcessing::Initialize()` and `speex_echo_state_reset` on a
  new call, mic change, sample-rate change, or sink change. A config write
  during a call can reset WebRTC's submodules by itself.

## What Meet claims, and the cheap copy

https://support.google.com/meet/answer/14263133 says Adaptive Audio is for
several laptops in one room, without Meet hardware, on an eligible
Workspace plan. Meet "automatically detects" those laptops and combines
mics and speakers. The same page also asks the person to confirm the place
and click "Merge mic & speakers" or "Share mic & speakers". The quoted
popup is "To avoid feedback, your audio is merged with other devices
nearby." After the merge, Meet picks "the microphone closest to the
person" speaking. Muting one laptop does not mute the room while another
merged mic is open. Turning it off "may cause echo or a howling noise."
If detection fails, check that speakers and hardware mics are not muted,
and turn off macOS Voice Isolation or ChromeOS Noise Suppression. Trouble
usually clears in a few seconds; otherwise rejoin; otherwise use one
computer.

The page does not say the room is inferred from a public IP, and it does
not describe the detector. Do not copy a detector this repo cannot see.
The cheap piece is the manual half of that page: a person marks the devices
that share a room, and only one of them plays. The others keep microphones.
A public-IP guess is wrong behind NAT, a VPN, or an office network. Flow
has one audio element per peer and does not play the local mic. It has no
shared-room mark. This note does not specify that UI. A second AEC does not
answer a two-laptop howl: each browser canceller sees only its own playout.

## Corpus

Do not download https://github.com/microsoft/AEC-Challenge . The README
says the datasets come "under the original terms that Microsoft received,"
not one product license. The code is MIT, which does not license the audio.
Listed pieces: LibriVox (public domain), Edinburgh 56-speaker (its own
license), AudioSet (CC BY 4.0), Freesound CC0 files, DEMAND (CC BY-SA 3.0).
Share-alike means a DEMAND-derived mix cannot be quietly relicensed here.
The real-device set (the README's "more than 10,000" devices) has no
separate permissive license in that section.

A synthetic far-end can check delay and far-end-only attenuation: delay a
known signal by a known sample count, scale it, add a second synthetic
voice. That does not measure a room, speaker nonlinearity, or two clocks.
Those remain a two-machine listen. `echoReturnLoss` with the remote track
silent does not substitute.
