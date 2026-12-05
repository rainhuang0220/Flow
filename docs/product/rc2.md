# RC2

Final local checkpoint on `feat/capstone-control-plane`. `main` is still `860bf22`. Nothing was pushed, `main` was not merged, and no release was created. `flow-deploy` and `flow-accept` were not recreated.

The merge of F7 is `08233bcb06fafcb0903e241526f7b564394569b7`. Its parents are `b37e417f65512f30426c6bb09c46635ba8a5c6db` and `ddb2ab2cb60c9d43195af377eecb468219b283fd`. The commit that adds this final section is the checkpoint. It changes this file and the four measurement logs only.

`git diff b37e417 08233bc` is `sfu/cmd/loadtest/` and `docs/product/media-measurement.md`. `backend/`, `frontend/src/`, `deploy/`, and the rest of `sfu/` are identical to `b37e417`. Java, the browser gates, and the deployment runs below were not repeated. Go was run again on the merge, because `sfu/cmd/loadtest/` changed.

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
- `08233bc` brings `feat/loadtest-accuracy` at `ddb2ab2`. Twelve commits from `4fdd8a6` are kept. The branch was clean at that SHA. The diff is the measurement tool and `docs/product/media-measurement.md`.

## Defects

| ID | State | Commit |
| --- | --- | --- |
| F1 member broadcast must not end the meeting | closed | `ba63da7` does not relay it. `e86268c` accepts an end only from the SFU envelope. |
| F2 revoke row survives a stuck SFU call | closed | `2c6568e` |
| F3 generation floor survives disconnect | closed | `ba63da7` |
| F4 / F5 register and login limits | closed | `fd0612d`. The Caddy path was checked on `flow-joint` at `256e985`. |
| F6 one owner for screen share | closed | `e7b4f24`. Gate `share-lifecycle` passed at `7f468e8`. |
| F7 loadtest counts across the 16-bit sequence | closed | `ddb2ab2`, merged by `08233bc`. The forwarding path was not changed. |
| F8 trust a root only after the file hash matches | closed | `fee2846` |
| F9 a disconnect ends that generation | closed | `2c6568e` |
| F10 mic retry keeps one sending track | closed | `952b51b`. Gate `mic-retry` passed at `7f468e8`. |
| F11 RC1 WebKit wording | closed | `18e8f9b`. The RC1 evidence files were not rewritten. |
| B1 low-privilege MySQL account | open | Not created. The plan is at the end of this file. |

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
| Go race | `08233bc`. Repeated because `sfu/cmd/loadtest/` changed. The `7f468e8` race is an earlier tree. | `cd sfu && GOTOOLCHAIN=local go test -race -count=1 -timeout 420s ./...` | exit 0. `cmd/loadtest`, `internal/admission`, `internal/config`, `internal/ice`, `internal/sfu`, and `test` are `ok`. The packages with no tests are `cmd/server`, `internal/peer`, `internal/room`, `internal/router`, `pkg/logger`, `pkg/redis`. |
| F7 26 tests | `08233bc` | `go test -count=1 -race -timeout 180s -v ./cmd/loadtest/` | 26 PASS, 0 FAIL, exit 0, no `DATA RACE`. go1.25.7, darwin/arm64. |
| 23-cell matrix | `7f468e8` | `cd frontend/test/xplat && npm run test:full` | 23/23. `frontend/test/xplat/evidence/matrix.json` at `2026-12-05T14:14:27.339Z`. Eight layout cells, two media cells, thirteen gates. |
| PWA | inside that matrix, `gate/pwa` | production `vite build`, preview, user-triggered service-worker update, banner hidden on `/meeting/*`, API responses not cached | pass |
| F1, F6, F10 | inside that matrix | `gate/ended-defense`, `gate/share-lifecycle`, `gate/mic-retry` | pass. Same facts in `ended-defense.json`, `share-lifecycle.json`, `mic-retry.json`. |
| 13 control-plane checks | `7f468e8` | `node frontend/test/xplat/probes/probe-control-plane.js` | pass. Ticket, ICE, forged ticket, consumed ticket, reconnect, conn_gen, leave, host succession, end, room status, SFU closed, sockets closed, ended room rejected. |
| 5 mobile history/admin checks | `7f468e8` | `node frontend/test/xplat/probes/probe-history-admin-mobile.js` | pass |
| Deployment acceptance | `256e985` | scratch copy of `deploy/`, `FLOW_ACCEPT_PROJECT=flow-joint` `FLOW_ACCEPT_DB=flow_joint` ports 39080/39443/23317/28281/27301 UDP 53100, `bash test/acceptance.sh` | 35/35. Evidence `docs/deployment-evidence/20261205-222403/`. `flow-deploy` and `flow-accept` containers and volumes unchanged. `deploy/.env` and `deploy/.env.acceptance` were not the env file. |
| Edge limits and old schema | `256e985`, stack left up by that acceptance | `FLOW_ENV_FILE=.env.joint bash test/edge-auth.sh` | 8/8. Evidence `docs/deployment-evidence/20261205-223139-edge-auth/`. |
| HTTPS two-browser call | `256e985` | `FLOW_ENV_FILE` and `FLOW_ROOT_CRT` pointed at the scratch, `FLOW_E2E_EVIDENCE=docs/deployment-evidence/rc2-e2e-https` `node deploy/test/e2e-https.js` | exit 0, `result.json` `ok: true`. Audio inbound bytes grew (host 0→5636, guest 0→7150). Screen, annotation, reconnect (`1/0` → `2/1`), host handoff, end, history, admin database `flow_joint`. ICE succeeded against `172.26.57.232:53100`. The RC1 directory `docs/deployment-evidence/e2e-https/` was not rewritten. |
| Secret scan | `2c9ad02`, then again on this checkpoint before the commit | `bash scripts/ci/secret-scan.sh` | exit 0 |
| Shellcheck | `256e985` for the acceptance and edge scripts | `shellcheck -S warning` on `deploy/test/acceptance.sh` and `deploy/test/edge-auth.sh` | exit 0 |
| Hardening | `bbf783c` | `bash deploy/test/hardening.sh` | 56/56, then teardown. Evidence `docs/deployment-evidence/20261205-223616-hardening/`. Project `flow-rc2`, database `flow_rc2`, ports 41080/41443/41317/41281/41301, UDP 52210–52220. `flow-deploy` and `flow-accept` were unchanged. Nothing of `flow-rc2` was left. |

