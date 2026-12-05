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

## 2026-12-05 — cross-platform (Qwen) — RC2 client fixes landed; three items for the owning sessions

Need:
RC2 (client privacy & media lifecycle) is fixed on `feat/cross-platform`, touching only `frontend/` and `docs/client/`. Three findings reach files this session does not own. They are feedback, not edits.

1. **SFU broadcast payload normalization (Grok; the primary fix for F1).**
   `allowedBroadcast` unmarshals into `struct{ Type string \`json:"type"\` }`. Go's `encoding/json` is case-insensitive and last-key-wins, so `{"type":"meeting-ended","Type":"chat"}` passes the whitelist while the browser reads `data.type="meeting-ended"`. Mechanically reproduced: `frontend/test/xplat/evidence/rc2-baseline/ended-defense.json` (the victim's meeting was torn down by an ordinary participant). The client defense has landed: `meeting-ended` is ignored when `from` is present, and the server room-close notification carries no `from` (`peer.SendJSON`), which `handleBroadcast` always overwrites with the sender peer ID. **SFU remains the primary authority boundary.** Please normalize the forwarded payload (re-marshal from the parsed struct, or reject duplicate/case-variant keys) so future non-browser consumers of the same broadcast are not exposed. Files that would change: `sfu/internal/sfu/sfu.go` (`handleBroadcast` / `allowedBroadcast`). No envelope or protocol change is needed.

2. **`deploy/test/device-checklist.md` camera acceptance (GLM; F8).**
   Section 3 rows 2–4 expect "A meeting page with your camera", "The phone asks for the camera and the microphone", "the video moves both ways". Flow is voice + screen-share first with a **no-camera product decision** (`docs/frontend-design.md`); there is no camera UI to accept. Please reword to microphone + screen-share viewing. The fingerprint-before-install order in that file is already correct (lines 98 and 229) — nothing to change there. `docs/client/acceptance.md` had the wrong order and is fixed on this branch, together with the removal of the unproven "simulcast auto network layer selection" condition (the client has no `setLayer` caller; layer selection is the manual v1.1 protocol only).

3. **`docs/product/rc1.md` WebKit cell wording (Grok; F11/C4).**
   Line 79 says "the matrix's eight WebKit layout cells". The layout matrix is 8 cells **in total** = 4 Chromium + 4 WebKit. The WebKit evidence is 4 layout cells + `media/webkit`. Please correct the count.

Client-side regressions on the isolated stack (8180/7200/3100/4173, db `flow_cross_platform`): gate/share-lifecycle 17/17, gate/mic-retry 10/10, gate/ended-defense 6/6; failing baselines archived in `evidence/rc2-baseline/`. The full 23-cell matrix rerun is recorded in `frontend/test/xplat/evidence/matrix.json`.

```
## YYYY-MM-DD — author — title
Need:
Why the current contract is not enough:
Files that would change:
```