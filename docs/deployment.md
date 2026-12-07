# Deployment record

This is the record behind `deploy/README.md`: what was run on this machine,
what came out of it, and what was not run. It covers the self-hosting
deployment only: Dockerfiles, the compose project, the `deploy/flow` helper,
its tests, and the CI workflows; since RC2.1 the layout without Docker under
systemd as well (`deploy/native/`). Five parts:

- **RC3.0.1** (2026-12-07, on top of RC3.0, at `9dd6d7e`): the public host
  moved from `90f224a` to the joint checkpoint that lets a host share the
  screen without opening a microphone and without approving their own
  request. The schema file did not change. Both services stopped cleanly
  (`SuccessExitStatus=143` is loaded), and the site serves `9dd6d7e` since
  12:10:07 CST.
- **RC3.0** (2026-12-07, on top of RC2.1, at `90f224a`): the first upgrade of
  the public host, to the joint checkpoint that brings the hosted meeting.
  With the maintenance marker up, the schema extended, the two services
  stopped before the link moved, and the checks of the contract and of two
  calls through the public site, the site served `90f224a` from 01:37:25 CST
  until the RC3.0.1 upgrade the same day.
- **RC2.1** (2026-12-06, on top of RC2, at `bb529b8`): one public host,
  without Docker. Its first part took over an instance that was mostly laid
  out already, and stopped at a database the owner makes and a port the cloud
  lets in. Its second part, the same evening, found both made: the schema
  imported, the two services started, and the site live at
  `https://flow.plainlist.space`.
- **RC2** (2026-12-05, on top of RC1, `a6e8389`): backups that can be
  checked before a restore, the whole UDP range, addresses and networks, what
  a failed upgrade says. It ran in a project of its own, `flow-rc2`.
- **Round 2** (2026-12-04, ending in the night of 2026-12-05, on top of
  `7e6ca52`): operations, the edge, and the preparation for real devices.
- **Round 1** (the first delivery, baseline `8e0f43f`): further down, as it
  was written then. Where round 2 changed something, a line says so.

## RC3.0.1: the public host on 9dd6d7e

**The site serves `9dd6d7e45c40d15ee61d1d1e4107eb72724a1486` since 2026-12-07 12:10:07 CST: `https://flow.plainlist.space`.** Open a meeting, choose 主持会议, leave the microphone off, and click 屏幕共享. The invite card stays closed until the 邀请 chip in the top bar is clicked. `90f224a77de2fc5569d63075d2c8707916266b84` remains on the host as the rollback. `feat/rc3-media-engine` at `18ec49e` is not an ancestor of this commit. `main` is still `860bf22`. No release was tagged, and this round did not change product source: the binaries are the tree of `9dd6d7e`.

The screen in the browser checks is a canvas `MediaStream` of the size the page asks for, or Chrome's fake media UI. Neither is the operating system's screen picker. Picture quality of an IDE or a slide deck, and watching on Android, are still for a person on a device.

### Where it ran

| | |
| --- | --- |
| Host | the same VM: Tencent Cloud, Ubuntu 22.04.5, the panel's nginx and MySQL, OpenJDK 17 |
| Release | `/opt/flow-public/releases/9dd6d7e45c40d15ee61d1d1e4107eb72724a1486`, linked as `/opt/flow-public/current`: 29 files, hashes in `SHA256SUMS` and again on the host. `app.jar` `1bdcf2a8e6f6e0f0c8532e94fb2ad84696da536d832d6a782cf03f07b139fe3a`; `sfu` `cf0a07abaec7bdb72e50e07327a61d34fde0deef0075659877409fdbe3f45377`; `schema.sql` `2d56498c804c86b312f9c22e8e443fe2f107a3503968f65198c48755b8f8b5b0`, the same bytes as the `90f224a` schema file; `REVISION` text is the commit; `web/index.html` `e0c7ab2070c7b4c70c1e2f5988cfc496b28a4e83f16fd2245edb301e92a1dd0f`, which is also the hash of the live index |
| Rollback | `/opt/flow-public/releases/90f224a77de2fc5569d63075d2c8707916266b84` stays whole. `bb529b84c9c56116d5a252f021169288446826e4` stays beside it |
| Run from | this computer, over SSH as `ubuntu`. Secrets stayed on the host. The certificate, the nginx vhost, and the database password were not replaced |
| Evidence | `docs/deployment-evidence/2026-12-07-public-rc301/`. Calls: `docs/deployment-evidence/e2e-public/`, `e2e-rc3-public/`, `rc301-share/` |

### The switch

At 12:09:56 CST the SFU had 0 rooms and 0 peers, the database had 0 rooms of status 1, and 0 participants with no leave time. The backup is `/opt/flow-public/backups/20261207-1208-before-9dd6d7e/`. As root, `sha256sum -c SHA256SUMS` matched every file, including the dump, the previous release, and the configuration copies. `gzip -t` passed. The dump has 8 `CREATE TABLE` and 0 `CREATE DATABASE`. `mysqldump` warned that it lacks `PROCESS` for tablespaces; the dump still completed.

The Spring unit file from this tree was installed, `systemd-analyze verify` passed, and `daemon-reload` ran. `SuccessExitStatus` reads `143`. The maintenance marker then answered 503. The schema import, as `flow_public` over TCP, exited 0 and left 8 tables. Both units stopped `inactive` / `success` — a planned stop is a success once 143 is listed. The link moved only after that. Both health checks passed at 12:10:07. Spring's process has held `/opt/flow-public/releases/9dd6d7e45c40d15ee61d1d1e4107eb72724a1486/app.jar` since then (pid 3227413). The SFU executable is that release's `sfu` (pid 3227508). The hash of the user rows, taken with `group_concat_max_len=1000000`, was the same before the stop and after the start. The marker stayed up through the loopback smoke and was gone by 12:28:45, when the public health check answered 200.

The loopback smoke, against `127.0.0.1:18280` while the marker was up, failed 0 checks: the account made before the upgrade logged in and `/me` was that same USER; an open room of 50 was refused; a hosted room of 50 was accepted; an open room of 20 was accepted; the host granted the floor and the screen to itself, with the grant applied and nobody waiting; a member raised a hand and requested the screen and held neither; that member's grant was 403; the SFU was empty after those rooms were ended.

`deploy/test/public-accept.sh` passed 57 of 57 at 2026-12-07T04:10:43Z and again at 2026-12-07T04:28:44Z. The second transcript is `acceptance.txt`.

### Calls through the public site

All three ran from this computer against `https://flow.plainlist.space`. None of them is an operating-system screen capture.

`e2e-public.js` uses Chrome's fake media UI, not a canvas shim and not the system picker. It exited 0. Audio both ways (6136 and 7334 bytes), ICE nominated to `175.24.134.228:54100`, the guest decoded 41 frames of the screen in 3 seconds, the annotation matched, reconnect, host handover, history shows the meeting ended.

`e2e-rc3-public.js` labels its screen as a canvas shim. It exited 0. Open-room audio both ways, switch to hosted without opening a microphone by itself, one speaker, hand raised and denied and granted, floor transferred, screen granted to the member, the host's takeover dialog cancelled with that member still the holder and the host sending no video, one 1920×1080 layer (host decoded 30 frames; no second layer), annotation, stop leaves the capture ended and the host receives 0 bytes of video, back to open without a microphone opening by itself, audio again, reconnect, history. A hosted room created from the home page shows 收听中 and a 麦克风 button, and the host speaks by clicking that button. There is no request for the host to approve.

`e2e-rc301-public.js` is the regression for the null `MediaStream`. The header says the screen is a canvas shim. It exited 0 (`RC301_SHARE_PASS`). The host is alone in a hosted room, `localStream` is null, `getUserMedia` has not been called, and the invite dialog is closed. Clicking 邀请 shows a link that contains the room id. Clicking 屏幕共享 publishes a real `MediaStream` with a live video sender, the panel says 共享中, there is no 已申请共享, and the audio count stays 0. Stop ends the capture. Sharing again leaves one live display track. A member joins with no microphone, asks for the floor, and asks for the screen without capturing. The host grants the screen. The host's screen tile reaches `videoWidth > 0`. Cancelling the takeover leaves the member's live video sender in place. On a second hosted room the microphone permission throws `NotAllowedError`: `getUserMedia` was called once for audio, `localStream` stays null, and no audio sender appears. The following 屏幕共享 still publishes video, and `getUserMedia` is still not called for a camera. The script does not open the microphone in order to make the share succeed. Those rooms were left for the reconciler. No account was deleted.

### After the calls, 12:37:13 CST

Both units `active`, `Result=success`, `NRestarts=0`, the same pids as 12:10. Spring 241483776 bytes of its 400 MiB, the SFU 8364032 bytes of its 192 MiB, MemAvailable 531716 kB. Spring and SFU journals since 12:09: 0 lines at error priority. The other sites, checked at 12:28:45 from the host, answered as before the upgrade: flow, kiln, plainlist, wepaper and wheretoken 200, foreshadow 502, fire and get 503. The SFU then held 3 rooms and 0 peers. The database had 5 rooms of status 1 and 9 participants not marked left: rooms the checks did not end. They were not ended by hand and no row was deleted. `user` had 102 rows and `meeting_room` 60. At the switch, before these checks, `user` had 53.

Free discussion stays at the verified 20. A hosted room's configured ceiling stays 2–50. No capacity test was run on the public host. `max_peers` is still 500.

### Rollback

The schema file matches the previous release, so the older binaries already know these tables. To go back, on the host as root:

```
touch /var/www/flow-public-acme/maintenance
systemctl stop flow-public-spring.service flow-public-sfu.service
ln -sfn /opt/flow-public/releases/90f224a77de2fc5569d63075d2c8707916266b84 /opt/flow-public/current
systemctl start flow-public-spring.service flow-public-sfu.service
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:18280/api/health
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:17300/health
rm /var/www/flow-public-acme/maintenance
```

Both answers must be 200 before the marker is removed. This path was not run. The dump at `/opt/flow-public/backups/20261207-1208-before-9dd6d7e/flow_public.sql.gz` was not restored.

### Not verified

- The operating system's screen picker, the look of an IDE or a slide deck, and an Android phone watching. The checks above say so in the script headers.
- A rollback on the host.
- A meeting large enough to press the room cap, and a long run past this afternoon.
- The administrator's page in a browser, as the administrator. That was already open after RC3.0.

## RC3.0: the hosted meeting on the public host

RC3.0.1 replaced this release on the same day. This section is the record of the upgrade to `90f224a`.

Branch `feat/deployment-ci`, fast-forwarded to `90f224a77de2fc5569d63075d2c8707916266b84`,
the joint checkpoint that `feat/capstone-control-plane` holds. The release on
the host is that commit and nothing else: no commit of `feat/rc3-media-engine`
is in it, and this round changed no business code. The host is the one of
RC2.1, and this round is the first upgrade of its release, and so the first
time its rollback is more than a plan.

**The site serves `90f224a` since 2026-12-07 01:37:25 CST:
`https://flow.plainlist.space`.** From 01:34:04 to 01:37:25 the maintenance
marker answered 503 to every request, and before that the site served
`bb529b84`, as the RC2.1 section below describes.

### Where it ran

| | |
| --- | --- |
| Host | the VM of RC2.1: Tencent Cloud, Ubuntu 22.04.5, the panel's nginx 1.28.1 and MySQL 5.7.43, OpenJDK 17.0.18 |
| Release | `/opt/flow-public/releases/90f224a77de2fc5569d63075d2c8707916266b84`, linked as `/opt/flow-public/current`: 29 files. `app.jar` `0460a276dc07a4b8cc383c35a5f5e03a439408cb0c10c68cdffd5ddde4ad8ede`; `sfu` `eb47ec6670b2b55413f7a1ee90a5f7b79fac6689cb32ba1b493229e5156d017c`; `schema.sql` `2d56498c804c86b312f9c22e8e443fe2f107a3503968f65198c48755b8f8b5b0` (the same file as in `docs/deployment-evidence/2026-12-07-public-rc3/artifacts.txt`; an earlier draft of this sentence mistyped one character); `REVISION` `8e01a2acaa40ddef2cb27b5da494ea596e7e3004854b535f4ea4800ed26aa38a`, whose text is the commit; `web/index.html` `6be6c83a8051920d6f025952fe796698e6d8772531c5be7cf8cb5d9e58a39e35` |
| The release before | `/opt/flow-public/releases/bb529b84c9c56116d5a252f021169288446826e4` stays on the host, whole: the rollback is the link and a restart of the two units |
| Run from | this computer, over SSH as `ubuntu` with sudo and the owner's key. The key, the database password, the two environment files and the tokens were read on the host where they are used and never printed, copied or uploaded. The round left two directories on the host (the backup and the new release) and made the changes of the upgrade's table below (the schema, the link, the two units stopped and started, the marker on and off); no unit file, no nginx file and no password was changed |
| Evidence | `docs/deployment-evidence/2026-12-07-public-rc3/`: the text files named below. `docs/deployment-evidence/rc30-e2e-public/` and `rc30-e2e-rc3/`: nine and eight screenshots with the results of the two calls. `docs/deployment-evidence/rc30-admin-page/`: one screenshot and the result of the administrator's page as a user account |

No password, key, token or ticket is in the evidence, and no address of a
client is.

### Before anything was changed, 01:06 to 01:33

1. **What the site was** (`host-preflight.txt`, `host-second-look.txt`,
   01:06). `current` on the release `bb529b84`; both units `active`; 539548 kB
   of memory available; 25 G of 50 G free. No meeting was in progress: the
   last requests of one in the access log are of 20:01 the evening before,
   and the application's reconciler ended that room at 21:13:39. After that
   the log has page loads, one request for `/api/.env` answered 401 at
   23:07:20, and the checks of this round from 01:06. The access log has its
   own format, `flow_public` (`address, time, method, path, status, bytes`),
   which the preflight's count of the requests of the last thirty minutes did
   not take into account (problem 7).
2. **The release, built from a clean export of the commit** (`build.log`,
   `install.txt`). The backend with `mvn -DskipTests package` under OpenJDK
   17, the SFU with `CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build
   -trimpath -ldflags "-s -w"` on `./cmd/server`, the frontend with
   `npm run build` in a copy of the tree whose `node_modules` is a clone of
   the main checkout's, `schema.sql` of the commit and a `REVISION` file
   holding the commit. No test was run for this build; what the release does
   is what this section checks on the site. The archive went up over SSH, and
   the 29 files were compared by SHA-256 on the host: 29 of 29 equal
   (`install-after-clean.txt`).
3. **The backup** (`backup.txt`, `backup-dump-rows.txt`, 01:09:36), in
   `/opt/flow-public/backups/20261207-0115-before-90f224a/`: a dump of
   `flow_public` made as the application account, read to its end and counted
   tuple by tuple (`user` 31, `meeting_room` 13, `meeting_participant` 26,
   `admission_ticket` 37, `audit_event` 108, `media_revoke` 25,
   `transcription` 0); copies of the three files of `/etc/flow-public`, of
   the two units, of the logrotate file and of the two hook scripts; a copy
   of the whole release `bb529b84`; and `SHA256SUMS`, verified OK for each of
   its ten files.
4. **The other sites of the nginx of the host** (`other-sites-before.txt`,
   01:13:53), to compare with after the upgrade.
5. **The RC3 contract on the old release** (`contract-smoke-baseline-bb529b8.txt`):
   the same smoke script that the upgrade runs afterwards, run on `bb529b8`
   first: 24 checks passed and 48 failed. Every RC3 endpoint answered 500
   "服务器错误" there, and the old release accepted a room created with a
   mode that does not exist. So the script tells the two releases apart.
6. **logrotate** (`logrotate.txt`): the first daily run of the host, at
   00:00 that night, rotated nothing (problem 5).

### The upgrade, 2026-12-07 01:34:04 to 01:37:25 CST

One script on the host did the steps in this order and stops at the first
one that does not hold (`upgrade.txt`).

