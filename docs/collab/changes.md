# Interface change requests

A session appends a request here when it needs a contract change. It does not edit the other session's files.

```
## YYYY-MM-DD — author — title
Need:
Why the current contract is not enough:
Files that would change:
```

## 2026-12-04 — cross-platform client — SchemaPatch catalog allowlist must include `flow_cross_platform`

Need: Extend the catalog guard in `backend/src/main/java/com/txhy/meeting/service/SchemaPatch.java`
(line 24) to also accept `flow_cross_platform`, so the isolated cross-platform Spring
(`SERVER_PORT=8180`) can boot. Suggested one-line, additive change:

```java
if (!"flow_capstone".equals(catalog) && !"flow_capstone_test".equals(catalog)
        && !"flow_cross_platform".equals(catalog)) {
    throw new IllegalStateException("refusing to patch schema in " + catalog);
}
```

Why the current contract is not enough: `docs/collab/README.md` assigns the cross-platform
session the database `flow_cross_platform` (Spring 8180 / SFU 7200 / Vite 3100). `SchemaPatch`
is an unconditional `@Component ApplicationRunner`; for any catalog other than `flow_capstone` /
`flow_capstone_test` it throws `IllegalStateException("refusing to patch schema in flow_cross_platform")`
and the application shuts down, so the contractually-isolated backend cannot start. This session
may not edit `backend/**` (`docs/collab/qwen-cross-platform.md`) and may not point at `flow_capstone`
(the principal's) or `flow_capstone_test` (reset by the Java tests). The `flow_cross_platform` schema
is already complete — `meeting_room.admit_seq`, `meeting_participant.conn_gen`, and `media_revoke`
(incl. `failed_at`) all exist — so every patch `SchemaPatch` performs is a no-op there; only the
name guard blocks boot. The principal's current HEAD (`9328ddc`) still has the two-name allowlist.

Files that would change: `backend/src/main/java/com/txhy/meeting/service/SchemaPatch.java` only.
Additive; preserves the explicit-allowlist safety intent (still refuses unknown catalogs); does not
touch admission-ticket, signaling, ICE/TURN, conn_gen, or permission semantics. No frozen contract
in `docs/collab/README.md` is altered. Until this is applied, the cross-platform client matrix
(`frontend/test/xplat`) cannot run its joint Spring+SFU gates; the harness, isolated ports, and
`flow_cross_platform` schema are ready and will run the moment the allowlist includes the session DB.
