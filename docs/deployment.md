# Deployment record

This is the record behind `deploy/README.md`: what was run on this machine,
what came out of it, and what was not run. It covers the self-hosting
deployment only: Dockerfiles, the compose project, the `deploy/flow` helper,
its tests, and the CI workflows. Baseline `8e0f43f`, branch
`feat/deployment-ci`.

## Environment

| | |
| --- | --- |
| Computer | Mac (Apple Silicon, arm64), macOS 26.5 |
| Docker | Docker Desktop 29.3.0, Compose 5.1.0, 7.65 GiB of VM memory, "Enable host networking" off |
| Host tools | bash 3.2, Node 25.6.0, Go 1.25.7, Maven 3.9.12, OpenJDK 25 (so the Java tests ran in the Temurin 17 container), shellcheck 0.11.0, Google Chrome |
| Images | `node:24-alpine`, `maven:3.9-eclipse-temurin-17`, `eclipse-temurin:17-jre-jammy`, `golang:1.25-alpine`, `gcr.io/distroless/static-debian12:nonroot`, `caddy:2-alpine` (Caddy v2.11.9), `mysql:8.4`, `coturn/coturn:4.6.3` |
| Site under test | LAN mode, `https://172.17.138.141`, UDP port 50000, compose project `flow-deploy`, database `flow_deploy` |

The Java build uses Temurin 17 everywhere: in the image, in CI and for the
tests below. Node 24 is in the image and in CI; 25.6.0 is only on this host.

## Ports

| Published | Where | Why |
| --- | --- | --- |
| 80, 443 tcp | every interface | the edge: redirect, HTTPS, WSS |
| 50000 udp (or the range) | every interface | media to the SFU |
| 3307 → 3306 tcp | `127.0.0.1` only | MySQL, for backups |
| 8280 → 8080 tcp | `127.0.0.1` only | Spring, for debugging |
| 7300 → 7100 tcp | `127.0.0.1` only | the SFU, for debugging |
| 3478 tcp and udp, 49152-49200 udp | the host's network | Coturn, opt-in |

8280 and 7300 are the ports on this host. Inside the compose network Spring
listens on 8080 and the SFU on 7100, as before; nothing else changed in the
configuration contract. Spring and the SFU are not published on any other
interface, and `/internal` is not routed by the edge.

## What was built

`deploy/README.md` is the installation guide. In one place:

- `deploy/docker-compose.yml`: mysql, spring, sfu and web (Caddy with the
  built app), and the `turn` profile. Health checks, log rotation,
  `restart: unless-stopped`.
- `deploy/compose.udp-range.yml`: the UDP range variant of the SFU.
- `deploy/web`, `spring`, `sfu`, `mysql`, `turn`: Dockerfiles, the SFU's
  health probe, the Coturn entrypoint.
- `deploy/Caddyfile.lan`, `deploy/Caddyfile.public`: the edge, with an access
  log that keeps credentials out.
- `deploy/flow`: `init`, `check`, `up`, `build`, `status`, `ps`, `logs`,
  `restart`, `stop`, `down`, `ca`, `backup`, `restore`, `admin`, `upgrade`.
- `deploy/.env.example`, `deploy/.dockerignore`.
- `deploy/test/acceptance.sh`, `deploy/test/e2e-https.js`,
  `deploy/test/turn-check.js`.
- `.github/workflows/ci.yml`, `release.yml`, `scripts/ci/secret-scan.sh`.
- `docs/deployment-evidence/`: the output of the runs below.

## Commands run

All from `deploy/`, against the compose project `flow-deploy`.

| Command | Result |
| --- | --- |
| `./flow init` | run in a scratch copy of `deploy/`: wrote `.env` with mode 600, secrets of 64, 64, 48 and 48 hex characters, the site address of this computer; a second run refuses |
| `./flow check` | ok; `FLOW_TURN_SECRET=short` is refused with "Nothing was started"; with the turn profile on Docker Desktop it warns that host networking is the VM's |
| `./flow up --build` | all healthy in 24 to 29 s once the build cache is warm |
| `./flow status`, `./flow ps` | health, CPU and memory of each container, an HTTPS check of the edge with `flow-root.crt` |
| `./flow logs`, `./flow logs sfu` | the last 200 lines per service |
| `./flow restart sfu` | 1 s, healthy 6 s after |
| `./flow stop`, then `./flow up` | 2 s; back in 21 s |
| `./flow down`, then `./flow up` | volumes kept; user, role and root certificate unchanged; back in 21 s |
| `./flow ca` | root exported, fingerprint printed, the same bytes served over HTTP |
| `./flow backup`, `./flow restore FILE --yes` | a dump that restores; a user registered after the dump is gone afterwards |
| `./flow admin NAME` | ADMIN after the next login |
| `./flow upgrade --build` | dump, a record of the previous images, rebuild, health gate: 26 to 28 s |
| `./flow build`, `./flow` without arguments, `./flow nonsense` | the four images from cache in 1 s; the usage, exit 2; the usage and `error: unknown command nonsense`, exit 1. The usage also prints when the script is called as `./deploy/flow` from the repository root |
| rollback by image tag, UDP range, TURN | below |

