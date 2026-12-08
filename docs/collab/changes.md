# Interface change requests

A session appends a request here when it needs a contract change. It does not edit the other session's files.

## 2026-12-04 — principal — SchemaPatch catalogs (resolved)

The deployment request and the cross-platform request are the same guard. Both are closed by `9ba8da7`, now on `feat/capstone-control-plane`. Do not implement either request a second time, and do not hard-code `flow_cross_platform` or `flow_deploy` in `SchemaPatch`.

`SchemaPatch` reads `flow.schema.catalogs`. The environment variable is `FLOW_SCHEMA_CATALOGS`, a comma-separated list. The default stays `flow_capstone,flow_capstone_test`. A database that is not on that list is refused, and the patch does not open another database. `txhy_meeting` is not on the default list and must not be added.

Each session sets only its own name:

- Cross-platform (Qwen): `FLOW_SCHEMA_CATALOGS=flow_cross_platform`
- Deployment (GLM): `FLOW_SCHEMA_CATALOGS=flow_deploy`

`deploy/docker-compose.yml` already sets the deployment value from `DB_NAME`. The cross-platform Spring is started with the variable in the environment. It is not a source change.

What each request asked for:

- Deployment, applied in `9ba8da7`: `flow_deploy` could not boot because the two capstone names were hard-coded. Evidence: `docs/deployment-evidence/20261204-212147/results.txt` (`schema is patched in flow_deploy`).
- Cross-platform, `95c3e64` on `feat/cross-platform`: the same guard blocked `flow_cross_platform`, and the request asked for a third hard-coded name. That request is dropped. The configuration replaces it. Qwen sets `FLOW_SCHEMA_CATALOGS=flow_cross_platform` in the isolated environment and does not edit `SchemaPatch`.

## 2026-12-04 — deployment and CI — the edge routes two SFU paths only (applied, no other file has to change)

Need:
the browser uses `/sfu/ws` and `/sfu/health`. Before, every `/sfu/*` request reached the SFU, whose demo page and token-protected API were then one request away from the internet.

What changed:
`deploy/Caddyfile.lan` and `deploy/Caddyfile.public` route `/sfu/ws` and `/sfu/health` and answer 404 for every other `/sfu/*`. The meaning of the two paths is unchanged, and Spring still calls the SFU over the compose network.

For other sessions:
a Caddyfile outside `deploy/` that proxies `/sfu` should route the same two paths only. The access log of such an edge should delete `Referer`, `Authorization`, `Cookie` and `X-Flow-Internal`, and replace the `ticket` query value: the invite page carries the admission ticket in its address, so its Referer repeats the ticket. In `deploy/` the error log gets the same filter, because Caddy logs a failed upstream request as a whole.

## 2026-12-05 — principal — server registration policy (resolved)

The deployment request below asked for a server setting because `FLOW_REGISTER_CIDRS` only sees the client address. That edge list stays an extra network gate. It is not the product policy, and it does not reopen a closed server.

Resolved on this branch:

- `FLOW_REGISTRATION=open` (the default) keeps today's behaviour: `POST /api/auth/register` creates an account.
- `FLOW_REGISTRATION=closed` answers that call with 403 and `注册已关闭`. Login and joining a meeting stay open. There is no invitation system.
- `GET /api/config/public` reports `registration` as `open` or `closed`. The login page hides sign-up when it is closed.
- An empty user table with `closed` refuses to start, unless both `FLOW_BOOTSTRAP_USERNAME` and `FLOW_BOOTSTRAP_PASSWORD` are set. Those create one ADMIN, once. They do nothing once any user exists: no second account, and no password reset. `./flow admin NAME` still grants ADMIN to an account that already exists.
- Any other value of `FLOW_REGISTRATION` refuses to start. `./flow check` rejects it before a container is created, and warns when closed registration is combined with a CIDR list or with no bootstrap account.

`deploy/docker-compose.yml` passes the three variables. `deploy/.env.example` and `deploy/README.md` describe them.

## 2026-12-04 — deployment and CI — the site address may carry its HTTPS port (applied; only `deploy/` files)

Need:
`FLOW_SITE_ADDRESS=192.168.1.50:8443` put the port into the Caddy site key, so Caddy listened on 8443 inside the container instead of 443 and the health check failed. The site key is now the host without its port, and `FLOW_HTTPS_PORT` is the host port Docker maps to 443. `FLOW_SITE_ADDRESS` in `backend`'s CORS and base URLs is unchanged.

Files: `deploy/Caddyfile.lan`, `deploy/Caddyfile.public`, `deploy/docker-compose.yml` (the web command sets `FLOW_SITE_HOST`).

## 2026-12-05 — principal — member broadcast is canonical; meeting-ended is only from the SFU

Need:
Qwen should treat a meeting end as real only when the SFU itself sent it. Do not change `frontend/` on this branch. The server change is on `feat/capstone-control-plane`.

Why the current contract is not enough:
A member could send `{"type":"broadcast","data":{"type":"meeting-ended","Type":"chat"}}`. Go's `encoding/json` matched `Type` to the allowlist and the SFU forwarded the original object. The browser reads `data.type` with case-sensitive keys and took the path that stops reconnect, calls `cleanup()`, and leaves. The page still does that for any broadcast whose `data.type` is `meeting-ended`. The server fix stops the relay. The client check below is the second line, so a later relay bug cannot revive it.

