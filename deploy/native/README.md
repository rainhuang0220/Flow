# Flow without Docker: one public host

The same three artifacts as the compose deployment, run by systemd on a host
that serves other sites too: Spring and the Go SFU as two services of an
unprivileged account, the page and the two listeners behind the nginx that is
already there, and one database of the MySQL that is already there. Nothing is
published except the site's own 80, 443 and one UDP port.

The host is a Tencent Cloud CVM with Ubuntu 22.04.5, 2 GiB of memory and a
50 GiB disk, managed with the BT panel (宝塔): its nginx 1.28.1 serves every
site, its MySQL 5.7.43 holds the databases of other projects beside Flow's,
`flow_public`. OpenJDK 17.0.18 is the host's own. The release serving
`flow.plainlist.space` is `9dd6d7e45c40d15ee61d1d1e4107eb72724a1486` (RC3.0.1)
since 2026-12-07 12:10:07 CST. `90f224a77de2fc5569d63075d2c8707916266b84`
(RC3.0), which it served from 01:37:25 the same day, stays beside it for a
rollback, and so does `bb529b84c9c56116d5a252f021169288446826e4` (RC2.1).

This page is the record of that host: what is where, how to do it again, and
what was run and what was not. `docs/deployment.md` has the commands and the
evidence.

**Where it stands on 2026-12-07 (12:37 CST).** **The site is live:
`https://flow.plainlist.space`, on `9dd6d7e` since 12:10:07 CST.** It was on
`90f224a` from 01:37:25, and on `bb529b84` from 18:02:25 the day before.
The second upgrade stopped both services before the link moved. The Spring
unit lists `SuccessExitStatus=143`, and that stop read `inactive` /
`success`. The acceptance script passed 57 of 57. What a person still has
to try on a device is in `docs/deployment.md`, RC3.0.1.

| File here | On the host |
| --- | --- |
| `flow-public-spring.service` | `/etc/systemd/system/flow-public-spring.service` |
| `flow-public-sfu.service` | `/etc/systemd/system/flow-public-sfu.service` |
| `app.env.example`, `sfu.env.example` | `/etc/flow-public/app.env`, `/etc/flow-public/sfu.env`, without their secrets |
| `database.sql` | the database and the account, once (on this host the owner made them by hand) |
| `nginx/flow.plainlist.space.conf` | `/www/server/panel/vhost/nginx/flow.plainlist.space.conf` |
| `nginx/flow-acme.conf` | the bootstrap server for the certificate, removed afterwards |
| `flow-public-reload-nginx.sh` | `/etc/letsencrypt/renewal-hooks/deploy/flow-public-reload-nginx.sh` |
| `logrotate-flow-public` | `/etc/logrotate.d/flow-public`, installed 2026-12-06 13:27 CST |
| `../test/public-accept.sh` | the site from outside: certificate, REST, WebSocket, policy |
| `../test/e2e-public.js` | two Chrome windows in a call through the public domain |
| `../test/e2e-rc3-public.js` | two Chrome windows in the hosted meeting through the public domain |

## Requirements

- Linux with systemd. Written and run on Ubuntu 22.04.
- To build: JDK 17, Maven 3.9, Go 1.25, Node 24. The same versions as
  `deploy/spring/Dockerfile`, `deploy/sfu/Dockerfile` and `deploy/web/Dockerfile`.
- On the host: Java 17, MySQL 5.7 or later with an administrator to make one
  database, nginx with a certificate for the site, and a port range of exactly
  one UDP port that the cloud lets in.
- Memory: the two services are stopped by their units at 592 MiB together
  (Spring `MemoryMax=400M`, SFU `MemoryMax=192M`). On this host they settled
  at 219 MiB and 8.5 MiB (what the cgroup accounts) at rest after an
  afternoon of calls, and the host had about 240 MiB less `MemAvailable` than
  before the start.
- Disk: about 65 MiB a release (the jar is 43 MiB, the SFU 16 MiB, the page
  a few). Keep the previous release for a rollback.