| Step | When (CST) | What came out |
| --- | --- | --- |
| No meeting in progress | 01:34:04 | The SFU has 0 rooms and 0 peers; 0 rooms have status 1; 0 participants have not left; 0 requests of the last three minutes are those of a meeting (join, create, ticket, leave, mode, floor, screen, or the SFU's socket). A count other than 0 stops the script before anything is changed, and did once (problem 1) |
| The rows before | 01:34:04 | `user` 34, `meeting_room` 16, `meeting_participant` 28, `admission_ticket` 39, `transcription` 0, `audit_event` 123, `media_revoke` 28; the SHA-256 of the user rows is written down |
| The maintenance marker | 01:34:04 | The site answers 503 to the host itself |
| The schema of the new release | 01:34:04 | `schema.sql` imported as the application account over TCP: exit 0. 8 tables; `media_grant` exists. The file creates what is missing and changes nothing that is there |
| Stop, link, start | 01:34:04 | Both units stopped; `current` goes to the new release; both units started |
| Health | 01:34:14 | 200 and 200, nine seconds after the start; "Started TxhyMeetingApplication in 7.382 seconds". Had this not held, the script would have put the link back and restarted the two units |
| What runs | 01:34:14 | The Spring process has the new `app.jar` open and the SFU process is the new binary; both units start them through `/opt/flow-public/current`, so no unit file was changed |
| The journal since the start | 01:34:14 | 0 ERROR lines in Spring's; 0 error lines in the SFU's |
| The schema after the start | 01:34:14 | `SchemaPatch` added the columns at the start: `meeting_room` has 19 (6 new: `meeting_mode`, `mode_gen`, `floor_pid`, `floor_gen`, `screen_pid`, `screen_gen`) and `meeting_participant` 18 (2 new: `hand_raised_at`, `screen_requested_at`). Every room that existed keeps the open mode and has no rights |
| The rows after the start | 01:34:15 | The same counts in the seven old tables, the same SHA-256 of the user rows: no password was changed; `media_grant` has 0 rows |
| The contract over the loopback | 01:34:17 | The smoke script: 72 checks passed, 0 failed |
| The services | 01:34:17 | Spring 237 MB of its 400 MB (`MemoryCurrent` and `MemoryMax`), the SFU 2.3 MB of 192 MB; `MemAvailable` 582748 kB |

The marker stayed up after the script: it came off at 01:37:25, after an
account of the time before the upgrade had logged in (`go-live.txt`).

### The site from outside, 01:37 to 02:05

- **An account that existed before the upgrade** (`existing-login.txt`),
  made on `bb529b8`: its login is 200 with its password, `/api/auth/me` gives
  its name and the role USER, `/api/meeting/mine` 200. This ran through a
  forward to the Spring port, which is closed to the outside.
- **From this computer** (`edge-outside.txt`, 01:38:23), with the certificate
  verified: `/api/health` `ok`; `/sfu/health` `ok` with `max_peers` 500, as
  before; `/` is the index of the new release by its SHA-256; `/admin` 200;
  the floor view of a room answers 401 without a token and 401 with a made-up
  one.
- **The acceptance script** (`acceptance.txt`, 01:38:32):
  `deploy/test/public-accept.sh https://flow.plainlist.space` passed 57 of
  its 57 checks on the new release: the redirect, the certificate, the five
  headers, the cache of the assets, the routes of the edge that are not
  routed (`/sfu/api/rooms`, `/internal/`), the rules of registration and of
  login, a private room and its wrong password, and the signaling socket
  refused without a ticket, with a made-up ticket and from another origin.
- **A request to register whose body is not JSON** answers 400 "参数不合法"
  on the new release, with a body that does not parse and with no body
  (`register-not-json.txt`). On `bb529b8` it was 500: the request of
  `docs/collab/changes.md` is resolved at this commit.
- **The administrator's page, as somebody who is not the administrator**
  (`deploy/test/admin-page-public.js`, `call-admin-page.txt`, 02:05:51; seven
  checks). Not logged in, `/admin` goes to the login page and keeps the way
  back (`?redirect=/admin`). Logged in as an account of the role USER, the
  page opens with its heading 运行状态 and says 没有权限。系统管理员和会议主持人不是同一个角色。;
  it shows no card of the service's state, and its two APIs, health and the
  audit, answer 403 to that account. Logged out, the page is not shown again.
  No error was thrown in the page. What the page shows to the administrator
  is in "Not verified".

### Two calls through the public site

Both ran from this computer, in two windows of its Chrome, from one network,
against the public name and UDP 54100.

**The existing call script** (`deploy/test/e2e-public.js`, `call.txt`, 01:39:19
to 01:39:57, exit 0): two accounts log in; a private room is made; a wrong
password is refused and the guest joins; audio flows both ways (6478 and 7214
bytes in 2.5 s); each side has a nominated UDP pair to 175.24.134.228:54100;
the microphone is muted and unmuted; the screen's video reaches the other
side in three seconds; an annotation is drawn on both sides; the socket is
closed and the page reconnects; the host leaves and the guest becomes the
host; the meeting is ended; the room number is refused afterwards; the
history shows the meeting as ended.

**The new call script of the hosted meeting**
(`deploy/test/e2e-rc3-public.js`, `call-rc3.txt`, 01:46:34 to 01:48:00, exit
0): 27 checks that must hold, each of which stops the script with what it saw.

| What | What came out |
| --- | --- |
| Alone in an open room | The chip reads 自由讨论; no banner, no alarm |
| Audio in the open meeting | Both ways: 7219 and 7719 bytes in 2.5 s |
| The switch to the hosted meeting | The host holds the floor and speaks; the guest is 收听中, with a microphone that is off and a button 举手发言 in its place |
| One speaker | The guest receives 9482 bytes in 3 s; the host has no audio stream at all, since the SFU sends the speech of a holder to the others only |
| A hand raised, refused | One request waits on the host's side, then none |
| The floor granted | The guest holds the floor and its microphone is still off; the host's microphone has stopped; the guest speaks and the host receives 6878 bytes in 2.5 s, the guest nothing |
| The floor transferred | The host holds the floor and its microphone does not open by itself; once opened, the guest receives 6901 bytes in 2.5 s |
| The floor revoked | Nobody holds the floor; the guest's audio track is ended; the host receives no audio stream |
| Nobody speaks | No banner and no alarm on either side |
| The screen granted | The guest holds the screen and the floor is nobody's: two different rights. The host's own button asks for the screen instead of capturing, and the request is cancelled |
| The screen itself | 1920 × 1080 was asked, at 15 frames a second, without audio. One layer is sent, 1920 × 1080, and one is received, 1920 × 1080; the host decoded 68 frames in 5 s; the sharer has a nominated UDP pair to UDP 54100. There is no second, smaller layer: simulcast is not on |
| Annotation | Drawn on one side and seen on the other |
| The screen stopped | No tile on either side, the captured track is ended, the host receives 0 bytes of video |
| The screen revoked | Nobody holds the screen |
| Back to the open meeting | No microphone opens by itself on either side; both are then opened and audio flows both ways (6810 and 6989 bytes in 2.5 s) |
| A listener reconnects | The guest hears the host again: 7750 bytes in 2.5 s |
| The holder reconnects | The host still holds the floor and its microphone is off, which is what `docs/product/floor-control.md` asks: a disconnect does not take the grant back, and the same person opens the microphone again. The run records this and does not open the microphone afterwards |
| The host leaves | The guest is the host: it has the two modes and the end of the meeting; the meeting is ended and the history shows it |
| A hosted room from the home page | Alone in it the chip reads 主持会议 and the state 收听中; no alarm while alone or after asking to speak; the room is ended |

### Problems found in this round

1. **The first run of the upgrade stopped at its own guard** (01:21:50, on
   `bb529b8`). One room had status 1: the one the smoke baseline had made with
   a mode that does not exist, which the old release accepted (200) and the
   script of that time did not end. Nothing was changed by hand. The
   application's reconciler ended the room by its own rule, three strikes
   thirty seconds apart and `RECONCILE_END idle_and_sfu_empty` at 01:33:10
   (`reconcile-look.txt`), and the upgrade began after that. The smoke script
   ends such a room now when a release accepts it.
2. **The Spring unit reads `failed` after a stop that went well** (one of
   the script's checks did not pass, `upgrade.txt`). The application had shut
   down gracefully (`Graceful shutdown complete`, the connection pool closed);
   the Java process leaves with status 143 when it is sent SIGTERM, and the
   unit file lists no status as a clean exit, so systemd records
   `Failed with result 'exit-code'` until the next start (`stop-look.txt`).
   This was the first stop of the unit since the host was set up. Both units
   are `active` with `Result=success` now, and nothing was changed on the
   host: one line, `SuccessExitStatus=143`, would make a planned stop read as
   one. The request is in `docs/collab/changes.md`. Until then,
   `systemctl is-failed flow-public-spring.service` says `failed` after every
   planned stop.
3. **The archive of the release carried 32 files of macOS** (`._*`, the
   AppleDouble entries of a tar made on this computer) to the host's staging
   directory. They were removed there before the final comparison, and the 29
   files of the release compared equal. `COPYFILE_DISABLE=1 tar` leaves them
   out; the note is in `deploy/native/README.md`.
4. **Four runs of the new call script stopped on the script, not on the
   site.** The audio was sampled before the other side's stream existed (run
   1); a side that must not hear was made to have a stream (run 2); the video
   of the other's screen was looked for in tiles that do not carry it (run 3);
   a host who goes on speaking was expected to hold the floor with the
   microphone off (run 4). Each is corrected in the script; the fifth run is
   the one above. The logs of the four were overwritten by the next run each
   time, and their four rooms stayed unended in the database; the reconciler
   ended them as in problem 1, the last at 01:58:14 (`after-calls-4.txt`,
   `after-calls-5.txt`).
5. **logrotate rotated nothing at its first daily run.** The run of 00:00
   wrote its state ("Last rotated at 2026-12-07 00:00") and moved no file; a
   dry run afterwards says "log does not need rotating". Why the state was
   written without a rotation was not established, and nothing was forced.
   The first real rotation is still not seen.
6. **The public bandwidth bought for the host is not known.** The metadata
   of the instance gives the limits of its type (1572864 kbit/s, in and out)
   and nothing that says what was bought; no console was at hand. The speed
   of the interfaces is not a bandwidth and is not used as one.
7. **Seven outputs of this round's own evidence were wrong, and say so where
   they stand.** The preflight's "requests in the last 30 minutes" is empty
   (the fields of the wrong log format); one line of `backup-dump-rows.txt`
   counted bytes for tables; one line of `install.txt` compared against a
   wrongly joined path; `edge-outside-first-run.txt` compared the index with
   an expected hash mistyped by one character; the three queries of
   `after-calls-2.txt` ran without the database password and are in
   `after-calls-3.txt`; `after-calls-5-first-run.txt` was taken five
   seconds before the reconciler ended the last room, with a count of the
   SFU's lines that is empty; and the first run of the administrator's page
   check waited for the home page after a login begun at `/admin`, which
   goes back there (`call-admin-page-first-run.txt`). Each file is marked,
   and the corrected output follows it.
8. **The checks leave accounts and rooms in the public database.** This
   round made 21 accounts and 13 rooms (`user` has 52 rows and `meeting_room`
   26 against 31 and 13 at the backup); they are inert. None was deleted:
   deleting rows of the live database was not asked for.

### What is on the host after the calls, 01:48 to 02:06

- Both units `active` since 01:34:05, `Result=success`, `NRestarts=0`; at
  02:06:24 Spring takes 245 MB of its 400 MB and the SFU 5.5 MB of 192 MB;
  538328 kB of memory available; 25 G of 50 G free (`after-calls-6.txt`).
- Since the start of the new release, Spring's journal has 0 ERROR lines and
  26 WARN lines: 22 of a refusal that a check asked for (a wrong password, a
  member who may not end or approve, a ticket that is not valid, a name that
  is taken), and 4 written for the two register requests whose body does not
  parse, which were sent twice (`after-calls-6.txt`, `warn-times.txt`). The
  SFU's journal has, apart from the line of its start, one ERROR line, a
  socket of a wrong origin that the acceptance script offered and the SFU
  refused, and three WARN lines of the sockets the reconnect steps closed
  (`after-calls-2.txt`, `after-calls-3.txt`, `after-calls-6.txt`). The 185
  ERROR lines since 01:20 are of the old release until 01:34:05, where each
  RC3 endpoint did not exist.
- Every room of the checks is ended. The four that the failed runs left were
  ended by the reconciler between 01:52:14 and 01:58:14, each with three
  strikes thirty seconds apart and then
  `RECONCILE_END idle_and_sfu_empty`; at 02:06:24 no room has status 1, no
  participant is recorded as present, and the SFU holds 0 rooms and 0 peers
  (`after-calls-4.txt`, `after-calls-5.txt`, `after-calls-6.txt`).
- The other sites of the nginx answer as before the upgrade: fire 503,
  foreshadow 502, kiln, plainlist.space, wepaper and wheretoken 200, and the
  rest 503 (`after-calls.txt`, `other-sites-before.txt`).

### Rollback

The release before this one is whole on the host and the database keeps every
column it had. To go back, on the host as root:

```
touch /var/www/flow-public-acme/maintenance
systemctl stop flow-public-spring.service flow-public-sfu.service
ln -sfn /opt/flow-public/releases/bb529b84c9c56116d5a252f021169288446826e4 /opt/flow-public/current
systemctl start flow-public-spring.service flow-public-sfu.service
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:18280/api/health
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:17300/health
rm /var/www/flow-public-acme/maintenance
```

Both answers must be 200 before the marker is removed. The import and the
patch of this upgrade only added (one table and eight columns), which is
what lets `90f224a` start on the database of `bb529b84`; a meeting that is
hosted on `90f224a` is an open one for `bb529b84`, which has no hosted
mode and no floor. This path was not run on the host: it is the same link
and restart that the upgrade's own rollback would have made, and nothing
else. The statements `bb529b8` actually inserts and updates were run on a
throwaway MySQL 5.7 after those columns and `media_grant` were added
(`docs/capstone/evidence/rc3-rollback-mysql57/result.txt`). That container
was removed. It was not the public database. The dump of the database as
it was at 01:09:36 is in
`/opt/flow-public/backups/20261207-0115-before-90f224a/flow_public.sql.gz`
with `SHA256SUMS`; it would be read into the database by hand, which this
round had no reason to try.

### Not verified

After the upgrade, this is what nobody has run:

- **A rollback on the host.** The path is written below; the upgrade never
  had to make it.
- **The tests of the release.** The build skipped them; the release was
  checked by the contract and by the two calls.
- **A physical device, and another network than this computer's.** The two
  calls ran in two windows of one Chrome on this computer, on one network.
  What a phone, another browser or a cellular line makes of the hosted
  meeting is what `deploy/test/device-checklist.md`, sections 8 and 9, is for.
- **The administrator's page in a browser, as the administrator.** Two
  things around it were run. The admin API was read on the host's loopback
  by the smoke script, with the administrator's name and password read there
  and not printed: health, the first page of the audit, and a USER account
  refused. And the page was opened in a browser as a USER account and logged
  out, where it refuses and shows nothing of the service. The page with the
  administrator's cards of the state and its list of the audit was rendered
  by nobody: that account is the owner's.
- **A network that blocks UDP, and so TURN.** No relay is deployed.
- **A meeting with many participants.** Two browsers at most; the limit of a
  room was not changed (`max_peers` 500 before and after) and not approached.
- **A long run.** The release ran for a quarter of an hour of checks; what
  its memory does over a day is not measured.
- **A real screen at 1920 × 1080.** The share of the call was a picture drawn
  by the script, at the size and the rate the page asked for; a monitor's
  content, with its changes, was not shared.
- **The renewal of the certificate, and a real rotation of the logs.**

### Commits of RC3.0

| # | Commit | Files |
| --- | --- | --- |
| 1 | `test(deploy): a hosted meeting and the administrator's page through a public site, in browsers` | `deploy/test/e2e-rc3-public.js`, `deploy/test/admin-page-public.js` |
| 2 | `docs(rc3): the evidence of the first upgrade of the public host` | `docs/deployment-evidence/2026-12-07-public-rc3/`, `docs/deployment-evidence/rc30-e2e-public/`, `docs/deployment-evidence/rc30-e2e-rc3/`, `docs/deployment-evidence/rc30-admin-page/` |
| 3 | `docs(rc3): the public host on 90f224a: the upgrade, the calls, and what is not verified` | `docs/deployment.md`, `deploy/README.md`, `deploy/native/README.md`, `deploy/test/device-checklist.md`, `docs/collab/changes.md`; this record cannot hold the hashes of the commits it is in |

`main` is not touched, no release is made and nothing is pushed with force:
the branch goes to `feat/capstone-control-plane` as a fast-forward.

## RC2.1: one public host, without Docker

Branch `feat/deployment-ci`, on top of the RC2 commits; the release on the
host is `bb529b84c9c56116d5a252f021169288446826e4` (RC2.1;
`feat/capstone-control-plane` holds the same commit). The instance this round
took over was laid out before the round began: the release, the two
environment files, the two units, the nginx file and its certificate were on
the host. Nothing was deployed again and nothing was redesigned.

The round has two parts, and this section keeps them apart:

- **The preparation** (the night and the morning of 2026-12-06, up to
  `b3a4ba3`). It checked each of those without changing it, wrote the layout
  down as templates with one page of operating notes (`deploy/native/`), and
  prepared the start. It stopped at two things that are not a deployment's to
  do: the database, which the owner makes, and UDP on the media port, which
  the cloud lets in or does not.
- **The launch** (17:55 to 19:21 CST the same day). The owner made the
  database and its account and had the cloud let UDP in; this part imported
  the schema, started the two services, removed the maintenance marker at
  18:02:25, and ran the acceptance script and a real call against the public
  site.

**The site is live since 2026-12-06 18:02:25 CST:
`https://flow.plainlist.space`, on release `bb529b84`.** The launch comes
first below. The preparation follows as it was written then, with a line
where the launch changed the state.

### Where it ran

| | |
| --- | --- |
| Host | one cloud VM of the owner (Tencent Cloud), Ubuntu 22.04.5, with a panel that manages nginx and MySQL for other sites: nginx 1.28.1, MySQL 5.7.43, OpenJDK 17.0.18 |
| Release | `/opt/flow-public/releases/bb529b84c9c56116d5a252f021169288446826e4`, linked as `/opt/flow-public/current`: five files whose SHA-256 equal those of a build on this computer |
| Site | `https://flow.plainlist.space`: Spring on `127.0.0.1:18280`, SFU on `127.0.0.1:17300`, media on UDP 54100, the host's MySQL on 3306 |
| Run from | this computer, over SSH as `ubuntu` with sudo. The preparation was read-only, except the temporary sandboxes it names, each removed after it, and the two changes of 13:26 to 13:28 that the owner approved. The launch made four changes on the host, the steps of its table below: the import of the schema, the start of the two units, their enabling for boot, and the removal of the maintenance marker. The database and its account were made by the owner |
| Evidence | `docs/deployment-evidence/2026-12-06-public/`: twenty-two files, thirteen of the preparation and nine of the launch. `docs/deployment-evidence/rc21-e2e-public/`: nine screenshots and two result files of the call |

No password, key, token or ticket is in the evidence, and no address of a
client is.

### The launch, 2026-12-06 17:55 to 18:02 CST

The owner solved the two blockers of the preparation and measured them
before this part began: UDP 54100 echoes five of five datagrams, and the
database `flow_public` with its account exists, with the eight privileges.
This part began with a read-only check of its own (`launch.txt`).

| Step | When (CST) | What came out |
| --- | --- | --- |
| The preflight, read-only | 17:55:03 | `current` is the release `bb529b84`, its five files of the recorded hashes; `/etc/flow-public` is 700 root and its files 600 root; both units are `disabled` and `inactive`; nothing listens on the three ports; MySQL `5.7.43-log`, the database `flow_public` utf8mb4 / utf8mb4_general_ci with no table; the login as the application account over TCP works; `MemAvailable` 788044 kB |
| The import | 17:55:39 | `schema.sql` of the release, with the application account over 127.0.0.1: exit 0 in one second. Seven tables, all InnoDB; six foreign keys; nineteen indexes. The account sees two schemas: `flow_public` and `information_schema` |
| Spring | 17:56:27 | `flow-public-spring.service`: health 200 twelve seconds after the start; "Started TxhyMeetingApplication in 8.568 seconds"; Tomcat on the loopback only; one JDBC connection at the start; RSS 192 MiB after twelve seconds. The first admin is made by `RegistrationBootstrap` at 17:56:38 |
| The SFU | 17:57:09 | `flow-public-sfu.service`: health 200 after two seconds; `Bind: 127.0.0.1:17300`; "ICE UDP mux port: 54100"; "Advertising NAT IPs: 175.24.134.228"; two ICE servers; RSS 9 MiB |
| The first admin, over the loopback | 18:02:03 | Login 200, role ADMIN. `/api/auth/me` names the configured account and returns no token again. `/api/admin/health` 200: spring ok, database ok, `databaseName: flow_public`, sfu ok |
| Live | 18:02:25 | `nginx -t` passes; the marker is removed; both units are enabled for boot. From the host `/`, `/api/health`, `/sfu/health`, `/history` and `/sw.js` answer 200. From this computer `/`, `/api/health` and `/sfu/health` answer 200 with the certificate verified, and `/` has the five headers |

Evidence: `launch.txt`, `go-live.txt`, `after-start.txt`.

**MySQL 5.7.43 and the eight privileges.** The schema as the import and the
service left it, read at 19:10 with the application account (`after-start.txt`):

| | |
| --- | --- |
| Tables and columns | 7 tables, all InnoDB; 68 columns |
| Character set and collation | utf8mb4 / utf8mb4_general_ci, the database and its seven tables. `schema.sql` names no collation, so the tables took that of the database. `database.sql`, the file that makes a database, asks for `utf8mb4_unicode_ci` instead: the two files differ, and nothing came of it |
| Indexes | 19, of which 9 unique |
| Foreign keys | 6 |
| Columns a patch would add | none: `admit_seq`, `conn_gen` and the columns of `media_revoke` are in the schema file of the release itself (lines 29, 45, 99, 103 and 106), and Spring's journal has no line of a schema patch |
| The session of the account | `sql_mode` `STRICT_TRANS_TABLES,NO_ENGINE_SUBSTITUTION` |

The service ran on the eight privileges from 17:56 to the end of the session,
and nothing was refused: the start, a registration, logins, rooms created,
joined and ended, tickets, audit rows and the reconciler's update all went
through. The only ERROR lines of Spring's journal are the twelve malformed
registrations (below). So the question the preparation left, whether a whole
meeting and the admin page need a ninth privilege, is answered for `bb529b84`
on MySQL 5.7.43: not for what was run. Not run: an upgrade that changes the
schema, which needs ALTER on existing tables, and the admin page in a browser
(`/api/admin/health` was asked over the loopback).

**The services as they run.** At 19:21:27, after seven calls (`after-calls.txt`):

| | Spring | SFU |
| --- | --- | --- |
| State | active, enabled, no restart since 17:56:27 | active, enabled, no restart since 17:57:09 |
| Memory | RSS 215 MiB; cgroup 219 MiB of `MemoryMax` 400 MiB | RSS 14 MiB; cgroup 8.5 MiB of `MemoryMax` 192 MiB |
| Threads | 34 | 5 |
| Listeners | `tcp [::ffff:127.0.0.1]:18280` | `tcp 127.0.0.1:17300` and `udp 0.0.0.0:54100` |

Right after the two starts (18:02:03): Spring RSS 202 MiB, SFU 9 MiB. The
host's `MemAvailable` went from 788044 kB before the start to 544584 kB at
the end, about 240 MiB less: the two services, and whatever else the host did
in that time. Swap did not change: 961556 kB free of 1049596 kB, as at 04:38.

**The other sites.** Asked from this computer four times, at 17:55:54,
18:00:34, 18:42:59 and 19:21:14: every site answers the same in the four
readings, and Flow alone changed, 503 to 200 (`other-sites.txt`). fire 503
and foreshadow 502 are as meant.

**The logs since the launch.** At 19:21:27 the access log holds 749 requests:
617 of 200, 47 of 304, 23 of 403, 17 of 400, 13 of 404, 12 of 500, 12 of 301
and 8 of 401; the nginx error log is 0 bytes. The twelve 500s are the
malformed registrations of the acceptance script before its fix. Nothing was
written to either journal between 18:59:39 and 19:21:27. The WARN lines of
Spring are the refusals the scripts ask for on purpose: a wrong room
password, a ticket used twice, an ended meeting, a guest trying to end the
meeting, a name of one character, a name taken twice, a password of one
character, a wrong password at login. Two scanners are in the log and
neither found anything: ten requests for a Vite development server at 02:52,
before the launch, and three for WordPress (`after-calls.txt`).

### The acceptance script against the live site

`deploy/test/public-accept.sh https://flow.plainlist.space`, from this
computer: **57 of 57 checks, twice**, at 18:13:32 and at 18:47:00, exit 0
(`acceptance.txt`). The first two runs (18:02:38, 18:07:30) passed 56 and
failed one, and the fault was in the script: "Problems found in the launch".

What the 57 checks hold:

- **The edge.** http answers 301 to https on `/` and on a deep path; the
  certificate verifies against the system roots and is for
  `flow.plainlist.space`; the five headers; `/` serves the index and its
  script; an asset is cached for a year; the service worker answers and is
  not cached; a client route falls back to the index; `/sfu/`,
  `/sfu/api/rooms` and `/internal/` are not routed (404).
- **Accounts.** An API call without a token is 401; the public configuration
  names the site, registration open, minimum password length 2; a password of
  one character and a name of one character are refused with their messages;
  registering makes a USER; the same name again is 400; a password of two
  characters is accepted; a wrong password is 401; both logins return a
  token; `/api/auth/me` names the account; the admin API refuses a USER.
- **A room.** `/api/meeting/ice` hands out two STUN servers, no TURN
  (`turnEnabled=false`) and no credentials; the host makes a private room; the
  room is listed with its password; a guest cannot end it (403); a wrong
  room password is 403 and the right one is 200; the host joins without one;
  two participants are listed.
- **The signaling.** The socket without a ticket is 401, with a made-up
  ticket 401, from another origin 403; a refused ticket is reissued; both
  sockets upgrade (101); the same ticket again is 403.
- **The end.** The guest leaves, the host ends the meeting, and an ended
  meeting refuses a join.

The checks are of HTTP answers and of two WebSocket upgrades. They do not
prove media; the next part does.

### A real call through the public site

`node deploy/test/e2e-public.js https://flow.plainlist.space 54100`: two
browsers of Playwright on this computer, each with a microphone and a screen
of its own, two accounts registered through the site. The numbers are the
browsers' own WebRTC statistics, so they are what was decoded, not what a
socket accepted. The last run (run 5, 18:57:25 to 18:57:51, exit 0):

| Step | What was measured |
| --- | --- |
| The room | `848511343`, private; a wrong room password is refused |
| Audio, both ways | The host browser received 6087 B in 112 packets; the guest 7251 B in 113 packets |
| The pair each browser nominated | `udp x.x.x.x:16611 (prflx) → udp 175.24.134.228:54100 (host)`, round trip 92 ms, 25554 B sent and 12639 B received; the guest's the same with 107 ms, 12383 B and 12601 B. Each browser gathered four `host` candidates and one `prflx` |
| Mute and unmute | The button turns the audio track off and on again |
| Screen | In three seconds: the host sent 117661 B in 187 packets; the guest received 52245 B in 68 packets and decoded 50 frames |
| Annotation | Drawn on the shared screen on the host, seen on the guest |
| Reconnect | The host browser goes offline for a moment and returns: the banner is shown, one socket is up again with a nominated pair (97 ms), and 5106 B of audio in 79 packets arrive in the two seconds after |
| The host leaves | The guest becomes the host |
| The end | The meeting ends, the room number is refused, and the history lists the meeting as ended |

Every step passed in all seven runs but run 3, which stopped at a check of
the script itself (below); the two runs without STUN are in the next part.
The nine screenshots of run 5 are in
`docs/deployment-evidence/rc21-e2e-public/`. All seven logs: `call.txt`.

**The same packets on the host.** A capture on the host's interface, headers
of UDP 54100 only, counted in buckets of ten seconds and kept nowhere
(`capture.txt`). The busiest bucket of each call:

| Call | To the SFU: datagrams / payload | From the SFU: datagrams / payload |
| --- | --- | --- |
| run 2 (18:31) | 1355 / 242583 B | 1060 / 133094 B |
| run 3 (18:35) | 824 / 111335 B | 681 / 77389 B |
| run 4 (18:38) | 1118 / 106142 B | 1000 / 91201 B |
| no-STUN run 1 (18:53) | 1109 / 109917 B | 1051 / 93343 B |
| no-STUN run 2 (18:56) | 847 / 127457 B | 666 / 87476 B |
| run 5 (18:57) | 1859 / 657312 B | 1280 / 312382 B |

In run 5's bucket, 143 of the datagrams to the SFU and 83 of those from it
were of about one MTU, as a screen sends. At rest the port carried nothing.
The instrument was checked before it was used: a probe of four datagrams of
known sizes, and a control of thirteen datagrams sent while the capture ran,
thirteen counted.

**What the path is.** In every run the nominated pair of each browser is
`prflx → 175.24.134.228:54100 (host)`: a peer-reflexive candidate, an address
the two ends learnt of each other from the connectivity checks themselves.
The SFU also offers two server-reflexive candidates at other ports; their
pairs stay `waiting` with 0 bytes. Round trips were 81 to 159 ms.

The site hands out two STUN servers of Google, and both answered a binding
request from this network (`certificate.txt`). No browser gathered a
server-reflexive candidate from them, and no `icecandidateerror` was seen.
Whether STUN mattered was tested, not argued: with `FLOW_E2E_NO_STUN=1` the
script empties the list in the page before each peer connection is made, and
the call still carried audio both ways (5666 B in 115 packets one way, 7250 B
in 119 the other), the screen (the host sent 26478 B in 65 packets; the guest
decoded 59 frames), the annotation and the reconnect, on the same kind of
pair. (A first way of removing STUN, a name-resolution rule, was leaky: the
host browser still gathered one `srflx` candidate, so that run proves
nothing.) **The media path does not depend on STUN.**

What it does depend on: **UDP from the client's network to
175.24.134.228:54100.** A network that lets no UDP out to the host cannot
carry a call, and nothing in these runs says otherwise: no relay is
configured (`turnEnabled=false`). That case was not met and not tested.

**TURN: not needed here, not deployed, a proposal only.** Nothing in the
evidence calls for a relay on this network, so none was set up and no port
was opened. It is needed the day a user is on a network that blocks UDP, and
then the least that works is:

- coturn on the same host, with the mechanism the product already has: Spring
  mints short-lived credentials from `FLOW_TURN_SECRET` and adds the servers
  of `FLOW_TURN_URLS` to its ICE answer, so the change is configuration, not
  code.
- 3478/udp and 3478/tcp in the cloud's security group (the second for
  networks that let only TCP out), and a relay range of ten ports, with
  `denied-peer-ip` for the link-local range so that the relay cannot be used
  to reach the host's own private network.
