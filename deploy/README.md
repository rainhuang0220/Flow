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
- `bash` 3.2 or newer, `openssl`, `curl`, and for the backups `gzip` and
  `tar`: every base system has them. A missing one is named with its package
  before anything changes. To name the program that holds a port, `lsof`, or
  on Linux `ss` from `iproute2`. For the test scripts also `jq`, Node 22.2 or
  newer and Google Chrome (`deploy/test/e2e-https.js` needs
  `frontend/test/e2e/node_modules`, see its header).
- Ports 80 and 443 free on the host, plus one UDP port. Otherwise
  `FLOW_HTTP_PORT` and `FLOW_HTTPS_PORT` (below).
- A fixed address for the host: a DHCP reservation or a static LAN address.
  `./flow init` takes the interface of the default route when it is a network
  card, else the first one that is neither a bridge nor a tunnel; when only
  bridges are left it warns that devices do not reach this computer there.
  `./flow init ADDRESS` writes that address instead, and `./flow lan` lists
  the addresses of this computer and marks the one in use. When the address
  changes anyway: put the new one in `FLOW_SITE_ADDRESS` and `SFU_NAT_IPS`,
  run `./flow up`. The root certificate stays (it is in the `caddy-data`
  volume), so phones install nothing again. Until then `./flow check` names
  the address this computer has now, and `./flow status` exits 1.

## Quick start (LAN)

```sh
cd deploy
./flow init              # writes .env with generated secrets and this computer's address
```

Both values below are written already: check that they are the address phones
reach this computer on. `./flow init 192.168.1.50` writes that one instead.
Everything else has a working default.

```dotenv
FLOW_SITE_ADDRESS=192.168.1.50     # this computer's LAN IPv4, no scheme
SFU_NAT_IPS=192.168.1.50          # the address browsers send UDP to
```

```sh
./flow check             # validates .env, Docker and port conflicts
./flow up --build        # builds the four images, starts, waits for health
./flow status            # four times "running healthy", the edge check, the disk; exit 1 when the site does not answer or answers with another root
./flow ca                # exports flow-root.crt and prints its two hashes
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

**Compare before installing.** The file is downloaded over plain HTTP, and a
root certificate that gets installed trusts its issuer for every HTTPS site
the device opens. `./flow ca` prints two values: the SHA-256 of the
certificate and the SHA-256 of the file, which is what the download contains.
Compare the second with the file on the device; install only when they are
equal, and stop when they differ.

| Device | Compare | Install |
| --- | --- | --- |
| Android (Chrome) | a hash app, or copy the file to the host over USB and run `./flow ca --verify FILE` there | Settings > Security > Encryption & credentials > Install a certificate > CA certificate > "Install anyway" > the downloaded file. The path differs by vendor: search Settings for "CA certificate" |
| iPhone, iPad (Safari) | copy the file to the host over USB, `./flow ca --verify FILE` | Settings > Profile Downloaded > Install. Then Settings > General > About > Certificate Trust Settings > enable the Flow root under "Enable Full Trust for Root Certificates". Safari does not trust the profile until this is on |
| Windows (Edge, Chrome) | `certutil -hashfile flow-root.crt SHA256` | double-click the file, Install Certificate, Current user, "Place all certificates in the following store", Trusted Root Certification Authorities |
| macOS (Safari, Chrome) | `shasum -a 256 ~/Downloads/flow-root.crt` | `sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain flow-root.crt`, or double-click it and set Trust to "Always Trust" in Keychain Access |

Firefox keeps its own certificate store on every platform: Settings >
Privacy & Security > Certificates > View Certificates > Authorities > Import,
and tick "Trust this CA to identify websites". On Android that menu is
hidden by default: use Chrome there for the test.

Then open `https://192.168.1.50`: the browser shows a lock, and asks for the
microphone and camera when the page needs them.

`deploy/test/device-checklist.md` has the full procedure for real devices:
finding the address, the certificate steps, a call between a phone and a
computer with what to record, what is different on Docker Desktop for Mac and
Windows, and a table of symptoms.

A device that cannot install the certificate (a locked phone, a guest) needs
the public mode below.