## A clean checkout

The tests above ran from the working tree. To see whether the committed files
are enough, `git archive HEAD` of `5890f6c` (281 files, no `node_modules`) was
unpacked into a scratch directory and built there with the turn profile on,
the site's `.env`, a separate project name and image tag: exit 0 in 1 to 2 s,
five images, 29 steps from the build cache. Nothing else ran except resolving
the base images and their metadata. Every layer of the five images is identical
to the one of the running `flow/*:local` image; only the Compose project label
differs. So the build needs nothing that is not committed, and the stack under
test ran on what this commit produces.

The image IDs differ from the running ones even so: each build writes a new
attestation. An image tag is the thing to roll back to; an ID is meaningful
only until the next build of the same content.

## Acceptance

`bash deploy/test/acceptance.sh --teardown`: 15 steps, 24 checks (23 without
`--teardown`), about 3.5 minutes, exit 0. Every line is in
`docs/deployment-evidence/20261204-212147/acceptance.log`; the same
directory holds the files the checks read.

| Step | What it proves |
| --- | --- |
| 1 flow check | the configuration is valid |
| 2 boot | `./flow up --build` comes up healthy in 25 s |
| 3 LAN root certificate | `./flow ca` prints the fingerprint; the served chain verifies against it; a client without the root is refused; HTTP serves the same bytes |
| 4 edge | the SPA, `/api`, `/sfu/health`, immutable hashed assets, security headers, HTTP to HTTPS redirects, `/internal` and `/sfu/internal` not routed, Spring reaching them inside |
| 5 isolation | on every interface only 80, 443 and 50000/udp; MySQL, Spring and the SFU answer on loopback only; the schema is patched in `flow_deploy` |
| 6 control plane | register, login, `/api/auth/me`, a room, ICE servers, admin promotion, admin health, a garbage token refused |
| 7 log hygiene | the access log has `/sfu/ws` without the ticket, and no Authorization, Cookie or `X-Flow-Internal` value; no secret value in the evidence |
| 8 persistence | `down` keeps the volumes; `up` brings the same root, user and role |
| 9 restart recovery | PID 1 of each service is signalled: sfu 7 s, spring 8 s, mysql 10 s, web 7 s until healthy again; a manual stop stays stopped, `./flow up` starts it in 10 s |
| 10 backup and restore | the dump has the schema; restore brings back the state of the dump |
| 11 configuration change | UDP port 50001, then the range 50010-50020 with every port published as itself, then back; only the SFU is recreated |
| 12 TURN relay | no `turn:` entry while off; a weak secret is refused before anything starts; with a strong one the container is healthy, understands every option, and Spring hands out `turn:` URLs with a derived credential; off again, the container is gone |
| 13 upgrade | `./flow upgrade --build`: dump, record, rebuild, healthy in 27 s |
| 14 resource usage | numbers in the table below |
| 15 result | the ADMIN role of the test account is removed; with `--teardown` the stack is stopped, volumes kept |

The script registers accounts in the deployment's database. One stays after
the run, with a password nobody knows and without the ADMIN role it had
during the run. Whatever ends a run early removes that role first, and puts
the operator's `.env` back when a step had changed it. Three endings were
exercised, the last two with a scratch copy of the script:

| Ending | Result |
| --- | --- |
| `--teardown` | exit 0; the role is removed, the stack is stopped, volumes kept |
| a step forced to fail right after the promotion | exit 1; the role is removed |
| SIGINT in the step that changes the UDP ports | exit 130; `.env` has the operator's values again |

## A call between two browsers

`deploy/test/e2e-https.js` opens two Chrome windows on the real deployment,
with fake cameras and microphones, and checks what the page and the SFU
report: 23 steps, `ok: true`. The page nominates `udp 172.17.138.141:50000`
(host) and, in the first phase, receives 5573 bytes of audio in 105 packets
and sends 10246 bytes in 187. Then mute, screen share, annotation, a
reconnect, host migration, the end of the meeting, history and the admin
page. Evidence: `docs/deployment-evidence/e2e-https/` with `result.json` and
ten screenshots.

The same script with the SFU on the range 50010-50020 passes as well: 23
steps, the page on `udp 172.17.138.141:50010`, 5019 bytes received and
10094 sent. Evidence: `docs/deployment-evidence/e2e-udp-range/`.