Two earlier hardening starts are in the evidence and are not passes. `20261205-221226-hardening` stopped before any container because UDP 52218 was held by another `loadtest`. `20261205-223348-hardening` stopped in step 3 because port 50000 was past the five named lines. That run's teardown still removed only `flow-rc2`. The assertion was then changed, and `20261205-223616-hardening` is the pass. ClashX and the other `loadtest` were not stopped.

`deploy/test/acceptance.sh` was not pointed at the running candidate. Its default still is `flow-accept`, and that invocation would `down -v` the candidate. The joint run used `flow-joint`.

Java, the 23-cell matrix, the control-plane probe, the mobile probe, deployment acceptance, the edge probe, the HTTPS call, and hardening were inherited. From `7f468e8` to `08233bc`, `backend/`, `frontend/src/`, `deploy/docker-compose.yml`, `deploy/Caddyfile.lan`, `deploy/flow`, and `sfu/` outside `cmd/loadtest/` do not differ. The new runs are the Go race, the 26 loadtest tests, and the four 30-second measurements.

## F7 measurements on the merge

In-process SFU, host candidates, no Redis. Synthetic PCMU: one 160-byte RTP packet every 20 ms. This counts distinct in-window packets. It is not a listening test and not an audio-quality acceptance. No forwarding change was made from these numbers.

Host Darwin 25.5.0 arm64, go1.25.7. Tree `08233bcb06fafcb0903e241526f7b564394569b7`. Started `2026-12-05T17:17:18Z`. Each window is 30.0 s. Logs: `docs/capstone/evidence/loadtest-rc2/`.

| Clients | Pairs | Sent | Expected | Unique recv | Delivery | Send failures | Dup / late / corrupt / wrong pub | Goroutines base → steady → final | Exit |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 3/3 | 6/6 | 4,500 | 9,000 | 9,000 | 100.00% | 0 | 0 / 0 / 0 / 0 | 1 → 203 → 2 | 0 |
| 8/8 | 56/56 | 12,000 | 84,000 | 84,000 | 100.00% | 0 | 0 / 0 / 0 / 0 | 1 → 613 → 2 | 0 |
| 12/12 | 132/132 | 18,000 | 198,000 | 198,000 | 100.00% | 0 | 0 / 0 / 0 / 0 | 1 → 1013 → 2 | 0 |
| 20/20 | 380/380 | 30,000 | 570,000 | 570,000 | 100.00% | 0 | 0 / 0 / 0 / 0 | 1 → 2005 → 2 | 0 |

