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

```
## YYYY-MM-DD — author — title
Need:
Why the current contract is not enough:
Files that would change:
```