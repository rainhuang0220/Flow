# Self-hosting Flow

Four containers. Caddy is the edge: a browser loads the Vue app from it over
HTTPS, calls Spring under `/api`, and connects to the Go SFU at `/sfu/ws`.
Audio and video are UDP straight to the SFU's published port; they never pass
through Caddy.

| Container | Image | Listens on | Published |
| --- | --- | --- | --- |
| `web` | Caddy + built Vue app | 80, 443 | 80, 443 (or `FLOW_HTTP_PORT` / `FLOW_HTTPS_PORT`) on every interface |
| `sfu` | Go SFU (distroless) | 7100, one UDP port | the UDP port only (`SFU_UDP_MUX_PORT`, default 50000) on every interface; 7100 on `127.0.0.1:7300` |
| `spring` | Spring Boot (Java 17) | 8080 | `127.0.0.1:8280` only |
| `mysql` | MySQL 8.4 with the Flow schema | 3306 | `127.0.0.1:3307` only, for backups |
| `turn` (opt-in) | Coturn | 3478 + relay range | host network, see TURN |

Caddy obtains the certificate: from its own CA on a LAN, from Let's Encrypt
on a public name. Spring and the SFU accept connections only from the compose
network and from this host's loopback. `/internal` is not routed;
`/sfu/internal` answers 404 at the edge.

## Requirements

- Docker with Compose v2 and BuildKit. Verified with Docker 29.3 and Compose 5.1.
- `bash` 3.2 or newer, `openssl`, `curl`. For the test scripts also `jq`,
  Node 22.2 or newer and Google Chrome (`deploy/test/e2e-https.js` needs
  `frontend/test/e2e/node_modules`, see its header).
- Ports 80 and 443 free on the host, plus one UDP port.
- A fixed address for the host: a DHCP reservation or a static LAN address.
  When it changes, phones need the new root certificate.

## Quick start (LAN)

```sh
cd deploy
./flow init              # writes .env with generated secrets
```

Open `deploy/.env` and set two values. Everything else has a working default.

```dotenv
FLOW_SITE_ADDRESS=192.168.1.50     # this computer's LAN IPv4, no scheme
SFU_NAT_IPS=192.168.1.50          # the address browsers send UDP to
```

```sh
./flow check             # validates .env, Docker and port conflicts
./flow up --build        # builds the four images, starts, waits for health
./flow status            # four times "running healthy" and the edge check
./flow ca                # exports flow-root.crt and prints its fingerprint
```

The first build takes a few minutes (Maven, npm, Go). Later starts take
about 20 seconds. Open `https://192.168.1.50`, register an account, make the
first account an admin from the host:

```sh
./flow admin alice   # the account logs in again afterwards: its role is in the login token
```

### Make phones and other computers trust the site

Chrome and Safari only open a microphone and camera on a secure context.
`https://` with the LAN certificate is not trusted until the root is installed
on that device. Without it the page does not open at all.

**Android (Chrome)**

1. Open `http://192.168.1.50/flow-root.crt` in Chrome. The file downloads.
2. Settings > Security > Encryption & credentials > Install a certificate >
   CA certificate > "Install anyway" > pick the downloaded file.
3. Open `https://192.168.1.50`. The padlock shows the certificate from Flow's
   local CA. Allow the microphone and camera when asked.
   The path differs by vendor: search Settings for "CA certificate".

**iPhone (Safari)**

1. Open `http://192.168.1.50/flow-root.crt` in Safari. Allow the download.
2. Settings > Profile Downloaded > Install. Enter the passcode.
3. Settings > General > About > Certificate Trust Settings > enable
   "flow.local" under "Enable Full Trust for Root Certificates".
   Safari does not trust the profile until this is on.
4. Open `https://192.168.1.50` and allow the microphone and camera.

**macOS**: double-click `flow-root.crt`, add it to the System keychain, set it
to "Always Trust". **Firefox** keeps its own store: set
`security.enterprise_roots.enabled` to `true` in `about:config`.

A device that cannot install the certificate (a locked phone, a guest) needs
the public mode below.

## Public host

1. Point a DNS name at the host and open 80, 443 and the UDP port to it.
2. In `.env`: `FLOW_SITE_ADDRESS=meet.example.com`, `FLOW_EDGE_MODE=public`,
   `SFU_NAT_IPS=<the public IPv4>`.
3. `./flow check && ./flow up --build`. Caddy gets a Let's Encrypt certificate.
   No root to install on phones.

Guests behind a strict NAT need a TURN relay: see TURN below.

## Configuration

All settings live in `deploy/.env`. `deploy/.env.example` explains every key.
Change a value, then run `./flow up`: only the services whose configuration
changed are recreated. MySQL data and the certificate survive.

