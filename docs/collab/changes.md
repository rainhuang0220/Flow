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
- Cross-platform, `95c3e64` on `feat/cross-platform`: the same guard blocked `flow_cross_platform`, and the request asked for a third hard-coded name. The configuration replaces that edit. When that branch takes this baseline, keep this section and drop the hard-coded snippet. `docs/collab/changes.md` will conflict; take this resolution.

## 2026-12-04 — cross-platform client — isolated Spring needs `flow_cross_platform` on the schema-patch allowlist (RESOLVED by 9ba8da7)

Need: the isolated cross-platform Spring (`SERVER_PORT=8180`, DB `flow_cross_platform`) must boot.
`SchemaPatch` is an unconditional `@Component ApplicationRunner`; before `9ba8da7` it refused every
catalog other than `flow_capstone` / `flow_capstone_test`, so it threw
`IllegalStateException("refusing to patch schema in flow_cross_platform")` and the application shut
down. `docs/collab/README.md` assigns this session `flow_cross_platform` (Spring 8180 / SFU 7200 /
Vite 3100), and `backend/**` is not this session's to edit (`docs/collab/qwen-cross-platform.md`).

Resolution: `9ba8da7` made the allowlist configurable (`flow.schema.catalogs` / `FLOW_SCHEMA_CATALOGS`,
comma separated, default = the two capstone names, unlisted catalogs still refused). This session
therefore declares `FLOW_SCHEMA_CATALOGS=flow_cross_platform` in its isolated environment instead of
adding a hardcoded name, and made **no** `backend/**` edit. The `flow_cross_platform` schema is already
complete — `meeting_room.admit_seq`, `meeting_participant.conn_gen`, and `media_revoke` (incl.
`failed_at`) all exist — so every patch `SchemaPatch` performs is a no-op there; only the name guard had
blocked boot. The explicit-allowlist safety intent is preserved: the guard still refuses any catalog not
declared by the process. No frozen contract in `docs/collab/README.md` is altered.

## 2026-12-04 — deployment and CI — the edge routes two SFU paths only (applied, no other file has to change)

Need:
the browser uses `/sfu/ws` and `/sfu/health`. Before, every `/sfu/*` request reached the SFU, whose demo page and token-protected API were then one request away from the internet.

What changed:
`deploy/Caddyfile.lan` and `deploy/Caddyfile.public` route `/sfu/ws` and `/sfu/health` and answer 404 for every other `/sfu/*`. The meaning of the two paths is unchanged, and Spring still calls the SFU over the compose network.

For other sessions:
a Caddyfile outside `deploy/` that proxies `/sfu` should route the same two paths only. The access log of such an edge should delete `Referer`, `Authorization`, `Cookie` and `X-Flow-Internal`, and replace the `ticket` query value: the invite page carries the admission ticket in its address, so its Referer repeats the ticket. In `deploy/` the error log gets the same filter, because Caddy logs a failed upstream request as a whole.

## 2026-12-04 — deployment and CI — a server setting that closes registration (request)

Need:
registration is open: anyone who can open the site can create an account. `deploy/` now has `FLOW_REGISTER_CIDRS`, which makes the edge answer 403 to `/api/auth/register` outside the listed networks. That is enough on a LAN and useless on a public host, where every visitor comes from anywhere.

Why the current contract is not enough:
the edge cannot know who should be allowed to register. Only the backend can refuse by a rule of its own.

Files that would change:
- `backend/src/main/java/**`: the registration endpoint, behind one setting from the environment, for example `FLOW_REGISTRATION=open` (the default, today's behaviour) or `closed`. Closed answers 403 at `/api/auth/register`; login and joining a meeting stay open. No invitation codes, no captcha, no admin page for it.
- `deploy/docker-compose.yml`: passes the setting from `.env`. `deploy/.env.example` and `deploy/README.md` describe it.

Until then: a public host that needs closed registration keeps the site behind its own network allowance, or does not open registration to the internet.

## 2026-12-04 — deployment and CI — the site address may carry its HTTPS port (applied; only `deploy/` files)

Need:
`FLOW_SITE_ADDRESS=192.168.1.50:8443` put the port into the Caddy site key, so Caddy listened on 8443 inside the container instead of 443 and the health check failed. The site key is now the host without its port, and `FLOW_HTTPS_PORT` is the host port Docker maps to 443. `FLOW_SITE_ADDRESS` in `backend`'s CORS and base URLs is unchanged.

Files: `deploy/Caddyfile.lan`, `deploy/Caddyfile.public`, `deploy/docker-compose.yml` (the web command sets `FLOW_SITE_HOST`).

```
## YYYY-MM-DD — author — title
Need:
Why the current contract is not enough:
Files that would change:
```