## Public host

1. Point a DNS name at the host and open 80, 443 and the UDP port to it.
2. In `.env`: `FLOW_SITE_ADDRESS=meet.example.com`, `FLOW_EDGE_MODE=public`,
   `SFU_NAT_IPS=<the public IPv4>`.
3. `./flow check && ./flow up --build`. Caddy gets a Let's Encrypt certificate.
   No root to install on phones.

Guests behind a strict NAT need a TURN relay: see TURN below.

On a host that already runs nginx and MySQL for other sites, the same three
artifacts can run under systemd instead, each behind what is already there:
`deploy/native/README.md` is that layout, with its own verification from
outside. Nothing in this page below applies to it; the compose project and
the native services are two ways to run one build.

## Configuration

All settings live in `deploy/.env`. `deploy/.env.example` explains every key.
Change a value, then run `./flow up`: only the services whose configuration
changed are recreated. MySQL data and the certificate survive.

| Key | Meaning |
| --- | --- |
| `FLOW_SITE_ADDRESS` | IPv4 or DNS name the browsers use, without scheme. Add `:8443` when 443 is taken, with `FLOW_HTTPS_PORT=8443` |
| `FLOW_HTTP_PORT`, `FLOW_HTTPS_PORT` | host ports of the edge, default 80 and 443 |
| `FLOW_EDGE_MODE` | `lan` (own CA, default) or `public` (Let's Encrypt) |
| `FLOW_REGISTER_CIDRS` | empty: everyone who reaches the site can register (the default). Otherwise the networks the edge lets register; see "Who may register" |
| `FLOW_MYSQL_PERFORMANCE_SCHEMA` | `on` (default) or `off`: about 270 MiB less memory for MySQL; see "Memory on a small host" |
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

### A port other than 80 and 443

```dotenv
FLOW_SITE_ADDRESS=192.168.1.50:8443
FLOW_HTTPS_PORT=8443
FLOW_HTTP_PORT=8080
```

Caddy listens on the standard ports of its container and Docker maps the host
ports to them. `FLOW_SITE_ADDRESS` carries the HTTPS port, because that is
the address the browsers open. Port `FLOW_HTTP_PORT` then serves two things
only: the root certificate download and a redirect to `https://` on
`FLOW_HTTPS_PORT`. Verified on this machine with `28443`, on LAN mode.

Public mode: Let's Encrypt reaches this host on port 80 and 443 of its public
address, so other ports go with a port forward on the router or firewall,
from the public 80 and 443 to `FLOW_HTTP_PORT` and `FLOW_HTTPS_PORT`. The
edge then redirects to the address with its port. This path was validated
(`caddy validate`) and run with an internal certificate in place of Let's
Encrypt; it was not run against Let's Encrypt.

### Who may register

`FLOW_REGISTRATION` is the server's rule. `open` (the default) lets anyone
who can reach the server create an account. `closed` answers
`POST /api/auth/register` with 403 and the message `注册已关闭`. Login and
joining a meeting stay open. There is no invitation system.

A closed server with an empty user table refuses to start, so the deployment
cannot come up with nobody able to log in. Set both of these before that
first boot. They create one ADMIN account, once. They do nothing once any
user exists: no second account, and no password reset.

```dotenv
FLOW_REGISTRATION=closed
FLOW_BOOTSTRAP_USERNAME=ada
FLOW_BOOTSTRAP_PASSWORD=a-long-password
```

`./flow admin NAME` can still grant ADMIN to an account that already exists.

`FLOW_REGISTER_CIDRS` is an extra gate at the edge, not a second copy of the
server rule:

```dotenv
FLOW_REGISTER_CIDRS=192.168.1.0/24,10.0.0.0/8
```

While registration is open, the edge answers `/api/auth/register` with 403
for every client outside those networks and does not forward the request.
Login and the other paths are not affected. Addresses or CIDR blocks, comma
separated, without spaces. While registration is closed, the server refuses
every registration even if the client is inside the list. `./flow check`
says so.

Login and registration limits use the client address after that proxy hop, not the raw `X-Forwarded-For` header. Compose trusts only Caddy, on `10.221.0.0/24`. A phone on a private LAN is not a proxy: a header it sends does not choose another bucket. On Docker Desktop for Mac the published port still shows one gateway address for every connection from this computer, so the per-source bucket is that gateway. A second device is a different address on Linux, which was not run here.

Two limits of the edge list:

- It works where the edge sees the real client address, which is a Linux
  host (not tested here, there being no Linux machine). On Docker Desktop
  for Mac and Windows Docker's forward into the VM
  replaces the address: every connection from the computer reached the edge
  from one internal address in the test here, and no second device was
  tried, so do not rely on the list there.
- On a public host the list says nothing useful, because every visitor comes
  from somewhere. Use `FLOW_REGISTRATION=closed` there.

### What is exposed

| Path or port | From the network | Notes |
| --- | --- | --- |
| 80 tcp | everywhere | root certificate download (LAN), redirect to HTTPS |
| 443 tcp | everywhere | the app, `/api/*`, `/sfu/ws`, `/sfu/health` |
| the UDP port | everywhere | media to the SFU; no other service on it |
| 3307, 8280, 7300 tcp | `127.0.0.1` of the host only | MySQL, Spring, the SFU for backups and debugging |
| `/sfu/*` other than `/sfu/ws` and `/sfu/health` | 404 at the edge | the SFU's demo page and its own API are not routed |
| `/sfu/internal/*`, `/internal/*` | not routed | reachable only from the compose network, with the internal token |
| Coturn (profile `turn`) | the host's network | opt-in, see TURN |

The same in public mode, where "everywhere" is the internet: the host
firewall has to let through 80, 443 and the UDP port (plus TURN when used)
and nothing else; MySQL, Spring and the SFU are published on loopback only,
also there.

Logs: the access log keeps the method, path, status, client address and user
agent. The admission ticket of `/sfu/ws` is a query value and is replaced by
`REDACTED`; Authorization, Cookie, Referer and `X-Flow-Internal` are dropped
from the access log and from the error log. Service logs print none of the
secrets of `.env`. Container logs rotate at 10 MiB times 5 files per service.

Files: `.env` and `flow-root.crt` are written with mode 600 and are not in
git; `./flow check` sets `.env` to 600 when a copy by hand has other
permissions. `deploy/backups/` is 700 with files of 600: a dump holds every
password hash, the certificate archive holds the CA's private key, and the
copy of `.env` holds every secret. Keep backups where only the operator
reads them, and treat a lost copy of the CA key or of `.env` as a reason to
start over with new ones (remove the `caddy-data` volume and have the phones
install the new root).

### Memory on a small host

The four services take about 0.7 GiB at rest on arm64, most of it MySQL
(about 450 MiB) and Spring (about 270 MiB) under `docker stats`; the
measurements are in `docs/deployment.md`. On a small host:

```dotenv
FLOW_MYSQL_PERFORMANCE_SCHEMA=off
```

saves about 250 MiB of MySQL's resident memory (444 MiB down to 200 MiB
in the measurement on this deployment). It turns off MySQL's
instrumentation: transactions, backups and restores are unaffected; the
`sys` schema views and the statement history are empty. Nothing else was
changed to save memory: the Spring options that were measured saved about
35 MiB for a slower start, which is not worth it by default. No container has
a memory limit, so the limit is the host's (on Docker Desktop, the VM's).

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
| `./flow check` | validates `.env`, Docker and port conflicts, and starts nothing. A wrong value is named with its key; a site address that is not an address of this computer is a warning, with the addresses this computer has. A UDP port of the range that is taken is a warning here, with who holds it, and an error before `up` |
| `./flow status` | container health, an HTTPS check of the edge with `flow-root.crt`, what Docker uses on this disk and what is free; exits 1 when the site does not answer from this computer, or answers with a certificate that `flow-root.crt` does not cover, and says which |
| `./flow ps` | the containers with state, CPU and memory |
| `./flow logs [service] [-f]` | the last 200 lines of one service or of all |
| `./flow restart [service]` | restart one service or all |
| `./flow stop`, `./flow up` | stop; start again (data kept) |
| `./flow build` | build the images without starting anything |
| `./flow down` | remove containers, keep volumes (data and certificates) |
| `./flow lan` | the addresses of this computer against `.env`, the firewall state, and whether the site answers from here |
| `./flow access [N]` | the last N requests that reached the edge, 20 by default; ticket values are removed |
| `./flow traffic` | what the SFU reports, and the bytes per second it received and sent over five seconds |
| `./flow ca`, `./flow ca --verify FILE` | export the LAN root with its two hashes; check a copy a device downloaded |
| `./flow backup` | `backups/flow-<stamp>.sql.gz`, `backups/flow-<stamp>.caddy-data.tar.gz`, `backups/flow-<stamp>.env` and `backups/flow-<stamp>.sha256`: the database, the certificates, the configuration and the SHA-256 of the three, written last; readable by this user only |
| `./flow restore FILE` | replaces the database from a dump, or the certificates from a certificate archive, after checking the file; asks first, and `--yes` answers the question where there is no terminal. `--check` does every check and loads a dump into a temporary database, changing nothing |
| `./flow upgrade --build`, `./flow upgrade --pull` | dump, rebuild or pull the images, start behind a health gate |
| `./flow rollback backups/upgrade-<stamp>.txt` | back to the images an upgrade replaced |