- TURN over TLS, for a network that lets only 443 out, needs a second address
  or a stream proxy in front of coturn for the domain's certificate. That is
  a second step, and only when a case asks for it.

`deploy/turn/turnserver.conf.example` is the model;
`deploy/native/README.md` has the part for this host.

**The certificate, and what a device needs.** The chain the site sends is
`CN=flow.plainlist.space` (Let's Encrypt `YR1`, valid 2026-12-05 17:50:17 UTC
to 2027-03-05 17:50:16 UTC) ← `YR1` ← `ISRG Root YR`, which chains to
**ISRG Root X1**, in the trust stores of Apple, Google and Microsoft
(`certificate.txt`). So:

- **No private certificate to install.** A device trusts the site out of the
  box. What the LAN deployment needs, the root of Caddy, does not apply here.
- **No shared Wi-Fi.** The clients talk to `175.24.134.228` only: TLS and the
  signaling over 443, media over UDP 54100. Any network that lets those out
  reaches the site.
- **Renewal.** The certificate is certbot's: a renewal configuration for the
  site, `certbot.timer` (next run 2026-12-07 03:11 CST) and a deploy hook
  that reloads nginx. The certificate was issued on 2026-12-05; no renewal
  was seen, and a simulated one succeeded at 04:04 the same day.

These are conclusions from the chain and from runs on one computer. The
devices themselves are in the checklist (`deploy/test/device-checklist.md`,
section 8) and were not run.

### Problems found in the launch

1. **The acceptance script sent a body that was not JSON.** bash 3.2 of
   macOS expands a nested `"$( … "$( … )" … )"` wrongly, so the request to
   register carried the wrong body. The site answered 500, and one check
   failed in each of the first two runs. Each request is made on one line
   now; runs 3 and 4 passed 57 of 57. Checked the other way round before the
   fix: the same name with a well-formed body is 400, "用户名已存在", with a
   python client and with the script's own `curl` from this computer.
2. **A product gap, written down and not changed: a body that is not JSON
   costs a 500 and an ERROR line.** `/api/auth/register` answers 500
   "服务器错误" to an unparsable body where 400 would do, and logs
   `HttpMessageNotReadableException`. The twelve 500s of the access log and
   the twelve ERROR lines of Spring's journal are all of this. The request is
   in `docs/collab/changes.md`; the release was not rebuilt for it.
3. **The call script's checks were too early, three times.** The certificate
   was read from a function that does not exist in Playwright (run 1); the
   screen was measured over too short a time to say anything (run 1: 520
   bytes); the reconnect was read before the new pair was nominated (run 3:
   state "in-progress", 0 bytes). The script reads the certificate from the
   TLS response of the navigation, measures the screen over three seconds,
   waits for the nomination, and checks that audio flows in the two seconds
   after. None of that is the product.
4. **Run 3 left a room active.** Stopped at its own check, it never ended
   the room `969225159`. The SFU closed its router by its idle timeout at
   18:42:03, the database still said active, and `RoomReconciler` ended it by
   its own rule: three strikes thirty seconds apart, `RECONCILE_END
   idle_and_sfu_empty` at 18:48:08. That is the designed behaviour; nothing
   was done by hand.
5. **Two errors of the launch scripts, not of the services.** One query of
   the preflight was sent without a database (`ERROR 1046 … No database
   selected`) and the rest of that section ran; the journal part of the
   Spring start failed on a quoting error (`unexpected EOF`), and the journal
   was read by the next script. Twice more a script sent over SSH came out
   with a parse error and ran when sent again unchanged: every remote output
   was checked for its header line.
6. **A diagnostic output showed this computer's own address once.** One look
   at the access log printed the client address of this Mac in the session's
   tool output. It is in no evidence file, no document and no commit: the
   saved output was rewritten with the address left out and the script
   corrected before anything was committed. It is said here because the rule
   of this record is that no address of a client is in the evidence.
7. **The test accounts stay in the public database.** The scripts registered
   28 throwaway accounts (`user` has 29 rows: the admin and 28), 11 rooms
   with their tickets. They are inert data of the acceptance. None was
   deleted by hand, since deleting rows of a live database was not asked
   for. The count is in `docs/collab/changes.md`.

### What the preparation checked on the host

Read at 04:38 CST, before the launch.

| What | What came out | Evidence |
| --- | --- | --- |
| The release | `app.jar`, `sfu`, `schema.sql`, `REVISION`, `web/index.html`: the same SHA-256 on the host as on this computer | `artifacts.txt` |
| The environment files | 21 keys in `app.env` and 10 in `sfu.env`, each read by the code; the two secrets the services share are equal, and the database password in `app.env` is the one in `db-password`; no CRLF, quotes, duplicates or placeholders; `/etc/flow-public` is 700 root and its files 600 root. No value was printed | `host-preflight.txt` |
| The units and the account | `systemd-analyze verify` exit 0; both units `disabled` and `inactive`; `MemoryMax` 400M for Spring and 192M for the SFU; the account `flow-public` (uid 998) has no shell, and it reads the release and runs Java 17.0.18 | `host-preflight.txt` |
| Memory and disk | `MemTotal` 2010712 kB, `MemAvailable` 757592 kB at 04:38 CST; swap 1 GiB with 939 MiB free; no memory pressure; 25 GiB free of 50 on `/` | `host-preflight.txt` |
| The web server | `nginx -t` passes; the master is pid 1105 since 2026-08-09. At 04:38 the live vhost file differed from the template by four lines; it is the template since 13:26:55 (below) | `artifacts.txt`, `host-preflight.txt`, `maintenance-fix-and-logrotate.txt` |
| The certificate | Let's Encrypt for the domain, verified against the system roots from outside, TLS 1.3, valid to 2027-03-05 17:50:16 UTC. One simulated renewal of this certificate (04:04 to 04:08 CST) succeeded; the deploy hook was skipped, as certbot 1.21.0 does in a dry run. The hook on the host is byte-identical to the template and was not run | `edge-outside.txt`, `host-preflight.txt`, `artifacts.txt` |
| The firewall | Nothing for the media port: iptables INPUT policy ACCEPT; chains that reject listed sources on port 22 and drop tcp 7777 and tcp 8787; the panel's port chain is empty; ufw and firewalld inactive | `blocked.txt`, `host-preflight.txt` |
| The other sites | Asked from this computer at 04:29:58 CST: the baseline for after the start | `other-sites-before.txt` |

### The edge from outside

From this computer, 04:32 CST, the maintenance marker in place. http answers
301 to https, on `/` and on a deep path. The certificate verifies against the
system roots. While the marker exists, `/`, `/api/health`, `/sfu/health`,
`/sfu/ws` (a WebSocket handshake included), an asset, the service worker and
a path that does not exist all answer 503 with the five headers of the vhost.
Port 3306 of MySQL answers a TCP connect from outside; 18280 and 17300 do not
(`edge-outside.txt`, `edge-headers.txt`). Since the marker went at 18:02:25
those paths answer 200 (`go-live.txt`), and the acceptance script checks them
from outside.