Both windows are on this computer. That shows the path page to edge to SFU
and media on the published UDP port; it does not show Wi-Fi, a phone, or
another network.

## Tests

| Run | Result |
| --- | --- |
| `mvn -B -ntp test` in `backend`, Temurin 17, MySQL 8.4 | 50 tests, 0 failures, 0 errors |
| `go test -race -count=1 ./internal/...` in `sfu` | ok |
| `go test -count=1 ./... -skip TestSimulcastLayerForward`, `go vet ./...` | ok |
| `npm run build` in `frontend` | ok |
| `npm run test:diagnostics` in `frontend` | 6 passed |
| actionlint 1.7.12 on both workflows | no finding |
| `scripts/ci/secret-scan.sh` | ok |
| shellcheck on `deploy/flow`, `deploy/test/acceptance.sh`, `scripts/ci/secret-scan.sh`, `deploy/turn/entrypoint.sh` | no warning |

The Java tests ran in the image CI uses (`maven:3.9-eclipse-temurin-17`),
against a throwaway MySQL 8.4 container on a private Docker network, with the
database `flow_capstone_test`. The four new `SchemaPatchTest` cases and
`TurnCredentialsTest` are among the 50.

## TURN

`deploy/test/turn-check.js` makes a real TURN allocation with a credential
Spring minted, once from this computer at the address in `FLOW_TURN_URLS` and
once from inside Docker's host network, and checks that a wrong credential
gets 401.

| Run | Result |
| --- | --- |
| `FLOW_TURN_SECRET` unset or shorter than 32 | the entrypoint refuses with a message and exit 1; `./flow check` refuses; `docker compose up --wait` reports the container unhealthy after 2 s |
| profile on, check inside Docker | allocation ok, a wrong credential refused with 401: Spring and Coturn agree on `expiry:user-id` and `base64(HMAC-SHA1(secret, username))` |
| profile on, check at the site address | nothing answered, exit 2: on Docker Desktop for macOS, host networking is the Docker VM's network. Coturn listens on the VM's addresses, not on `172.17.138.141` |
| a throwaway Coturn with a published loopback port | exit 0: allocation at `127.0.0.1`, wrong credential 401 |
| profile turned off, `./flow up` | the turn container is removed and the ICE servers are stun-only again |

Coturn listens on one port: with `no-rfc5780` it does not open
listening-port plus one (3479), which the default does. Coturn 4.6 refuses
peers on loopback addresses by default; `allow-loopback-peers` stays off, and
the link-local range is denied, which covers cloud metadata addresses.

Not verified: a relay that a phone can reach, on Linux or with the Docker
Desktop setting "Enable host networking" on. On Docker Desktop for macOS and
Windows the profile is not usable at the computer's address; the choices are a
Linux host or Coturn on the computer itself with
`deploy/turn/turnserver.conf.example`.

## Rollback

A drill with image tags, which is the path for published images:

1. The image IDs of the four `flow/*:local` images were recorded.
2. `FLOW_IMAGE_TAG=next` and `./flow up --build` built and started another
   version: 25 s. All four containers ran the `:next` images.
3. `FLOW_IMAGE_TAG=local` and `./flow up`, no build: 24 s. All four containers
   were on the recorded image IDs again.

The database is not part of this path. When the old code cannot read the new
schema, `./flow restore` the dump `./flow upgrade` made first.

## Problems found while verifying

1. **The UDP range was published on random host ports.** Compose read
   `50010-50020/udp` as container ports without host ports. The SFU advertises
   the port it listens on, so nothing would have reached it. Now the range is
   `min-max:min-max/udp` and the acceptance checks `docker port` for it.
2. **The edge logged the internal token.** Caddy's access log kept every
   request header, so a client that sent `X-Flow-Internal` through the edge put
   the token into a log. The Caddyfiles now drop Authorization, Cookie and
   `X-Flow-Internal`, and keep the ticket query value out.
3. **A turn container outlived its profile.** Compose does not see a container
   whose profile is off as an orphan. `./flow up` now removes it.
4. **Coturn did not understand `no-loopback-peers`** and said so in a warning
   on every start. The option is not a Coturn 4.6 setting; the behaviour is
   the default. The acceptance now fails on an unknown option.
5. **Evidence held more than evidence.** The access log had the client
   address, and the call test wrote this computer's ICE candidates. Both are
   replaced before a file is committed.
6. **The tests left accounts with a known password**, one of them ADMIN. The
   scripts now use random passwords per run and remove the role.
7. **`--teardown` stopped the stack too early.** It ran before the script
   removed the ADMIN role it had given the test account, so the run ended
   with exit 1 and the role stayed in the database. The role is now removed
   first, also when a step fails or the run is interrupted.