## Build a release

From a checkout of the commit to deploy:

```
cd backend && mvn -q -B -DskipTests package     # target/meeting-server-1.0.0.jar
cd sfu && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 \
    go build -trimpath -ldflags "-s -w" -o sfu ./cmd/server
cd frontend && npm ci && npm run build:release   # dist/ including browser models
```

The web release build needs Python 3.10+ and curl. It fetches pinned model
files once (about 486 MiB), verifies their SHA-256 digests, and emits a
same-origin `captions-v1/` tree. Retain this directory alongside the app.
Reuse the builder cache via `FLOW_MODEL_CACHE` for an offline rebuild. The
lighter `npm run build` omits those assets for frontend-only checks.

Run the tests first, with JDK 17 (`mvn -B -ntp test`; on a newer JDK the
Lombok of this project does not run, and the build fails to find constructors).
The backend tests need a MySQL on `127.0.0.1:3306`: `application-test.yml`
names an account and a password for a development machine, and `DB_USERNAME`
and `DB_PASSWORD` in the environment replace them. The secrets of a deployment
do not have to be unset for it: with `FLOW_ADMISSION_SECRET` and
`FLOW_INTERNAL_TOKEN` set to random values the suite passed 85 of 85, and with
a random `JWT_SECRET` `ControlPlaneTest` passed 39 of 39.

The schema of a release is `sql/flow_capstone.sql` without its two lines that
name a database, as `deploy/mysql/Dockerfile` does it:

```
sed -e '/^CREATE DATABASE/,/;/d' -e '/^USE /d' sql/flow_capstone.sql > schema.sql
```

The release directory holds five things, and its name is the commit:

```
<sha>/app.jar  <sha>/sfu  <sha>/schema.sql  <sha>/REVISION  <sha>/web/
```

Record the hashes of the four artifacts with the release. The ones of
`bb529b84` are in `docs/deployment-evidence/2026-12-06-public/artifacts.txt`,
and those of `90f224a` in `docs/deployment-evidence/2026-12-07-public-rc3/artifacts.txt`.

## Lay it out on the host

Every step below is `sudo` on the host. Nothing is run as `flow-public` by
hand: only the two services are.

### The account

```
useradd --system --user-group --no-create-home --home-dir /home/flow-public \
    --shell /usr/sbin/nologin flow-public
```

No password, no shell, no home directory. It owns nothing: the release is
root's, so the services cannot change what they run.

### The directories and the release

```
mkdir -p /opt/flow-public/releases /etc/flow-public /var/log/flow-public /var/www/flow-public-acme
chmod 700 /etc/flow-public
```

Copy the release to `/opt/flow-public/releases/<sha>` (`app.jar` 644, `sfu`
755, the rest 644, all root), then point `current` at it:

```
ln -sfn /opt/flow-public/releases/<sha> /opt/flow-public/current
```

`current` is a symlink and the only thing the units and nginx name. An
upgrade changes that one link. `/var/www/flow-public-acme` is the webroot of
the certificate challenge and the home of the maintenance marker; nginx reads
it, nobody writes to it but root.

### The two environment files

Copy `app.env.example` and `sfu.env.example` to `/etc/flow-public/` under the
names `app.env` and `sfu.env`, and fill every placeholder. Make the secrets on
the host, with the output going into a file and not onto a terminal:

```
openssl rand -hex 24 | sudo tee /etc/flow-public/db-password >/dev/null     # MySQL
openssl rand -hex 16 | sudo tee /etc/flow-public/initial-admin-password >/dev/null
openssl rand -hex 32                                                         # each of the four
sudo chmod 600 /etc/flow-public/*
```

Two secrets must be equal in the two files, or a ticket is refused: the
admission secret and the internal token. The database password must be the
first line of `db-password`. Check without printing a value:

```
sudo bash -c 'same() { a=$(grep "^$1=" "$3" | cut -d= -f2-); b=$(grep "^$2=" "$4" | cut -d= -f2-)
  [ -n "$a" ] && [ "$a" = "$b" ] && echo "$1 = $2: same" || echo "$1 vs $2: DIFFERENT"; }
  same FLOW_ADMISSION_SECRET SFU_ADMISSION_SECRET /etc/flow-public/app.env /etc/flow-public/sfu.env
  same FLOW_INTERNAL_TOKEN SFU_INTERNAL_TOKEN /etc/flow-public/app.env /etc/flow-public/sfu.env
  [ "$(grep "^DB_PASSWORD=" /etc/flow-public/app.env | cut -d= -f2-)" = "$(head -1 /etc/flow-public/db-password)" ] \
    && echo "DB_PASSWORD = db-password: same" || echo "DB_PASSWORD vs db-password: DIFFERENT"'
```

### The database and its schema

One database, one account for it, local connections only, utf8mb4. Whoever is
the MySQL administrator makes them: `database.sql` for a shell, or in the BT
panel the form 数据库 → 添加数据库 with database `flow_public`, user
`flow_public`, the password from `/etc/flow-public/db-password`, access
「本地服务器」 and charset utf8mb4. The service needs eight privileges on that
database alone: SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX and
REFERENCES. The six foreign keys of the schema are why REFERENCES is among
them: without it the import stops at the second table. A panel form that
gives all privileges on the database gives these eight and more;
`database.sql` holds the two statements that leave the eight afterwards. With
the eight, the import of the schema and a whole meeting ran on this host's
MySQL 5.7.43 on 2026-12-06, and no statement was refused. The account is
`'flow_public'@'localhost'` and nothing wider: MySQL of this host listens on
the public address too (its port answers from outside).

Do not reset the MySQL root password and do not reuse another project's
account to get there. Without an administrator, this step waits.

Check the account over TCP, as the service uses it, before importing with it:

```
sudo bash -c 'export MYSQL_PWD="$(head -1 /etc/flow-public/db-password)";
  /www/server/mysql/bin/mysql --protocol=TCP -h127.0.0.1 -uflow_public -N \
    -e "SELECT CURRENT_USER(); SHOW DATABASES; SHOW GRANTS;"'
```

`CURRENT_USER()` must say `'flow_public'@'localhost'`, `SHOW DATABASES` must
list `flow_public`, `information_schema`, at most `performance_schema`, and
no other database of the server, and the grants must be on `flow_public.*`
only. Then import, with the same account:

```
sudo bash -c 'export MYSQL_PWD="$(head -1 /etc/flow-public/db-password)";
  /www/server/mysql/bin/mysql --protocol=TCP -h127.0.0.1 -uflow_public flow_public \
    < /opt/flow-public/current/schema.sql'
```

and `SHOW TABLES` lists seven tables. The import proves the grants for the
schema; the service then needs no administrator ever: it alters its own
tables at startup (`SchemaPatch`, on the databases in
`FLOW_SCHEMA_CATALOGS`).

### The certificate and the web server

While there is no certificate, the site answers on port 80 only, and only the
ACME challenge: `nginx/flow-acme.conf` is that server. With it installed in
`/www/server/panel/vhost/nginx/` and nginx reloaded:

```
certbot certonly --webroot -w /var/www/flow-public-acme -d flow.plainlist.space
```

Then replace it by `nginx/flow.plainlist.space.conf`, which needs the
certificate under `/etc/letsencrypt/live/flow.plainlist.space/`, put
`flow-public-reload-nginx.sh` in `/etc/letsencrypt/renewal-hooks/deploy/`, and
reload nginx again. `nginx -t` before every reload: this nginx serves the
other sites, and a file that does not parse takes all of them down at the next
restart. Keep the file that is replaced: `/opt/flow-public/backups/` holds the
vhost file that was on the host before 13:26 CST on 2026-12-06, and putting
such a file back is `install -m 644 -o root -g root`, `nginx -t`, and a
reload.

