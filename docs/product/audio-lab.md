# Audio lab

This command synthesizes tones and noise, runs them through a copied howl guard, and writes numbers. It does not open a microphone and it does not play speakers. No recording is stored.

The previous quiet-room note in docs/product/audio-quality.md did not measure echo, doubletalk, speakers, headphones, Windows, or Android. This lab does not replace that listening test.

You still have to listen on a real Mac and on Windows. This lab is not a pass of https://flow.plainlist.space.

## How to run

From the repository root, run `node tools/audio-lab/run.mjs`. It writes `tools/audio-lab/out/latest.json` and prints a short summary. That output directory is gitignored.

`node tools/audio-lab/run.mjs --check` exits 0 when the sustained tone in scenario C shows at least one re-growth and scenario A does not invent a 2000 Hz howl. It exits 1 when the copied guard no longer reproduces that re-growth.

The command runs scenarios A, B, C, and D. All four are synthetic.

## Signals and timeline

The sample rate is 48 kHz. The voiced signal is a harmonic stack at 200, 400, 600, and 800 Hz with a slow amplitude envelope. The howl is a pure 2000 Hz tone. Silence is digital zero. Nothing is downloaded. The same reference is used on every run.

The product listening timeline is 5 s silence, 10 s one talker, 15 s stop, 10 s the other talker, 15 s doubletalk, and 15 s silence. The command uses a 10× shorter stand-in so it stays fast: 0.5 s silence, 1.0 s near speech, 1.5 s stop, 1.0 s far speech, 1.5 s doubletalk, and 1.5 s silence.

On that clean stand-in, the stop after near speech is silence. No narrowband peak grows there. Residual energy is zero.

## Scenarios

A. No far-end playback. The microphone is a noise floor at -60 dBFS. The sender is the legacy guard's gain applied to that noise. The report records that this guard does not create a 2000 Hz peak. The gain stays at 1.

B. Far-end playback and no local speech. The microphone is the far voice delayed by 80 ms, multiplied by 0.4, plus noise at -50 dBFS. No canceller is in this path. The report gives the correlation of the microphone with that delayed voice, and the residual energy. ERLE is not applicable. The command does not print an ERLE improvement.

C. A feedback loop around the copied guard in `tools/audio-lab/legacy-howl-guard.js`. The live frontend module is not imported. The meeting page steps that guard every 100 ms and passes dt 100. This lab does the same. The microphone is 0.85 times the sent audio delayed by 40 ms. The sent audio is the guard gain times the microphone, with each sample clipped at 0.98. Round-trip gain at full strength is 0.85, so the loop is stable. A tone decays after the excitation stops.

C runs two passes. The first is the compressed near-speech segment, then 250 ms of 2000 Hz, then silence for the rest of the 1.5 s stop. That seed is shorter than the guard's 1 s hold, so this pass does not cut gain and does not re-grow. The second holds a 2000 Hz tone at amplitude 0.05 for 3 s and then stops. Full gain keeps that tone above the guard's floor. The ducked gain of 0.3 puts it under the floor, so the guard cuts and then lets go while the tone is still on. The tone grows back. That re-growth is the legacy defect the check locks. It is not a howl from an unstable room, and it is not a real device.

D. A function flags a self subscription when the subscriber list contains the publisher id. `{publisher:'mac', subscribers:['windows']}` is not a self loop. `{publisher:'mac', subscribers:['mac','windows']}` is a self loop. This does not prove the real SFU. The real router in `sfu/internal/router/router.go` skips a peer when `id == publisher.ID`. `AddTrack` keeps a peer only when `id != publisher.ID`. `SubscribePeer` skips a track whose `publisherID` is that peer. Those lines are source evidence, not a measurement from this command.

## Metrics

Residual energy is the mean square of the microphone samples in the stated region.

Peak Hz is the strongest bin of a 2048-point FFT, the same length as the meeting meter. A pure 2000 Hz tone falls on the 1992 Hz bin.

Growth count is how many times the RMS of the next 200 ms microphone window is at least twice the previous window, after the first gain cut. A previous window at or below 0.0001 RMS is silence and is not a baseline.

Correlation is the Pearson correlation of the microphone with the far signal delayed by 80 ms.

ERLE is reported only when both an echo estimate and a canceller output exist. Scenario B has neither, so ERLE is left unset.

Real browsers, a real SFU, real speakers, Windows, and Android are not part of this command.

`node tools/audio-lab/run.mjs --diagnose` adds scenario E. It keeps the current risk thresholds and compares one synthetic 2700 Hz tone before and after `feedback-suppressor.process`. The pre-protection features are the raw-mic tap. The post-process features are what a remote analyser can see. The command stores no samples. It is not a physical howl and it does not lower a threshold. `--check` still only locks the legacy guard snapshot.
