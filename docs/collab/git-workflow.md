# Git workflow

Accepted work is committed when the change stands on its own, then pushed after its tests pass. Finished work does not stay only on this machine.

- Make one commit for one independent feature or fix. Keep the existing history and the original timestamps. Do not squash a series that already says what happened, and do not invent commits or dates.
- Push to GitHub after the tests for that change pass. `main` moves by a fast-forward or a merge commit. Do not force-push.
- Leave unfinished experiments on their own branches. Capacity runs and speech-recognition benches are not production features until they are accepted.
- Do not commit secrets, local environment files, database dumps, recordings, or build output.