A container whose process exits is restarted by Docker. A container that
you stop or kill stays stopped until `./flow up` or `./flow restart`.

### Restore, and another machine

`./flow restore backups/flow-<stamp>.sql.gz` replaces the database from a
dump; `./flow restore backups/flow-<stamp>.caddy-data.tar.gz` replaces the
certificates. Both ask first. After the second one, phones need the root of
that backup: the one they have when it is this deployment's own backup.

A backup that is checked before it is used:

- `./flow backup` writes each file as `.part` and gives it its final name when
  it is complete; `flow-<stamp>.sha256`, the SHA-256 of the three files, is
  written last. A `.part` file is an interrupted backup and is refused.
- `./flow restore FILE` checks the file against that manifest first. A file
  that is not what the backup wrote is refused, and nothing is restored.
- A dump is then read to its end before anything reaches the database: the
  gzip stream has to end well, the last line has to be mysqldump's, no line
  may name a database, and it may hold tables only. A dump with views,
  triggers, procedures, functions or events is refused: such a dump is
  restored by hand. The dumps of this deployment hold none.
- What passes is loaded into `<db>_restore_incoming`, by an account that may
  write nowhere else, and its tables and foreign keys are counted against the
  dump's own count. Only then do the services stop, and one `RENAME TABLE`
  swaps the tables: either every table moves or none.