What the SFU does now:

- A member `broadcast` is parsed as one JSON object. Duplicate keys are rejected. Two keys that differ only by case are rejected. Unknown fields are rejected. The original object is not forwarded.
- The relayed envelope is `{"type":"broadcast","from":"<admitted peer id>","data":<canonical object>}`. `from` is the SFU peer id. A `from` the client put on the message is discarded.
- Allowed `data` shapes, and nothing else:
  - `mute`, `unmute`, `screen-share-start`, `screen-share-stop`: `{"type":"<that exact string>"}`.
  - `chat`: `type` plus optional `message` and optional `text`, each a string of at most 2000 characters. The current page reads `message`. The signaling test also sends `text`. Both are kept when present.
  - `anno-start`: `type`, `id` (string, 1–80), optional `color` (string, at most 32).
  - `anno-points`: `type`, `id`, `points` (array of `[x, y]` finite numbers, at most 256 points).
  - `anno-end`: `type`, `id`.
  - `anno-clear`: `type` only.
- Anything else, including `meeting-ended`, a different `anno-*`, a raw body over 16 KiB, or a non-object, is not relayed. The sender gets `broadcast type is not allowed`.
- When Spring closes the room, the SFU emits one broadcast with no `from`:

```json
{"type":"broadcast","data":{"type":"meeting-ended","source":"sfu"}}
```

`source` is exactly `sfu`. Members cannot set it: it is not on the member allowlist, and the SFU writes this object itself.

What Qwen should do in `frontend/`:

- Keep handling chat, mute, unmute, screen share, and the four `anno-*` messages as today.
- Run the meeting-end path only when all of these hold: the envelope type is `broadcast`, `from` is missing or empty, `data.type` is exactly `meeting-ended`, `data.source` is exactly `sfu`, and `data` has no other fields. A broadcast that has a peer `from`, or that lacks `source`, is not a meeting end. Do not `cleanup()`, do not navigate home, and do not call leave because of it.
- `POST /api/auth/register` and `POST /api/auth/login` may now answer `429` with `{"code":429,"message":"尝试过多，请稍后再试","data":null}`. Closed registration is still `403` and `注册已关闭`, including when the caller is also over the limit. No new client field.

Files that would change on the client branch: `frontend/src/utils/sfu-client.js` and `frontend/src/views/MeetingPage.vue` only for the meeting-end check, and the register/login error text if it does not already show `message`. This branch does not edit those files.

## 2026-12-05 — principal — login and registration limits key off a trusted client address

The rate-limit source is not the raw `X-Forwarded-For` header. It is the immediate TCP peer, unless that peer is in `FLOW_TRUSTED_PROXIES` (the application default is `127.0.0.1/32,::1/128,172.16.0.0/12`). Only then is the header walked from the right, skipping trusted hops. A direct client cannot choose another bucket by sending the header.

On the Compose path that default is not enough. `SERVER_FORWARD_HEADERS_STRATEGY=native` installs Tomcat's `RemoteIpValve`, whose default `internal-proxies` matches every private address, including `172.16.0.0/12`. This computer's LAN address is `172.26.57.232`, so the valve would treat the phone as a proxy and accept an address the phone put on the left of the header. Compose therefore pins the network to `10.221.0.0/24` and sets both `FLOW_TRUSTED_PROXIES` and `server.tomcat.remoteip.internal-proxies` to that range. Caddy is the only trusted hop. A client on the LAN is the rightmost untrusted hop, and a forged hop to its left is ignored. The loopback Spring port is not in that range, so a header sent there is ignored too.

## 2026-12-05 — cross-platform (Qwen) — RC2 client fixes landed; three items for the owning sessions

Need:
RC2 (client privacy and media lifecycle) is fixed on `feat/cross-platform` (`7c4e169`), touching only `frontend/` and `docs/client/`. Three findings reached files that session does not own.

1. **SFU broadcast payload normalization (F1). Closed.** The server side is `ba63da7`: a member broadcast is re-encoded from an allowlist, duplicate keys and case-aliased keys are rejected, and `meeting-ended` is not relayed. The server close is the object in the section above. Qwen's `17b4d0f` ignored the message when `from` was present. The integration adds the rest of the client check: `data.source` is `sfu` and `data` has no other field. The failing baseline stays in `frontend/test/xplat/evidence/rc2-baseline/ended-defense.json`.

2. **`deploy/test/device-checklist.md` camera acceptance (F8). Closed** by `fee2846` on `feat/deployment-ci`, merged here. The checklist accepts voice and a screen shared from a computer. It does not require a camera. `docs/client/acceptance.md` on this branch already compares the root fingerprint before install, and it no longer treats automatic simulcast layer selection as an acceptance condition.

3. **`docs/product/rc1.md` WebKit cell wording (F11). Closed.** The sentence now says four WebKit layout cells in the eight-cell matrix (four Chromium and four WebKit), plus `media/webkit` on `6cdf483`. The evidence files from that run are unchanged.

Branch evidence, not a substitute for the joint run: on 8180/7200/3100/4173 and `flow_cross_platform`, gate/share-lifecycle 17/17, gate/mic-retry 10/10, gate/ended-defense 6/6, and the 23-cell matrix in `frontend/test/xplat/evidence/matrix.json`.

