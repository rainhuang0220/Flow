# Flow roadmap

Flow is a lightweight self-hosted meeting for a person or a small team. The course checklist is the floor. The product still has to be reachable from another device, usable on a phone, and operable by someone who did not write it.

The integration branch is `feat/capstone-control-plane`. `main` is not updated from this work until that is explicitly requested.

## Milestone 0 — Engineering baseline

Done on this branch, through `c92e01d`.

- Control plane, admission tickets, reconciliation, and the duo-browser evidence are committed.
- `txhy_meeting` was not migrated.
- Secrets in `.env.local` are not in git. Test fixtures use labeled non-production values.
- Java tests pass with the operator environment loaded, because the tests pin their own secrets.
- Go tests pass except the known simulcast flake, which was not weakened.

## Milestone 1 — Reachable network

In progress on this branch.

Done in `8fa4312`:

- SFU can advertise an IPv4 NAT address and bind a UDP mux port or a port range. Tests check the SDP.
- Spring publishes an invite origin and mints expiring TURN credentials. The secret is not in the response.
- The client distinguishes API, WebSocket, insecure-context, ICE, DTLS, permission, and silent-media failures.
- Caddy files for LAN and public edges do not proxy `/internal`.

Not done, and not claimed:

- No second physical device has joined.
- No public host has been deployed.
- Docker Compose has not been started. The committed compose file is still MySQL only, bound to `127.0.0.1`.

## Milestone 2 — One client on four platforms

Not started as layout work. The contract for that work is `docs/collab/qwen-cross-platform.md`.

The web client remains the only client. Responsive layout, safe areas, backgrounding, and a PWA shell belong to that work. Screen capture must be probed. A missing API gets an explanation, not a dead button.

## Milestone 3 — Media reliability

Simulcast is unstable: at `860bf22` the layer test passed 3/3, and on the current tree 2/3, with one run where ICE and DTLS finished and `OnTrack` never registered. That failure is recorded in `docs/capstone/evidence/simulcast/`. It is not fixed here, and the test was not skipped in the product. The non-simulcast audio path remains the one the duo meeting exercised.

Measurement of setup delay, first audio, and SFU resource use comes after the network path is real. No 500-person figure will be published without a run.

## Milestone 4 — Someone else can run it

Deployment files, health checks, and GitHub Actions belong to `docs/collab/glm-deployment-ci.md`. The actions do not exist yet. A public release is not authorized.

## Milestone 5 — Product work beyond the course

Ideas stay ideas until each one names the problem, the gap, the architecture change, the measurement, and the operating cost. Flow does not grow into a clone of a large meeting suite.

## Course record

The six course dimensions stay visible in `docs/capstone/control-plane.md` and `docs/product/acceptance-matrix.md`. Later milestones do not delete that record.