- `./flow restore FILE --check` does all of that and stops before the swap.
  Nothing is changed: the temporary database is removed.

A cut-off or damaged dump is refused as a whole. Before this version it was
piped into the database as far as it went, which left some tables from the
dump and some as they were, and the services stopped. A backup made before
this version has no manifest: `./flow restore` takes it, says that nothing
proves its bytes, and makes the other checks. Run `./flow backup` for a new
one.

After a restore, the tables as they were are in `<db>_before_restore`, in the
same MySQL, until the next restore. Drop that database when the restore is
known to be good:

```sh
docker compose exec mysql mysql -uroot -p -e "DROP DATABASE flow_deploy_before_restore"
```

The certificates: the archive is checked first, that it is an archive, that
its root and its key are a pair, and that the root is the one this deployment
has (`flow-root.crt`). The certificates as they were are kept in the volume as
`caddy.before-<stamp>`; on a volume that was empty (`./flow down` and the
volume removed) there is nothing to keep. When the web service is fine with
the restored ones, delete them:

```sh
docker compose exec web rm -rf /data/caddy.before-<stamp>
```

On another machine, from the four files of one backup:

1. Install Docker, check out the repository, `cd deploy`, and copy
   `flow-<stamp>.env` to `deploy/.env` (`chmod 600 deploy/.env`).
2. Put the three other files, the manifest among them, into `deploy/backups/`.
3. `./flow check && ./flow up --build`. The empty volumes start with a new
   database and a new root.