| Key | Meaning |
| --- | --- |
| `FLOW_SITE_ADDRESS` | IPv4 or DNS name the browsers use, without scheme. Add `:8443` when 443 is taken, with `FLOW_HTTPS_PORT=8443` |
| `FLOW_EDGE_MODE` | `lan` (own CA, default) or `public` (Let's Encrypt) |
| `SFU_NAT_IPS` | IPv4 that receives the SFU's UDP port |
| `SFU_UDP_MUX_PORT` | one UDP port for all media, default 50000 |
| `SFU_UDP_PORT_MIN` / `MAX` | a range instead; leave `SFU_UDP_MUX_PORT` empty |
| `FLOW_STUN_URLS` | comma separated STUN servers for browsers; empty = two public Google servers |
| `FLOW_TURN_URLS`, `FLOW_TURN_SECRET` | TURN for browsers; needs `COMPOSE_PROFILES=turn` |
| `FLOW_MYSQL_HOST_PORT`, `FLOW_SPRING_HOST_PORT`, `FLOW_SFU_HOST_PORT` | loopback ports of MySQL (3307), Spring (8280) and the SFU (7300) on this host, for backups and debugging |
| `DB_PASSWORD`, `JWT_SECRET`, `FLOW_ADMISSION_SECRET`, `FLOW_INTERNAL_TOKEN` | generated by `./flow init`; changing `JWT_SECRET` logs everyone out, the other three must match between Spring and the SFU (they do when they come from `.env`) |
| `FLOW_IMAGE_PREFIX`, `FLOW_IMAGE_TAG` | use published images instead of a local build |

A UDP range instead of one port:

```dotenv
SFU_UDP_MUX_PORT=
SFU_UDP_PORT_MIN=50000
SFU_UDP_PORT_MAX=50100
```

`./flow up` then includes `deploy/compose.udp-range.yml`, which publishes
every port of the range as itself and disables the mux. The SFU advertises
the port it listens on, so a host port must never differ from it.

## TURN

Needed when a guest's network only allows UDP through a relay, or blocks UDP
entirely (TCP then). A relay costs bandwidth; keep it off unless needed.

```dotenv
COMPOSE_PROFILES=turn
FLOW_TURN_URLS=turn:192.168.1.50:3478?transport=udp,turn:192.168.1.50:3478?transport=tcp
FLOW_TURN_SECRET=<at least 32 random characters>
```

`./flow up` starts Coturn in the host's own network; open 3478 (TCP and UDP)
and the relay range 49152-49200/UDP (`FLOW_TURN_MIN_PORT`, `FLOW_TURN_MAX_PORT`)
in the host firewall. Spring gives each browser a username that expires
(`FLOW_TURN_TTL_SECONDS`, default 7200) and an HMAC password; the secret
itself never leaves the host. Coturn refuses to start with a missing or short
secret, and `./flow check` refuses one before anything starts, so there is no
open relay. The range allows 49 relays at a time, 12 per account. Turning the
profile off in `.env` and running `./flow up` removes the container.

Host networking is native on Linux. On Docker Desktop for macOS and Windows
it is the Docker VM's network, so Coturn is not reachable at the computer's
address: the container is healthy, nothing answers there. On such a machine
either deploy on a Linux host, or run Coturn on the computer itself with
`deploy/turn/turnserver.conf.example`, which has the settings the container
writes.

With the profile on, `node test/turn-check.js` (Node 22.2 or newer) registers
an account, reads the ICE servers Spring hands out and makes a TURN allocation
with that credential: from this computer at the address in `FLOW_TURN_URLS`,
and once more from inside Docker's host network. A wrong credential must be
refused with 401.

| Exit | Meaning |
| --- | --- |
| 0 | the relay answered at that address and accepted the credential |
| 1 | a check failed: malformed credential, Coturn refusing or accepting it |
| 2 | accepted inside Docker, nothing answered at the address: a firewall drops the port, or Docker Desktop |

## Operating

| Command | Does |
| --- | --- |
| `./flow status`, `./flow ps` | container health and an HTTPS check of the edge |
| `./flow logs [service] [-f]` | logs of one service or all |
| `./flow restart [service]` | restart one service or all |
| `./flow stop`, `./flow up` | stop; start again (data kept) |
| `./flow build` | build the images without starting anything |
| `./flow down` | remove containers, keep volumes (data and certificate) |
| `./flow backup` | `backups/flow-<stamp>.sql.gz` |
| `./flow restore FILE` | replaces the database from a dump; asks first |
| `./flow upgrade --build` | dump, rebuild from this checkout, roll with a health gate |
| `./flow upgrade --pull` | same with `FLOW_IMAGE_PREFIX` / `FLOW_IMAGE_TAG` images |

A container whose process exits is restarted by Docker. A container that
you stop or kill stays stopped until `./flow up` or `./flow restart`.

### Upgrade and rollback

1. `./flow upgrade --build` (or `--pull`) backs up the database first and
   writes `deploy/backups/upgrade-<stamp>.txt` with the image tags and IDs
   it replaces.
2. If the new version is unhealthy, `./flow up` reports which service failed
   and prints its last log lines.
3. Roll back to the previous version: with published images set
   `FLOW_IMAGE_TAG` to the earlier tag and run `./flow up`, no build; with a
   local build check out the earlier commit and run `./flow up --build`. Then
   log in again if `JWT_SECRET` changed in between.
4. Only when the old code cannot read the new database, `./flow restore`
   the dump made before the upgrade. Everything written since is lost.

A rollback by tag was exercised here: all four containers came back on the
image IDs recorded before the upgrade.

Schema changes are additive and run on start: Spring adds missing columns
only to the database named in `FLOW_SCHEMA_CATALOGS`.

## Troubleshooting

Run `./flow status` first. It tells whether each container is healthy, how
much CPU and memory each one uses, and whether the edge answers with a
certificate from `flow-root.crt`.

| Symptom | Cause and fix |
| --- | --- |
| Phone shows "Your connection is not private" | The root certificate is not installed on that device. `./flow ca`, then the steps above. The fingerprint on the screen must match `./flow ca` |
| `https://` worked, now the same phone refuses | The site address changed or the `caddy-data` volume was removed: the root changed. Install `flow-root.crt` again |
| Page opens, meeting stays "connecting" | UDP to the SFU is blocked. Check `SFU_NAT_IPS` and that the UDP port reaches this host. `node test/e2e-https.js` tells whether media flows from this computer; on a public host add TURN |
| Meeting works on the LAN, not from a phone on cellular | That network needs a relay: see TURN above. With the profile on, `node test/turn-check.js` says whether Coturn answers at the address in `FLOW_TURN_URLS` |
| `./flow up` ends with "some services did not become healthy" | It prints the last log lines of each failed service. Fix the cause and run `./flow up` again; after `./flow upgrade`, roll back by image tag as described above |
| `./flow check` says a port is in use | 80, 443, the UDP port or a loopback port is taken. Change `FLOW_HTTP_PORT`, `FLOW_HTTPS_PORT`, `SFU_UDP_MUX_PORT`, `FLOW_MYSQL_HOST_PORT`, `FLOW_SPRING_HOST_PORT` or `FLOW_SFU_HOST_PORT` |
| Edge is down | `./flow logs web`, `curl -sS http://127.0.0.1:8280/api/health` and `curl -sS http://127.0.0.1:7300/health` from this host tell whether Spring and the SFU are up behind it |
| Spring unhealthy | Read `./flow logs spring`. Usually a changed secret, or a database that Spring refuses to patch |
| Everything unhealthy after a change in `.env` | `./flow check` prints the failing key. Revert it and `./flow up` |

The client connection codes are listed in `docs/product/acceptance-matrix.md`.

## Files

| File | Purpose |
| --- | --- |
| `deploy/flow` | the helper for every command above |
| `deploy/docker-compose.yml` | the four services and the opt-in TURN relay: health checks, logging |
| `deploy/compose.udp-range.yml` | UDP range variant |
| `deploy/.env.example` | every setting explained |
| `deploy/Caddyfile.lan`, `deploy/Caddyfile.public` | the edge |
| `deploy/web`, `deploy/spring`, `deploy/sfu`, `deploy/mysql`, `deploy/turn` | Dockerfiles and the SFU health probe, the TURN entrypoint |
| `deploy/turn/turnserver.conf.example` | Coturn outside Docker |
| `deploy/test/acceptance.sh` | boots the stack and checks everything on this page except a real call; about four minutes, `--teardown` stops the stack at the end |
| `deploy/test/e2e-https.js` | two Chrome windows in a real call over HTTPS |
| `deploy/test/turn-check.js` | a TURN allocation with a credential Spring minted, and whether the relay is reachable |
| `.github/workflows/ci.yml`, `release.yml` | tests, an image build on amd64, release images for amd64 and arm64 |

The test scripts register accounts in the deployment's database and leave
them there, with passwords nobody knows.

## What is verified here, and what is not

Verified on one machine (macOS arm64, Docker Desktop 29.3, Compose 5.1). The
commands, numbers and evidence files are in `docs/deployment.md`:

- `deploy/test/acceptance.sh`: boot through `./flow up --build`, the LAN
  certificate and its download, the edge, port isolation, register, login and
  admin, log hygiene, persistence over `down`/`up`, restart recovery, backup
  and restore, a UDP port change and a UDP range, TURN with a weak and a
  strong secret, `./flow upgrade --build`, resource usage.
- `deploy/test/e2e-https.js`: a call between two Chrome windows over HTTPS
  with media flowing to the published UDP port, with one port and with a
  range.
- A rollback by image tag, and the TURN credential handshake inside Docker.
- A build from a clean export of the branch: no untracked file is needed, and
  the images have the layers of the running stack.

Not verified: a public certificate on a real host, a call between two
physical networks, the TURN relay at an address phones can reach, the
certificate steps on a physical Android or iPhone, images for amd64, and the
GitHub workflows on GitHub. The configuration for those is in this directory;
the boundary is stated in `docs/deployment.md`.

A healthy HTTP check is not a WebRTC check. `./flow status` says the edge
answers; `deploy/test/e2e-https.js` is what proves media flows.