Renewal is certbot's own timer. To prove the path once, for this certificate
alone: `certbot renew --cert-name flow.plainlist.space --dry-run`. A dry run
proves the challenge and the renewal; it does not run the deploy hooks (this
certbot, 1.21.0, logs that it skips them), so the reload is first run at the
real renewal. To exercise the hook by hand, which reloads the shared nginx:

```
sudo RENEWED_DOMAINS=flow.plainlist.space \
  /etc/letsencrypt/renewal-hooks/deploy/flow-public-reload-nginx.sh
```

The site answers 503 to everything while the maintenance marker exists:

```
touch /var/www/flow-public-acme/maintenance       # in: every path answers 503
rm    /var/www/flow-public-acme/maintenance      # out: the site serves
```

### The two services

Copy the two units to `/etc/systemd/system/` and `systemctl daemon-reload`.
They are not enabled until they are healthy.

| | Spring | SFU |
| --- | --- | --- |
| Listens on | `127.0.0.1:18280` | `127.0.0.1:17300` and UDP `54100` |
| Runs as | `flow-public` | `flow-public` |
| May use at most | 400 MiB (`-Xmx128m`) | 192 MiB (`GOMEMLIMIT=100MiB`) |
| Filesystem | read-only, its own `/tmp` | read-only, its own `/tmp` |
| Logs to | the journal | the journal |

`ProtectSystem=strict` makes the whole filesystem read-only for them, which is
why they write no file: Spring keeps uploads in memory and logs to stdout.

## Start, and take out of service

The marker up first, so nobody sees a half-started site. Look at `MemAvailable`
in `/proc/meminfo` before the start: 750 MiB were available on this host on
the day of the setup.

```
sudo touch /var/www/flow-public-acme/maintenance
sudo systemctl start flow-public-spring.service
sudo journalctl -u flow-public-spring.service -n 60 --no-pager
curl -s http://127.0.0.1:18280/api/health
sudo systemctl start flow-public-sfu.service
curl -s http://127.0.0.1:17300/health
```

Look for the line `created the initial admin account` on a first start, and
for no ERROR. The schema patch (`SchemaPatch`) adds what an older schema
lacks and logs nothing either way: a start on a current schema writes no line
about it. On this host on 2026-12-06, health answered 200 twelve seconds
after the start of Spring and two seconds after that of the SFU. Then, and
only after both answer, take the marker down and enable the units:

```
sudo rm /var/www/flow-public-acme/maintenance
sudo systemctl enable flow-public-spring.service flow-public-sfu.service
```

Out of service, in the other order: the marker up, then
`systemctl stop flow-public-sfu.service flow-public-spring.service`. The
marker can stay for as long as needed: it is a 503 with one line of text.

The Spring process catches that stop, finishes the shutdown hooks, and
leaves with status 143. The unit file in this directory lists
`SuccessExitStatus=143`, so a planned stop is a success and
`Restart=on-failure` does not start it again. Exit status 1 is still a
failure. The copy installed on the public host was not reloaded and the
service was not restarted for this line: until that host's own unit is
reloaded, a planned stop of the installed service still reads `failed`.

A restart in place (`systemctl restart` of one or both) is a few seconds
during which the page does not answer. Meetings in progress end for their
participants; the service settles their rooms by itself afterwards.

## Verify from outside

On another machine, not on the host:

```
deploy/test/public-accept.sh https://flow.plainlist.space
node deploy/test/e2e-public.js https://flow.plainlist.space 54100
```

The first checks the certificate, the redirect, the headers, REST, the
signaling WebSocket and the password policy of RC2.1 without a browser, and
prints no secret. The second makes a real call between two browser windows:
registration, a private room, a wrong and the right password, audio both ways,
screen sharing, annotation, a dropped connection, the host leaving, and the
meeting ended. It fails with the candidates it saw when the media path is
closed. Both were run against the live site on 2026-12-06: 57 of 57 checks
twice, and the call passed. The numbers each of them prints mean what
`docs/deployment.md` says they mean: the call script reports bytes and packets
that the browsers decoded, and the nominated pair of each.