## 2026-12-05 — deployment and CI — the client acceptance text trusts the root before it checks it, and expects what the product does not promise (closed)

Need:
`docs/client/acceptance.md` is what a client acceptance is signed against. Two of its lines contradict the deployment and the product. The files of `deploy/` were corrected for this on 2026-12-05 (RC2, `deploy/README.md`, `deploy/test/device-checklist.md`); the client file belongs to another session and is not edited here.

Why the current contract is not enough:

- `docs/client/acceptance.md:25` says "先安装 `flow-root.crt`，再对照指纹": install first, compare the fingerprint afterwards. The file is downloaded over plain HTTP, and a root that is installed trusts whoever handed it out for every HTTPS site the device opens. The order has to be the other way round, as `deploy/README.md` says ("Compare before installing") and section 2 of `deploy/test/device-checklist.md`: `./flow ca` prints the SHA-256 of the file, the downloaded file is compared with it on the device (or copied to the host for `./flow ca --verify FILE`), and only an equal hash is installed. A different hash is a stop, not a retry.
- `docs/client/acceptance.md:135` (row 4.14) expects "simulcast 按网络选层". The deployment makes no such promise, and the RC1 call evidence (`docs/deployment-evidence/e2e-https/`) shows audio flowing, not a layer chosen by network. An acceptance that looks for it fails a working client or passes on a guess. The client session states what the client does (one layer, or several with a rule that can be observed in `chrome://webrtc-internals`), and the row follows that.
- The deployment checklist asked for the camera and for two-way video (its old rows 2, 3, 4 and 6). Flow is a voice product with screen sharing: the client asks for the microphone when a meeting starts (`initLocalStream(videoEnabled = false, audioEnabled = true)` in `frontend/src/utils/sfu-client.js`), and a phone does not start a screen share (a product decision, and Safari on iOS before version 27 has no `getDisplayMedia`). The checklist now accepts a camera as optional and checks voice, a screen shared from a computer and watched on a phone, annotation, and reconnect. A video requirement in `docs/client/acceptance.md` should say the same, or be marked as optional.

Closed on this merge. `docs/client/acceptance.md` from `feat/cross-platform` compares the SHA-256 of the root before it is installed, and row 4.14 no longer expects a layer chosen by the network. The deployment checklist from `fee2846` treats a camera as optional and checks voice, a screen shared from a computer, annotation, and reconnect. Nothing further in `deploy/` waits on this request.

## 2026-12-05 — deployment and CI — an application account of its own for MySQL (open: B1, not in RC2)

Need:
the application connects to MySQL as `root` (`DB_USERNAME: root` in `deploy/docker-compose.yml`): the account whose password is `DB_PASSWORD`, which is `MYSQL_ROOT_PASSWORD` as well. A flaw in one statement of the application, or the password taken from the Spring container, is then the root of the database server. The review of RC1 (B1) asked for an account of the application's own, with the effect on existing deployments weighed first.

Why nothing was changed in RC2:
an existing server has no such account. It has to be made and granted by hand with root, in a running server, and that changes who may write in a user's database: not for this round to do on its own. The application must not get the account before it exists (Spring would not start), and the helper needs root for dumps, `<db>_restore_incoming`, `<db>_before_restore` and `./flow admin`. The evaluation, with what the application was seen to send to MySQL, is in `docs/deployment.md` ("B1").

The proposal, opt-in:

- Two optional keys in `.env`: `DB_APP_USER`, `DB_APP_PASSWORD`. Empty, the application connects as root, as now.
- `deploy/docker-compose.yml` passes `DB_USERNAME: ${DB_APP_USER:-root}` and the matching password to Spring. No file of `backend/` changes: `application.yml` reads `DB_USERNAME` and `DB_PASSWORD` from the environment already.
- A helper command makes the account with root, sets its password and grants on `DB_NAME`: `SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES`. The last four are for the schema patch at start (`CREATE TABLE IF NOT EXISTS`, `ALTER TABLE ... ADD COLUMN`).
- The order on an existing deployment: the two keys, the command, `./flow up`. Going back is removing the two keys.

Files that would change:
`deploy/docker-compose.yml`, `deploy/flow`, `deploy/.env.example`, `deploy/README.md`, `deploy/test/hardening.sh`. None of `backend/`.

Before it is made:
the general log of a whole meeting, of the admin page and of an upgrade that brings a schema patch, with the application on an account that has exactly those grants. What was recorded so far is a start and six requests (`app-statements.txt` in the evidence of RC2), so the list is what was seen, not a proof that it is complete. A statement refused for a missing grant is an error in Spring's log, and reading that log is the backend session's.

This stays open after the RC2 integration. Do not create the account, and do not change `DB_USERNAME`, until that log is taken and the grants are agreed. The application keeps connecting as root.

Status on 2026-12-06, from RC2.1:
the layout without Docker (`deploy/native/`) runs on such an account from its first day: `flow_public`, the eight privileges above, on MySQL 5.7.43 of the public host. The schema import and a whole meeting ran on it (register, login, a private room, tickets, a call, a reconnect, the handover of the host, the end, the history), and no statement was refused: the only ERROR lines of the day are the malformed registrations of the entry below (`docs/deployment.md`, RC2.1; `after-calls.txt` in its evidence). Still unrun: the admin page in a browser, and an upgrade that brings a schema patch. The compose deployment still connects as root, and the entry stays open until those two are seen.

