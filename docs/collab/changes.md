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

```
## YYYY-MM-DD — author — title
Need:
Why the current contract is not enough:
Files that would change:
```