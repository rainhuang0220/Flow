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

## 2026-12-05 — deployment and CI — the client acceptance text trusts the root before it checks it, and expects what the product does not promise (open)

Need:
`docs/client/acceptance.md` is what a client acceptance is signed against. Two of its lines contradict the deployment and the product. The files of `deploy/` were corrected for this on 2026-12-05 (RC2, `deploy/README.md`, `deploy/test/device-checklist.md`); the client file belongs to another session and is not edited here.

Why the current contract is not enough:

- `docs/client/acceptance.md:25` says "先安装 `flow-root.crt`，再对照指纹": install first, compare the fingerprint afterwards. The file is downloaded over plain HTTP, and a root that is installed trusts whoever handed it out for every HTTPS site the device opens. The order has to be the other way round, as `deploy/README.md` says ("Compare before installing") and section 2 of `deploy/test/device-checklist.md`: `./flow ca` prints the SHA-256 of the file, the downloaded file is compared with it on the device (or copied to the host for `./flow ca --verify FILE`), and only an equal hash is installed. A different hash is a stop, not a retry.
- `docs/client/acceptance.md:135` (row 4.14) expects "simulcast 按网络选层". The deployment makes no such promise, and the RC1 call evidence (`docs/deployment-evidence/e2e-https/`) shows audio flowing, not a layer chosen by network. An acceptance that looks for it fails a working client or passes on a guess. The client session states what the client does (one layer, or several with a rule that can be observed in `chrome://webrtc-internals`), and the row follows that.
- The deployment checklist asked for the camera and for two-way video (its old rows 2, 3, 4 and 6). Flow is a voice product with screen sharing: the client asks for the microphone when a meeting starts (`initLocalStream(videoEnabled = false, audioEnabled = true)` in `frontend/src/utils/sfu-client.js`), and a phone does not start a screen share (a product decision, and Safari on iOS before version 27 has no `getDisplayMedia`). The checklist now accepts a camera as optional and checks voice, a screen shared from a computer and watched on a phone, annotation, and reconnect. A video requirement in `docs/client/acceptance.md` should say the same, or be marked as optional.

Files that would change:
`docs/client/acceptance.md` (line 25, line 135, and any step that requires two-way video). Nothing in `deploy/` waits for it.

## 2026-12-05 — deployment and CI — an application account of its own for MySQL (open: a proposal; nothing changes until it is agreed)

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

```
## YYYY-MM-DD — author — title
Need:
Why the current contract is not enough:
Files that would change:
```