Status on 2026-12-07, from RC3.0:
an upgrade that brings a schema patch has run on the account. On the public host, `schema.sql` of `90f224a` was imported as `flow_public` and created the table `media_grant`; `SchemaPatch` then added eight columns at the start of the new release. No statement was refused: the journal of the new release has 0 ERROR lines after the upgrade and after the checks (`docs/deployment.md`, RC3.0). Still unrun: the admin page in a browser, which the smoke script read on the loopback only. The compose deployment still connects as root, and the entry stays open until that is seen.

## 2026-12-06 — deployment and CI — a register request whose body is not JSON is answered 400, not 500 (resolved at `90f224a`; seen on the public host on 2026-12-07)

Need:
`POST /api/auth/register` answers a body that is not JSON with 500 "服务器错误" and logs `HttpMessageNotReadableException` at ERROR. On the public host it happened twelve times on 2026-12-06, every one from the acceptance script of the deployment before its own fix (bash 3.2 of macOS sent a body that was not JSON): those are the twelve 500s of the access log and the twelve ERROR lines of the journal, and there is no other error of the day (`docs/deployment-evidence/2026-12-06-public/after-calls.txt`).

Why the current contract is not enough:
a client that sends a malformed body is told that the server failed, and the operator gets an ERROR line for a client's mistake. Any scanner that posts to the path writes the same line, so an ERROR count of the journal cannot be read as "the service failed". 400 with a message is what the path answers for its other refusals ("用户名已存在", a short password), and the malformed body is one more of them.

Files that would change:
`backend/src/main/java/com/txhy/meeting/config/GlobalExceptionHandler.java`: a handler for `HttpMessageNotReadableException` beside the two it has, so that it stops falling through to the one for `Exception`. And a test in `backend/src/test`. No file of `frontend/`, `sfu/` or `deploy/`. The release on the public host (`bb529b84`) was not rebuilt for it.

For whoever cleans the public database, a count and not a change:
the acceptance and call scripts registered 28 throwaway accounts on 2026-12-06 (`user` has 29 rows: the admin and 28), 11 rooms, 33 tickets and 90 audit events. They are inert. None was deleted: deleting rows of the live database was not asked for. On 2026-12-07 the checks of the upgrade to `90f224a` added 21 accounts and 13 rooms (`user` has 52 rows, `meeting_room` 26, `admission_ticket` 60 and `audit_event` 265 at 02:06:24 CST). Four of those rooms were left unended by the first runs of the new call script and were ended by the application's reconciler, not by the script (`docs/deployment.md`, RC3.0).

Status on 2026-12-07:
on the public host, the release `90f224a` answers 400 "参数不合法" to a body that does not parse and to no body (`docs/deployment-evidence/2026-12-07-public-rc3/register-not-json.txt`). The journal writes one WARN line, `unreadable body`, for each such request, and no ERROR line (`after-calls-5.txt` in the same directory). Nothing waits on this request.

## 2026-12-06 — principal — hosted floor and screen grants (for Qwen, do not edit frontend here)

Need:
a hosted meeting has one audio publisher and one screen publisher. The two grants are independent. An open meeting stays the meeting that ships today. The full contract, error codes and the migration order are in `docs/product/floor-control.md`. This branch does not edit `frontend/`.

What Qwen should do, and only when `mode` is `hosted`:

- Read `mode` from `GET /api/meeting/room/{roomId}` and from the floor snapshot. Omitted on create still means `open`. Do not send `hosted` until this server and the SFU that enforces grants are both deployed. The public site is still RC2.1 and must keep working as an open meeting.
- Do not call `getUserMedia` and do not add an audio send track until `you.holdsFloor` is true and the person turns the microphone on. A grant is not a remote unmute.
- Do not call `getDisplayMedia` until `you.holdsScreen` is true and the person starts the share. A screen grant is not a capture.
- Audio that rides along with a screen capture is audio. It needs the floor as well.
- `mute` and `unmute` stay member broadcasts. They do not grant or revoke the floor.
- After a broadcast whose envelope has no `from`, `data.type` is `floor-state`, `data.source` is `sfu`, and `data` has only `type`, `source`, `mode`, `floorParticipantId`, `floorGen`, `screenParticipantId`, `screenGen`, refetch `GET /api/meeting/{roomId}/floor`. A `floor-state` is not a meeting end.
- Hands and screen requests are on that GET. The broadcast does not list them.
- The actor can trust the HTTP body of the call they just made. `mediaApplied: false` means the SFU has not caught up yet. Publishing in that gap is dropped, not doubled.
- Host buttons: grant, deny, revoke, for floor and for screen. A member raises a hand or requests the screen, cancels either, and the holder may yield, with or without a `participantId`.
- Do not raise `maxParticipants`. The API still accepts 2–50. 50 is not a capacity result.

`POST /api/auth/register` and every other JSON endpoint now answer a body that is not JSON with 400 `参数不合法`, logged at warn, not 500. No new client field.

## 2026-12-06 — cross-platform (Qwen) — the SFU stalls a subscriber's decoder when it switches simulcast layers (SFU continuity fix landed; client multi-layer still off pending decode re-run)

