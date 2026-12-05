# RC1

Local checkpoint on `feat/capstone-control-plane`. `main` is still `860bf22`. Nothing was pushed and no remote release was created.

Product code and the passing deployment acceptance are `67cc72309858758366969d5547e4be7d27f48314`. The 20-cell browser matrix ran on its parent `6cdf483`, before two acceptance-only edits (ignore `http_proxy`, sort addresses in the C locale). Those edits do not change the client or the server.

## What was integrated

History was merged, not squashed.

- `e7c9441` brings `feat/cross-platform` at `f4d6cfb`.
- `05a413a` brings `feat/deployment-ci` at `cc71015`.
- `20e7ba0` (loadtest window) stays an ancestor.

`SchemaPatch` stays configurable. The request to hard-code `flow_cross_platform` is not in `docs/collab/changes.md`. The edge path limit and the HTTPS port split are kept. Registration is now a server setting, recorded as resolved there.

## Registration

`FLOW_REGISTRATION=open` is the default. `closed` answers `POST /api/auth/register` with 403 and `注册已关闭`. Login and joining stay open. An empty closed database refuses to start unless `FLOW_BOOTSTRAP_USERNAME` and `FLOW_BOOTSTRAP_PASSWORD` are both set. That pair creates one ADMIN, once, and does not reset a password. `FLOW_REGISTER_CIDRS` does not reopen a closed server. The acceptance step checked that on the real edge.

## Tests on this tree

| Run | Commit | Command | Result |
| --- | --- | --- | --- |
| Java | `6cdf483`. `67cc723` only changes `deploy/flow` rollback, so this suite was not repeated after it. JDK 17.0.18. Catalog `flow_capstone_test`. The three runtime secrets were unset so the tests keep their own. | `cd backend && mvn test` | 60/60, BUILD SUCCESS, exit 0, 18s |
| Go | `6cdf483` | `cd sfu && GOTOOLCHAIN=local go test ./... -count=1 -timeout 420s` | exit 0 |
| Go race | `6cdf483` | `go test ./... -race -count=1 -timeout 900s` | exit 0 |
| Simulcast repeat | `6cdf483` | `go test ./test/ -run TestSimulcastLayerForward -count=1` three times | exit 0, 0, 0. This is three passes, not a stability claim beyond them. |
| 20-cell matrix | `6cdf483` | `cd frontend/test/xplat && npm run test:full` | 20/20. `frontend/test/xplat/evidence/matrix.json`. WebKit is the Playwright engine, not an iPhone. |
| PWA | inside that matrix, `gate/pwa` | production `vite build` plus preview, update banner, meeting page hides the banner | PASS, 18s |
| 13 control-plane checks | `fe17869` (same product code as `6cdf483` plus the proxy unset) | `node frontend/test/xplat/probes/probe-control-plane.js` | `CONTROL_PLANE_PASS`. Ticket, ICE, forged ticket, consumed ticket, reconnect, conn_gen, leave, host succession, end, room status, SFU 404, sockets, ended room rejected. |
| 5 mobile history/admin checks | same | `node frontend/test/xplat/probes/probe-history-admin-mobile.js` | `HISTORY_ADMIN_MOBILE_PASS` |
| Deployment acceptance | `67cc723` | `cd deploy && bash test/acceptance.sh` | 35/35, exit 0. Evidence `docs/deployment-evidence/20261205-020957/`. Compose project `flow-accept`, not `flow-deploy`. `LIVE_UNTOUCHED:yes`. |
| HTTPS two-browser call | `67cc723` | `FLOW_ENV_FILE=.env.acceptance node deploy/test/e2e-https.js` | exit 0, `result.json` `ok: true`, 23 steps. Audio inbound bytes grew (host 0→5904, guest 0→6989). Screen, annotation, reconnect (`conn_gen` 1→2), host handoff, end, history, admin database `flow_accept`. ICE succeeded against `10.165.53.122:50100`. |
| Secret scan | `67cc723` | `bash scripts/ci/secret-scan.sh` | exit 0 |

Java was not re-run after `67cc723`. That commit only changes `deploy/flow` rollback for a non-`flow` image prefix.

## Not claimed

Physical macOS, Windows, and Android passes. An iPhone. A public Let's Encrypt host. TURN from a phone on Docker Desktop (the acceptance says the relay is the Docker VM's network). 8/12/20-person cost, long-meeting release, impaired networks, and a scheduler. Simulcast as stable. `main` was not moved.

## Candidate versus the running deployment

`flow-deploy` is still the previous deployment images. Its containers and volumes were not recreated. Its root fingerprint is `00:66:F8:1E:64:56:7A:FB:25:4E:C8:BD:87:4C:09:6E:E5:BD:D7:92:40:D1:08:07:4A:02:91:B7:67:43:D2:1F`. File SHA-256 `bce3daafed9d9b8e9ca81725e4c7b4e224e9ceca174cf7b1789c954e360bf656`. Site `https://10.165.53.122`.

`flow-accept` is this commit, left running. Site `https://10.165.53.122:19443`. Root fingerprint `B2:07:EE:09:E3:A9:03:87:F8:D3:46:05:3B:01:2F:09:64:DE:F1:5E:D8:F6:1B:80:1B:AE:45:AE:33:CA:45:12`. File SHA-256 `79f2b97a32d8c920e5e4b0c378c7684297306bf96ddfbc055fb77b868185bd4e`. Download `http://10.165.53.122:19080/flow-root.crt`. These two roots are different. Installing one does not replace trust in the other.

## Updating flow-deploy without wiping it

From `deploy/`, with the live `.env` (not `.env.acceptance`):

```bash
./flow backup
./flow up --build
```

`up` recreates containers. It does not delete volumes. The CA in `caddy-data` and the database in `mysql-data` stay. Do not use `down -v`. After it is healthy, `./flow ca` must still show fingerprint `00:66:F8:1E:…`. If it does not, stop and restore the certificate archive from the backup just taken. Do not continue with a new root.

`FLOW_REGISTRATION` defaults to `open`, which is today's behaviour. Set `closed` only together with a bootstrap account when the database has no users. This database already has users, so bootstrap is not required.

Phones that already trust the live root do not install a certificate again if the fingerprint matches.

## Device checklist

Compare the file hash on the phone with the value above before trusting a root. macOS: `shasum -a 256`. Windows: `certutil -hashfile flow-root.crt SHA256`.

On the candidate (`:19443`), register a new account. On the live site, after the update above, use an account that already exists.

| Check | macOS / Windows | Android | iPhone |
| --- | --- | --- | --- |
| Page opens with the expected root | do this | do this | no device; not passed |
| Log in with an existing or newly registered account | do this | do this | no device |
| Join by room number, hear the other side | do this | do this | no device |
| Desktop shares a screen; the phone sees it and can annotate | do this | watch and annotate; the phone cannot start a share | not passed |
| Lock the phone, return, say whether audio is still there | do this | do this | not passed |
| Switch speaker / earpiece / Bluetooth and write what happened | output follows the system; the app does not route it | same | not passed |

WebKit evidence is four WebKit layout cells in the eight-cell matrix (four Chromium and four WebKit) plus `media/webkit` on `6cdf483`. That is an engine build. It is not an iPhone.
