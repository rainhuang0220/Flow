# RC2

Local integration record on `feat/capstone-control-plane`. `main` is still `860bf22`. Nothing was pushed, `main` was not merged, and no release was created.

This is not the final RC2 checkpoint. MiniMax M4 owns F7 (`sfu/cmd/loadtest/`). `feat/loadtest-accuracy` was at `2291ffb` with `docs/product/media-measurement.md` still untracked, so that SHA was not treated as a delivery. It is not merged. The final local checkpoint waits until that work is delivered, merged on its own, and measured.

The product trees of `backend/`, `sfu/` (apart from the unmerged loadtest branch), `frontend/src/`, `deploy/docker-compose.yml`, `deploy/Caddyfile.lan`, and `deploy/flow` are the same from `7f468e8` through `bbf783c`. Java, Go, and the browser gates ran at `7f468e8`. Deployment acceptance, the edge probe, and the HTTPS call ran at `256e985`. Hardening's passing run is `bbf783c`, which only changes the five-line UDP assertion in `deploy/test/hardening.sh`.

## What was integrated

History was merged, not squashed.

- `ea9c09c` brings `feat/cross-platform` at `7c4e169`.
- `59ff8d9` brings `feat/deployment-ci` at `93a56b2`.

After those merges, on this branch:

- `e86268c` accepts `meeting-ended` only from the SFU.
- `18e8f9b` corrects the RC1 WebKit sentence. The historical RC1 evidence files were left as they were.
- `30d2b5b` trusts only the compose network `10.221.0.0/24` for the client address.
- `5639408` keeps a later HTTPS call from overwriting `docs/deployment-evidence/e2e-https/`.
- `7f468e8` raises register and login limits only on the isolated cross-platform Spring. The product limits stay 8 per source and 30 per node for register, and 60 per source then 8 per account for login.
- `256e985` lets deployment acceptance name a project other than `flow-accept`. The default is still `flow-accept`.
- `bbf783c` counts a live UDP port when other programs already fill the five named lines.

`flow-deploy` and `flow-accept` were not recreated. Their containers stayed up through every joint run.

## Contracts checked at the merge

A client treats a message as the server ending the meeting only when `from` is missing, `data.type` is `meeting-ended`, `data.source` is `sfu`, and `data` has no other field. A member `from`, a missing or wrong `source`, an extra field, and a casing alias are ignored. `frontend/test/xplat/evidence/ended-defense.json` records that, including a real end whose `from` was absent, `source` was `sfu`, and the keys were `source,type`.

Login and register were driven through Caddy on `flow-joint`, not through Spring's loopback port. Eight bad passwords for one account were 401. The ninth was 429 `尝试过多，请稍后再试`. The same request with `X-Forwarded-For: 203.0.113.50` stayed 429. A second account still got 401. Eight registrations from one source succeeded. The ninth was 429, and the spoofed header did not open another bucket. Caddy's own client address is in `docs/deployment-evidence/20261205-223139-edge-auth/edge-client.txt`. It is not `203.0.113.50`. `FLOW_REGISTRATION=closed` answered 403 `注册已关闭`, including with the spoofed header. Opening registration again left the stack healthy.

The compose network is `10.221.0.0/24`. `FLOW_TRUSTED_PROXIES` and Tomcat's remote-ip internal proxies are that range. The running `flow-deploy` and `flow-accept` networks were left on the subnets they already had.

Leave, reissue, and host migration still match the connection generation. On the joint call, reconnect moved the generations from `1/0` to `2/1`, and the host role moved to the guest. The control-plane probe on the same product code passed `reconnect-reticket`, `conn-gen-advanced`, and `host-succession`. The revoke row is written in the business transaction. The SFU is told after commit.

Backup and restore match the RC2 schema. `media_revoke` has no foreign key. The other tables have 6. Hardening restored a dump as 7 tables and 6 foreign keys. On `flow_joint`, `admit_seq`, `conn_gen`, and `media_revoke` were dropped, Spring was restarted, and SchemaPatch put them back, including `failed_at`. Login then returned 200. An older dump is patched on start the same way. The deployment catalog is the database named in that project's env, so the patch does not open another database.

## Review items

Closed on this integration:

- Meeting-ended from a member. The server does not relay it. The client requires the SFU envelope above.
- The device checklist trusts a root only after the file hash is compared (`fee2846`).
- `docs/product/rc1.md` now says the WebKit evidence is four layout cells in the eight-cell matrix, plus `media/webkit` on `6cdf483`. That is an engine build.
- The client-acceptance text that trusted the root before checking it, and that promised behavior the product does not have.

Open, and not done here: B1, a low-privilege MySQL account for the application. The proposal is below. Do not create the account until the grant list has been tried against a whole meeting, the admin page, and an upgrade that applies a schema patch.

## Joint evidence

Branch-only runs are not this table. Where a later commit does not change the code under test, the earlier run is the one cited.