8. **The resource table had one row instead of four.** A `read -a` took the
   first line of the container list only, and the step still said ok. Every
   line is read now, and the step requires four containers.

## Resource usage

At rest, measured by `docker stats` after the acceptance; the VM has 7.65 GiB.

| Container | CPU | Memory |
| --- | --- | --- |
| mysql | 0.7 % | 438 MiB |
| spring | 0.3 % | 268 MiB |
| web (Caddy) | 0.0 % | 19 MiB |
| sfu | 0.0 % | 5 MiB |
| turn (when on) | 0.1 % | 15 to 17 MiB |

About 0.7 GiB of memory for the four services. Images: `flow/web` 98.7 MB,
`flow/sfu` 29.3 MB, `flow/spring` 453 MB, `flow/mysql` 1.08 GB,
`flow/turn` 241 MB. Volumes after the acceptance: `mysql-data` 220 MB,
`caddy-data` and `caddy-config` a few kB.

These are idle numbers from one call-less moment. The memory of the SFU during
a meeting was not measured separately; the limit is the VM's.

## CI

`.github/workflows/ci.yml` runs on `ubuntu-latest`: a secret scan, the Java
tests against a MySQL 8.4 service, Go tests with `-race` on `./internal/...`
and the simulcast browser test skipped, the frontend build and
`test:diagnostics`, then the same compose files built on amd64 and booted once
with the edge checked over the internal CA. `.github/workflows/release.yml`
builds the five images for amd64 and arm64 on a `v*` tag, pushes them to GHCR
and attaches the `deploy/` directory to the release.

Both were linted with actionlint, not run on GitHub: nothing was pushed.

## Not run

- The workflows on GitHub, the amd64 build, and the multi-arch release.
- A public host: Let's Encrypt, a DNS name, a firewall, `./flow upgrade --pull`
  from a registry.
- The certificate steps on a physical Android or iPhone, and a call between
  two devices on two networks. The steps are written from the browser
  vendors' documented paths.
- A TURN relay at an address a phone can reach.
- A meeting with many participants, a long-running deployment, and a restore
  of the `caddy-data` volume (persistence over `down`/`up` is verified; a
  backup of that volume is not).

A healthy HTTP check is not a WebRTC check. `./flow status` says the edge
answers; `deploy/test/e2e-https.js` says media flows from this computer.

## Evidence and redaction

`docs/deployment-evidence/` is committed with the branch. Before that: the
access log's client address and port are `REDACTED` and `0`; the call test's
report has every IPv4 address other than the site's as `x.x.x.x`; the TURN
credential is `REDACTED`. The acceptance fails when the value of a secret from
`.env` is anywhere in its evidence. The site address
`172.17.138.141` stays: it is this computer's.

## Support boundary

- One host. LAN with the internal CA, or one public DNS name with Let's
  Encrypt. No cluster, no second region, no e-mail, no OAuth.
- `./flow backup` is manual: a dump of MySQL. The certificate volume is not in
  it; `./flow ca` exports the root.
- Schema changes are additive and run on start, only for the database named in
  `FLOW_SCHEMA_CATALOGS`. A rollback across a schema change needs the dump
  made before the upgrade.
- Docker Desktop is fine for a trial on one computer. The turn profile there
  is not reachable at the computer's address.
- The simulcast browser test is not in CI, as agreed.

## Notes for integration

1. `SchemaPatch` reads the database names from `flow.schema.catalogs`
   (`FLOW_SCHEMA_CATALOGS`). The default is the two capstone names, so nothing
   changes for local development. The request is in
   `docs/collab/changes.md`; the property can be renamed if a better name is
   wanted, as long as `deploy/docker-compose.yml` is changed with it.
2. A role given by `./flow admin` is in the login token: the user has to log
   in again. The helper says so.
3. `/api/health` names the service `txhy-meeting-server`. That is what the
   admin page and the CI check read; renaming it is a product decision.
4. Any other Caddyfile in the repository should get the same access-log
   filter; otherwise a token sent through that edge is logged.
5. `deploy/test/e2e-https.js` needs `frontend/test/e2e/node_modules` for
   `puppeteer-core`, and Google Chrome at the macOS path. A Linux CI machine
   would need both changed.
6. The release workflow needs the GHCR package to be public for a pull
   without logging in.
7. `frontend/node_modules` is a symlink in this checkout. `.gitignore`
   matches it without a trailing slash, so the link is not committed; `npm ci`
   in `frontend/` would replace the directory it points to.
8. The root `README.md` does not link to `deploy/README.md` yet.
9. `.dockerignore` at the repository root is an allowlist for the builds under
   `deploy/`, whose context is the root: `backend`, `sfu`, `frontend`, `sql`
   and `deploy` go in, nothing else. A Dockerfile that needs another
   directory from the root context has to add it there.