4. `./flow restore backups/flow-<stamp>.sql.gz --check`, then without
   `--check`, then the certificate archive.

The database, the root and the secrets are then those of the backup: phones
that have that root installed need nothing, and logged-in users stay
logged in. A backup of an older version can be restored: the server adds
what its schema needs when it starts.

This was exercised on this machine as the same sequence after
`docker compose down -v`, and not on a second machine. In the test of this
machine nine dumps that are damaged or hold more than tables are refused, and
nothing of them is loaded.

A port in use ends `./flow up`, `./flow upgrade` and `./flow rollback` before
anything is started ("Nothing was started") and names who holds the port.
Nothing is ever stopped for it. With a UDP range every port of it is checked:
by `lsof`, by `ss` where there is one, and by the UDP ports other projects'
containers publish. The ports taken are named one line each, five at most, then
the count. A socket that is connected holds its local port; a remote port is
nothing. On Linux, a user who is not root sees that user's sockets in
`lsof`; a port held by somebody else is found by `ss` and named as such. When
Docker is not installed or not running, the command says so and starts
nothing.

Over a long run: each service's log is at most 10 MiB times 5 files, about
50 MiB per service; `./flow backup` files stay in `deploy/backups/` until you
delete or move them; the database grows with the meetings recorded. No
container has a memory limit, so the host's memory (on Docker Desktop, the
VM's) is the limit. `./flow status` prints what Docker uses on this disk and
what is left.

### Upgrade and rollback

1. `./flow upgrade --build` (or `--pull`) checks the configuration and the
   ports, backs up the database and the certificates, and writes
   `deploy/backups/upgrade-<stamp>.txt` with the images it replaces. Each of
   them is also kept under a second tag, `<service>:prev-<tag>-<stamp>`.
2. It rebuilds or pulls, and starts the new version behind a health gate.
   When a service does not become healthy it prints that service's last log
   lines, the record to roll back to, and what to do next. The kept images
   stay.
3. `./flow rollback backups/upgrade-<stamp>.txt` puts the recorded images
   back and starts them behind the same health gate. Afterwards it checks
   that every container runs the recorded image, for a local build and for
   registry images alike.

What a rollback does not do:

- The database and the certificates stay as the new version left them.
  `./flow restore backups/flow-<stamp>.sql.gz` brings back the dump made
  before the upgrade; everything written since is lost. Do it only when the
  old version cannot read the newer database. Schema changes are additive
  and run on start: Spring adds missing columns only to the database named
  in `DB_NAME`.
- The images before an upgrade are kept until the next successful upgrade
  removes them. Without them the old images are gone: a rebuild or a pull
  under the same tag deletes the previous image on Docker with the
  containerd image store (Docker Desktop). A record whose kept images were
  removed (`docker image prune`, another machine) cannot be rolled back from
  what is on this machine. With a local build, check out the earlier commit
  and run `./flow up --build`. With a registry, `docker pull` brings an old
  tag back while the registry still has it: that fails when the tag was
  pushed again.
- When `JWT_SECRET` changed in between, everybody logs in again.

A rollback needs no registry: it runs from the images kept on this machine.

Rolling back was exercised here after an upgrade: web came back on the
recorded image and the stack was healthy.

## Troubleshooting

Run `./flow status` first. It tells whether each container is healthy, how
much CPU and memory each one uses, and whether the edge answers with a
certificate from `flow-root.crt`. It exits 1 in two cases, with every
container healthy or not, and the line says which: the site does not answer
from this computer (usually the address of this computer changed, and
`./flow lan` tells), or it answers with a certificate that `flow-root.crt`
does not cover (the certificate volume was lost or replaced: the row below).

