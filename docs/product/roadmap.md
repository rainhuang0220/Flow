# Flow roadmap

当前里程碑为 [v0.1.0](progress.md)，包括网页版、原生 Android 客户端和自托管部署。另见[会议质量验收记录](meeting-quality-automation.md)。下文保留早期里程碑与当时的验证范围。

Flow is a self-hosted meeting for a person or a small team: open a browser, join with a room number, talk, and look at a shared screen. The course checklist is the floor. It is not the product, and RC1 is not the end of the project.

The integration branch is `feat/capstone-control-plane`. `main` stays at `860bf22` until an explicit request. Nothing here is a remote release.

## Where the work sits

The client (`feat/cross-platform` at `f4d6cfb`) and deployment round 2 (`feat/deployment-ci` at `cc71015`) are merged onto this branch, with the loadtest window fix `20e7ba0` kept. Branch evidence is not a pass of the merged tree. The merged run is `docs/product/rc1.md`.

## Milestone 0 — Engineering baseline

Done. Control plane, admission tickets, reconciliation, and the duo-browser evidence are committed. `txhy_meeting` is not migrated. Secrets in `.env.local` and `deploy/.env` are not in git.

## Milestone 1 — Reachable network

The deployment branch showed a LAN HTTPS edge, a backup that keeps the CA, and a two-browser call on that edge. Those runs are in `docs/deployment-evidence/`. They were not this merged tree. A public host and Let's Encrypt have not been exercised. TURN on Docker Desktop for Mac does not put the relay on the computer's own network.

## Milestone 2 — One client, four platform targets

The web client is the only client. Layout, safe areas, and a lightweight PWA are in the tree. macOS, Windows, and Android are support targets and are waiting on a physical device. iPhone has WebKit engine evidence and the documented platform limits. It does not have a physical pass.

## Milestone 3 — Media reliability

Simulcast is not a stability claim. The extmap fix and the loadtest window fix are kept. Further work is measurement first, in `docs/product/media-engineering.md`: frame quality, codec interop, 2/8/12/20-person cost, long meetings, and impaired networks. No scheduler is added until a measurement says the current forwarder is the problem.

## Milestone 4 — Someone else can run it

`deploy/flow` builds and operates one host. Destructive acceptance uses compose project `flow-accept` and does not delete `flow-deploy` volumes. Registration is `open` or `closed`. Closed mode still lets an existing account log in and join, and an empty database can create one bootstrap admin so the operator is not locked out.

## Milestone 5 — After RC1

RC1 is a checkpoint for review. It does not close the media work above, and it does not claim a physical-device pass.

## Course record

The six course dimensions stay in `docs/capstone/control-plane.md` and the historical rows of `docs/product/acceptance-matrix.md`. Later milestones do not rewrite that record into a pass it did not have.