Need:
RC3 screen-share quality (client subjective 30/100) was measured layer by layer on the isolated stack (8180/7200/3100, `flow_cross_platform`). The capture and encode side is healthy: the sharer encodes all three simulcast layers at the intended resolution and frame rate. The loss is in the SFU's per-subscriber layer switch: the viewer's decoder freezes on a low layer, or forwarding stops altogether, so the full-resolution layer never reaches the screen. This is the "SFU normalization" item still open from RC2; the client cannot fix it from `frontend/`.

Evidence (baseline, before any client change; `frontend/test/xplat/evidence/rc3-baseline/share-quality-*.json`, screenshots `docs/client/evidence/rc3-quality/baseline-*.png`):

- `canvas-1080-static-desktop`: sharer outbound f=1920×1080@11.6fps/2913kbps, h=960×540, q=480×270, all active. Viewer inbound: one ssrc, frameWidth×frameHeight stuck at 960×540, framesDecoded=4, fps=0, but kbps=2914 — the bytes of the f layer arrive while the decoder stays frozen on the h layer's dimensions. `reachedFullLayer=false` after 15s.
- `canvas-1080-motion-desktop`: sharer f=1920×1080@29.6fps/2482kbps. Viewer inbound stuck at 480×270, framesDecoded=2, fps=0, kbps=0 — forwarding stopped on the lowest layer.
- `canvas-1440-static-desktop`: sharer f=2560×1440@15.1fps. Viewer inbound stuck at 640×360, framesDecoded=10, fps=0, kbps=0.

Why the current contract is not enough:
`sfu/internal/router/router.go` keeps one `TrackLocalStaticRTP` per subscription and pumps raw packets from whichever layer the subscription selects (`forwardLayerLoop`, `sub.local.WriteRTP(pkt)`). Each simulcast layer has its own SSRC and its own sequence/timestamp space. When `upgradeUnpinned` or `SetLayer` moves a subscription to another layer, the packets written into that one local track change SSRC and jump sequence/timestamp, with no rewrite to the subscription's negotiated SSRC and no continuity across the switch. A decoder bound to one SSRC and one sequence space stalls on the change — exactly the frozen-dimensions / kbps-but-no-decode case above. The PLI nudge on switch (`pliToPublisher`) asks for a keyframe on the new layer but does not repair the SSRC/sequence discontinuity, so the keyframe arrives on a stream the subscriber's decoder is no longer following. The kbps=0 cases are a second symptom of the same per-subscription layer handling: the subscription ends up forwarding nothing while the publisher keeps encoding all layers.

What the client did meanwhile (a workaround, not a fix):
screen share is published as a single full-resolution layer (no simulcast) so there is no switch to stall on — `frontend/src/utils/sfu-client.js` (`publish`, `replaceVideoTrack`, `SCREEN_SHARE_PROFILES`). After this, all four measured variants reach the full capture layer in 2–4ms with live forwarding (`frontend/test/xplat/evidence/share-quality-*.json`, `docs/client/evidence/rc3-quality/after-*.png`). This buys clarity for the presenter's content but gives up adaptive layer selection, which the 200–300-participant capacity goal needs. Simulcast still has to work.

Files that would change (the SFU owner's, not this session's):
`sfu/internal/router/router.go`: present one continuous RTP stream per subscription regardless of the feeding layer — rewrite each forwarded packet's SSRC to the subscription's local-track SSRC, and keep per-subscription sequence/timestamp continuity (or switch only on a keyframe boundary with a monotonic rewrite) so a layer change is invisible to the decoder; and make the kbps=0 path forward the selected layer rather than stall. A Go test in `sfu/internal/router` that subscribes, switches layers, and asserts the subscriber's inbound framesDecoded keeps climbing and frameWidth reaches the new layer. No file of `frontend/`, `backend/` or `deploy/` is touched by this request.

Closure (2026-12-06, merged `d3c026f`): the SFU owner landed the continuity fix (`sfu/internal/router/continuity.go` + `continuity_test.go`, commit `0faa2e4`) — one sequence/timestamp/VP8 picture-id across a layer change, forwarding withheld until a keyframe; see the principal's note "simulcast layer switch, what was and was not fixed" below. NACK is still not forwarded. The client keeps the single full-resolution publish (no simulcast) unchanged. The browser-decode probe that froze at 960×540 / 480×270 / 640×360 has NOT been re-run against this SFU, so multi-layer publish stays OFF until that probe shows `framesDecoded` climbing and `frameWidth` reaching the new layer. This request is addressed on the SFU side; client re-validation remains pending and is not claimed as done.

## 2026-12-06 — cross-platform (Qwen) — runtime meeting-mode switch: a proposed REST contract (implemented by the backend owner and verified end-to-end by the client)

Need:
RC3 §2 asks the host to switch a live meeting between 自由讨论 (`open`) and 主持会议 (`hosted`) at any time, without rejoining and without a second page. The delivered floor-control contract (`docs/product/floor-control.md`) makes `mode` immutable after create; `CreateRoomRequest.mode` is the only way to set it. Create-time mode is wired and verified end-to-end on the isolated stack (8180/7200/3100, `flow_cross_platform`): a hosted room admits listen-only members, grants/denies/revokes/yields floor and screen independently, member grant is 403, and an open room answers hosted mutations 409. What is missing is the runtime switch.

