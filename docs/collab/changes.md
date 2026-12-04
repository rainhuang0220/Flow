# Interface change requests

A session appends a request here when it needs a contract change. It does not edit the other session's files.

## 2026-12-04 — deployment and CI — `SchemaPatch` learns the database name from configuration (applied, please review)

Need:
a self-hosted deployment has its own database, `flow_deploy`, on its own MySQL (compose project `flow-deploy`). `SchemaPatch` refused every database other than `flow_capstone` and `flow_capstone_test`, so Spring threw `refusing to patch schema in flow_deploy` and the container never became healthy.

Why the current contract is not enough:
the two names were hard-coded. There was no way to name another database without editing the source.

Files that would change:
- `backend/src/main/java/com/txhy/meeting/service/SchemaPatch.java`: reads `flow.schema.catalogs` (environment `FLOW_SCHEMA_CATALOGS`, comma separated). The default is the two capstone names, so local development and the existing tests behave as before. The guard is unchanged: a database not on the list is still refused.
- `backend/src/test/java/com/txhy/meeting/service/SchemaPatchTest.java` (new): the default refuses `flow_deploy` and patches both capstone names; a configured list is honoured, with surrounding spaces, and still refuses other names.

The change is applied on branch `feat/deployment-ci`; `deploy/docker-compose.yml` sets `FLOW_SCHEMA_CATALOGS=flow_deploy`. Nothing in the business rules, `sql/init.sql` or `txhy_meeting` changes. To merge: take the two files, or re-implement the property under a name you prefer and change the variable in `deploy/docker-compose.yml` to match.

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
