# Acceptance matrix

The table below is the 2026-12-04 course record. It is not the RC1 result. The merged tree is recorded in `docs/product/rc1.md`, with the commit, command, and evidence for each run. A row here does not carry forward.

Checked on this machine on 2026-12-04 unless a row says otherwise. "Pass" means a command or a browser run completed on that date. It does not mean a phone or a public network was involved.

| Check | Result | Evidence |
| --- | --- | --- |
| Java control plane, admission, limits, gateway | Pass, including with `.env.local` loaded | `mvn test` in `backend/`, exit 0. Tests pin secrets and refuse any catalog other than `flow_capstone_test` |
| Go admission, e2e audio, admit race | Pass | `go test ./internal/... ./test/ -skip TestSimulcastLayerForward`, exit 0 |
| Go simulcast layer forwarding | Baseline 3/3 pass. Current tree 2/3, full suite pass once | `docs/capstone/evidence/simulcast/summary.txt` |
| Two browsers, audio, screen, annotation, reconnect, host handoff, end | Pass on localhost HTTP | `docs/capstone/evidence/duo/` |
| HTTPS / WSS on a LAN or public name | Not run | `deploy/Caddyfile.lan`, `deploy/Caddyfile.public` |
| ICE NAT address and UDP port range | Pass in process, not across a network | `sfu/internal/ice/engine_test.go` |
| TURN credential matches Coturn REST | Pass as a vector. No Coturn process | `TurnCredentialsTest` |
| Android, iPhone, Windows | Not run | Handoff in `docs/collab/qwen-cross-platform.md` |
| Docker Compose boot | Not run | `docker-compose.yml` is MySQL only and was not started |
| `txhy_meeting` untouched | Holds. Scripts and tests name `flow_capstone` only | `scripts/init-db.sh`, `ControlPlaneTest` catalog guard |

## Connection failures the client can name

| Code | Meaning |
| --- | --- |
| `api_unreachable`, `api_timeout` | Spring or the reverse proxy, before media |
| `api_unauthorized`, `api_forbidden`, `api_rejected` | The API answered and refused |
| `websocket_closed`, `websocket_dropped` | Signaling socket |
| `insecure_context` | Page is not a secure context, so the microphone will not open |
| `ice_failed` | Signaling is up, UDP is not |
| `dtls_failed` | ICE connected, the DTLS handshake did not |
| `media_silent` | Connected, and no inbound audio packets arrived |
| `permission_denied`, `device_missing`, `device_busy` | Local capture, not the network |