| Symptom | Cause and fix |
| --- | --- |
| Phone shows "Your connection is not private" | The root certificate is not installed on that device, or the device got another one. `./flow ca` prints two hashes; compare them with the file on the device before installing |
| `https://` worked, now the same phone refuses | The `caddy-data` volume was lost or replaced: `docker compose down -v`, or a restore from the certificate archive of another installation. The root is another one now; install `flow-root.crt` again. A change of the site address alone does not change the root |
| Another device cannot open the site | `./flow status` exits 1 and `./flow check` names the address this computer has now when the address in `.env` is another one: put the new address in `FLOW_SITE_ADDRESS` and `SFU_NAT_IPS`, run `./flow up`. `./flow lan` tells whether the site answers from here. Then sections 1 and 6 of `deploy/test/device-checklist.md`: same network, no client isolation on the access point, no VPN on the phone |
| Registration answers 403 | `FLOW_REGISTER_CIDRS` is set and the edge sees the device outside those networks. On Docker Desktop every request from this computer showed one internal address in the test here, and a phone's was not measured: allow the address `./flow access` shows for that device, or leave the key empty |
| Page opens, meeting stays "connecting" | UDP to the SFU is blocked. With the phone in the room, `./flow traffic`: received bytes stay at zero when its UDP does not reach `SFU_UDP_MUX_PORT` on `SFU_NAT_IPS`. `node test/e2e-https.js` tells whether media flows from this computer; on a public host add TURN |
| Meeting works on the LAN, not from a phone on cellular | That network needs a relay: see TURN above. With the profile on, `node test/turn-check.js` says whether Coturn answers at the address in `FLOW_TURN_URLS` |
| `./flow up` ends with "some services did not become healthy" | It prints the last log lines of each failed service. Fix the cause and run `./flow up` again. After `./flow upgrade` the message also names the record to roll back to and what to do next: `./flow rollback backups/upgrade-<stamp>.txt`, with the images of the version before kept on this machine and the data as it is |
| `./flow up` says a port "is in use by" something | 80, 443, the UDP port or a loopback port is taken, and the message names what holds it. Nothing was started and nothing was stopped: stop the other program yourself, or change the port in `.env` (`FLOW_HTTP_PORT`, `FLOW_HTTPS_PORT`, `SFU_UDP_MUX_PORT`, `FLOW_MYSQL_HOST_PORT`, `FLOW_SPRING_HOST_PORT`, `FLOW_SFU_HOST_PORT`). With a UDP range (`SFU_UDP_PORT_MIN`, `SFU_UDP_PORT_MAX`) each port of the range that is taken has its line, five at most, then the count; `./flow check` says the same as a warning beforehand |
| `./flow restore` refuses a file | The file is not what its backup wrote, it does not end well, or it holds more than tables: the message says which. Nothing was restored. `./flow restore FILE --check` says the same without changing anything. A `.part` file is a backup that was interrupted: run `./flow backup` |
| `./flow check` warns that the site address is on a virtual interface | On Linux, the address chosen is that of a bridge or a tunnel, where devices do not reach this computer: put the address of the network card in `FLOW_SITE_ADDRESS` and `SFU_NAT_IPS`, or `./flow init ADDRESS`; `./flow lan` lists the addresses |
| "docker is not installed" or "docker is not reachable" | Start Docker Desktop, or `systemctl start docker` on Linux, and run the command again. Nothing was started |
| `./flow check` names a key | The value does not fit that key, and the message says what it needs. Put a fitting value in `.env` and run `./flow up` |
| Edge is down | `./flow logs web`, `./flow access`, `curl -sS http://127.0.0.1:8280/api/health` and `curl -sS http://127.0.0.1:7300/health` from this host tell whether Spring and the SFU are up behind it |
| Spring unhealthy | Read `./flow logs spring`. Usually a changed secret, or a database that Spring refuses to patch |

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
| `deploy/test/acceptance.sh` | boots the stack and checks everything on this page except a real call; `--teardown` stops the stack at the end. It restarts the stack and changes `.env` for a while; the operator's file comes back at the end |
| `deploy/test/hardening.sh` | 11 steps on backups and restores, the UDP range, addresses and networks, upgrade and rollback, the registry path and recovery, in a compose project of its own (`flow-rc2`) on other ports; removes the project at the end. macOS only, as it is |
| `deploy/test/device-checklist.md` | the procedure for real devices: the address, the certificate, a call, and what the symptoms mean |
| `deploy/test/e2e-https.js` | two Chrome windows in a real call over HTTPS |
| `deploy/test/turn-check.js` | a TURN allocation with a credential Spring minted, and whether the relay is reachable |
| `deploy/native/` | the same build without Docker on a host of its own: two systemd units, the environment files without their secrets, the database and the account, the nginx servers, the certificate hook, log rotation, and a README that is the record of one such host |
| `deploy/test/public-accept.sh` | a public site from outside, without a browser: certificate, redirect, headers, REST, the signaling WebSocket, the password policy. 57 checks; it stops with exit 3 while the site is in maintenance, and passed all 57 twice against the live site on 2026-12-06 |
| `deploy/test/e2e-public.js` | two Chrome windows in a real call through a public domain, and whether the media went to the site's UDP port |
| `deploy/test/e2e-rc3-public.js` | two Chrome windows through a public domain in the hosted meeting: the mode changed while everybody stays, the speaking right asked for, denied, granted, transferred and revoked, the screen right, a 1920x1080 screen in one layer with its annotation, what stays after it stops, a reconnect, the host leaving, a room created as hosted, and the history. In these two pages the screen is a drawn picture of the size the page asks for |
| `deploy/test/admin-page-public.js` | one Chrome window at `/admin` of a public site, as somebody who is not the administrator: the login page without a login, the page's own refusal and 403 from its two APIs for an ordinary account. The page as the administrator sees it is not in it: on the public site that account is the owner's |
| `.github/workflows/ci.yml`, `release.yml` | tests, an image build on amd64, release images for amd64 and arm64 |