The 20-client run excluded 19 pre-window packets. Those arrived before the window and are not in the delivery rate. Pre-window was 0 on the other three runs.

The 8-client and 20-client logs also print `connection closed` from pion while peers were closing after the window (`SetLocalDescription` / `ProcessAnswer`, and one renegotiation warning). Every client line is still 100%, `server error msgs` is 0, and the process exit is 0. That is teardown of the measurement process. It is not a missed delivery and it did not change the forwarder.

The two 1,400-second runs stay where they were recorded. They were not executed again on this merge.

| Code | Command | Exit | Delivery | Sent | Expected | Unique recv | Duplicates |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `4fdd8a6` before the tag | `go run ./cmd/loadtest -n 3 -dur 1400` | 1 | 93.62% | 209,998 | 419,996 | 393,216 | 26,780 |
| `b6b1905` after the tag | same command | 0 | 100.00% | 209,994 | 419,988 | 419,988 | 0 |

The original write-up is `docs/product/media-measurement.md` §6.4. Goroutines there were 203 → 2 on both runs.

## Not claimed, and the next gates

No physical iPhone, macOS, Windows, or Android pass. WebKit evidence is four WebKit layout cells plus `media/webkit` on `6cdf483`. That is a Playwright engine build.

A public ACME certificate was not issued. TURN was the compose profile on this computer, not a phone across the network. The Ubuntu checks in hardening ran in a container on this Mac's Docker. They are not a Linux host and not linux/amd64. The passing call used the published UDP port on this LAN.

`flow-deploy` was not updated. Its volumes were not deleted. No public service was opened.

Still open before a production cut:

- Devices. The checklist in `docs/product/rc1.md`: macOS, Windows, and Android on the candidate, and an iPhone when one is available. Compare the root file hash before trusting it.
- Media. Weak network, intelligibility, a long meeting's resource release, and an external SFU (`-port`). The 30-second runs and the 1,400-second pair do not cover those. A later transcoder would drop the measurement tag and make loadtest fail closed. The boundary stays `docs/product/media-engineering.md`.
- Deploy. Update `flow-deploy` only with `./flow backup` then `./flow up --build`, never `down -v`. Public ACME and cross-network TURN are separate checks. B1 waits for the grant log below.

## B1, after RC2

The application still connects as MySQL `root`. `DB_USERNAME` stays `root`. Nothing in this round creates another account.

When it is done, it is opt-in:

- `.env` gains `DB_APP_USER` and `DB_APP_PASSWORD`. Empty, Spring keeps connecting as root.
- Compose passes `DB_USERNAME: ${DB_APP_USER:-root}` and that password. `backend/` stays as it is. `application.yml` already reads those two variables.
- A helper, run with root, creates the account and grants `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `CREATE`, `ALTER`, `INDEX`, and `REFERENCES` on `DB_NAME`. The last four are what SchemaPatch uses.
- On a machine that already runs: set the two keys, run the helper, then `./flow up`. Removing the two keys goes back to root.
- Root remains the account for `./flow backup`, `./flow restore`, the restore scratch databases, and `./flow admin`.

Before the helper exists, take the general log of a whole meeting, of the admin page, and of an upgrade that applies a schema patch, with an account that has exactly those grants. The statements recorded so far are a start and five requests (`app-statements.txt` in the hardening evidence). A statement the grant refuses shows up in Spring's log. Do not switch a running database until that log has been read.

## Post-RC2: unified account password length (2026-12-06)

Account registration, login, bootstrap and the deployment preflight use a minimum of two characters and maximum of 72. The public client config reports the same minimum. This replaces the temporary device-test opt-in; existing password hashes, authentication, rate limits, and the registration-closed policy remain intact. Short or reused passwords are not recommended for public administrator accounts.

Evidence: on an isolated MySQL container with catalog `flow_capstone_test` and both MySQL and JVM in Asia/Shanghai, Java 85/85 passed. The first local attempt lacked the host database password; the first isolated run used a mismatched timezone and failed two room-reconciliation tests. The corrected isolated run passed without changing reconciliation. Spring and Web rebuilt; `flow-device` HTTPS returned 400 for one-character registration, 200 for two-character registration and 200 with a login token for the new account. No physical Android or public deployment pass is claimed.
