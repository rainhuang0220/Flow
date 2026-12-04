# Collaboration contract

Version: 1. Written for the sessions that continue Flow after the control-plane checkpoint.

| Role | Branch | Worktree | Starts from |
| --- | --- | --- | --- |
| Principal (this session) | `feat/capstone-control-plane` | `/Users/rainhuang/Desktop/Flow` | Continues here |
| Cross-platform client | `feat/cross-platform` | `~/Desktop/Flow-worktrees/cross-platform` | The commit that adds this directory, which is after `8fa4312` |
| Deployment and CI | `feat/deployment-ci` | `~/Desktop/Flow-worktrees/deployment-ci` | Same commit |
| Architecture review | detached | `~/Desktop/Flow-worktrees/review-sonus` | `c92e01d` |

`c92e01d` is the control-plane checkpoint. `860bf22` is the original baseline. `main` is not a work branch.

Do not push, merge into `main`, open a release, or deploy a public host. Do not modify, dump, or migrate `txhy_meeting`.

## Frozen contracts

These stay as they are unless a change request is added to `docs/collab/changes.md` and the principal session applies it.

- Admission ticket wire format in `docs/capstone/control-plane.md`.
- Signaling envelope in `sfu/internal/peer`: `type`, `from`, `data`.
- Client connection codes in `docs/product/acceptance-matrix.md`.
- `GET /api/config/public` and `GET /api/meeting/ice`.
- Environment variables in `.env.example`.
- Edge paths: `/api/*` to Spring, `/sfu/*` to the SFU with the prefix removed, everything else static files. `/internal` is not on the edge.

## Isolation

Each session uses its own process ports and its own database name. Nobody stops another session's process. Nobody runs `docker compose down -v` against a project they did not create.

| Session | Spring | SFU | Vite | MySQL database | Compose project |
| --- | --- | --- | --- | --- | --- |
| Principal | 8080 | 7100 | 3000 | `flow_capstone` / tests `flow_capstone_test` | do not start the committed compose |
| Cross-platform | 8180 | 7200 | 3100 | `flow_cross_platform` | none |
| Deployment | 8280 | 7300 | none | `flow_deploy`, host port 3307 | `flow-deploy` |
| Review | none | none | none | none | none |

`flow_capstone_test` is reset by the Java tests. A parallel session must not point tests at it.

## Integration

A session finishes on its own branch, with its own commits and a note of what it ran. The principal session merges in dependency order and reruns the Java suite, the Go suite, and the diagnostic unit tests. A session does not edit files it does not own to "unblock" itself. It writes the request in `docs/collab/changes.md`.

Deployment is integrated. `feat/capstone-control-plane` merge `cb07c34ec3b5c239f20b8e61734bca6e73d5fe76` contains `feat/deployment-ci` at `7e6ca52` and the simulcast extmap fix `9328ddc`. `main` is still `860bf22`. SchemaPatch catalogs are configuration, resolved in `docs/collab/changes.md`. Qwen's baseline is `0a6efd181556190aa3402686d7793cd3ab8dd384` (`docs(collab): close SchemaPatch catalog requests`). It contains `cb07c34`. The cross-platform client stays on its own branch until its acceptance checkpoint; see `docs/collab/qwen-cross-platform.md`.