**The maintenance answer as a browser gets it.** The 503 goes out as
`application/octet-stream`, and with `X-Content-Type-Options: nosniff` headless
Chrome 158 shows an error page (`ERR_INVALID_RESPONSE`) instead of the line of
text. With `default_type text/plain;` in the server block, an nginx 1.27
container with the same `if` and the same header answers `text/plain`, and
that Chrome shows the text (`maintenance-content-type.txt`). The template held
the line; the host's file did not, because the line needs a reload of an nginx
that serves eight other sites. With the owner's word it was done the same day
at 13:26:55 CST: the file replaced, `nginx -t`, one reload
(`maintenance-fix-and-logrotate.txt`).

### What blocked the start

As it stood from 04:51 to 13:30 CST. Both were lifted the same day, before
the launch (the last paragraph).

**The database.** `flow_public` and its account did not exist: at 05:06 CST
the login with the password of `db-password` was refused and the data
directory held no `flow_public`. No administrator account of MySQL was at
hand: the root socket login and the panel's own administrator were refused
before this round, and the brief ruled out blind retries, a reset of root, a
skipped grant and the credentials of other projects. The owner makes the
database. What the account needs is in the next part.

**UDP 54100.** From this computer, 04:51 CST, with a TCP listener and a UDP
listener on the host and a capture on its interface: ten UDP datagrams to the
port, none echoed and none seen by the capture; three TCP connections to the
same port, all three completed and 16 packets captured. The capture is checked
by controls: 120 packets of tcp 22, and one UDP packet that answers a request
the host made itself. So UDP on the port was dropped before the host, from
this network, while TCP on it arrived; and the host's own firewall has no
rule for the port. The owner says the security group holds the rule. What was
to be looked at on the cloud side was the protocol of that rule (UDP, not
TCP), whether it is bound to this instance, and whether a network ACL or a
cloud firewall sits in front of it (`port-instrument.txt`, `blocked.txt`).
From no other network was it tried.

**What followed then.** Spring and the SFU had never run on the host: what
they settle at in memory was not measured, the schema was not imported, the
marker was still there, and the two services' logs did not exist. The
acceptance script against the site stopped with exit 3 at its first request,
as it is written to do. The owner said the same day that neither blocker was
solved yet; the start waited for their word, and no probe was repeated for
it.

**How the two were lifted: by the owner, and not from here.** The database
`flow_public` and its account with the eight privileges were made on MySQL
5.7.43, and the cloud lets UDP 54100 in: five of five datagrams echoed,
measured by the owner before the launch began. Neither was probed again from
this computer for its own sake. The preflight of 17:55:03 checked the one
(the login as the application account, no table) and the calls of the evening
checked the other.

### The grants of the application account

A gap in a template of this round, found before anyone ran it. `database.sql`
granted SELECT, INSERT, UPDATE, DELETE, ALTER and CREATE, without INDEX and
REFERENCES. The schema of `bb529b84` has six foreign keys in seven tables. On
a scratch database of this computer's MySQL (9.6.0), with a scratch account:

- with the six privileges, the import stops at the second table: `ERROR 1142
  (42000) ... REFERENCES command denied`, one table made, exit 1;
- with REFERENCES added: seven tables, exit 0;
- after ALL PRIVILEGES on the database was narrowed to eight, SELECT, INSERT,
  UPDATE, DELETE, CREATE, ALTER, INDEX and REFERENCES: the import gives seven
  tables again, and `SHOW GRANTS` lists the eight and nothing more;
- `database.sql` as committed, its placeholders filled on a scratch name: exit
  0, the database utf8mb4 / utf8mb4_unicode_ci, the account `@localhost`.

