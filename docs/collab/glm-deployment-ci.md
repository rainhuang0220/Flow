# GLM 5.4 — deployment and CI

Read `docs/collab/README.md`, `docs/adr/0002-edge-proxy-and-direct-udp.md`, and `deploy/README.md` before editing.

## Goal

A person can build and boot Flow from the repository, see whether it is healthy, and get a repeatable GitHub Actions check. The committed MySQL compose file is not that system yet.

## You may edit

- `deploy/**` except the meaning of the Caddy paths and the TURN username format
- `Dockerfile` files and a compose file under `deploy/`
- `.github/workflows/**`
- `docs/deployment.md`
- Scripts whose only job is building or checking the deploy

## You may not edit

- `sfu/internal/**` media and admission code
- `backend/src/main/java/**` business rules
- `frontend/src/**`
- `sql/init.sql`
- The database name `txhy_meeting`

You may add a health or readiness response only by a change request if the current `/health` and `/api/health` are not enough. Do not invent a second admission protocol.

## Deployment requirements

- Images for Spring, the SFU, the built Vue app behind Caddy, and MySQL.
- Coturn is a profile or a separate file, off unless `FLOW_TURN_SECRET` is set. No default password and no open relay.
- Published ports are Caddy (80/443) and the UDP media port or range. MySQL and the internal HTTP ports stay on the compose network.
- The MySQL volume name must not be `flow_capstone_mysql`. That name belongs to the existing local file. Use a new volume and project name `flow-deploy`.
- Bind the deploy database to `127.0.0.1:3307`, database `flow_deploy`.
- Do not point the app at port 3306 if something is already serving there. Do not drop volumes you did not create.
- Health checks for Spring, the SFU, and MySQL. A healthy HTTP check is not a WebRTC check. Say that in the log or the doc.
- Boot, stop, start, and a config change must be written down after you have actually run them. If Docker cannot be started without disturbing another project, stop and write what you could not run.
- Secrets come from the environment. No password in the image.

## CI

Use GitHub-hosted free runners. One workflow is enough:

- Java test
- Go test, including `-race` on `./internal/...`
- Frontend `npm run build` and `npm run test:diagnostics`
- A secret scan that fails on a private key or a committed `.env.local`

Do not add a browser matrix that needs paid minutes. Do not run the simulcast test in CI until it is stable. Do not cache meeting API responses.

## Done when

- `deploy/README.md` matches the files you added.
- The commands you ran, and the ones you could not run, are in `docs/deployment.md`.
- The workflow file is valid YAML and has been checked with `actionlint` if it is installed, or by reading it against the runner images you named.

## Integrated

`feat/deployment-ci` through `7e6ca52` is on `feat/capstone-control-plane` at merge `cb07c34ec3b5c239f20b8e61734bca6e73d5fe76`. `9ba8da7` is the accepted SchemaPatch change: `FLOW_SCHEMA_CATALOGS=flow_deploy` in `deploy/docker-compose.yml`. Do not hard-code that name, and do not add a second implementation. Further deployment commits should start from that merge so they include the simulcast extmap fix `9328ddc`. `main` is unchanged. Do not push, and do not create a release. The release workflow runs only on a pushed `v*` tag.