Why the current contract was not enough (at the time of writing — now superseded, see Closure):
`POST /api/meeting/{roomId}/mode` did not exist. On the then-merged backend it answered 500 `服务器错误` (verified 2026-12-06, isolated stack) — the path was unmapped, not a working switch. No delivered endpoint changed a live room's mode, and re-creating the room would drop every participant, which §2 forbids. The client therefore implemented the switch against the proposal below and surfaced the server's refusal honestly (a toast carrying the server message); it did not fake success and did not assume the server accepts.

Proposed contract (for the backend owner to confirm or amend — the client follows whatever is agreed):
- `POST /api/meeting/{roomId}/mode`, body `{ "mode": "open" | "hosted" }`. Host-only (403 otherwise), 404 会议室不存在, 400 参数不合法 for any other value, 409 会议已结束. Rate-limited with the other floor mutations.
- Idempotent: switching to the current mode is a no-op that returns the current snapshot, not an error.
- Response: the updated `FloorView` (same shape as `GET floor`), so the actor trusts the HTTP body and `mode` reflects the new value.
- To `hosted`: please state whether floor/screen start empty (no holder) or carry over the current publishers. The client re-fetches `GET floor` and stops local capture if `you.holdsFloor`/`you.holdsScreen` became false; it never auto-opens a mic or capture on a grant.
- To `open`: please state whether grants are cleared. The client restores the free-discussion mic/share path for everyone.
- Broadcast: the same envelope as a grant change — no `from`, `data.type='floor-state'`, `data.source='sfu'`, carrying the new `mode` and holder/gen fields — so every client re-fetches `GET floor`. Members must not be able to send it.
- SFU: `MediaPolicy` must follow the new mode (hosted → only floor/screen holders publish; open → everyone). Please confirm the SFU re-evaluates `Allows` for existing subscriptions on a mode change, or whether a re-subscribe is needed.

Files that would change (the backend/SFU owner's, not this session's):
`backend/.../MeetingController.java` + `FloorService.java` (the mode mutation, host check, broadcast) and `sfu/internal/router/policy.go` (mode re-evaluation). Client side, already done against this proposal: `frontend/src/stores/meeting.js` (`setRoomMode`), `frontend/src/views/MeetingPage.vue` (host mode entry in the 发言权 drawer, `switchMode`, honest error surfacing), `frontend/src/views/HomePage.vue` (create-time picker). No file of `backend/`, `sfu/` or `deploy/` is touched by this session.

Closure (2026-12-06, merged `d3c026f`): the backend owner implemented the endpoint (`FloorController.switchMode` → `FloorService.switchMode`, server commit `c1124e0`) with the agreed shape — host-only 403 `只有主持人可以批准或撤销`, 400 `参数不合法`, idempotent no-op, `modeGen`/`floorGen`/`screenGen` all +1 per switch, open→hosted reuses the current speaker else the in-room host, hosted→open never auto-opens a mic, and a 409 `自由讨论已验证的人数上限是 20，当前房间不能切回` above the verified free-discussion capacity. The full rules live in `docs/product/floor-control.md`; the principal's note "the host can switch open and hosted while the room stays up" below carries the client instructions. The client wiring was completed and VERIFIED end-to-end this round on the isolated stack (8180/7200/3100, `flow_cross_platform`): `frontend/test/xplat/probes/probe-mode-switch.js` now asserts the REAL runtime switch (the obsolete honest-500 check was removed) — 27/27 PASS, `MODE_SWITCH_PASS`, evidence `frontend/test/xplat/evidence/mode-switch.json`. Covered: create-time picker (distinct evidence) vs runtime open→hosted→open with no rejoin and stable room/roster/host identity; monotonic gens; non-holder send tracks stopped on open→hosted while the reused speaker continues; no auto-mic on hosted→open and explicit user re-establish (host inbound audio bytes > 0); member 403 and no member mode entry; hosted reconnect preserves the snapshot with no auto-capture; non-holder screen share stops on hosted; `mediaApplied=false` renders the honest `策略同步中` toast/warn and converges once the media layer confirms (simulated SFU lag on a real switch); capacity 409 keeps the room hosted. Client edits this round: `MeetingPage.vue` gen-ordering guard on `floor-state`, mode-transition media reconcile (`watch(isHosted)`), open-mode mic re-establish (`openMicFromStopped`), host mode entry reachable from open mode, and the `策略同步中：媒体限制尚未生效` warn. Status: create-time AND runtime switch both verified; this request is closed.

## 2026-12-06 — principal — the host can switch open and hosted while the room stays up

Need:
`POST /api/meeting/{roomId}/mode` with `{"mode":"open"|"hosted"}`. Optional `floorParticipantId` and `screenParticipantId` are used only when switching to hosted. The full rules are in `docs/product/floor-control.md`. This branch still does not edit `frontend/`.

What Qwen should do:

