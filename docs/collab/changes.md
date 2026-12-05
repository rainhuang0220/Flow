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

The rate-limit source is not the raw `X-Forwarded-For` header. It is the immediate TCP peer, unless that peer is in `FLOW_TRUSTED_PROXIES` (default `127.0.0.1/32,::1/128,172.16.0.0/12`). Only then is the header walked from the right, skipping trusted hops. A direct client cannot choose another bucket by sending the header. `SERVER_FORWARD_HEADERS_STRATEGY=native` may already have replaced the peer address; the application then uses that address and does not read the header again. No deploy file has to change for the default Compose network. Narrow the valve's `internal-proxies` only if Spring is reachable from a private address that is not Caddy.

## 2026-12-05 — cross-platform (Qwen) — RC2 client fixes landed; three items for the owning sessions

Need:
RC2 (client privacy and media lifecycle) is fixed on `feat/cross-platform` (`7c4e169`), touching only `frontend/` and `docs/client/`. Three findings reached files that session does not own.

1. **SFU broadcast payload normalization (F1). Closed** by `ba63da7` on this branch, before this merge. A member broadcast is re-encoded from an allowlist. Duplicate keys and case-aliased keys are rejected, and `meeting-ended` is not relayed. The server close is the object in the section above, with no `from` and `data.source` `sfu`. Qwen's client defense at `17b4d0f` ignores `meeting-ended` when `from` is present. It does not yet require `data.source`. That check is still open and is the next change on this branch. The failing baseline stays in `frontend/test/xplat/evidence/rc2-baseline/ended-defense.json`.

2. **`deploy/test/device-checklist.md` camera acceptance (F8). Open until `feat/deployment-ci` is merged.** The checklist on that branch is asked to accept voice and a screen shared from a computer, not a camera. `docs/client/acceptance.md` on this merge already compares the root fingerprint before install, and it no longer treats automatic simulcast layer selection as an acceptance condition.

3. **`docs/product/rc1.md` WebKit cell wording (F11). Open.** Line 79 says "the matrix's eight WebKit layout cells". The layout matrix is 8 cells in total: 4 Chromium and 4 WebKit. The WebKit evidence is those 4 layout cells plus `media/webkit`. The historical evidence files stay as they were. The sentence is corrected in a later commit.

Branch evidence, not a substitute for the joint run: on 8180/7200/3100/4173 and `flow_cross_platform`, gate/share-lifecycle 17/17, gate/mic-retry 10/10, gate/ended-defense 6/6, and the 23-cell matrix in `frontend/test/xplat/evidence/matrix.json`.

```
## YYYY-MM-DD — author — title
Need:
Why the current contract is not enough:
Files that would change:
```