Then a phone on another network, by hand: section 8 of
`deploy/test/device-checklist.md` is the procedure. Two windows on one
computer are one network: they do not prove a second one, and cellular data
is where a meeting is most likely to be wanted.

**When media does not flow.** A page that opens and a meeting that stays
"connecting" is UDP that does not arrive. On the host:

```
sudo timeout 20 tcpdump -ni any -l 'udp port 54100'
```

and from a phone or another network, while it listens:

```
nc -u 175.24.134.228 54100        # a line of text, then Enter
```

Read the lines once tcpdump has written them (`-l`, or after it has exited:
without a terminal it writes in blocks, so a count taken early is 0 for
nothing). No lines: the datagrams are dropped before the host, at the security
group of the cloud or at a network ACL in front of it. One more sign tells a
rule made for the wrong protocol from a rule that does not apply: with
`nc -l 54100` on the host and `nc -v 175.24.134.228 54100` from outside, a
connection that opens means TCP is let in on the port and UDP is not.

That was the state before the launch, on 2026-12-06 at 04:51 CST, from one
network: ICMP and TCP arrived at the host, TCP on port 54100 too, and UDP on
it did not, while the answer to a UDP request made by the host itself was
captured (`docs/deployment-evidence/2026-12-06-public/port-instrument.txt`).
The owner solved it on the cloud side: before the launch the port echoed five
of five datagrams from the owner's client, and the calls of the evening
carried media from this computer's network too. A network that lets no UDP
out at all is the other case, and it needs the relay of the next part.

## TURN, for networks that close UDP

A browser and the SFU find each other whenever the browser's network lets
UDP out, whatever NAT is behind it: the SFU has one public address, and a
reply to a packet that went out is let back in. The networks that need a
relay are those that pass no UDP at all, or only through a proxy: for them
TURN over TCP or TLS is the remaining path.

The product has it: `FLOW_TURN_URLS`, `FLOW_TURN_SECRET` and
`FLOW_TURN_TTL_SECONDS` in `app.env` make Spring hand every client a
credential that expires, and the compose deployment runs Coturn for it
(`deploy/README.md`, TURN). On this host nothing is deployed for it and no
relayed call was made. The calls of 2026-12-06 needed none: each browser
nominated a pair straight to the SFU on 54100, also with no STUN server given
to it. What it would take:

- Coturn on this host, on UDP and TCP 3478, with `use-auth-secret` and the
  value of `FLOW_TURN_SECRET`: `deploy/turn/turnserver.conf.example` has the
  settings.
- A relay range of UDP ports in the same security group as 54100; every
  relayed client takes one port of it.
- 3478, TCP and UDP, in that security group too.
- For TLS, a second address or a stream proxy in front of nginx, because 443
  is the site's own.

Its memory on this host, and a call through it, are not measured.

## Day to day

**Health and logs.**

```
systemctl status flow-public-spring.service flow-public-sfu.service
curl -s http://127.0.0.1:18280/api/health      # {"status":"ok",...}
curl -s http://127.0.0.1:17300/health
sudo journalctl -u flow-public-spring.service -u flow-public-sfu.service -n 100 --no-pager
sudo tail -n 20 /var/log/flow-public/access.log
```

`/api/admin/health` adds the database and the SFU to the answer and needs an
ADMIN account. The access log holds an address, a time, a method, a path, a
status and a size: no query string, so no ticket reaches it.

**Memory.** The units are ceilings, not reservations. Before adding anything
to this host, look at `/proc/meminfo` and at `systemctl status` of both, and
remember that a service stopped for the memory is somebody else's.

**Back up the database.** The application account is meant to read all of its
own database, so this needs no administrator:

```
sudo bash -c 'export MYSQL_PWD="$(head -1 /etc/flow-public/db-password)";
  /www/server/mysql/bin/mysqldump --protocol=TCP -h127.0.0.1 -uflow_public \
    --single-transaction --no-tablespaces flow_public' > flow_public-$(date +%F).sql
```

Keep the dump off the host. A dump has password hashes of every account in
it: treat it like `app.env`.

**The certificate.** `certbot certificates` shows the dates.
`systemctl list-timers certbot.timer` shows the next attempt. Renewal reloads
nginx through the hook; a renewal that succeeds and a hook that fails leaves
the old certificate in use, so after a renewal `curl -vI https://flow.plainlist.space`
must show the new dates.

**Rotate a secret.** Edit the file on the host, then restart what reads it.
`JWT_SECRET` logs everybody out. The admission secret and the internal token
must be changed in both files and both services restarted together, or every
ticket is refused in between. The database password is changed in MySQL and
in `app.env` and `db-password` in the same minute, with the marker up.

**Close registration.** `FLOW_REGISTRATION=closed` in `app.env`, then restart
Spring. Login and joining stay open; the API answers 403 to
`POST /api/auth/register`.

**Logs.** `logrotate-flow-public` keeps two weeks of the access and error
logs, compressed, and tells nginx to reopen them. It is on the host as
`/etc/logrotate.d/flow-public` since 2026-12-06 13:27 CST, and its first
rotation is the daily run after that day; a real one has not been seen yet.
For another host, copy it there owned by root with mode 644: logrotate (3.19.0
on this host) ignores a file that is writable by group or others, or owned by
another user. `/var/log/flow-public` is root's and 755, which is why no `su`
line is needed; a directory writable by others, or by a group other than root,
is refused as well. `sudo logrotate -d /etc/logrotate.d/flow-public` shows what
it would do without rotating.

## Upgrade, and roll back

An upgrade is a new release directory and the one link. The schema file of
the new release goes in first, with the application account, before anything
switches: it creates what is missing and drops nothing.

```
sudo touch /var/www/flow-public-acme/maintenance
# copy the new release to /opt/flow-public/releases/<new>
sudo bash -c 'export MYSQL_PWD="$(head -1 /etc/flow-public/db-password)";
  /www/server/mysql/bin/mysql --protocol=TCP -h127.0.0.1 -uflow_public flow_public \
    < /opt/flow-public/releases/<new>/schema.sql'
sudo ln -sfn /opt/flow-public/releases/<new> /opt/flow-public/current
sudo systemctl restart flow-public-spring.service flow-public-sfu.service
curl -s http://127.0.0.1:18280/api/health && curl -s http://127.0.0.1:17300/health
sudo rm /var/www/flow-public-acme/maintenance
```

Then `public-accept.sh` from outside. Take a dump before an upgrade whose
release notes change what a column means: `SchemaPatch` adds columns at
startup and nothing removes them, so a rollback keeps the newer columns, which
the older code does not read.

A rollback is the same with the previous release:

```
sudo touch /var/www/flow-public-acme/maintenance
sudo ln -sfn /opt/flow-public/releases/<previous> /opt/flow-public/current
sudo systemctl restart flow-public-spring.service flow-public-sfu.service
# both healthy, then
sudo rm /var/www/flow-public-acme/maintenance
```

With a dump to put back, the administrator restores it into an empty
`flow_public`: stop both services first, and drop and recreate the database,
because a restore over existing tables fails on the first `CREATE TABLE`.

**The first upgrade, as run on 2026-12-07 (`bb529b84` to `90f224a`, 01:34:04
to 01:37:25 CST).** What it adds to the steps above (`docs/deployment.md`,
RC3.0):

- A read-only guard comes before the marker: no room in the SFU, no room with
  status 1 in the database, no participant who has not left, and no request of
  a meeting in the last three minutes of the access log. A room that a check
  had left active stopped the first run, and the application's own reconciler
  ended it (`RECONCILE_END idle_and_sfu_empty`) twelve minutes later. Nothing
  was ended by hand.