- The host gets one control that calls that endpoint. Do not create a room and do not make people rejoin.
- On `floor-state`, if `floorGen` or `screenGen` is older than the snapshot already shown, ignore it. Then GET `/floor` as before. `modeGen` on the GET is the mode's own counter.
- open → hosted: stop sending audio unless `you.holdsFloor`, and stop sending video unless `you.holdsScreen`. The server drops the rest.
- hosted → open: do not call `getUserMedia` because the mode changed. A microphone starts only from the user's own action. Someone who was already sending may keep that sender.
- A 409 `自由讨论已验证的人数上限是 20，当前房间不能切回` means the room stays hosted. Do not retry by creating another room.
- Keep the single full-resolution screen publish. Do not turn simulcast back on. The SFU now keeps one sequence and one VP8 picture id across a layer change and waits for a keyframe, which is covered by `sfu/internal/router/continuity_test.go`. The browser decode that froze at 960×540 / 480×270 / 640×360 (`docs/client/evidence/rc3-quality/` on `feat/cross-platform`, `00b118d`) has not been re-run against this SFU. Until that probe shows `framesDecoded` still climbing and `frameWidth` reaching the new layer, multi-layer publish stays off.

## 2026-12-06 — principal — simulcast layer switch, what was and was not fixed

The failure Qwen measured is real: one subscriber SSRC, the high layer's bytes arriving, and the decoder stuck on the previous layer's dimensions. Pion already rewrites SSRC and payload type in `TrackLocalStaticRTP.writeRTP`. The SFU was still writing each layer's own sequence, timestamp and VP8 picture id into that one track. A switch now continues those three, and a VP8 packet that has a picture id is not forwarded on the new layer until it is a keyframe. Packets with no picture id, which is what `TestSimulcastLayerForward` sends, still switch immediately so that probe is unchanged. NACK is still not forwarded: a rewritten sequence would have to be mapped back to the publisher's sequence first, and that mapping is not in this change.

## 2026-12-07 — deployment and CI — the Spring unit reads `failed` after a stop that went well (resolved in the repository template; the host unit is unchanged)

Need:
`deploy/native/flow-public-spring.service` lists no exit status as a clean one. When `systemctl stop` sends SIGTERM, the application shuts down gracefully and the Java process leaves with status 143, so systemd writes `Main process exited, code=exited, status=143/n/a` and `Failed with result 'exit-code'`, and the unit reads `failed` until the next start. It was seen on the public host on 2026-12-07 at 01:34:04 CST, at the first stop of the unit since the host was set up, during the upgrade to `90f224a`: `Graceful shutdown complete` and the closing of the connection pool come before the exit, and the unit was `active` with `Result=success` nine seconds after the start (`docs/deployment-evidence/2026-12-07-public-rc3/stop-look.txt`, and `upgrade.txt` in the same directory). The restart policy plays no part: a stop by `systemctl` does not start the service again.

Why the current contract is not enough:
`systemctl is-failed flow-public-spring.service` says `failed` after every planned stop, so `systemctl --failed` on the host lists a service that stopped as it was asked to. The check of the upgrade script that asks for `inactive` after the stop fails on it, and the record of the upgrade has to explain a `failed` that is not a failure (`docs/deployment.md`, RC3.0).

Files that would change:
`deploy/native/flow-public-spring.service`: `SuccessExitStatus=143` under `[Service]`, and a `daemon-reload` on a host that already has the file. Nothing of `backend/`, `frontend/` or `sfu/`. Neither the file in the repository nor the one on the host was changed in the round that found this: the upgrade had just been made, and the unit was not to be reloaded behind it. Until the line is there, a planned stop of the Spring service reads `failed`.

Status on 2026-12-07, later the same day:
the repository unit now has `SuccessExitStatus=143`. Exit status 1 is still a failure, so `Restart=on-failure` still restarts a crash. `deploy/test/spring-unit.sh` reads the file and does not call `systemctl`. The unit installed on the public host was not reloaded in that pass, and the service was not restarted then.

Status on 2026-12-07, at the RC3.0.1 upgrade (12:09 CST):
the host unit was replaced with the repository file, `systemd-analyze verify` passed, and `daemon-reload` ran. `SuccessExitStatus` reads `143`. The stop in that upgrade was `inactive` / `success`. `docs/deployment.md`, RC3.0.1.

## 2026-12-07 — principal — free discussion cannot be opened past the verified 20

Need:
Creating an open room accepted `maxParticipants` 50, and joining used only that stored number. A hosted room of 25 could switch to open at 20 people and then take a 21st. The switch itself already refused the 21st person who was already inside. The other two paths did not.

What changed:
Config ceiling stays 2–50. Hosted rooms still use it, and an omitted size on hosted is 50. That 50 is the product support limit for hosted, not the local 200-listener measurement. Open create above 20 is 400 `自由讨论已验证的人数上限是 20`. Open join stops at 20 even when the stored maximum is higher. Switching back to hosted uses the stored maximum again. The home page sends 20 for open and 50 for hosted.

## 2026-12-07 — deployment and CI — test accounts are marked, and cleanup refuses the public database

Need:
Acceptance and call scripts leave accounts and rooms behind. On 2026-12-07 the public database had 52 users and 26 rooms. Nothing there was deleted.

What changed:
New test usernames match `^ft-[0-9a-z]{4,16}$`. `deploy/test/cleanup-marked.sh` deletes only those users and the rooms they host. A marked user who joined somebody else's room stays, and so does that room. Dry-run is the default. `--apply` also needs `FLOW_CLEANUP_APPLY=yes`. `flow_public`, `flow_capstone` and `txhy_meeting` are refused before a connection. The script was not run against the public database. Rows already there do not carry the marker.