The test scripts register accounts in the deployment's database and leave
them there, with passwords nobody knows. New accounts use a username that
matches `^ft-[0-9a-z]{4,16}$`. `deploy/test/cleanup-marked.sh` deletes only
those accounts and the rooms they host. It is a dry-run until `--apply`
and `FLOW_CLEANUP_APPLY=yes`, and it refuses `flow_public`, `flow_capstone`
and `txhy_meeting` before it connects. It was not run against the public
database. Accounts already there from 2026-12-06 and 2026-12-07 do not
carry this marker, so the script does not select them.

## What is verified here, and what is not

Verified on one machine (macOS arm64, Docker Desktop 29.3, Compose 5.1). The
commands, numbers and evidence files are in `docs/deployment.md`:

- `deploy/test/acceptance.sh`: boot through `./flow up --build`, the LAN
  certificate with its fingerprints and a chain that names the site, trust
  being required, the edge, port isolation, register, login and admin, log
  hygiene in the access log and in the error log, persistence over
  `down`/`up`, restart recovery, backup and restore of the database and of
  the certificate volume, a full restore after every volume was removed, a
  site address change with another HTTPS port, registration restricted by
  network, a UDP port change and a UDP range, TURN with a weak and a strong
  secret, `./flow upgrade --build` and `./flow rollback`, resource usage.
- `deploy/test/e2e-https.js`: a call between two Chrome windows over HTTPS
  with media flowing to the published UDP port, with one port and with a
  range.
- On Docker Desktop for Mac, UDP reaches the SFU's published port from this
  computer.
- All five images build for amd64 and arm64: the SFU from the usual
  registries; the other four from mirror registries with only the base image
  lines changed, because `auth.docker.io` did not answer from this network.
- The configuration errors of `./flow check`: a wrong value, a weak TURN
  secret, a port in use, Docker not running.
- MySQL's memory with and without the performance schema, on this
  deployment: 444 MiB and 200 MiB.
- An address change on a running deployment. This computer's address changed
  in the night of 2026-12-05 while the stack ran: `./flow lan` named the old
  address, the two values of `.env` were changed, `./flow up` brought the
  site back with the same root certificate.
- `./flow up` and `./flow status` when the address in `.env` is not this
  computer's, and after the certificate volume was lost: exit 1, with a line
  that says which of the two it is. `./flow check` warns in the first case
  and names the addresses this computer has. Both are checked by the
  acceptance (steps 11 and 12).