- A dump of the database and copies of the configuration are taken first, with
  `SHA256SUMS`: on this host in `/opt/flow-public/backups/20261207-0115-before-90f224a/`.
- Both services are stopped before the link moves and started after it, and
  the health of both is read every second. Had it not come, the script would
  have put the link back and restarted both.
- The import created `media_grant` only, and `SchemaPatch` added eight columns
  to two tables at the start, as the application account: no statement was
  refused, and the rows and the password hashes were the same before and after.
- The marker stays up until the contract has been checked over the loopback
  and an account of the time before has logged in. Then it is removed and
  `public-accept.sh` runs from outside.
- The Spring unit reads `failed` after a stop that went well: the application
  shuts down gracefully, and the Java process leaves with status 143 after
  SIGTERM, which the unit file does not list as a clean exit. Until
  `SuccessExitStatus=143` is in `flow-public-spring.service`, `systemctl
  is-failed` says `failed` after every planned stop. The unit on the host was
  not changed in this upgrade. It was reloaded at the next one.

**The second upgrade, as run on 2026-12-07 (`90f224a` to `9dd6d7e`, 12:09:56
to 12:10:07 CST).** `docs/deployment.md`, RC3.0.1. The schema file is the
same. The unit was installed and reloaded before the stop, and both stops
read `success`. `90f224a` stays as the rollback link.
- An archive made on macOS carries `._*` files unless `COPYFILE_DISABLE=1
  tar` makes it. Thirty-two of them were removed from the host's staging
  directory before the hashes were compared.
- The room limit did not change: the SFU answered `max_peers` 500 before and
  after, and the screen share is one layer of the size asked for.

## What is verified, and what is not

Verified on the host on 2026-12-06 and 2026-12-07, with the commands and the
evidence in `docs/deployment.md`:

- The artifacts on the host were the build of `bb529b84` at the launch: five
  hashes equal to a local build, the page's index included.
- The two env files: every key is one the code reads, no placeholder is left,
  the two shared secrets are equal and the database password is the one in
  `db-password`.
- The units: `systemd-analyze verify` passes, the service account can read
  the release and run Java 17.
- The certificate: Let's Encrypt for the domain, verified against the system
  roots; TLS 1.3. Renewal simulated once for this certificate only: it
  succeeded. The deploy hook was not run.
- The maintenance answer: 503 on every path while the marker exists, from
  outside, a WebSocket handshake included; since 13:26 CST as `text/plain`,
  which headless Chrome 158 shows as the text. The reload of that change left
  every other site answering as before.
- `logrotate-flow-public`: two rotations in a sandbox on the host, with every
  path pointing at a temporary directory and a process in nginx's place; then
  installed as `/etc/logrotate.d/flow-public` (13:27 CST), where a debug run
  of the whole configuration considers both logs and names no error.
- The start (17:55 to 18:02 CST): the schema imported with the application
  account on MySQL 5.7.43, exit 0, seven tables; Spring healthy twelve
  seconds after its start and the SFU two seconds after its own; the first
  admin made by the service; both units enabled; the marker removed at
  18:02:25; the site answering 200 from the host and from outside.
- The services after an afternoon of calls: no restart, Spring at 219 MiB
  and the SFU at 8.5 MiB of their ceilings, the listeners on the loopback
  and on UDP 54100 only, both health answers 200, and the other sites of the
  host answering as before the launch.
- `public-accept.sh` against the live site: 57 of 57 checks, twice.
- `e2e-public.js` against the live site: a call with audio both ways, the
  screen, the annotation, the reconnect, the handover of the host and the
  history, in bytes, packets and frames that the browsers decoded, and the
  same datagrams counted on the host's interface.