That is `grants.txt` and `database-sql.txt`. At the time the service had not
run on those eight privileges, here or anywhere, and the check had not been
made on the MySQL 5.7.43 of the host. The launch answered it: the import and a
whole meeting ran on the eight, on 5.7.43, and no ninth was needed (the
launch's part "MySQL 5.7.43 and the eight privileges"). `database.sql` itself,
the file that makes the database and the account, has still run only on this
computer's MySQL 9.6.0: the owner made the two on the host by hand.

### Tests of bb529b84

`tests.txt`: the SFU in Go with the race detector and without it, and `go vet`,
exit 0; the six diagnostics of the frontend, 6 of 6; the backend under JDK
17.0.18 against the development MySQL, 85 run, 0 failures, 0 errors.

Two ways that do not pass, both of the machine and not of the code:

- JDK 25.0.2, this computer's default: compilation fails, the constructors
  Lombok generates are missing, 200 error lines in the main sources. JDK 17 is
  what the release needs (`JAVA_HOME` of `openjdk@17`).
- JDK 17 without the development database credentials: 58 of the 85 tests
  error, `Access denied for user 'root'@'localhost'`. The credentials are
  `DB_USERNAME` and `DB_PASSWORD` of the git-ignored `.env.local`.

And a claim disproved. A note of another session said the three secrets in
this computer's environment break the suite. With `FLOW_ADMISSION_SECRET` and
`FLOW_INTERNAL_TOKEN` set to random values the suite passed 85 of 85, and with
a random `JWT_SECRET` `ControlPlaneTest` passed 39 of 39.

### Problems found while verifying

1. **The README's own check was wrong.** The command that compares the
   secrets of `app.env` with those of `sfu.env` compared against
   `SFU_FLOW_ADMISSION_SECRET`, a key that does not exist, so it printed
   `DIFFERENT` for two equal values. Fixed to name the pairs; run verbatim on
   the host it prints `same` three times, and against a modified copy
   `DIFFERENT`.
2. **Five signals to the shared nginx, by mistake.** Four unrecorded attempts
   to run `logrotate-flow-public` in a sandbox on the host (about 04:19 to
   04:25 CST) rewrote one of the two occurrences of the nginx pid path in the
   template, so the test read the real pid file and logrotate sent USR1 to the
   nginx master five times. That is the signal a log rotation sends every day:
   the master reopens its log files; it is not a restart or a reload. It was not
   meant to happen. Checked afterwards: the master is still pid 1105 since
   August, its two workers and its cache manager still from the reload of
   02:51:40, `nginx -t` passes, no line was written to the nginx error log,
   and the other sites answer as before the attempts. The recorded run
   (`logrotate-sandbox.txt`) has both occurrences rewritten, a guard that
   stops before logrotate runs if a real path is left, and the disclosure.
3. **A count read too early.** The first four probes of UDP 54100 reported
   "0 packets on the interface" from a tcpdump that was still writing in
   blocks, and their listeners had been killed before they printed. The
   numbers proved nothing either way. The fifth probe (`port-instrument.sh`)
   counts after tcpdump has exited, writes line by line, and has controls; its
   result is the one in "What blocked the start". The echo count, 0 of 10, was
   the same in all five.
4. **What logrotate refuses.** 3.19.0 ignores a config that is writable by
   group or others or owned by another user, and skips logs in a directory that
   is world-writable, or group-writable with a group other than root. The real
   directory, 755 root, needs no `su` line. The template was run twice in a
   sandbox with a stand-in for the nginx master; it went onto the host later
   that day, with the owner's word.
5. **`database.sql` had no REFERENCES.** The part above.

### Two changes on the host, with the owner's word

The owner approved both on 2026-12-06. Each has a picture before and after
(`maintenance-fix-and-logrotate.txt`).

- **The maintenance answer.** The vhost file is the template since 13:26:55
  CST. A script stopped unless the live file was the one checked at 04:38 and
  the difference was the four lines (hunk `30a31,34`, nothing removed). Then
  one copy of the old file to
  `/opt/flow-public/backups/flow.plainlist.space.conf.20261206-1326`, the
  replace, `nginx -t`, and one `nginx -s reload`. The master stays pid 1105;
  two workers and a cache manager started at 13:26:55 and the old ones are
  gone; the nginx error log has one line, the reload's own. From this computer
  and from the host, every other site answers as before the reload. The site
  now answers 503 as `text/plain`, and headless Chrome 158 shows the text on
  `/` and on a deep path. A rollback is the backup put back with
  `install -m 644 -o root -g root`, `nginx -t`, and a reload.
- **logrotate.** `logrotate-flow-public` is `/etc/logrotate.d/flow-public`
  since 13:27:39 CST: 644 root:root, the hash of the template. In debug mode,
  alone and through the whole configuration that the daily job reads, both logs
  are considered and no line is an error; nothing rotated, no script ran, the
  state file is unchanged. The first real rotation is the daily run of
  2026-12-07 00:00 CST, which sends nginx its reopen signal then, as every
  daily run after it.

### Observed on the host, not changed

- `plainlist.space`: its certificate expired on 2026-11-29 00:40:35 UTC, and
  its renewal fails with 404 on `/.well-known/acme-challenge/` of port 80; the
  latest attempt is today's. Flow's files there were laid out two weeks after
  the failure began.
- `foreshadow.plainlist.space` answers 502 and `fire.plainlist.space` 503.
  The owner says both are as meant: Foreshadow is paused, and Fire's cloud
  inference environment is removed. `get.plainlist.space` and
  `wepaper.175.24.134.228.sslip.io` present certificates that do not verify.
- PlainList: the owner removed its old test API and keeps the production
  service. Not touched.
- MySQL 3306 answers from the Internet. That is why the application account is
  `'flow_public'@'localhost'` and nothing wider.
- The brief said 302 MiB of memory and 2.9 GiB of disk were available; the
  host showed 745 MiB and 25 GiB at 04:38, and the owner said the same day
  that the clean-up of the host is finished. Nothing was cleaned, stopped or
  changed here for it. With Flow running, `MemAvailable` is about 530 MiB at
  rest (the launch's part).

### Not verified

After the launch, this is what nobody has run:

- **Another network than this computer's.** The calls ran from one network,
  the one this Mac was on. Cellular data, another Wi-Fi and another
  operator's line were not tried.
- **A physical device.** No Windows computer, no Android phone, no iPhone,
  and no Mac other than this computer's Chromium of Playwright. The
  certificate chain says they need nothing installed; that a given browser
  on a given device carries a call is what `deploy/test/device-checklist.md`,
  section 8, is for.
- **The iPhone.** On paper and by the engine only: the WebKit build of
  Playwright passed the 20-cell matrix of RC1 on a local deployment
  (`docs/product/rc1.md`, at `6cdf483`). No iPhone was in this round, and the
  WebKit engine was not run against the public site.
- **Safari, Firefox and Edge in a browser.** Chromium alone ran.
- **A network that blocks UDP, and so TURN.** No relay is deployed, and the
  proposal above is not tried.
- **A meeting with many participants, and a long-running deployment.** Two
  browsers at most, and an afternoon. `MemoryMax` of 400 MiB for Spring is
  not tested by a room of twenty.
- **A restart of the host.** The units are enabled; a boot was not gone
  through.
- **`database.sql` on MySQL 5.7.43**, the file that makes the database and
  the account: the owner made the two by hand. The schema and the eight
  privileges were run on 5.7.43.
- **An upgrade of the release on the host**, and so its rollback.
- **The deploy hook in a real renewal of the certificate, and a real rotation
  of the logs** (the first is the daily run of 2026-12-07).

### Commits of RC2.1

| # | Commit | Files |
| --- | --- | --- |
| 1 | `ba56340` `deploy(native): the layout of a public host under systemd` | `deploy/native/` (ten files), `deploy/README.md` |
| 2 | `3efd0bc` `test(deploy): the acceptance of a public site from outside` | `deploy/test/public-accept.sh` |
| 3 | `c4bba45` `test(deploy): a WebRTC call through a public site, two browsers` | `deploy/test/e2e-public.js` |
| 4 | `c7f4094` `docs(rc21): the public host as it stands, and what blocks its start` | `docs/deployment.md`, `docs/deployment-evidence/2026-12-06-public/` (twelve files) |
| 5 | `b3a4ba3` `docs(rc21): the maintenance answer fixed and logrotate installed` | `docs/deployment.md`, `deploy/native/README.md`, `docs/deployment-evidence/2026-12-06-public/maintenance-fix-and-logrotate.txt` |
| 6 | `f8503e2` `fix(deploy): one request on one line in the acceptance of a public site` | `deploy/test/public-accept.sh` |
| 7 | `09cab11` `test(deploy): the public call waits for its nominated pair, and can run with no STUN server` | `deploy/test/e2e-public.js` |
| 8 | `7ef2a98` `docs(rc21): the evidence of the launch and of the first public calls` | `docs/deployment-evidence/2026-12-06-public/` (nine files), `docs/deployment-evidence/rc21-e2e-public/` (eleven files) |
| 9 | `docs(rc21): the site live: the launch, the calls, and what is not verified` | `docs/deployment.md`, `deploy/README.md`, `deploy/native/README.md`, `deploy/test/device-checklist.md`, `docs/collab/changes.md`; this record cannot hold the hash of the commit it is in |

The first five are on `feat/capstone-control-plane` as fast-forward pushes of
2026-12-06: the first four at about 05:08 CST (`bb529b8..c7f4094`), the
fifth later that day. The four of the launch follow the same way, as a
fast-forward of `feat/deployment-ci`. `main` is not touched and no release is
made.

## RC2: a backup that is checked before it is restored

Branch `feat/deployment-ci`, on top of RC1 (`a6e8389`), same machine. The
review of RC1's deployment direction listed seven small findings, A1 to A6
and E1, and one hardening suggestion, B1. This round takes them in a compose
project of its own; `flow-deploy` and the RC1 candidate `flow-accept` were not
touched. Four things it could not do here, for want of a public domain, a
Linux host, a registry with release images and a second network, have
acceptance plans at the end of the section. None of them was run.

### Where it ran

| | |
| --- | --- |
| Project | `flow-rc2`: database `flow_rc2`, image prefix `flow-rc2`, tag `rc2` |
| Ports | 41080 and 41443 for the edge, 41317, 41281 and 41301 on loopback, UDP 52210-52220 |
| Site | `https://172.26.57.232:41443`: the Wi-Fi address of this computer on 2026-12-05 |
| Run from | `deploy-rc2-scratch/`, a copy of `deploy/` without `.env`, the certificates and the backups, made and removed by the harness and never committed |
| Harness | `deploy/test/hardening.sh`: 11 steps |
| Evidence | `docs/deployment-evidence/20261205-191030-hardening/` |

Before and after every run the containers, started-at times, volumes and
image tags of `flow-deploy` and `flow-accept` were listed and compared; every
run ended with "ok: flow-deploy and flow-accept are as they were". Nothing was
pushed, `main` was not touched, and no release was made.

### What changed

| Area | Before (`a6e8389`) | Now |
| --- | --- | --- |
| A backup | three files written under their final names at once; nothing proved their bytes afterwards | each file is written as `.part` and gets its final name when it is complete; the dump is counted and checked for the line mysqldump writes last before it is renamed. `flow-<stamp>.sha256`, the SHA-256 of the three files, is written last: it says the backup is complete |
| A restore of a dump | the file was piped straight into the live database as root; a damaged dump was loaded up to its damage | nothing reaches the live database before the file is checked: its manifest when there is one, that the gzip stream ends well, its last line, that no line names a database, and that it holds tables only: a view, a trigger, a procedure, a function or an event is refused by kind before anything is loaded, and so is a dump without a table. Then it is loaded into `<db>_restore_incoming` with an account that may write nowhere else, and its tables and foreign keys are counted against the dump. Then the services stop and one `RENAME TABLE` swaps the tables: either every table moves or none. The tables as they were stay in `<db>_before_restore` until the next restore |
| `--check` | did not exist | `./flow restore FILE --check` does all of that except the swap, changes nothing, and says so |
| A restore of the certificates | the archive's listing was looked at, and whatever was in the volume was moved aside | manifest, listing, `./caddy/`, in LAN mode the root certificate and its key, and that the key is the one of the certificate; the root is compared with `flow-root.crt` before anything is touched. `caddy.before-<stamp>` is kept only when the volume held certificates: an empty volume, after `down -v`, keeps nothing and the line is not printed |
| The UDP range | only the first port of the range was checked | every port of it: by `lsof` (one call for the whole range, whatever its size), by `ss` where there is one, and by the UDP ports other projects' containers publish. A connected socket counts by its local port; the remote port is nothing. One line for each port taken, five at most, then the count: a warning from `check`, an error before `up` |
| One UDP port | `lsof -iUDP:PORT` matched a remote port as well, and the container list (`docker ps --filter publish=PORT`) matched TCP ports only | the local port alone, and a container of another project that publishes the port as UDP is named (`docker ps --filter publish=PORT/udp`) |
| Addresses and networks | `is_cidr` took `999.999.999.999/24`; the octets were not looked at | four numbers up to 255 without a leading zero, a prefix length that exists for the family, IPv6; `cidr_reason` says what is wrong with an entry and `check` prints it |
| The LAN address | macOS: `en0`, then `en1`. Linux: the first address of `hostname -I`, whatever interface it is on | macOS: the interface of the default route, unless it is a tunnel. Linux: the interface of the default route when it is not a virtual one, else the first interface that is not a bridge or a tunnel; when only virtual interfaces are left, a warning says devices do not reach this computer there. `./flow init ADDRESS` takes the address as given, checked as an IPv4 address |
| A failed upgrade | printed the unhealthy service's log lines; the record to roll back to was not mentioned | "what now: back to the version before the upgrade: ./flow rollback backups/upgrade-<stamp>.txt. The images of that version are kept under :prev-<tag>-<stamp>; data stays. …" |
| A rollback of registry images | by tag: a release whose tag was pushed again could not be rolled back | by the recorded image ID, as with a local build: every upgrade keeps the images under `prev-<tag>-<stamp>`, the rollback tags them back and checks that every container runs the recorded ID. No registry is needed |
| Dependencies | `roll_failed` used `jq`, which the README did not list for `./flow` | `deploy/flow` does not use `jq`; a missing `gzip`, `tar` or `openssl` is named with its package before anything changes |
| Tests and docs | the acceptance of 18 steps | plus `deploy/test/hardening.sh` (11 steps) and its evidence |

### The regression

`bash deploy/test/hardening.sh`, 2026-12-05, 19:10 to 19:23, exit 0, "all 11
step(s) of the run are through", 56 ok lines in `results.txt` and no FAIL.
Every line is in `hardening.log` of the evidence directory. The run was made
with the helper and the harness as they are committed (`deploy/flow` has the
SHA-256 `0c7e52daa3b6fbeb`, `deploy/test/hardening.sh` the
`6a7a6a564f4df759`).

| Step | What came out |
| --- | --- |
| 1 boot | `./flow init` chose `172.26.57.232`, the interface of the default route (`en0`). MySQL, Spring, the SFU and the edge healthy 27 s after `./flow up --build`; `/api/health` 200 for a client that trusts `flow-root.crt`; `./flow lan` says devices reach this computer at that address, and the site answers |
| 2 validators | 17 valid entries taken and 26 refused with their reason (`validators.txt`); 20 values refused at the command line, and `./flow up` with the last one starts and recreates nothing. The gate the edge makes of the list: a listed client registers (200), one outside it gets 403 and no account. An IPv6 network is accepted by Caddy |
| 3 the UDP range | A program on 52236/udp, inside 52231-52260: `check` warns, `up` refuses before any container is made and names the program. A socket that is bound and connected holds its local port. The first and the last port of the range are inside it. 6000-52225, four and five digits: every line names a port that a reading of its own (`lsof`, `docker inspect`) finds taken, among them the published UDP ports of `flow-deploy` and `flow-accept`. 50000-59999, 10000 ports, in about a second: a container of another project is named, five lines and the count of the rest. One port: a bound socket is named, a socket that has it as its remote port is nothing, and a container of another project that publishes the port as UDP is named. Without `lsof` and `ss` the check says what it could not check |
| 4 backup and restore | The backup is four files for this user only, and its manifest verifies with `shasum -c`. Nine dumps are refused, and none of them into `flow_rc2`: eight before anything is loaded (a byte flipped under a manifest that fits it, one cut off, a complete gzip file whose dump has no last line, one with a `USE` statement, one with a stored procedure, one with a view, one with a trigger, and a file that is not a dump), and broken SQL under a manifest that matches it at the load into the temporary database, which stays for a look. A `.part` file is not a backup. `--check` loads into a temporary database that is removed again, and no container is touched. The dump of another database loads with a warning that names both. A backup that was interrupted (no manifest) is taken as one of an earlier version. The restore: 7 tables, 6 enforced foreign keys, the account made after the backup is gone, and the tables as they were are in `flow_rc2_before_restore` |
| 5 certificates | `--check`: the root and its key are a pair, the root is the one this deployment has, and the edge never stopped. Four archives are refused before the volume is touched: not an archive, no LAN root, a key that is not the root's, and one that is not what its manifest says. The restore keeps the certificates as they were as `caddy.before-20261205-191302` |
| 6 upgrade and rollback | `upgrade --build`: the record `backups/upgrade-20261205-191312.txt` (images, IDs, commit), a backup with its manifest, four `prev` tags. A second healthy upgrade forgets the kept images of the first. `rollback`: every service runs the recorded image ID again and is healthy. A record whose image is gone is refused before anything is tagged, and says what to do |
| 7 the registry path | On `localhost:5155/flow-rc2`: `./flow up` pulls four images and the stack is healthy. A failed upgrade writes the record, prints its path and shows the unhealthy service with its log, without `jq`; the rollback restores tag and images. A tag that moved under the same name: the old image is kept under a `prev` tag, and the rollback runs it again. A good release is pulled, the earlier images are kept under one `prev` tag, and the rollback works with the registry stopped |
| 8 recovery after `down -v` | Three volumes and every container of `flow-rc2` are gone. The database first, then the certificates: the account is back, and a client that trusted the old root trusts the site again. The certificates first, on the volume that lost everything, then the database: the stack comes up around the restored root, and the account logs in |
| 9 what the application sends | `app-statements.txt` and `mysql-users.txt`; what they show is in B1, below |
| 10 the LAN address on Linux layouts | Six layouts with a fake `ip` choose as intended (`lan-fixtures.txt`); `./flow init ADDRESS` takes a valid address as given and refuses the others with their reason. In an Ubuntu 24.04 container: the port functions read `ss` and name the ports, a connected socket's included; with `lsof` as well: a user's own sockets are named with their process, and a socket of another user is found by `ss`. Not a Linux host |
| 11 bash 3.2 and a missing program | `deploy/flow` runs under `/bin/bash` 3.2; a missing `gzip`, `tar` or `openssl` is named with its package before anything changes, and no `jq` is needed. The last `./flow up` brings the project up with images of its own prefix |

### Problems found while testing, each with its baseline

The baselines are in the evidence directory: `before-fix-*.txt` with
`after-fix-*.txt` beside them for the helper of RC1, and `draft-*.txt` for the
drafts of this round. `BASELINES.txt` there lists them. Each was taken on the
live state of this machine, with the ports other programs held at that hour.

**A1: a dump that is cut off.** `before-fix-a1-restore-cut-dump.txt`,
`after-fix-a1-restore-cut-dump.txt`. In `flow-rc2`: a good dump of a database
with 100,000 rows of `audit_event` and 3 accounts was cut after 268,021 of its
536,042 bytes, and 2 accounts were registered after the backup. RC1's helper
stopped the services and piped the file into the live database. It loaded
what the file still gave, failed at the cut statement (`ERROR 1064`), said
"restore failed; the database may be partial", and left `spring`, `sfu` and
`web` stopped. The database was a mix: the table at the cut had 42,694 of its
100,000 rows, the tables before it in the dump were the dump's, those after it
were as they were. The same file on the same database, with the helper as it
is now: "is not a gzip file that ends well … Nothing was restored", exit 1,
the rows as they were, no container stopped. The good backup restored
afterwards: 7 tables, 100,000 rows, 3 accounts.

**A2: the UDP range.** `before-fix-a2a3-rc1-check.txt`,
`after-fix-a2a3-check.txt`. `./flow check` only, nothing started: the same
`.env` read by RC1's helper and by the present one, one after the other, with
the same sockets held. Range 50000-59999: on this computer at 19:23 the UDP
ports of it that were taken are 50000 and 50100 (published by
`flow-deploy-sfu-1` and `flow-accept-sfu-1`), 53882 and 57844
(`peer-transport`); the listing by hand in the file also shows 5353 (Chrome),
which is outside the range. RC1: "check ok (… 0 warning(s))". It looked at the
first port of the range only, and its list of containers matched TCP ports
only. Now: four warnings, each naming what holds the port. Range 52231-52260
with a socket bound on 52236: RC1 0 warnings, now 1.

**A3: one UDP port, and the networks.** The same two files. A socket that
has 52299 only as its remote port: RC1 warned "in use by: node 85758", which
was false; now 0 warnings. The control, a socket bound on 52299: both warn.
The port published as UDP by a container of another project (`rc2test-holder`,
`52280:9/udp`): RC1 0 warnings, because `docker ps --filter publish=PORT`
matches TCP ports only; now "in use by: container(s): rc2test-holder".
`FLOW_REGISTER_CIDRS=999.999.999.999/24,192.168.001.5/24,10.0.0.0/33,192.168.1.300`:
RC1 refused `10.0.0.0/33` only; now each of the four is refused with its
reason.

**A4: the address on Linux.** `before-fix-a4-linux-lan-address.txt`,
`after-fix-a4-linux-lan-address.txt`. Fixtures on this Mac, not a Linux host:
RC1's `./flow init` with a `hostname -I` that answers as three layouts do. On
each of the three it wrote `172.17.0.1`, the address of docker0, as "this
computer's address": exit 0, no warning. The site and the SFU would have been
advertised on an address no device reaches. RC2's `./flow init` on the same
layouts: the network card's address, with the reason, or a warning when only
bridges are left.

**A5 and A6, from reading RC1's code.** No run of a failed upgrade was kept
with RC1's helper. In its code, `roll_failed` called `jq`, which the README
did not list for `./flow`, and printed the log lines of the unhealthy service
and nothing about the record to roll back to. A rollback of registry images
put the tag back and did not look at image IDs, so a release whose tag was
pushed again could not be rolled back.

**Found while testing the drafts of this round.** The harness and runs of
my own found these in intermediate versions. None is in RC1 or in RC2 as
delivered; the files show what each draft did.

- `draft-a2-range.txt`: the first draft of the range check compared ports as
  text, so 5353 fell inside 50000-59999: 6 conflicts where 5 ports were
  taken. It named one holder once per socket, so one program was listed six
  times under the same port.
- `draft-a2-connected.txt`: a socket bound and connected on 52236, inside
  52231-52260: a draft warned of nothing. A bound socket it did name.
- `draft-a3-remote-port.txt`: the first draft of the single-port check still
  matched a remote port: a false warning for a socket that only talked to
  52299.
- `draft-a6-rollback-registry.txt`: the rollback of a registry upgrade ended
  with exit 1 after a healthy `up`, without its last lines: the service name
  was cut from the image name with the registry host left in front of it.
- `draft-e-empty-volume.txt`: after `down -v`, a restore of the certificates
  made an empty `caddy.before-<stamp>` and said the certificates as they were
  were kept.
- `draft-a1-view-trigger-dump.txt`: the structure check of the drafts refused
  a dump with a procedure, a function or an event, and let a dump with a view
  or a trigger go on to the load. MySQL then refused the object, because the
  loading account may not set a `DEFINER` (`ERROR 1227` for the view,
  `ERROR 1419` for the trigger), the helper said "the dump does not load into a
  fresh database", and `flow_rc2_restore_incoming` stayed with part of the
  dump in it. The database was not touched. Found by `shellcheck`: two
  counters that were set and never read. The same two dumps now: "the dump
  holds objects that are not tables (view(s)) … Nothing was restored", before
  anything is loaded, and no temporary database. Step 4 of the harness checks
  both.
- The container on a UDP port (the third case of A3): found when the baseline
  of A3 was made. RC1 and the drafts of this round named neither a container
  for a UDP port, for the reason given under A3. Step 3 of the harness checks
  it now.

### B1: an application account of its own for MySQL

An evaluation, as the review asked for one. Nothing was changed: no account
was created and no grant was given. The request is in
`docs/collab/changes.md`.

**What there is.** The server has one account besides the three of MySQL
itself (`mysql.infoschema`, `mysql.session`, `mysql.sys`): `root`, at
`localhost` and at `%` (`mysql-users.txt`). `deploy/docker-compose.yml`
passes `DB_PASSWORD` as `MYSQL_ROOT_PASSWORD`, and gives the application that
same account (`DB_USERNAME: root`), which
`backend/src/main/resources/application.yml` reads. In `app-statements.txt`
the application's connections are `[root] @ [172.24.0.4]`, from the compose
network. The helper's backups and restores come in as root too, from
`127.0.0.1` through the published port.

**What the application sends.** The general log while Spring was restarted
and served a registration, a login, `/api/auth/me`, the creation of a room,
the list of rooms, and `/api/auth/me` with a token that is not one: 67
`Query`, 12 `Connect`, 10 `Quit`. Other than plain `SELECT` and `SET`: 10 ×
`SELECT @@session.auto_increment_increment`, 3 × `INSERT INTO audit_event`,
1 × `CREATE TABLE IF NOT EXISTS media_revoke`, 1 × `INSERT INTO user`, 1 ×
`INSERT INTO meeting_room`. Read in the source, not in that recording: the
other three statements of the schema patch at start, each run once when its
column is missing (`ALTER TABLE` on `meeting_room`, `meeting_participant` and
`media_revoke` in `SchemaPatch.java`), and the `UPDATE` statements of the
mappers (a participant leaving, a room ending, a ticket used).

**The least an application account needs.** On the database of the
deployment: `SELECT`, `INSERT`, `UPDATE`, `DELETE` for its rows, and `CREATE`,
`ALTER`, `INDEX`, `REFERENCES` for the schema patch at start. That is what was
seen and read, not a proof that the list is complete: a whole meeting, the
admin page and an upgrade that brings a schema change were not recorded. In
the source nothing was found that needs `DROP`, another database, a grant,
`FILE` or `SUPER`.

**What it could not do, and root can.** Drop a table or the database. Read or
change another database on the same server: the system schemas, or
`<db>_before_restore` after a restore. Create an account or give a grant.
Read a file of the server. Today a flaw in one statement of the application,
or the password taken from the Spring container, is the root of the database
server: every database on it is open to it. With an account of its own, the
same flaw reaches the rows of one database.

**Why RC2 did not migrate anything.**

- On an existing deployment the account has to be made by hand with root,
  and its grants given, in a server that is running. That is a change to who
  may write in a user's database, which this round was not to make on its
  own.
- The order matters. The application must not get the account before it
  exists: Spring then fails to start ("Access denied"), and `./flow up` ends
  at its health gate.
- The helper needs root to stay for its own statements: dumps, the load into
  `<db>_restore_incoming`, the database `<db>_before_restore`, `./flow admin`.

So `DB_USERNAME` stays `root`, and a `.env` of any earlier version needs no
change.

**The proposal, opt-in.** Agreed, it is a small change, and going back is
removing two keys.

1. Two optional keys in `.env`, empty by default: `DB_APP_USER`,
   `DB_APP_PASSWORD`. Without them the application connects as root, as now.
2. `deploy/docker-compose.yml` gives Spring `DB_USERNAME: ${DB_APP_USER:-root}`
   and the matching password. No file of `backend/` changes: the application
   reads both from its environment already.
3. A helper command makes the account with root from `.env`, sets that
   password and the grants above on `DB_NAME`, and says which account the
   application is configured for. It runs while the application still is
   root, so a grant that is missing shows as an error in Spring's log, and
   not as a stack that does not start.
4. On an existing deployment, in this order: the two keys into `.env`; the
   command; `./flow up`, which recreates Spring on the new account behind the
   health gate. Going back: remove the two keys and `./flow up`. The account
   stays in the server until it is dropped by hand, and can do nothing
   without its password.

**Before it is made.** The general log of a whole meeting (join, mute, a
screen share, annotation, leave, the end of the room), of the admin page, and
of an upgrade that brings a schema patch, with the application on an account
that has exactly the grants above. A statement refused for a missing grant is
an error in the application's log. Until that is recorded, the list is what
was seen.

### What needs another environment: four acceptance plans

Each plan says what it needs, what to do and what to keep. Each has a domain,
a host or a resource that this computer does not have: none was run, and no
public host was brought up. The four would use a deployment made for the
test, never one in use.

#### 1. Let's Encrypt on a public name

Needs: a host that the internet reaches on 80 and 443 tcp and on the UDP port
of the SFU, a DNS name that points at its public address, and a second device
on another network. Let's Encrypt refuses a host after five failed orders an
hour, so a wrong `.env` costs an hour of waiting: `./flow check` first.

1. `deploy/` of this commit on the host. `./flow init`, then in `.env`:
   `FLOW_SITE_ADDRESS=meet.example.com`, `FLOW_EDGE_MODE=public`,
   `SFU_NAT_IPS=<the public IPv4>`.
2. `./flow up --build`. Keep: `./flow status` (in public mode it checks the
   edge against the system's trust store), and from outside
   `openssl s_client -connect meet.example.com:443 -servername meet.example.com`:
   the issuer is Let's Encrypt and the names cover the site.
3. From the second device, with no certificate installed: the page, an
   account, a call. Keep `./flow access 20` (the client address as the edge
   sees it there: on a Linux host it is the device's, which is what
   `FLOW_REGISTER_CIDRS` needs) and `./flow traffic` during the call.
4. `./flow down`, `./flow up`: the certificate is still there and no order was
   made again (the edge's log).
5. `FLOW_REGISTER_CIDRS=<a network the device is not in>`: register answers
   403. Remove the key again.

What can fail only there: a firewall that drops UDP (the page opens, the
meeting stays "connecting": plan 4), a host behind 1:1 NAT (`SFU_NAT_IPS` is
the public address, not the host's own), a port 80 that Let's Encrypt cannot
reach (the edge's log says so).

#### 2. A Linux host

Needs: a machine or a virtual machine with Linux and Docker with its compose
plugin, a network card on a LAN where a phone is, a user who may run `docker`,
and once the same host as root.

1. `deploy/` of this commit on the host, `./flow init`. Keep the line it
   prints: the address is the network card's, with its reason, or the warning
   when only bridges have an address. Beside it `ip -4 route show` and
   `ip -o -4 addr show`, the reading the choice was made from. If the line
   names a bridge, `./flow init ADDRESS` has the right one; that is a finding
   for the helper.
2. `./flow check && ./flow up --build`, `./flow lan`, and from the phone
   sections 1 to 6 of `deploy/test/device-checklist.md`.
3. Ports. With a program of another user bound on the UDP port (a second
   login, or a throwaway container publishing it), `./flow check` as the
   plain user says "a program of another user or a system service" and names
   the `sudo ss` command that tells which; as root the line names the program.
   Root's `lsof` reads the descriptors of every process on a host: that is
   what the Ubuntu container here could not show.
4. `./flow backup`, `./flow restore FILE --check`, a restore,
   `./flow upgrade --build`, `./flow rollback`. Keep `docker info` of the host:
   its image store is Docker Engine's, and this machine's results are from
   Docker Desktop's.
5. `deploy/test/acceptance.sh` once: it leaves accounts in the database of
   the project it runs on. `deploy/test/hardening.sh` does not run there as it
   is (it reads the address with `ipconfig`); the list above and steps 3 to 8
   of its header are the same checks by hand.

#### 3. A registry over the network, with a login

Needs: images pushed by the release workflow (a `v*` tag, to
`ghcr.io/<owner>/flow`), a login that may pull them, and a host that reaches
the registry. GHCR packages are private until made public by hand, so a pull
without a login fails there: by design.

1. In the `.env` of a deployment made for the test:
   `FLOW_IMAGE_PREFIX=ghcr.io/<owner>/flow`, `FLOW_IMAGE_TAG=<a release tag>`.
   `docker login ghcr.io`, then `./flow up`: it pulls. Keep `docker images` of
   the prefix and `./flow status`.
2. `./flow upgrade --pull` with the next release tag. Keep the record
   (`backups/upgrade-<stamp>.txt` with the image IDs), the `prev-` tags, and
   the site answering.
3. `./flow rollback <that record>` with the registry reachable: every
   container on the recorded ID. Then the same once more with the host cut off
   from the network: the rollback works from the images kept on the machine,
   as it did here with the local registry stopped.
4. A pull that fails: a wrong tag, and a login that has expired. What is
   looked for: the line of Docker's error, the name of the command that
   renews the login, and that nothing was started and no tag was moved.

#### 4. A TURN relay across two networks

Needs: the Linux host of plan 2 (on Docker Desktop the relay is not
reachable at the computer's address), the profile on in `.env`
(`COMPOSE_PROFILES=turn`, `FLOW_TURN_URLS`, `FLOW_TURN_SECRET`), ports 3478
tcp and udp and 49152-49200/udp open in the firewall, a phone on cellular
with its Wi-Fi off, and a computer on the LAN. On a host behind NAT,
`FLOW_TURN_EXTERNAL_IP=<public>/<private>`.

1. `./flow check && ./flow up`: the turn container is healthy. `node
   test/turn-check.js` exits 0 from the computer, at the address in
   `FLOW_TURN_URLS`.
2. A call between the phone and the computer. On the computer
   `chrome://webrtc-internals`: a candidate of type `relay` and the pair
   nominated is a relayed one. Keep `./flow traffic` during the call and the
   allocation lines of the turn container's log, with addresses left out.
3. The relay forced: the computer's Chrome with
   `--force-webrtc-ip-handling-policy=disable_non_proxied_udp`, so that it
   has no candidate but a relay. Without TURN in `.env` the meeting stays
   "connecting"; with it, the call goes.
4. A wrong credential is refused: `turn-check.js` makes one and looks for 401,
   as it does here.

What can fail only there: a cellular network whose NAT forbids the relay
ports from outside (then the phone's candidate never completes), and a relay
that advertises a private address because the external one is missing.

### Not run in RC2

- A Linux host. The LAN address choice was checked on six fixture layouts and
  with the real `ip`, `ss` and `lsof` of two Ubuntu 24.04 containers on this
  computer's Docker, not on a host; `deploy/test/hardening.sh` itself reads
  this computer's address with `ipconfig` and builds its sandboxes from this
  computer's programs, so it does not run on a Linux host as it is.
- A public host: Let's Encrypt, a DNS name, a firewall.
- A registry over the network with a login, and release images: the registry
  path ran against a plain-HTTP registry on `127.0.0.1:5155`.
- A call from another device, and a TURN relay across two networks.
- The workflows on GitHub; anything running on amd64.
- A restore on another machine.

### Notes for integration

- A `.env` of RC1 or round 2 needs no change: no key was added. `./flow init`
  on a Linux computer may write another address than before; `./flow init
  ADDRESS` sets it.
- **Backups made before RC2 have no manifest.** `./flow restore` takes them:
  it says that nothing proves their bytes, and the checks that follow are all
  there are. A manifest written by hand afterwards would prove nothing; run
  `./flow backup` for a new backup. From the `deploy/` directory,
  `shasum -a 256 -c backups/flow-<stamp>.sha256` checks a new backup.
- A `.part` file is a backup that was interrupted. `./flow restore` refuses
  it with its reason; `./flow backup` makes a new one.
- **A restore loads tables only.** A dump that holds views, triggers,
  procedures, functions or events is refused before anything is loaded; such
  a dump is restored by hand. The dumps of this deployment hold none.
- After a restore the tables as they were are in `<db>_before_restore`, in
  the same MySQL, until the next restore. They take space: drop that database
  when the restore is known to be good.
- A rollback works for a local build and for registry images alike, and
  needs no registry. Without the kept images (`docker image prune`, another
  machine) a registry rollback needs a `docker pull` of the old tag first,
  which fails when the tag was pushed again.
- `deploy/flow` needs `gzip`, `tar` and `openssl`, and to see the ports held
  by this computer's own programs `lsof`, or `ss` from `iproute2` on Linux.
  It does not need `jq`.
- Linux, as a user who is not root: `lsof` names that user's sockets only.
  The ports of others are found by `ss`, and the line says so; root on a host
  names them (not run here, see the Linux plan).

### Commits of RC2

Five local commits on `feat/deployment-ci`, on top of `a6e8389`, in this
order. Nothing was pushed, `main` was not touched, and no release was made.
`git log --oneline a6e8389..feat/deployment-ci` shows the fifth with its
hash: this record cannot hold the hash of the commit it is in.

| # | Commit | Files |
| --- | --- | --- |
| 1 | `d5efaf3` feat(deploy): check a backup before anything is restored, and see every UDP port of the range | `deploy/flow` |
| 2 | `b846c6c` docs(deploy): the checked restore, the UDP range and the Linux address | `deploy/README.md` |
| 3 | `808387a` test(deploy): the hardening harness of RC2, with its evidence and its baselines | `deploy/test/hardening.sh`, `docs/deployment-evidence/20261205-191030-hardening/` |
| 4 | `fee2846` docs(deploy): the device checklist trusts a root only after it is compared | `deploy/test/device-checklist.md` |
| 5 | docs(rc2): record the hardening, the MySQL account proposal and four acceptance plans | `docs/deployment.md`, `docs/collab/changes.md` |

Take them in this order, by a merge of the branch or a cherry-pick of the
range: the harness of commit 3 and the evidence with it were made with the
helper of commit 1, as that file is in it (SHA-256 `0c7e52daa3b6fbeb`), and
the README of commit 2 describes that helper. Everything is under `deploy/`
and in three places under `docs/`: no file of `backend/`, `frontend/` or the
workflows was changed.

## Round 2: operations, the edge, and real devices

Branch `feat/deployment-ci`, on top of the first delivery (`7e6ca52`), same
machine, same compose project `flow-deploy`. The site address was
`https://172.17.138.141`. **Since 2026-12-05 00:54 it is
`https://10.165.53.122`**: at 00:35 the computer changed networks while the
stack ran; the section "The address, and what Docker Desktop does with it"
has that hour. The stack that round 1 left running stayed up as the asset
under test until the first acceptance run below. **That run, a second one
that failed at step 11, and a third one ran the build of the five images
(from the cache: the images are the same as before), restarted the stack,
moved the edge to ports 28080 and 28443 for one step each, and removed and
restored every volume of the project.** After the first and the third the
call test ran, and MySQL was started twice more for one measurement. At the
end the stack is healthy on the default configuration with the root
certificate it had before. Nothing was pushed, `main` was not touched, no
remote workflow was started, and no other session's container, volume,
image, port or database was touched.

### What changed

| Area | Before | Now |
| --- | --- | --- |
| SFU behind the edge | every `/sfu/*` request reached the SFU: its demo page and its token-protected API were one request away | two paths are routed, `/sfu/ws` and `/sfu/health`; every other `/sfu/*` answers 404 at the edge |
| Logs | the access log dropped Authorization, Cookie and `X-Flow-Internal`; an error line (a 502 while an upstream restarts) logged the whole request, and the invite page repeated the admission ticket in `Referer` | `Referer` is dropped as well, the ticket value is replaced, and the error log gets the same filter |
| Another HTTPS port | `FLOW_SITE_ADDRESS=192.168.1.50:8443` put the port into Caddy's site key, so Caddy listened on 8443 inside the container and web never became healthy | the site key is the host without its port; `FLOW_HTTP_PORT` and `FLOW_HTTPS_PORT` are the host ports; port 80 serves the root certificate and redirects to the address with its port, in LAN and in public mode |
| Registration | open, with no way to close it | `FLOW_REGISTER_CIDRS` makes the edge answer 403 to `/api/auth/register` outside the listed networks. Open by default, as before |
| Backups | a MySQL dump, written with the default umask (644 in a 755 directory) | the dump, the certificate volume and a copy of `.env`, each 600 in a 700 directory; `./flow restore` takes either archive |
| Rollback | by image ID, which after a rebuild under the same tag is gone on this Docker | the upgrade keeps the previous images under `prev-<tag>-<stamp>` tags; `./flow rollback RECORD` puts them back and checks that every container runs the recorded image |
| `./flow` | `init`, `check`, `up`, `status`, `logs`, `restart`, `stop`, `down`, `ca`, `backup`, `restore`, `admin`, `upgrade` | plus `lan` (the addresses of this computer against `.env`), `access` (the last requests at the edge), `traffic` (what the SFU receives and sends), `ca --verify FILE`, `rollback`; `up`, `upgrade` and `rollback` refuse a held port before anything starts and name what holds it; `status` exits 1 when the site does not answer from this computer, or answers with a certificate that `flow-root.crt` does not cover, and says which; `check` warns when the site address is not an address of this computer |
| Memory | MySQL about 450 MiB at rest | opt-in `FLOW_MYSQL_PERFORMANCE_SCHEMA=off`: about 200 MiB |
| Release workflow | the job that attaches `deploy/` to a release had no write permission | `contents: write` for that job; a comment that GHCR packages are private until made public by hand |
| Tests and docs | an acceptance of 15 steps and 24 checks | 18 steps and 33 checks, `deploy/test/device-checklist.md`, and the README sections on ports, registration, exposure, memory, restore, rollback and a changed address |

### Commands run

| Command | Result |
| --- | --- |
| `./flow lan` | lists the addresses of this computer with the DHCP lease, marks the site address, prints the firewall state, and checks that the site answers from this computer; with the old address after the change: exit 1 and `error: 172.17.138.141 is not an address of this computer, so no other device can open it here.` |
| `./flow check`, `./flow status` with the old address in `.env`, after the change | `check`: `warning: FLOW_SITE_ADDRESS is 172.17.138.141, and this computer has now: 10.165.53.122 (en0). ...`, exit 0. `status`: `edge: https://172.17.138.141 did not answer with a certificate from flow-root.crt`, exit 1. Both with the first version of the fix; before it `status` exited 0 and `check` warned of nothing, and no file was kept of that |
| `./flow access 20` | the last requests at the edge: time, client as the edge sees it, method, path without the ticket, status, user agent |
| `./flow traffic` | the SFU's health and the bytes per second of five seconds: at rest `0 B/s` to `13 B/s` (the health checks inside the compose network); with 300 datagrams sent to the published UDP port, `37 KiB/s` |
| `./flow ca`, `./flow ca --verify FILE` | the certificate fingerprint and the file hash; a matching file, the same certificate in another encoding, and a different file (`NO MATCH`, exit 1) |
| `./flow check` with a wrong value | names the key and what it needs, and starts nothing: a port in the site address that differs from `FLOW_HTTPS_PORT`, a malformed CIDR, a `FLOW_EDGE_MODE` that is neither `lan` nor `public`, a weak TURN secret, `FLOW_MYSQL_PERFORMANCE_SCHEMA` other than on or off |
| `./flow up` with a held port | "port 28080/tcp (FLOW_HTTP_PORT) is in use by: ... Nothing was started." |
| `./flow up` without Docker | names it: "docker is not reachable from this shell" with Docker's last line |
| backup, restore, rollback, address change, registration | in the acceptance below, step by step |
| two upgrades one after the other | on the rehearsal stack (below): the first keeps `prev-probe-<stamp 1>`, the second keeps `prev-probe-<stamp 2>` and removes the first set; five tags of the second set remain |
| public Caddyfile with an internal certificate | `caddy validate` on both Caddyfiles: valid. A throwaway Caddy with `Caddyfile.public` and `tls internal` in place of Let's Encrypt, on loopback ports: port 80 answers `301` to `https://<site address with its port>/<path>`; HTTPS on the host port mapped from 443 serves the app (200), an API path without its upstream (502), and `/sfu/` (404) with HSTS; the container listens on 80 and 443 only. The container was removed afterwards |
| actionlint 1.7.12 on both workflows | no finding |
| shellcheck on `deploy/flow`, `deploy/test/acceptance.sh` | no warning |
| amd64 and arm64 images | below |

Before the run on the real stack, the same acceptance ran seven times on
rehearsal stacks: copies of `deploy/` with their own `.env`, the compose
projects `flow-probe` and `flow-probe2`, image tag `probe`, other ports, and
evidence under `/tmp`. The rehearsal stacks, their volumes, their images
and their files were removed afterwards, and so were the images and the
containers of the memory and the multi-arch experiments. They found most
of the problems 9 to 18 below, each fixed before `flow-deploy` was touched.
Two more were found on the deployment itself after them: 19 by the real
change of the address, 20 by the second run of the acceptance.

### The acceptance

`bash test/acceptance.sh`, from `deploy/`, without `--teardown`, against
`flow-deploy`. It ran three times.

| Run | Started | Site address | Result |
| --- | --- | --- | --- |
| 1 | 2026-12-04 23:51 | `https://172.17.138.141` | 18 steps, 32 checks, exit 0, 23:51 to 23:57. `docs/deployment-evidence/20261204-235100/` |
| 2 | 2026-12-05 00:54 | `https://10.165.53.122` | failed at step 11: 18 checks of steps 1 to 10 passed, then `FAIL: ./flow up on empty volumes`. Cause in problem 20 below. `20261205-005421/` |
| 3 | 2026-12-05 01:01 | `https://10.165.53.122` | 18 steps, 33 checks, exit 0, 01:01 to 01:07, on the helper and the acceptance as they are committed. `20261205-010118/` |

The third run is the one the steps below describe; every line is in its
`acceptance.log`. The first differs in the address and in step 11, which
then expected exit 0 from `./flow up` on empty volumes, as the helper was
then. The working tree of all three was `5c9fc97` plus the changes of this
round.

Before the first run, `./flow backup` by hand (`flow-20261204-235054`), in
case a step lost something that the run's own dump would not bring back. It
was needed once: after the second run, whose failure came right after
`down -v`. The two restores of that run's own backup are in
`20261205-005421/restore-after-failed-run.txt`.

After the third run: `.env` is byte for byte the copy that the second
run's backup made at 00:56, after the address change (`cmp` with
`backups/flow-20261205-005627.env`: identical), the root certificate is the
same one (`00:66:F8:1E:64:56:7A:FB:25:4E:C8:BD:87:4C:09:6E:E5`), four
containers are healthy on the default configuration, and no keep tag is
left. **The five images are the same as before the runs.** In all three
the build came from the cache: a build from the cache keeps the image and
its ID, and no image was created after 23:27 on 2026-12-04 (the creation
times of the five are 19:08 to 23:27). An earlier draft of this record
said the images were rebuilt with other IDs. That was wrong.

| Step | What came out |
| --- | --- |
| 1 flow check | ok, no warning |
| 2 boot | `./flow up --build`: healthy after 24 s |
| 3 LAN root certificate | fingerprint and file hash printed; a client without the root is refused (curl exit 60); HTTP serves the same bytes |
| 4 edge | the SPA, `/api`, `/sfu/health`, redirects; of the SFU only `/sfu/ws` and `/sfu/health` are routed, its demo page and its own API answer 404 |
| 5 isolation | on every interface only 80, 443 and 50000/udp; MySQL, Spring and the SFU answer on loopback only |
| 6 control plane | the schema is patched in `flow_deploy` (the deployment catalog accepted); register, login, room, ICE servers, admin, the SFU's health through Spring; a garbage token is rejected |
| 7 logs | neither edge log holds a ticket, `Referer`, Authorization, Cookie or `X-Flow-Internal`; the access log shows `ticket=REDACTED` |
| 8 persistence | `down`, then `up`: healthy after 21 s without a rebuild; user, password, role and root unchanged |
| 9 restart recovery | sfu 7 s, spring 8 s, mysql 10 s, web 7 s after the process was signalled; a manual stop stays stopped, `./flow up` starts it in 10 s |
| 10 backup and restore | the dump restores; a user registered after the dump is gone |
| 11 the whole backup | after `down -v`: a first boot on empty volumes healthy after 21 s, `./flow up` exits 1 and says that the site answers with a certificate not signed by `flow-root.crt` (the new root is `4A23184C76F5…`). `./flow restore` of the certificate archive brings the old root back, the dump the users. The three files are readable by this user only |
| 12 address and port | `192.0.2.10:28443` with ports 28080 and 28443: `./flow up` exits 1, warns that `FLOW_SITE_ADDRESS` is not an address of this computer and names the one it has (`10.165.53.122 (en0)`), and leaves the containers healthy. The edge is then reached on that address with `curl --resolve` only (`192.0.2.10` is a documentation address), and back on the default; the root did not change |
| 13 registration | 403 outside `FLOW_REGISTER_CIDRS`, allowed inside it; login and the other API paths not affected |
| 14 UDP port | 50001, then the range 50010-50020 with every port published as itself, then 50000; web, spring and mysql keep their containers |
| 15 TURN | a weak secret is refused before anything starts; with a strong one the container is healthy and Spring hands out `turn:` URLs; off again, the container is gone |
| 16 upgrade and rollback | `./flow upgrade --build` healthy after 26 s; five images kept under `prev-local-20261205-010616`. The build came from the cache, so the step then replaces web by an image with one more label: without that, a rollback would have nothing to put back. `./flow rollback`: web on the recorded image again, all healthy, the keep tags gone |
| 17 resources | mysql 440 MiB, spring 271 MiB, web 19 MiB, sfu 5 MiB |
| 18 result | the ADMIN role of the test account is removed; no secret and no password of the run is in the evidence |

Step 12 had the edge on ports 28080 and 28443 for about a minute in each
of runs 1 and 3, and step 11 removed every volume of the project and
restored them. In between, the site was not reachable on its address. The
second run stopped in the middle of step 11. Nothing else on this computer
was stopped or changed.

### After the acceptance

| Check | Result |
| --- | --- |
| `node test/e2e-https.js`, two Chrome windows on this computer, after the first acceptance | 23 steps, `ok: true`, on `https://172.17.138.141`. Both peers nominate `udp 172.17.138.141:50000` (host); the host receives 5193 bytes of audio, the guest 6613; then mute, screen share, annotation, a reconnect, host migration, the end of the meeting, history, the admin page. Console log: `20261204-235100/e2e-https-console.log`. Its screenshots and `result.json` were replaced by the later runs |
| the same, after the third acceptance | 23 steps, `ok: true`, on `https://10.165.53.122`. Both peers nominate `udp 10.165.53.122:50000` (host); the host receives 4866 bytes of audio in 100 packets, the guest 5184 in 100; the same steps up to the admin page. Console log of this run: `20261205-010118/e2e-https-console.log`. **The directory `docs/deployment-evidence/e2e-https/` does not hold this run any more** (corrected on 2026-12-05, RC2): RC1 (`a6e8389`) replaced its `result.json` and its ten screenshots with the call on the candidate stack `flow-accept` (`https://10.165.53.122:19443`, `udp 10.165.53.122:50100`, database `flow_accept`; audio received 0 to 5904 bytes on the host and 0 to 6989 on the guest). That run is recorded in `docs/product/rc1.md`. `e2e-udp-range/` is still the run of round 1 on `flow-deploy` |
| `./flow traffic` while the first call ran | `received 31 KiB/s, sent 18 KiB/s`, against `0 B/s` at rest |
| `./flow lan`, `./flow status`, `./flow access`, `./flow ca --verify flow-root.crt` after the first acceptance | outputs in `20261204-235100/`; client addresses are `REDACTED`; the certificate file matches |
| `./flow lan`, `./flow status`, `./flow access`, `./flow traffic` after the third acceptance | outputs in `20261205-010118/`: `lan` exit 0, with the lease renewed to 02:05:09; `status` exit 0; client addresses `REDACTED`; `33 B/s` received at rest |
| MySQL with `FLOW_MYSQL_PERFORMANCE_SCHEMA=off`, started once with the flag through the environment and then the default again | in `mysql-performance-schema-off.txt` |

The last row started MySQL twice more, around 00:02 on 2026-12-05. The
stack is healthy on the default configuration since.

The client address the edge logs is in the section about the address: it is
Docker Desktop's forward, `143.204.181.92`, on both networks. **What the
edge logs for a request from another device is not verified.** If a phone
shows the same address, `FLOW_REGISTER_CIDRS` cannot tell devices apart on
Docker Desktop. `deploy/test/device-checklist.md` says where to look.

### What Docker does with an image that loses its tag

A rebuild under the same tag deletes the previous image on this Docker
(29.3, containerd image store, which Docker Desktop uses): right after
`docker build -t X` the old image ID answers "No such image", also while a
container still runs it. Round 1's rollback by image ID could not work here
after a rebuild; it had only been tried with a second tag. With a second tag
on the old image it survives the rebuild, and tagging it back gives the
recorded ID again. That is why `./flow upgrade` keeps the previous images, and
why the acceptance builds the rollback from a keep tag.

With the classic image store (Docker Engine's default on Linux) an untagged
image stays until a prune, so the rollback by ID would work there too. The
keep tags are made in both cases.

A build that comes from the cache gives the same image ID as before. That
happened in every build of the acceptance runs on this machine: the tags
`flow/*:local` point to the images of 2026-12-04. The keep tags of the
upgrade then point to the same image as the tag, and a rollback would put
back what is running anyway. So the acceptance builds web once more with
one more label before it rolls back, and checks first that the running
image is not the recorded one.

### Memory

Measured with `docker stats` at rest on this machine, in the Docker VM (7.65
GiB). Laboratory numbers, not production performance. The row "on the
deployment" is `mysql-performance-schema-off.txt` in the evidence of this
round: MySQL started once with the flag through the environment, measured
50 s after the start, then the default started again.

| MySQL | Memory |
| --- | --- |
| `performance_schema` on (the default) | 438 to 491 MiB in the runs of round 1 and round 2; 444 and 441 MiB on the deployment, before and after |
| `performance_schema` off (`FLOW_MYSQL_PERFORMANCE_SCHEMA=off`) | 193 to 217 MiB in laboratory runs and on a rehearsal stack; 200 MiB on the deployment |

About 245 MiB saved on the deployment. What is lost with it: the `sys`
schema views and the statement history. Transactions, dumps and restores do
not use it. Spring was measured with several JVM flags of its image (255 to
295 MiB over the runs); the flags that saved about 35 MiB made the start
slower, so they were not adopted. No container has a memory limit. The four
services together: about 0.7 GiB (716 MiB after the first acceptance, 735
MiB after the third).

### Images for amd64 and arm64

`release.yml` builds the five images for `linux/amd64` and `linux/arm64` with
BuildX. On this machine, from this network:

| Image | Base image | Built for |
| --- | --- | --- |
| sfu | `gcr.io/distroless/static-debian12:nonroot` | amd64 and arm64, the unchanged Dockerfile |
| web, turn | from `public.ecr.aws/docker/library/...` and `ghcr.io/coturn/coturn:4.6.3`, only the `FROM` lines changed | amd64 |
| mysql | from `public.ecr.aws/docker/library/mysql:8.4`, only the `FROM` line changed | amd64 |
| spring | from a mirror for `eclipse-temurin:17-jre-jammy` and `maven:3.9-eclipse-temurin-17`, only the `FROM` lines changed | amd64 |

`auth.docker.io` did not answer, so the unchanged Dockerfiles could not be
built for amd64 from here. This proves the Dockerfile logic builds on amd64;
it does not prove the unchanged files, and nothing was run on amd64.

### The address, and what Docker Desktop does with it

This computer was on two networks during the round:

| | Until 2026-12-05 00:35 | Since then |
| --- | --- | --- |
| `en0`, Wi-Fi | `172.17.138.141/17`, gateway `172.17.128.1`, DHCP lease to 2026-12-07 17:19 | `10.165.53.122/24`, gateway `10.165.53.218`, DHCP lease from 00:35:12 to 01:35:11, then renewed with the same address to 02:05:09 |
| Site address | `https://172.17.138.141` | `https://10.165.53.122` since 00:54 |

Each is the address of this computer's Wi-Fi interface, not one of the
Docker VM, whose bridge is `172.17.0.0/16` and whose compose network is
`172.22.0.0/16`. The macOS application firewall is off.

**The address changed while the stack ran.** At 00:35:12 the computer got
the address of another network. Nobody had asked for it: it is the case of
the README's line "When the address changes anyway", and it showed two gaps
in `./flow`.

| Time | Command | What came out |
| --- | --- | --- |
| 00:49 | `./flow lan` | exit 1: `172.17.138.141 is not an address of this computer, so no other device can open it here`; the site did not answer |
| before 00:53 | `./flow status`, as the helper was then | every container healthy, `edge: https://172.17.138.141 did not answer with a certificate from flow-root.crt`, **exit 0**: nothing could reach the site and the command said all was well. No file was kept of it; the code had no exit for that case, and `check` had no warning |
| 00:53 | `./flow check`, `./flow status`, with the first version of the fix | `check`: a warning that names `10.165.53.122 (en0)`, exit 0. `status`: "did not answer", exit 1. The files `flow-check-before.txt` and `flow-status-before.txt` of the evidence are these: "before" is the new address in `.env`, not the fix |
| 00:53 | `./flow backup` | `flow-20261205-005332`: dump, certificate archive, `.env` |
| 00:53 | `.env`: `FLOW_SITE_ADDRESS` and `SFU_NAT_IPS` set to `10.165.53.122` | by hand; the file was not printed |
| 00:53 to 00:54 | `./flow up` | sfu, spring and web recreated, mysql kept; healthy; exit 0 |
| 00:54 | `./flow status`, `./flow lan`, `./flow ca` | the site answers with the same root `00:66:F8:1E:…` (`flow-status-after.txt`, `flow-lan-after.txt`); the leaf certificate names the new address (`leaf-after.txt`) |

Since then `./flow check` warns and names the addresses this computer has,
and `./flow status` exits 1 in two cases that it tells apart: the site does
not answer from this computer, or it answers with a certificate that
`flow-root.crt` does not cover (after the loss of the certificate volume).
The acceptance checks both, in its steps 11 and 12. The evidence of that
hour is `docs/deployment-evidence/20261205-005000-address-change/`: its
`flow-*` files were written around the fix, as the table says, and
`forward-probes.txt` and `network.txt` hold the probes below.

| Check | Result |
| --- | --- |
| Who listens on the published ports | `com.docker.backend`, on every interface: 80 and 443 tcp, 50000 udp |
| Does UDP reach the SFU through that forward | from this computer, on `172.17.138.141`: 300 datagrams of 1000 bytes in 6 s to port 50000 are `37 KiB/s` received at the SFU against `0 B/s` at rest. On `10.165.53.122`: the call test after the third run, 100 packets of audio each way through `udp 10.165.53.122:50000` |
| The address a client has at the edge | `143.204.181.92` for every connection from this computer, on both networks: also a request bound by hand to the Wi-Fi address, also to a throwaway Caddy container outside the deployment, on a port published on every interface. On a port published on loopback only the same request shows as `172.17.0.1`, the bridge gateway. Where `143.204.181.92` comes from inside Docker Desktop was not examined (`forward-probes.txt` in the evidence) |
| A container reaching the host's address | to `172.17.138.141` it times out: the VM's bridge, `172.17.0.0/16`, lies inside that network. To `10.165.53.122` it answers: the Spring container fetched the 627 bytes of `flow-root.crt` over HTTP. Nothing in the stack needs that path |
| **Another device reaching this address** | **not verified.** No second device was available. `deploy/test/device-checklist.md` has the procedure |

Two Chrome windows on this computer are a call through the edge and to the
published UDP port. They are not a LAN test with a real device.

### Problems found while verifying

9. **A port in the site address made web unhealthy.** The round-1 Caddyfile
   put the port into the site key, so Caddy listened on that port inside the
   container instead of 443. The site key is the host now; verified with
   28443 (acceptance step 12).
10. **The ticket could get into a log by two more ways.** An error line
   logged the whole request, and the invite page repeated the ticket in
   `Referer`. The error log gets the filter as well, and `Referer` is
   dropped.
11. **Backups were readable by every user of the computer.** 29 files of
   round 1 were 644 in a 755 directory: 20 dumps with password hashes and 9
   upgrade records. `./flow backup` and `./flow upgrade` tighten them, and
   the acceptance checks the modes.
12. **The README said phones need a new root when the address changes.**
   Wrong: the root lives in the `caddy-data` volume and stays. The README
   was corrected, and step 12 checks it.
13. **The upgrade record listed every `flow/*` image on the machine**, also
   those of other tags. A rollback would have retagged images that are not
   this deployment's. The record lists the images of the deployment's tag.
14. **A rollback by image ID had nothing to roll back to** on this Docker:
   see above. Found by a rehearsal; the upgrade keeps the previous images
   now, and the acceptance rolls back from a keep tag.
15. **In public mode a port other than 443 broke the redirect from HTTP**, and
   `./flow status` did not check the edge at all; `./flow restore` of a
   certificate archive ended with an error in public mode. The public
   Caddyfile has the same `:80` site as the LAN file; status checks with the
   system trust store there; the restore stops before exporting a root that
   public mode does not have.
16. **`.env` copied by hand was 644.** `./flow check` sets it to 600.
17. **The release job had no write permission** for the file it attaches to
   the release.

18. **`./flow lan` exited 1 when everything was right.** Its last line was
    `[ ... ] && exit 1`, which is 1 when there is nothing to fail. Found
    after the acceptance, which does not call `lan`: the exit codes of
    every command were then run by hand, and this was the only one.

19. **The address of this computer changed while the stack ran, and
    `./flow` said all was well.** `./flow status` printed that the edge did
    not answer and exited 0; `./flow check` printed no warning. Now
    `check` warns and names the addresses this computer has (in LAN mode,
    with an IPv4 literal, and a local Docker engine), and `status` exits 1
    and names the address. Found by the real event, in the section about
    the address; verified by acceptance step 12.

20. **`./flow up` after `down -v` said the site did not answer.** With the
    exit code of the fix for 19, the first boot on empty volumes failed the
    second run of the acceptance: a new root is issued there, the exported
    `flow-root.crt` is still the old one, and curl's exit 60 was reported
    as "did not answer". `status` tells the two apart now. That run stopped
    at step 11 (`docs/deployment-evidence/20261205-005421/`) and left the
    stack on empty volumes with another root; it was restored by hand from
    that run's own backup (`restore-after-failed-run.txt` in the same
    directory). The acceptance's step 11 expects exit 1 and the precise
    line since.

### Not run in round 2

- The workflows on GitHub; a multi-arch build through the workflow.
- The unchanged Dockerfiles for amd64 from Docker Hub, and anything running
  on amd64.
- A public host: Let's Encrypt, a DNS name, a firewall. The public Caddyfile
  was run with an internal certificate only.
- A request, a certificate installation or a call from another physical
  device; anything on an iPhone.
- A restore on another machine. The same sequence was run on this machine
  after every volume was removed.
- A real new version for `./flow upgrade`. Every build on this machine came
  from the cache; the acceptance replaces web by an image with one more
  label to stand for one.
- A meeting with many participants, and a long-running deployment.

### Commits of round 2

Eight local commits on `feat/deployment-ci`, on top of `7e6ca52`, in this
order. Nothing was pushed. `git log --oneline 7e6ca52..feat/deployment-ci`
shows the eighth with its hash: this record cannot hold the hash of the
commit it is in.

| # | Commit | Files |
| --- | --- | --- |
| 1 | `5ecc159` feat(deploy): tighten the edge: two SFU paths, filtered logs, registration networks, the HTTPS port | `deploy/Caddyfile.lan`, `deploy/Caddyfile.public`, `deploy/docker-compose.yml`, `deploy/.env.example` |
| 2 | `9602436` feat(deploy): let a small host switch MySQL's performance schema off | `deploy/docker-compose.yml`, `deploy/.env.example`, `deploy/flow` |
| 3 | `1b3bb14` feat(deploy): ./flow for real devices and for a safe upgrade | `deploy/flow` |
| 4 | `3cecb52` test(deploy): the acceptance covers the edge, the whole backup, kept images and rollback; a checklist for real devices | `deploy/test/acceptance.sh`, `deploy/test/device-checklist.md`, `deploy/README.md` |
| 5 | `e1c1f31` ci(release): grant the bundle job write on contents; say that GHCR packages start private | `.github/workflows/release.yml` |
| 6 | `5c9fc97` docs(collab): record two changes at the edge and one request for the backend | `docs/collab/changes.md` |
| 7 | `35373c9` fix(deploy): status names the case when no device reaches the site | `deploy/flow`, `deploy/test/acceptance.sh`, `deploy/README.md`, `deploy/test/device-checklist.md` |
| 8 | docs: this record and its evidence | `docs/deployment.md`, `docs/deployment-evidence/20261204-235100/`, `20261205-005000-address-change/`, `20261205-005421/`, `20261205-010118/`, `e2e-https/` |

Take them in this order, by a merge of the branch or a cherry-pick of the
range: commits 2 and 3 build on the files of commit 1, the acceptance of
commit 4 needs the helper of commit 3, and commit 7 changes the helper and
its acceptance together: the acceptance of commit 4 passes with the helper
of commit 3, and fails at its step 11 with the helper of commit 7, so the
two files of commit 7 belong together. Everything is under `deploy/`,
`.github/workflows/` and `docs/`; no source file of the backend, the SFU
or the frontend is in them. A `.env` from round 1 needs no change: every
new variable is optional.

## Round 1: the first delivery

Baseline `8e0f43f`, branch `feat/deployment-ci`. As written then, except for
the lines that say "round 2".

### Environment

| | |
| --- | --- |
| Computer | Mac (Apple Silicon, arm64), macOS 26.5 |
| Docker | Docker Desktop 29.3.0, Compose 5.1.0, 7.65 GiB of VM memory, "Enable host networking" off |
| Host tools | bash 3.2, Node 25.6.0, Go 1.25.7, Maven 3.9.12, OpenJDK 25 (so the Java tests ran in the Temurin 17 container), shellcheck 0.11.0, Google Chrome |
| Images | `node:24-alpine`, `maven:3.9-eclipse-temurin-17`, `eclipse-temurin:17-jre-jammy`, `golang:1.25-alpine`, `gcr.io/distroless/static-debian12:nonroot`, `caddy:2-alpine` (Caddy v2.11.9), `mysql:8.4`, `coturn/coturn:4.6.3` |
| Site under test | LAN mode, `https://172.17.138.141`, UDP port 50000, compose project `flow-deploy`, database `flow_deploy`. Round 2: `https://10.165.53.122` since 2026-12-05 |

The Java build uses Temurin 17 everywhere: in the image, in CI and for the
tests below. Node 24 is in the image and in CI; 25.6.0 is only on this host.

### Ports

| Published | Where | Why |
| --- | --- | --- |
| 80, 443 tcp | every interface | the edge: redirect, HTTPS, WSS |
| 50000 udp (or the range) | every interface | media to the SFU |
| 3307 → 3306 tcp | `127.0.0.1` only | MySQL, for backups |
| 8280 → 8080 tcp | `127.0.0.1` only | Spring, for debugging |
| 7300 → 7100 tcp | `127.0.0.1` only | the SFU, for debugging |
| 3478 tcp and udp, 49152-49200 udp | the host's network | Coturn, opt-in |

8280 and 7300 are the ports on this host. Inside the compose network Spring
listens on 8080 and the SFU on 7100, as before; nothing else changed in the
configuration contract. Spring and the SFU are not published on any other
interface, and `/internal` is not routed by the edge.

### What was built

`deploy/README.md` is the installation guide. In one place:

- `deploy/docker-compose.yml`: mysql, spring, sfu and web (Caddy with the
  built app), and the `turn` profile. Health checks, log rotation,
  `restart: unless-stopped`.
- `deploy/compose.udp-range.yml`: the UDP range variant of the SFU.
- `deploy/web`, `spring`, `sfu`, `mysql`, `turn`: Dockerfiles, the SFU's
  health probe, the Coturn entrypoint.
- `deploy/Caddyfile.lan`, `deploy/Caddyfile.public`: the edge, with an access
  log that keeps credentials out.
- `deploy/flow`: `init`, `check`, `up`, `build`, `status`, `ps`, `logs`,
  `restart`, `stop`, `down`, `ca`, `backup`, `restore`, `admin`, `upgrade`.
- `deploy/.env.example`, `deploy/.dockerignore`.
- `deploy/test/acceptance.sh`, `deploy/test/e2e-https.js`,
  `deploy/test/turn-check.js`.
- `.github/workflows/ci.yml`, `release.yml`, `scripts/ci/secret-scan.sh`.
- `docs/deployment-evidence/`: the output of the runs below.

### Commands run

All from `deploy/`, against the compose project `flow-deploy`.

| Command | Result |
| --- | --- |
| `./flow init` | run in a scratch copy of `deploy/`: wrote `.env` with mode 600, secrets of 64, 64, 48 and 48 hex characters, the site address of this computer; a second run refuses |
| `./flow check` | ok; `FLOW_TURN_SECRET=short` is refused with "Nothing was started"; with the turn profile on Docker Desktop it warns that host networking is the VM's |
| `./flow up --build` | all healthy in 24 to 29 s once the build cache is warm |
| `./flow status`, `./flow ps` | health, CPU and memory of each container, an HTTPS check of the edge with `flow-root.crt` |
| `./flow logs`, `./flow logs sfu` | the last 200 lines per service |
| `./flow restart sfu` | 1 s, healthy 6 s after |
| `./flow stop`, then `./flow up` | 2 s; back in 21 s |
| `./flow down`, then `./flow up` | volumes kept; user, role and root certificate unchanged; back in 21 s |
| `./flow ca` | root exported, fingerprint printed, the same bytes served over HTTP |
| `./flow backup`, `./flow restore FILE --yes` | a dump that restores; a user registered after the dump is gone afterwards. Round 2: the backup holds the certificate volume and a copy of `.env` as well |
| `./flow admin NAME` | ADMIN after the next login |
| `./flow upgrade --build` | dump, a record of the previous images, rebuild, health gate: 26 to 28 s |
| `./flow build`, `./flow` without arguments, `./flow nonsense` | the four images from cache in 1 s; the usage, exit 2; the usage and `error: unknown command nonsense`, exit 1. The usage also prints when the script is called as `./deploy/flow` from the repository root |
| rollback by image tag, UDP range, TURN | below |

### A clean checkout

The tests above ran from the working tree. To see whether the committed files
are enough, `git archive HEAD` of `5890f6c` (281 files, no `node_modules`) was
unpacked into a scratch directory and built there with the turn profile on,
the site's `.env`, a separate project name and image tag: exit 0 in 1 to 2 s,
five images, 29 steps from the build cache. Nothing else ran except resolving
the base images and their metadata. Every layer of the five images is identical
to the one of the running `flow/*:local` image; only the Compose project label
differs. So the build needs nothing that is not committed, and the stack under
test ran on what this commit produces.

The image IDs differ from the running ones even so: each build writes a new
attestation. An image tag is the thing to roll back to; an ID is meaningful
only until the next build of the same content.

### Acceptance

`bash deploy/test/acceptance.sh --teardown`: 15 steps, 24 checks (23 without
`--teardown`), about 3.5 minutes, exit 0. Every line is in
`docs/deployment-evidence/20261204-212147/acceptance.log`; the same
directory holds the files the checks read.

| Step | What it proves |
| --- | --- |
| 1 flow check | the configuration is valid |
| 2 boot | `./flow up --build` comes up healthy in 25 s |
| 3 LAN root certificate | `./flow ca` prints the fingerprint; the served chain verifies against it; a client without the root is refused; HTTP serves the same bytes |
| 4 edge | the SPA, `/api`, `/sfu/health`, immutable hashed assets, security headers, HTTP to HTTPS redirects, `/internal` and `/sfu/internal` not routed, Spring reaching them inside |
| 5 isolation | on every interface only 80, 443 and 50000/udp; MySQL, Spring and the SFU answer on loopback only; the schema is patched in `flow_deploy` |
| 6 control plane | register, login, `/api/auth/me`, a room, ICE servers, admin promotion, admin health, a garbage token refused |
| 7 log hygiene | the access log has `/sfu/ws` without the ticket, and no Authorization, Cookie or `X-Flow-Internal` value; no secret value in the evidence |
| 8 persistence | `down` keeps the volumes; `up` brings the same root, user and role |
| 9 restart recovery | PID 1 of each service is signalled: sfu 7 s, spring 8 s, mysql 10 s, web 7 s until healthy again; a manual stop stays stopped, `./flow up` starts it in 10 s |
| 10 backup and restore | the dump has the schema; restore brings back the state of the dump |
| 11 configuration change | UDP port 50001, then the range 50010-50020 with every port published as itself, then back; only the SFU is recreated |
| 12 TURN relay | no `turn:` entry while off; a weak secret is refused before anything starts; with a strong one the container is healthy, understands every option, and Spring hands out `turn:` URLs with a derived credential; off again, the container is gone |
| 13 upgrade | `./flow upgrade --build`: dump, record, rebuild, healthy in 27 s |
| 14 resource usage | numbers in the table below |
| 15 result | the ADMIN role of the test account is removed; with `--teardown` the stack is stopped, volumes kept |

The script registers accounts in the deployment's database. One stays after
the run, with a password nobody knows and without the ADMIN role it had
during the run. Whatever ends a run early removes that role first, and puts
the operator's `.env` back when a step had changed it. Three endings were
exercised, the last two with a scratch copy of the script:

| Ending | Result |
| --- | --- |
| `--teardown` | exit 0; the role is removed, the stack is stopped, volumes kept |
| a step forced to fail right after the promotion | exit 1; the role is removed |
| SIGINT in the step that changes the UDP ports | exit 130; `.env` has the operator's values again |

### A call between two browsers

`deploy/test/e2e-https.js` opens two Chrome windows on the real deployment,
with fake cameras and microphones, and checks what the page and the SFU
report: 23 steps, `ok: true`. The page nominates `udp 172.17.138.141:50000`
(host) and, in the first phase, receives 5573 bytes of audio in 105 packets
and sends 10246 bytes in 187. Then mute, screen share, annotation, a
reconnect, host migration, the end of the meeting, history and the admin
page. Evidence: `docs/deployment-evidence/e2e-https/` with `result.json` and
ten screenshots. (Round 2: the files of that run were replaced twice since,
the last time by RC1, `a6e8389`; what the directory holds now is said in
round 2, "After the acceptance".)

The same script with the SFU on the range 50010-50020 passes as well: 23
steps, the page on `udp 172.17.138.141:50010`, 5019 bytes received and
10094 sent. Evidence: `docs/deployment-evidence/e2e-udp-range/`.

Both windows are on this computer. That shows the path page to edge to SFU
and media on the published UDP port; it does not show Wi-Fi, a phone, or
another network.

### Tests

| Run | Result |
| --- | --- |
| `mvn -B -ntp test` in `backend`, Temurin 17, MySQL 8.4 | 50 tests, 0 failures, 0 errors |
| `go test -race -count=1 ./internal/...` in `sfu` | ok |
| `go test -count=1 ./... -skip TestSimulcastLayerForward`, `go vet ./...` | ok |
| `npm run build` in `frontend` | ok |
| `npm run test:diagnostics` in `frontend` | 6 passed |
| actionlint 1.7.12 on both workflows | no finding |
| `scripts/ci/secret-scan.sh` | ok |
| shellcheck on `deploy/flow`, `deploy/test/acceptance.sh`, `scripts/ci/secret-scan.sh`, `deploy/turn/entrypoint.sh` | no warning |

The Java tests ran in the image CI uses (`maven:3.9-eclipse-temurin-17`),
against a throwaway MySQL 8.4 container on a private Docker network, with the
database `flow_capstone_test`. The four new `SchemaPatchTest` cases and
`TurnCredentialsTest` are among the 50.

### TURN

`deploy/test/turn-check.js` makes a real TURN allocation with a credential
Spring minted, once from this computer at the address in `FLOW_TURN_URLS` and
once from inside Docker's host network, and checks that a wrong credential
gets 401.

| Run | Result |
| --- | --- |
| `FLOW_TURN_SECRET` unset or shorter than 32 | the entrypoint refuses with a message and exit 1; `./flow check` refuses; `docker compose up --wait` reports the container unhealthy after 2 s |
| profile on, check inside Docker | allocation ok, a wrong credential refused with 401: Spring and Coturn agree on `expiry:user-id` and `base64(HMAC-SHA1(secret, username))` |
| profile on, check at the site address | nothing answered, exit 2: on Docker Desktop for macOS, host networking is the Docker VM's network. Coturn listens on the VM's addresses, not on `172.17.138.141` |
| a throwaway Coturn with a published loopback port | exit 0: allocation at `127.0.0.1`, wrong credential 401 |
| profile turned off, `./flow up` | the turn container is removed and the ICE servers are stun-only again |

Coturn listens on one port: with `no-rfc5780` it does not open
listening-port plus one (3479), which the default does. Coturn 4.6 refuses
peers on loopback addresses by default; `allow-loopback-peers` stays off, and
the link-local range is denied, which covers cloud metadata addresses.

Not verified: a relay that a phone can reach, on Linux or with the Docker
Desktop setting "Enable host networking" on. On Docker Desktop for macOS and
Windows the profile is not usable at the computer's address; the choices are a
Linux host or Coturn on the computer itself with
`deploy/turn/turnserver.conf.example`.

### Rollback

A drill with image tags, which is the path for published images:

1. The image IDs of the four `flow/*:local` images were recorded.
2. `FLOW_IMAGE_TAG=next` and `./flow up --build` built and started another
   version: 25 s. All four containers ran the `:next` images.
3. `FLOW_IMAGE_TAG=local` and `./flow up`, no build: 24 s. All four containers
   were on the recorded image IDs again.

The database is not part of this path. When the old code cannot read the new
schema, `./flow restore` the dump `./flow upgrade` made first.

Round 2: this drill went back by tag because the two tags existed side by
side. A rebuild under the same tag deletes the old image on this Docker, so
`./flow upgrade` now keeps the previous images under a second tag, and
`./flow rollback` is a command of its own, exercised in the acceptance.

### Problems found while verifying

1. **The UDP range was published on random host ports.** Compose read
   `50010-50020/udp` as container ports without host ports. The SFU advertises
   the port it listens on, so nothing would have reached it. Now the range is
   `min-max:min-max/udp` and the acceptance checks `docker port` for it.
2. **The edge logged the internal token.** Caddy's access log kept every
   request header, so a client that sent `X-Flow-Internal` through the edge put
   the token into a log. The Caddyfiles now drop Authorization, Cookie and
   `X-Flow-Internal`, and keep the ticket query value out.
3. **A turn container outlived its profile.** Compose does not see a container
   whose profile is off as an orphan. `./flow up` now removes it.
4. **Coturn did not understand `no-loopback-peers`** and said so in a warning
   on every start. The option is not a Coturn 4.6 setting; the behaviour is
   the default. The acceptance now fails on an unknown option.
5. **Evidence held more than evidence.** The access log had the client
   address, and the call test wrote this computer's ICE candidates. Both are
   replaced before a file is committed.
6. **The tests left accounts with a known password**, one of them ADMIN. The
   scripts now use random passwords per run and remove the role.
7. **`--teardown` stopped the stack too early.** It ran before the script
   removed the ADMIN role it had given the test account, so the run ended
   with exit 1 and the role stayed in the database. The role is now removed
   first, also when a step fails or the run is interrupted.
8. **The resource table had one row instead of four.** A `read -a` took the
   first line of the container list only, and the step still said ok. Every
   line is read now, and the step requires four containers.

### Resource usage

At rest, measured by `docker stats` after the acceptance; the VM has 7.65 GiB.

| Container | CPU | Memory |
| --- | --- | --- |
| mysql | 0.7 % | 438 MiB |
| spring | 0.3 % | 268 MiB |
| web (Caddy) | 0.0 % | 19 MiB |
| sfu | 0.0 % | 5 MiB |
| turn (when on) | 0.1 % | 15 to 17 MiB |

About 0.7 GiB of memory for the four services. Images: `flow/web` 98.7 MB,
`flow/sfu` 29.3 MB, `flow/spring` 453 MB, `flow/mysql` 1.08 GB,
`flow/turn` 241 MB. Volumes after the acceptance: `mysql-data` 220 MB,
`caddy-data` and `caddy-config` a few kB.

These are idle numbers from one call-less moment. The memory of the SFU during
a meeting was not measured separately; the limit is the VM's.

### CI

`.github/workflows/ci.yml` runs on `ubuntu-latest`: a secret scan, the Java
tests against a MySQL 8.4 service, Go tests with `-race` on `./internal/...`
and the simulcast browser test skipped, the frontend build and
`test:diagnostics`, then the same compose files built on amd64 and booted once
with the edge checked over the internal CA. `.github/workflows/release.yml`
builds the five images for amd64 and arm64 on a `v*` tag, pushes them to GHCR
and attaches the `deploy/` directory to the release.

Both were linted with actionlint, not run on GitHub: nothing was pushed.

### Not run

- The workflows on GitHub, the amd64 build, and the multi-arch release.
- A public host: Let's Encrypt, a DNS name, a firewall, `./flow upgrade --pull`
  from a registry.
- The certificate steps on a physical Android or iPhone, and a call between
  two devices on two networks. The steps are written from the browser
  vendors' documented paths.
- A TURN relay at an address a phone can reach.
- A meeting with many participants, a long-running deployment, and a restore
  of the `caddy-data` volume (persistence over `down`/`up` is verified; a
  backup of that volume is not). Round 2: it is backed up and was restored.

A healthy HTTP check is not a WebRTC check. `./flow status` says the edge
answers; `deploy/test/e2e-https.js` says media flows from this computer.

### Evidence and redaction

`docs/deployment-evidence/` is committed with the branch. Before that: the
access log's client address and port are `REDACTED` and `0`; the call test's
report has every IPv4 address other than the site's as `x.x.x.x`; the TURN
credential is `REDACTED`. The acceptance fails when the value of a secret from
`.env` is anywhere in its evidence. The site address
`172.17.138.141` stays: it is this computer's.

### Support boundary

- One host. LAN with the internal CA, or one public DNS name with Let's
  Encrypt. No cluster, no second region, no e-mail, no OAuth.
- `./flow backup` is manual: a dump of MySQL. Round 2: the certificate
  volume and a copy of `.env` are in it as well, and it is still manual.
- Schema changes are additive and run on start, only for the database named in
  `FLOW_SCHEMA_CATALOGS`. A rollback across a schema change needs the dump
  made before the upgrade.
- Docker Desktop is fine for a trial on one computer. The turn profile there
  is not reachable at the computer's address.
- The simulcast browser test is not in CI, as agreed.

### Notes for integration

Round 2 adds:

- `FLOW_HTTP_PORT`, `FLOW_HTTPS_PORT`, `FLOW_REGISTER_CIDRS` and
  `FLOW_MYSQL_PERFORMANCE_SCHEMA` are new and optional. Without them the
  stack behaves as before, apart from the two `/sfu` paths and the log
  filter.
- `docs/collab/changes.md` has a request for a server-side switch that
  closes registration (`FLOW_REGISTRATION=open|closed`): the edge rule
  cannot tell visitors apart on a public host, nor on Docker Desktop.
- `deploy/test/device-checklist.md` is the test for real devices. Nothing in
  it was run with a second device.
- `./flow status` exits 1 in two cases, with every container healthy or
  not; before it exited 0. The site does not answer from this computer
  (after `./flow down`, or after the address of this computer changed), or
  it answers with a certificate that `flow-root.crt` does not cover (the
  certificate volume was lost or replaced). `./flow up`, `upgrade` and
  `rollback` end with the same check, so `./flow up` exits 1 right after
  `docker compose down -v` while the old `flow-root.crt` is still in
  `deploy/`: `./flow ca` exports the new root, `./flow restore` of a
  certificate archive brings the old one back. `./flow check` warns when
  `FLOW_SITE_ADDRESS` is an IPv4 address that is not one of this
  computer's, in LAN mode and with a local Docker engine only.

1. `SchemaPatch` reads the database names from `flow.schema.catalogs`
   (`FLOW_SCHEMA_CATALOGS`). The default is the two capstone names, so nothing
   changes for local development. The request is in
   `docs/collab/changes.md`; the property can be renamed if a better name is
   wanted, as long as `deploy/docker-compose.yml` is changed with it.
2. A role given by `./flow admin` is in the login token: the user has to log
   in again. The helper says so.
3. `/api/health` names the service `txhy-meeting-server`. That is what the
   admin page and the CI check read; renaming it is a product decision.
4. Any other Caddyfile in the repository should get the same access-log
   filter; otherwise a token sent through that edge is logged. Round 2: the
   filter drops `Referer` as well, and the error log needs it too.
5. `deploy/test/e2e-https.js` needs `frontend/test/e2e/node_modules` for
   `puppeteer-core`, and Google Chrome at the macOS path. A Linux CI machine
   would need both changed.
6. The release workflow needs the GHCR package to be public for a pull
   without logging in.
7. `frontend/node_modules` is a symlink in this checkout. `.gitignore`
   matches it without a trailing slash, so the link is not committed; `npm ci`
   in `frontend/` would replace the directory it points to.
8. The root `README.md` does not link to `deploy/README.md` yet.
9. `.dockerignore` at the repository root is an allowlist for the builds under
   `deploy/`, whose context is the root: `backend`, `sfu`, `frontend`, `sql`
   and `deploy` go in, nothing else. A Dockerfile that needs another
   directory from the root context has to add it there.