## 2026-12-07 — principal — RC3.0 is on the public host; RC3.1 is not in this branch

`90f224a` is what `https://flow.plainlist.space` ran from 01:37 CST. `feat/rc3-media-engine` at `0d2f676` is still separate. It was not merged and not deployed. Rollback of the application onto the added columns was checked on a throwaway MySQL 5.7 (`docs/capstone/evidence/rc3-rollback-mysql57/result.txt`), not on the public database.

## 2026-12-07 — principal — RC3.0.1 is on the public host

`9dd6d7e45c40d15ee61d1d1e4107eb72724a1486` is what `https://flow.plainlist.space` runs since 12:10:07 CST. `18ec49e` is not in it. `90f224a` stays on the host for a rollback. The record is `docs/deployment.md`, RC3.0.1. The operating-system screen picker, an IDE or a slide deck, and Android viewing are still for a person on a device.

## 2026-12-07 — Qwen (cross-platform) — the screen-share client fix touched sfu-client.js (principal-owned)

Need:
RC3.0 failed on first real use. A hosted member who has not opened a mic has `localStream === null`, and `replaceVideoTrack` published with `streams: [this.localStream]`, so `addTransceiver` threw the native `Failed to convert value to 'MediaStream'` — screen share was impossible without a mic. Separately, a host alone in a hosted room had to request share and approve their own request.

What changed (frontend only; no backend, sfu, or contract change):
`frontend/src/utils/sfu-client.js`: `replaceVideoTrack` builds a real `MediaStream` when `localStream` is null, stops and removes the old video track, adds the new one; `startScreenShare` gains a `publish` flag (capture inside the user gesture, publish after the self-grant) and releases every capture track on failure. One full-resolution layer is kept; simulcast is NOT turned on. `frontend/src/views/MeetingPage.vue`: the host self-grant reuses the frozen `floor/grant` and `screen/grant` with `participantId = self` (grant-to-self is already legal — `requireHost + requireActive`, no self-exclusion), so no endpoint or transaction semantics changed; capture stays in the gesture and a grant never auto-opens a device; `onShareButton` defers the start/stop decision into the share queue so a rapid double-click is start→stop, not two starts.

Why this is in changes.md:
The session boundary listed `sfu-client.js` as principal-owned. The user's P0 emergency required the `replaceVideoTrack` fix and the handoff note ceded `frontend/src/**` to this session during the baseline, so there was no concurrent edit. Flagging it so the principal reconciles `replaceVideoTrack` / `startScreenShare` against the simulcast / continuity work when integrating — the single-layer publish and the renegotiation path are unchanged in intent.

Files that would change:
Nothing further is asked of the principal. The change is on `feat/cross-platform` at `1398490` (P0 `337713e`, invite `10db3d5`, walk `38d1f05`, toggle determinism `c13dd19`, evidence `1398490`). Acceptance: 30/30 browser matrix, control-plane 13/13, mobile history/admin 5/5, diagnostics unit 7/7, `vite build` ok. P0 native-crash RED at `frontend/test/xplat/evidence/red/share-no-mic.json`. Not verified: the real OS `getDisplayMedia` picker (manual gate), physical iPhone/Safari (webkit here is playwright WebKit), subjective 60/75. Simulcast stays off.

Integrated on `feat/capstone-control-plane` by merge `436a972` (parents `af25a64` and `7a5523d`). `5e4944e` then drops the capture when the grant window aborts: a cancelled picker does not take the screen, a holder who arrived during the picker is not replaced, a second click in the queue stops, and leaving releases the track before `screen/grant`. `mediaApplied: false` still publishes. No new endpoint. Single-layer publish stays. `18ec49e` was not merged. The record is `docs/product/rc3.md`, section RC3.0.1.

## 2026-12-09 — B — meeting chat is directional and versioned

Need:
A can mount chat without editing this contract again. The full props, events, state, and socket rules are in `docs/collab/contracts/b-chat-contract.md`.

Why the current contract is not enough:
`canonicalMemberBroadcast` still accepts only a public `chat` object with `message` and `text`. `handleBroadcast` fans that object out to every other peer. `SendRaw` still returns nil when the 256-slot signaling queue drops a frame. None of that can name a recipient, a client message id, or a failed enqueue.

What this branch adds:
A new client frame `type: "chat"` with `v: 1`. Direct text is queued only to the recipient's current admitted connection in the same room. `accepted` means the bytes were queued. `received` means that connection acked and the receipt was queued to the sender's current connection. `queue_full` and `recipient_left` are separate failures. An old server that answers `unknown message type: chat` does not cause the client to resend the private text as a room broadcast. `MeetingPage.vue` is intentionally unchanged.

Files that would change:
A wires `ChatPanel` and the `SFUClient` chat callbacks in `MeetingPage.vue` using the example in the contract. No other session should edit `sfu/internal/sfu/chat.go`, `frontend/src/components/ChatPanel.vue`, or `frontend/src/utils/chat-state.js` while this branch is open.

```
## YYYY-MM-DD — author — title
Need:
Why the current contract is not enough:
Files that would change:
```