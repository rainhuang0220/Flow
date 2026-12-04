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

```
## YYYY-MM-DD — author — title
Need:
Why the current contract is not enough:
Files that would change:
```