| Run | Commit | Command | Result |
| --- | --- | --- | --- |
| Java | `7f468e8`. Later commits do not change `backend/`. JDK 17.0.18. Catalog `flow_capstone_test`. The three runtime secrets were unset. | `cd backend && mvn test` | 83/83, BUILD SUCCESS |
| Go race | `7f468e8`. Later commits do not change `sfu/`. `cmd/loadtest` was not edited. | `cd sfu && GOTOOLCHAIN=local go test -race -count=1 -timeout 420s ./...` | exit 0 |
| 23-cell matrix | `7f468e8` | `cd frontend/test/xplat && npm run test:full` | 23/23. `frontend/test/xplat/evidence/matrix.json` at `2026-12-05T14:14:27.339Z`. Eight layout cells, two media cells, thirteen gates. |
| PWA | inside that matrix, `gate/pwa` | production `vite build`, preview, user-triggered service-worker update, banner hidden on `/meeting/*`, API responses not cached | pass |
| F1, F6, F10 | inside that matrix | `gate/ended-defense`, `gate/share-lifecycle`, `gate/mic-retry` | pass. Same facts in `ended-defense.json`, `share-lifecycle.json`, `mic-retry.json`. |
| 13 control-plane checks | `7f468e8` | `node frontend/test/xplat/probes/probe-control-plane.js` | pass. Ticket, ICE, forged ticket, consumed ticket, reconnect, conn_gen, leave, host succession, end, room status, SFU closed, sockets closed, ended room rejected. |
| 5 mobile history/admin checks | `7f468e8` | `node frontend/test/xplat/probes/probe-history-admin-mobile.js` | pass |
| Deployment acceptance | `256e985` | scratch copy of `deploy/`, `FLOW_ACCEPT_PROJECT=flow-joint` `FLOW_ACCEPT_DB=flow_joint` ports 39080/39443/23317/28281/27301 UDP 53100, `bash test/acceptance.sh` | 35/35. Evidence `docs/deployment-evidence/20261205-222403/`. `flow-deploy` and `flow-accept` containers and volumes unchanged. `deploy/.env` and `deploy/.env.acceptance` were not the env file. |
| Edge limits and old schema | `256e985`, stack left up by that acceptance | `FLOW_ENV_FILE=.env.joint bash test/edge-auth.sh` | 8/8. Evidence `docs/deployment-evidence/20261205-223139-edge-auth/`. |
| HTTPS two-browser call | `256e985` | `FLOW_ENV_FILE` and `FLOW_ROOT_CRT` pointed at the scratch, `FLOW_E2E_EVIDENCE=docs/deployment-evidence/rc2-e2e-https` `node deploy/test/e2e-https.js` | exit 0, `result.json` `ok: true`. Audio inbound bytes grew (host 0→5636, guest 0→7150). Screen, annotation, reconnect (`1/0` → `2/1`), host handoff, end, history, admin database `flow_joint`. ICE succeeded against `172.26.57.232:53100`. The RC1 directory `docs/deployment-evidence/e2e-https/` was not rewritten. |
| Secret scan | `2c9ad02`, and the tree was clean of secret assignments after it | `bash scripts/ci/secret-scan.sh` | exit 0 |
| Shellcheck | `256e985` for the acceptance and edge scripts | `shellcheck -S warning` on `deploy/test/acceptance.sh` and `deploy/test/edge-auth.sh` | exit 0 |
| Hardening | `bbf783c` | `bash deploy/test/hardening.sh` | 56/56, then teardown. Evidence `docs/deployment-evidence/20261205-223616-hardening/`. Project `flow-rc2`, database `flow_rc2`, ports 41080/41443/41317/41281/41301, UDP 52210–52220. `flow-deploy` and `flow-accept` were unchanged. Nothing of `flow-rc2` was left. |

Two earlier hardening starts are in the evidence and are not passes. `20261205-221226-hardening` stopped before any container because UDP 52218 was held by another `loadtest`. `20261205-223348-hardening` stopped in step 3 because port 50000 was past the five named lines. That run's teardown still removed only `flow-rc2`. The assertion was then changed, and `20261205-223616-hardening` is the pass. ClashX and the other `loadtest` were not stopped.

`deploy/test/acceptance.sh` was not pointed at the running candidate. Its default still is `flow-accept`, and that invocation would `down -v` the candidate. The joint run used `flow-joint`.

## Not claimed

No physical iPhone, macOS, Windows, or Android pass in this round. WebKit evidence is four WebKit layout cells plus `media/webkit`. That is a Playwright engine build.

A public ACME certificate was not issued. TURN was the compose profile on this computer, not a phone across the network. The Ubuntu 24.04 checks in hardening ran in a container on this Mac's Docker. They are not a Linux host, and not linux/amd64. The passing call used the published UDP port on this LAN.

`flow-deploy` was not updated. Its volumes were not deleted.

## B1, after RC2

The application still connects as MySQL `root`. `DB_USERNAME` stays `root`. Nothing in this round creates another account.

When it is done, it is opt-in:

- `.env` gains `DB_APP_USER` and `DB_APP_PASSWORD`. Empty, Spring keeps connecting as root.
- Compose passes `DB_USERNAME: ${DB_APP_USER:-root}` and that password. `backend/` stays as it is. `application.yml` already reads those two variables.
- A helper, run with root, creates the account and grants `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `CREATE`, `ALTER`, `INDEX`, and `REFERENCES` on `DB_NAME`. The last four are what SchemaPatch uses.
- On a machine that already runs: set the two keys, run the helper, then `./flow up`. Removing the two keys goes back to root.
- Root remains the account for `./flow backup`, `./flow restore`, the restore scratch databases, and `./flow admin`.

Before the helper exists, take the general log of a whole meeting, of the admin page, and of an upgrade that applies a schema patch, with an account that has exactly those grants. The statements recorded so far are a start and five requests (`app-statements.txt` in the hardening evidence). A statement the grant refuses shows up in Spring's log. Do not switch a running database until that log has been read.