- The first upgrade, on 2026-12-07 (01:34 to 02:06 CST): the 29 files of
  `90f224a` on the host, 29 of 29 hashes equal; the import and the patch of
  the schema on the application account; the same rows and password hashes
  before and after; the contract of the hosted meeting over the loopback, 72
  checks; an account made before the upgrade logging in on the new release;
  the index of the new release from outside, with the certificate verified;
  `public-accept.sh` 57 of 57; `e2e-public.js`, and `e2e-rc3-public.js` with
  its 27 checks of the hosted meeting, through the public domain.
- The administrator's page of the public site, as somebody who is not the
  administrator (`deploy/test/admin-page-public.js`, seven checks): the
  login page without a login, the page's own refusal for an ordinary
  account, and 403 from its two APIs. The page as the administrator shows
  it is in the list of what is not verified.
- After those checks, at 02:06:24 CST: no restart, Spring at 245 MB and the
  SFU at 5.5 MB of their ceilings, 0 ERROR lines and 26 WARN lines in
  Spring's journal (22 of refusals that a check asked for, 4 of register
  requests whose body does not parse), every room of the checks ended (the
  four that the first runs of the new call script left were ended by the
  reconciler, the last at 01:58:14), the SFU holding no room, and the other
  sites of the host answering as before the upgrade.

Not verified here, each with what it waits for:

- Another network than one. The calls ran from the network of one computer.
  Cellular data and a second network wait for a device: section 8 of
  `deploy/test/device-checklist.md`.
- A physical device: Windows, Android, a Mac other than that computer's
  Chromium, an iPhone. The certificate is from a public CA, so none of them
  has anything to install; that is a conclusion, not a test.
- The eight privileges on a schema change: the import of RC3.0, which creates
  `media_grant`, and its `SchemaPatch`, which adds eight columns, ran on them,
  and no statement was refused. A statement that drops or changes a column has
  not. If a statement is refused once, it is an error in the service's log,
  and the missing privilege is the fix.
- A network that blocks UDP, and so TURN. No relay is deployed.
- A restart of the host: the units are enabled, and a boot was not gone
  through. A meeting with many participants, and a long-running deployment.
- A rollback on the host: the first upgrade ran as above and never had to go
  back. The dump was made with the application account and read to its end;
  putting one back has not run. And the deploy hook in a real renewal.
- A real rotation of the logs. `logrotate-flow-public` is installed; its
  first daily run, at 2026-12-07 00:00 CST, wrote its state and rotated no
  file, and why was not established (`docs/deployment.md`, RC3.0).
- The administrator's page as the administrator shows it. The admin API was
  read on the loopback by the smoke script of the upgrade, and the page was
  opened in a browser as an ordinary account, where it refuses. The
  administrator of the public site is the owner's account, and no browser
  was logged in as it (`docs/deployment.md`, RC3.0).

## The files here and the files on the host, on 2026-12-06 (19:21 CST)

- `nginx/flow.plainlist.space.conf` is the host's file since 13:26:55 CST.
  Until then the host's file had four lines less: a comment and
  `default_type text/plain;` in the 443 server. Without the line the
  maintenance answer has the type `application/octet-stream`, and with
  `nosniff` a browser refuses it: Chrome 158 shows `ERR_INVALID_RESPONSE`
  instead of the line of text. With the line, an nginx 1.27 container with the
  same `if` and header answers `text/plain`
  (`docs/deployment-evidence/2026-12-06-public/maintenance-content-type.txt`).
  With the owner's word the file was replaced and nginx reloaded once: that
  Chrome shows the text on the live site, and the other sites answer as before
  (`docs/deployment-evidence/2026-12-06-public/maintenance-fix-and-logrotate.txt`).
  The file that was there is kept in `/opt/flow-public/backups/`.
- `logrotate-flow-public` is `/etc/logrotate.d/flow-public` on the host since
  13:27:39 CST.
- `database.sql` has not been run on this host: the owner made the database
  and the account by hand, so the file's way through MySQL 5.7 is still
  untried. The schema itself was imported on 5.7.43.
- The two units, the hook and the ACME server block are byte for byte the
  host's. The two env examples carry the keys of the host's files, with
  placeholders where the host has values.