- `deploy/test/hardening.sh`, in a compose project of its own: nine damaged
  or unsuitable dumps refused, and none of them into the database being
  restored, plus `--check`; the
  certificate archive checked before a restore; the UDP range and the single
  UDP port, against programs of this computer and containers of other
  projects; upgrade and rollback for a local build and for registry images
  on a local plain-HTTP registry; recovery after every volume was removed.
  The address choice on Linux was run on six layouts with a fake `ip`, and
  the port functions in Ubuntu 24.04 containers on this computer: neither is
  a Linux host.

Not verified:

- A public certificate from Caddy on a real host. Let's Encrypt was run on
  one real host, with certbot and that host's own nginx, for the native
  layout (`deploy/native/README.md`), not with Caddy.
- The native layout a second time, on another host. It is live on one host
  since 2026-12-06 18:02:25 CST, `https://flow.plainlist.space`, where the
  acceptance script and the two-browser call ran against the public domain.
  What ran there and what did not is in `deploy/native/README.md`.
- `deploy/test/public-accept.sh` and `deploy/test/e2e-public.js` from another
  network than the one they ran from: both passed from one computer's network.
- A Linux host. The address choice and the port functions ran on fixtures
  and in Ubuntu containers here; `./flow` as root on a Linux host, and what
  `lsof` names there, were not run.
- A registry over the network with a login (GHCR or another), and release
  images pulled by `./flow upgrade --pull` from it.
- A call between two physical devices. Both browsers of the call test were
  on this computer; that another device reaches this computer's address is
  not verified. `deploy/test/device-checklist.md` is for that.
- The client address the edge logs when another device connects: every
  request from this computer showed one address, that of Docker Desktop's
  forward.
- The TURN relay at an address phones can reach.
- The certificate steps on a physical Android or Windows device; anything
  on an iPhone.
- Images running on amd64, and the GitHub workflows on GitHub.

The configuration for those is in this directory; the boundary is stated in
`docs/deployment.md`.

A healthy HTTP check is not a WebRTC check. `./flow status` says the edge
answers; `deploy/test/e2e-https.js` is what proves media flows, from this
computer.

### 会议邀请 Web Push

Web Push 默认关闭。要在公网实例启用，为该域名生成独立的 VAPID 密钥对，将下面三个环境变量写进受保护的服务环境文件（Docker 使用 `deploy/.env`，原生部署使用 `/etc/flow-public/app.env`）：

- `FLOW_PUSH_VAPID_PUBLIC_KEY` 和 `FLOW_PUSH_VAPID_PRIVATE_KEY`：P-256 公钥（65 字节未压缩格式）和私钥（32 字节），均使用无填充的 Base64URL。
- `FLOW_PUSH_VAPID_SUBJECT`：部署维护者的 `mailto:` 或 `https://` 联系地址。

使用 Node.js 可生成符合上述格式的密钥。把输出直接重定向到只有部署账户可以读取的文件：

```sh
umask 077
node -e 'const k=require("node:crypto").createECDH("prime256v1"); k.generateKeys(); const d=k.getPrivateKey(); const p=Buffer.concat([Buffer.alloc(32-d.length),d]); console.log("FLOW_PUSH_VAPID_PUBLIC_KEY="+k.getPublicKey().toString("base64url")); console.log("FLOW_PUSH_VAPID_PRIVATE_KEY="+p.toString("base64url"))' > flow-push.env
```

重启 Spring 并更新前端。Spring 启动时会在配置允许的数据目录中新增订阅表。服务器需要能出站访问浏览器推送服务。请长期保留同一对密钥，换钥后旧设备需要重新开启订阅。遇到推送失败时，站内邀请仍可查看。

启用后，支持 Web Push 的浏览器在用户首次登录进入首页时显示一次通知授权引导。点击开启通知才会请求系统权限；稍后再说或拒绝不影响站内邀请，用户仍可从首页手动开启。退出登录不会重置引导记录。iOS 普通网页仅显示安装提示。

使用两个测试账号在 Android Chrome 及 iOS 16.4+ 主屏幕版 Flow 验收。收件人开启通知后退出前台或锁屏，发件人发送邀请，收件人点通知应直接进入对应的入会流程。分别检查带密码的会议、已关闭的会议、关闭通知和退出账号。已有 PWA 若提示更新，需先应用新版本。
