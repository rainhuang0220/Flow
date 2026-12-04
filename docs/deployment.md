# Deployment record

This is the record behind `deploy/README.md`: what was run on this machine,
what came out of it, and what was not run. It covers the self-hosting
deployment only: Dockerfiles, the compose project, the `deploy/flow` helper,
its tests, and the CI workflows. Two parts:

- **Round 2** (2026-12-04, ending in the night of 2026-12-05, on top of
  `7e6ca52`): operations, the edge, and the preparation for real devices. It
  comes first.
- **Round 1** (the first delivery, baseline `8e0f43f`): further down, as it
  was written then. Where round 2 changed something, a line says so.

## Round 2: operations, the edge, and real devices

Branch `feat/deployment-ci`, on top of the first delivery (`7e6ca52`), same
machine, same compose project `flow-deploy`. The site address was
`https://172.17.138.141`. **Since 2026-12-05 00:54 it is
`https://10.165.53.122`**: at 00:35 the computer changed networks while the
stack ran; the section "The address, and what Docker Desktop does with it"
has that hour. The stack that round 1 left running stayed up as the asset
under test until the first acceptance run below. **That run, a second one
that failed at step 11, and a third one ran the build of the five images
(from the cache: the images are the same as before), restarted the stack,
moved the edge to ports 28080 and 28443 for one step each, and removed and
restored every volume of the project.** After the first and the third the
call test ran, and MySQL was started twice more for one measurement. At the
end the stack is healthy on the default configuration with the root
certificate it had before. Nothing was pushed, `main` was not touched, no
remote workflow was started, and no other session's container, volume,
image, port or database was touched.

### What changed

| Area | Before | Now |
| --- | --- | --- |
| SFU behind the edge | every `/sfu/*` request reached the SFU: its demo page and its token-protected API were one request away | two paths are routed, `/sfu/ws` and `/sfu/health`; every other `/sfu/*` answers 404 at the edge |
| Logs | the access log dropped Authorization, Cookie and `X-Flow-Internal`; an error line (a 502 while an upstream restarts) logged the whole request, and the invite page repeated the admission ticket in `Referer` | `Referer` is dropped as well, the ticket value is replaced, and the error log gets the same filter |
| Another HTTPS port | `FLOW_SITE_ADDRESS=192.168.1.50:8443` put the port into Caddy's site key, so Caddy listened on 8443 inside the container and web never became healthy | the site key is the host without its port; `FLOW_HTTP_PORT` and `FLOW_HTTPS_PORT` are the host ports; port 80 serves the root certificate and redirects to the address with its port, in LAN and in public mode |
| Registration | open, with no way to close it | `FLOW_REGISTER_CIDRS` makes the edge answer 403 to `/api/auth/register` outside the listed networks. Open by default, as before |
| Backups | a MySQL dump, written with the default umask (644 in a 755 directory) | the dump, the certificate volume and a copy of `.env`, each 600 in a 700 directory; `./flow restore` takes either archive |
| Rollback | by image ID, which after a rebuild under the same tag is gone on this Docker | the upgrade keeps the previous images under `prev-<tag>-<stamp>` tags; `./flow rollback RECORD` puts them back and checks that every container runs the recorded image |
| `./flow` | `init`, `check`, `up`, `status`, `logs`, `restart`, `stop`, `down`, `ca`, `backup`, `restore`, `admin`, `upgrade` | plus `lan` (the addresses of this computer against `.env`), `access` (the last requests at the edge), `traffic` (what the SFU receives and sends), `ca --verify FILE`, `rollback`; `up`, `upgrade` and `rollback` refuse a held port before anything starts and name what holds it; `status` exits 1 when the site does not answer from this computer, or answers with a certificate that `flow-root.crt` does not cover, and says which; `check` warns when the site address is not an address of this computer |
| Memory | MySQL about 450 MiB at rest | opt-in `FLOW_MYSQL_PERFORMANCE_SCHEMA=off`: about 200 MiB |
| Release workflow | the job that attaches `deploy/` to a release had no write permission | `contents: write` for that job; a comment that GHCR packages are private until made public by hand |
| Tests and docs | an acceptance of 15 steps and 24 checks | 18 steps and 33 checks, `deploy/test/device-checklist.md`, and the README sections on ports, registration, exposure, memory, restore, rollback and a changed address |

### Commands run

| Command | Result |
| --- | --- |
| `./flow lan` | lists the addresses of this computer with the DHCP lease, marks the site address, prints the firewall state, and checks that the site answers from this computer; with the old address after the change: exit 1 and `error: 172.17.138.141 is not an address of this computer, so no other device can open it here.` |
| `./flow check`, `./flow status` with the old address in `.env`, after the change | `check`: `warning: FLOW_SITE_ADDRESS is 172.17.138.141, and this computer has now: 10.165.53.122 (en0). ...`, exit 0. `status`: `edge: https://172.17.138.141 did not answer with a certificate from flow-root.crt`, exit 1. Both with the first version of the fix; before it `status` exited 0 and `check` warned of nothing, and no file was kept of that |
| `./flow access 20` | the last requests at the edge: time, client as the edge sees it, method, path without the ticket, status, user agent |
| `./flow traffic` | the SFU's health and the bytes per second of five seconds: at rest `0 B/s` to `13 B/s` (the health checks inside the compose network); with 300 datagrams sent to the published UDP port, `37 KiB/s` |
| `./flow ca`, `./flow ca --verify FILE` | the certificate fingerprint and the file hash; a matching file, the same certificate in another encoding, and a different file (`NO MATCH`, exit 1) |
| `./flow check` with a wrong value | names the key and what it needs, and starts nothing: a port in the site address that differs from `FLOW_HTTPS_PORT`, a malformed CIDR, a `FLOW_EDGE_MODE` that is neither `lan` nor `public`, a weak TURN secret, `FLOW_MYSQL_PERFORMANCE_SCHEMA` other than on or off |
| `./flow up` with a held port | "port 28080/tcp (FLOW_HTTP_PORT) is in use by: ... Nothing was started." |
| `./flow up` without Docker | names it: "docker is not reachable from this shell" with Docker's last line |
| backup, restore, rollback, address change, registration | in the acceptance below, step by step |
| two upgrades one after the other | on the rehearsal stack (below): the first keeps `prev-probe-<stamp 1>`, the second keeps `prev-probe-<stamp 2>` and removes the first set; five tags of the second set remain |
| public Caddyfile with an internal certificate | `caddy validate` on both Caddyfiles: valid. A throwaway Caddy with `Caddyfile.public` and `tls internal` in place of Let's Encrypt, on loopback ports: port 80 answers `301` to `https://<site address with its port>/<path>`; HTTPS on the host port mapped from 443 serves the app (200), an API path without its upstream (502), and `/sfu/` (404) with HSTS; the container listens on 80 and 443 only. The container was removed afterwards |
| actionlint 1.7.12 on both workflows | no finding |
| shellcheck on `deploy/flow`, `deploy/test/acceptance.sh` | no warning |
| amd64 and arm64 images | below |

Before the run on the real stack, the same acceptance ran seven times on
rehearsal stacks: copies of `deploy/` with their own `.env`, the compose
projects `flow-probe` and `flow-probe2`, image tag `probe`, other ports, and
evidence under `/tmp`. The rehearsal stacks, their volumes, their images
and their files were removed afterwards, and so were the images and the
containers of the memory and the multi-arch experiments. They found most
of the problems 9 to 18 below, each fixed before `flow-deploy` was touched.
Two more were found on the deployment itself after them: 19 by the real
change of the address, 20 by the second run of the acceptance.

### The acceptance

`bash test/acceptance.sh`, from `deploy/`, without `--teardown`, against
`flow-deploy`. It ran three times.

| Run | Started | Site address | Result |
| --- | --- | --- | --- |
| 1 | 2026-12-04 23:51 | `https://172.17.138.141` | 18 steps, 32 checks, exit 0, 23:51 to 23:57. `docs/deployment-evidence/20261204-235100/` |
| 2 | 2026-12-05 00:54 | `https://10.165.53.122` | failed at step 11: 18 checks of steps 1 to 10 passed, then `FAIL: ./flow up on empty volumes`. Cause in problem 20 below. `20261205-005421/` |
| 3 | 2026-12-05 01:01 | `https://10.165.53.122` | 18 steps, 33 checks, exit 0, 01:01 to 01:07, on the helper and the acceptance as they are committed. `20261205-010118/` |

The third run is the one the steps below describe; every line is in its
`acceptance.log`. The first differs in the address and in step 11, which
then expected exit 0 from `./flow up` on empty volumes, as the helper was
then. The working tree of all three was `5c9fc97` plus the changes of this
round.

Before the first run, `./flow backup` by hand (`flow-20261204-235054`), in
case a step lost something that the run's own dump would not bring back. It
was needed once: after the second run, whose failure came right after
`down -v`. The two restores of that run's own backup are in
`20261205-005421/restore-after-failed-run.txt`.

After the third run: `.env` is byte for byte the copy that the second
run's backup made at 00:56, after the address change (`cmp` with
`backups/flow-20261205-005627.env`: identical), the root certificate is the
same one (`00:66:F8:1E:64:56:7A:FB:25:4E:C8:BD:87:4C:09:6E:E5`), four
containers are healthy on the default configuration, and no keep tag is
left. **The five images are the same as before the runs.** In all three
the build came from the cache: a build from the cache keeps the image and
its ID, and no image was created after 23:27 on 2026-12-04 (the creation
times of the five are 19:08 to 23:27). An earlier draft of this record
said the images were rebuilt with other IDs. That was wrong.

| Step | What came out |
| --- | --- |
| 1 flow check | ok, no warning |
| 2 boot | `./flow up --build`: healthy after 24 s |
| 3 LAN root certificate | fingerprint and file hash printed; a client without the root is refused (curl exit 60); HTTP serves the same bytes |
| 4 edge | the SPA, `/api`, `/sfu/health`, redirects; of the SFU only `/sfu/ws` and `/sfu/health` are routed, its demo page and its own API answer 404 |
| 5 isolation | on every interface only 80, 443 and 50000/udp; MySQL, Spring and the SFU answer on loopback only |
| 6 control plane | the schema is patched in `flow_deploy` (the deployment catalog accepted); register, login, room, ICE servers, admin, the SFU's health through Spring; a garbage token is rejected |
| 7 logs | neither edge log holds a ticket, `Referer`, Authorization, Cookie or `X-Flow-Internal`; the access log shows `ticket=REDACTED` |
| 8 persistence | `down`, then `up`: healthy after 21 s without a rebuild; user, password, role and root unchanged |
| 9 restart recovery | sfu 7 s, spring 8 s, mysql 10 s, web 7 s after the process was signalled; a manual stop stays stopped, `./flow up` starts it in 10 s |
| 10 backup and restore | the dump restores; a user registered after the dump is gone |
| 11 the whole backup | after `down -v`: a first boot on empty volumes healthy after 21 s, `./flow up` exits 1 and says that the site answers with a certificate not signed by `flow-root.crt` (the new root is `4A23184C76F5…`). `./flow restore` of the certificate archive brings the old root back, the dump the users. The three files are readable by this user only |
| 12 address and port | `192.0.2.10:28443` with ports 28080 and 28443: `./flow up` exits 1, warns that `FLOW_SITE_ADDRESS` is not an address of this computer and names the one it has (`10.165.53.122 (en0)`), and leaves the containers healthy. The edge is then reached on that address with `curl --resolve` only (`192.0.2.10` is a documentation address), and back on the default; the root did not change |
| 13 registration | 403 outside `FLOW_REGISTER_CIDRS`, allowed inside it; login and the other API paths not affected |
| 14 UDP port | 50001, then the range 50010-50020 with every port published as itself, then 50000; web, spring and mysql keep their containers |
| 15 TURN | a weak secret is refused before anything starts; with a strong one the container is healthy and Spring hands out `turn:` URLs; off again, the container is gone |
| 16 upgrade and rollback | `./flow upgrade --build` healthy after 26 s; five images kept under `prev-local-20261205-010616`. The build came from the cache, so the step then replaces web by an image with one more label: without that, a rollback would have nothing to put back. `./flow rollback`: web on the recorded image again, all healthy, the keep tags gone |
| 17 resources | mysql 440 MiB, spring 271 MiB, web 19 MiB, sfu 5 MiB |
| 18 result | the ADMIN role of the test account is removed; no secret and no password of the run is in the evidence |

Step 12 had the edge on ports 28080 and 28443 for about a minute in each
of runs 1 and 3, and step 11 removed every volume of the project and
restored them. In between, the site was not reachable on its address. The
second run stopped in the middle of step 11. Nothing else on this computer
was stopped or changed.

### After the acceptance

| Check | Result |
| --- | --- |
| `node test/e2e-https.js`, two Chrome windows on this computer, after the first acceptance | 23 steps, `ok: true`, on `https://172.17.138.141`. Both peers nominate `udp 172.17.138.141:50000` (host); the host receives 5193 bytes of audio, the guest 6613; then mute, screen share, annotation, a reconnect, host migration, the end of the meeting, history, the admin page. Console log: `20261204-235100/e2e-https-console.log`. Its screenshots and `result.json` were replaced by the later runs |
| the same, after the third acceptance | 23 steps, `ok: true`, on `https://10.165.53.122`. Both peers nominate `udp 10.165.53.122:50000` (host); the host receives 4866 bytes of audio in 100 packets, the guest 5184 in 100; the same steps up to the admin page. Evidence: `docs/deployment-evidence/e2e-https/`, whose files are this run's; console log `20261205-010118/e2e-https-console.log` |
| `./flow traffic` while the first call ran | `received 31 KiB/s, sent 18 KiB/s`, against `0 B/s` at rest |
| `./flow lan`, `./flow status`, `./flow access`, `./flow ca --verify flow-root.crt` after the first acceptance | outputs in `20261204-235100/`; client addresses are `REDACTED`; the certificate file matches |
| `./flow lan`, `./flow status`, `./flow access`, `./flow traffic` after the third acceptance | outputs in `20261205-010118/`: `lan` exit 0, with the lease renewed to 02:05:09; `status` exit 0; client addresses `REDACTED`; `33 B/s` received at rest |
| MySQL with `FLOW_MYSQL_PERFORMANCE_SCHEMA=off`, started once with the flag through the environment and then the default again | in `mysql-performance-schema-off.txt` |

The last row started MySQL twice more, around 00:02 on 2026-12-05. The
stack is healthy on the default configuration since.

The client address the edge logs is in the section about the address: it is
Docker Desktop's forward, `143.204.181.92`, on both networks. **What the
edge logs for a request from another device is not verified.** If a phone
shows the same address, `FLOW_REGISTER_CIDRS` cannot tell devices apart on
Docker Desktop. `deploy/test/device-checklist.md` says where to look.

### What Docker does with an image that loses its tag

A rebuild under the same tag deletes the previous image on this Docker
(29.3, containerd image store, which Docker Desktop uses): right after
`docker build -t X` the old image ID answers "No such image", also while a
container still runs it. Round 1's rollback by image ID could not work here
after a rebuild; it had only been tried with a second tag. With a second tag
on the old image it survives the rebuild, and tagging it back gives the
recorded ID again. That is why `./flow upgrade` keeps the previous images, and
why the acceptance builds the rollback from a keep tag.

With the classic image store (Docker Engine's default on Linux) an untagged
image stays until a prune, so the rollback by ID would work there too. The
keep tags are made in both cases.

A build that comes from the cache gives the same image ID as before. That
happened in every build of the acceptance runs on this machine: the tags
`flow/*:local` point to the images of 2026-12-04. The keep tags of the
upgrade then point to the same image as the tag, and a rollback would put
back what is running anyway. So the acceptance builds web once more with
one more label before it rolls back, and checks first that the running
image is not the recorded one.

### Memory

Measured with `docker stats` at rest on this machine, in the Docker VM (7.65
GiB). Laboratory numbers, not production performance. The row "on the
deployment" is `mysql-performance-schema-off.txt` in the evidence of this
round: MySQL started once with the flag through the environment, measured
50 s after the start, then the default started again.

| MySQL | Memory |
| --- | --- |
| `performance_schema` on (the default) | 438 to 491 MiB in the runs of round 1 and round 2; 444 and 441 MiB on the deployment, before and after |
| `performance_schema` off (`FLOW_MYSQL_PERFORMANCE_SCHEMA=off`) | 193 to 217 MiB in laboratory runs and on a rehearsal stack; 200 MiB on the deployment |

About 245 MiB saved on the deployment. What is lost with it: the `sys`
schema views and the statement history. Transactions, dumps and restores do
not use it. Spring was measured with several JVM flags of its image (255 to
295 MiB over the runs); the flags that saved about 35 MiB made the start
slower, so they were not adopted. No container has a memory limit. The four
services together: about 0.7 GiB (716 MiB after the first acceptance, 735
MiB after the third).

### Images for amd64 and arm64

`release.yml` builds the five images for `linux/amd64` and `linux/arm64` with
BuildX. On this machine, from this network:

| Image | Base image | Built for |
| --- | --- | --- |
| sfu | `gcr.io/distroless/static-debian12:nonroot` | amd64 and arm64, the unchanged Dockerfile |
| web, turn | from `public.ecr.aws/docker/library/...` and `ghcr.io/coturn/coturn:4.6.3`, only the `FROM` lines changed | amd64 |
| mysql | from `public.ecr.aws/docker/library/mysql:8.4`, only the `FROM` line changed | amd64 |
| spring | from a mirror for `eclipse-temurin:17-jre-jammy` and `maven:3.9-eclipse-temurin-17`, only the `FROM` lines changed | amd64 |

`auth.docker.io` did not answer, so the unchanged Dockerfiles could not be
built for amd64 from here. This proves the Dockerfile logic builds on amd64;
it does not prove the unchanged files, and nothing was run on amd64.

### The address, and what Docker Desktop does with it

This computer was on two networks during the round:

| | Until 2026-12-05 00:35 | Since then |
| --- | --- | --- |
| `en0`, Wi-Fi | `172.17.138.141/17`, gateway `172.17.128.1`, DHCP lease to 2026-12-07 17:19 | `10.165.53.122/24`, gateway `10.165.53.218`, DHCP lease from 00:35:12 to 01:35:11, then renewed with the same address to 02:05:09 |
| Site address | `https://172.17.138.141` | `https://10.165.53.122` since 00:54 |

Each is the address of this computer's Wi-Fi interface, not one of the
Docker VM, whose bridge is `172.17.0.0/16` and whose compose network is
`172.22.0.0/16`. The macOS application firewall is off.

**The address changed while the stack ran.** At 00:35:12 the computer got
the address of another network. Nobody had asked for it: it is the case of
the README's line "When the address changes anyway", and it showed two gaps
in `./flow`.

| Time | Command | What came out |
| --- | --- | --- |
| 00:49 | `./flow lan` | exit 1: `172.17.138.141 is not an address of this computer, so no other device can open it here`; the site did not answer |
| before 00:53 | `./flow status`, as the helper was then | every container healthy, `edge: https://172.17.138.141 did not answer with a certificate from flow-root.crt`, **exit 0**: nothing could reach the site and the command said all was well. No file was kept of it; the code had no exit for that case, and `check` had no warning |
| 00:53 | `./flow check`, `./flow status`, with the first version of the fix | `check`: a warning that names `10.165.53.122 (en0)`, exit 0. `status`: "did not answer", exit 1. The files `flow-check-before.txt` and `flow-status-before.txt` of the evidence are these: "before" is the new address in `.env`, not the fix |
| 00:53 | `./flow backup` | `flow-20261205-005332`: dump, certificate archive, `.env` |
| 00:53 | `.env`: `FLOW_SITE_ADDRESS` and `SFU_NAT_IPS` set to `10.165.53.122` | by hand; the file was not printed |
| 00:53 to 00:54 | `./flow up` | sfu, spring and web recreated, mysql kept; healthy; exit 0 |
| 00:54 | `./flow status`, `./flow lan`, `./flow ca` | the site answers with the same root `00:66:F8:1E:…` (`flow-status-after.txt`, `flow-lan-after.txt`); the leaf certificate names the new address (`leaf-after.txt`) |

Since then `./flow check` warns and names the addresses this computer has,
and `./flow status` exits 1 in two cases that it tells apart: the site does
not answer from this computer, or it answers with a certificate that
`flow-root.crt` does not cover (after the loss of the certificate volume).
The acceptance checks both, in its steps 11 and 12. The evidence of that
hour is `docs/deployment-evidence/20261205-005000-address-change/`: its
`flow-*` files were written around the fix, as the table says, and
`forward-probes.txt` and `network.txt` hold the probes below.

| Check | Result |
| --- | --- |
| Who listens on the published ports | `com.docker.backend`, on every interface: 80 and 443 tcp, 50000 udp |
| Does UDP reach the SFU through that forward | from this computer, on `172.17.138.141`: 300 datagrams of 1000 bytes in 6 s to port 50000 are `37 KiB/s` received at the SFU against `0 B/s` at rest. On `10.165.53.122`: the call test after the third run, 100 packets of audio each way through `udp 10.165.53.122:50000` |
| The address a client has at the edge | `143.204.181.92` for every connection from this computer, on both networks: also a request bound by hand to the Wi-Fi address, also to a throwaway Caddy container outside the deployment, on a port published on every interface. On a port published on loopback only the same request shows as `172.17.0.1`, the bridge gateway. Where `143.204.181.92` comes from inside Docker Desktop was not examined (`forward-probes.txt` in the evidence) |
| A container reaching the host's address | to `172.17.138.141` it times out: the VM's bridge, `172.17.0.0/16`, lies inside that network. To `10.165.53.122` it answers: the Spring container fetched the 627 bytes of `flow-root.crt` over HTTP. Nothing in the stack needs that path |
| **Another device reaching this address** | **not verified.** No second device was available. `deploy/test/device-checklist.md` has the procedure |

Two Chrome windows on this computer are a call through the edge and to the
published UDP port. They are not a LAN test with a real device.

### Problems found while verifying

9. **A port in the site address made web unhealthy.** The round-1 Caddyfile
   put the port into the site key, so Caddy listened on that port inside the
   container instead of 443. The site key is the host now; verified with
   28443 (acceptance step 12).
10. **The ticket could get into a log by two more ways.** An error line
   logged the whole request, and the invite page repeated the ticket in
   `Referer`. The error log gets the filter as well, and `Referer` is
   dropped.
11. **Backups were readable by every user of the computer.** 29 files of
   round 1 were 644 in a 755 directory: 20 dumps with password hashes and 9
   upgrade records. `./flow backup` and `./flow upgrade` tighten them, and
   the acceptance checks the modes.
12. **The README said phones need a new root when the address changes.**
   Wrong: the root lives in the `caddy-data` volume and stays. The README
   was corrected, and step 12 checks it.
13. **The upgrade record listed every `flow/*` image on the machine**, also
   those of other tags. A rollback would have retagged images that are not
   this deployment's. The record lists the images of the deployment's tag.
14. **A rollback by image ID had nothing to roll back to** on this Docker:
   see above. Found by a rehearsal; the upgrade keeps the previous images
   now, and the acceptance rolls back from a keep tag.
15. **In public mode a port other than 443 broke the redirect from HTTP**, and
   `./flow status` did not check the edge at all; `./flow restore` of a
   certificate archive ended with an error in public mode. The public
   Caddyfile has the same `:80` site as the LAN file; status checks with the
   system trust store there; the restore stops before exporting a root that
   public mode does not have.
16. **`.env` copied by hand was 644.** `./flow check` sets it to 600.
17. **The release job had no write permission** for the file it attaches to
   the release.

18. **`./flow lan` exited 1 when everything was right.** Its last line was
    `[ ... ] && exit 1`, which is 1 when there is nothing to fail. Found
    after the acceptance, which does not call `lan`: the exit codes of
    every command were then run by hand, and this was the only one.

19. **The address of this computer changed while the stack ran, and
    `./flow` said all was well.** `./flow status` printed that the edge did
    not answer and exited 0; `./flow check` printed no warning. Now
    `check` warns and names the addresses this computer has (in LAN mode,
    with an IPv4 literal, and a local Docker engine), and `status` exits 1
    and names the address. Found by the real event, in the section about
    the address; verified by acceptance step 12.

20. **`./flow up` after `down -v` said the site did not answer.** With the
    exit code of the fix for 19, the first boot on empty volumes failed the
    second run of the acceptance: a new root is issued there, the exported
    `flow-root.crt` is still the old one, and curl's exit 60 was reported
    as "did not answer". `status` tells the two apart now. That run stopped
    at step 11 (`docs/deployment-evidence/20261205-005421/`) and left the
    stack on empty volumes with another root; it was restored by hand from
    that run's own backup (`restore-after-failed-run.txt` in the same
    directory). The acceptance's step 11 expects exit 1 and the precise
    line since.

### Not run in round 2

- The workflows on GitHub; a multi-arch build through the workflow.
- The unchanged Dockerfiles for amd64 from Docker Hub, and anything running
  on amd64.
- A public host: Let's Encrypt, a DNS name, a firewall. The public Caddyfile
  was run with an internal certificate only.
- A request, a certificate installation or a call from another physical
  device; anything on an iPhone.
- A restore on another machine. The same sequence was run on this machine
  after every volume was removed.
- A real new version for `./flow upgrade`. Every build on this machine came
  from the cache; the acceptance replaces web by an image with one more
  label to stand for one.
- A meeting with many participants, and a long-running deployment.

### Commits of round 2

Eight local commits on `feat/deployment-ci`, on top of `7e6ca52`, in this
order. Nothing was pushed. `git log --oneline 7e6ca52..feat/deployment-ci`
shows the eighth with its hash: this record cannot hold the hash of the
commit it is in.

| # | Commit | Files |
| --- | --- | --- |
| 1 | `5ecc159` feat(deploy): tighten the edge: two SFU paths, filtered logs, registration networks, the HTTPS port | `deploy/Caddyfile.lan`, `deploy/Caddyfile.public`, `deploy/docker-compose.yml`, `deploy/.env.example` |
| 2 | `9602436` feat(deploy): let a small host switch MySQL's performance schema off | `deploy/docker-compose.yml`, `deploy/.env.example`, `deploy/flow` |
| 3 | `1b3bb14` feat(deploy): ./flow for real devices and for a safe upgrade | `deploy/flow` |
| 4 | `3cecb52` test(deploy): the acceptance covers the edge, the whole backup, kept images and rollback; a checklist for real devices | `deploy/test/acceptance.sh`, `deploy/test/device-checklist.md`, `deploy/README.md` |
| 5 | `e1c1f31` ci(release): grant the bundle job write on contents; say that GHCR packages start private | `.github/workflows/release.yml` |
| 6 | `5c9fc97` docs(collab): record two changes at the edge and one request for the backend | `docs/collab/changes.md` |
| 7 | `35373c9` fix(deploy): status names the case when no device reaches the site | `deploy/flow`, `deploy/test/acceptance.sh`, `deploy/README.md`, `deploy/test/device-checklist.md` |
| 8 | docs: this record and its evidence | `docs/deployment.md`, `docs/deployment-evidence/20261204-235100/`, `20261205-005000-address-change/`, `20261205-005421/`, `20261205-010118/`, `e2e-https/` |

Take them in this order, by a merge of the branch or a cherry-pick of the
range: commits 2 and 3 build on the files of commit 1, the acceptance of
commit 4 needs the helper of commit 3, and commit 7 changes the helper and
its acceptance together: the acceptance of commit 4 passes with the helper
of commit 3, and fails at its step 11 with the helper of commit 7, so the
two files of commit 7 belong together. Everything is under `deploy/`,
`.github/workflows/` and `docs/`; no source file of the backend, the SFU
or the frontend is in them. A `.env` from round 1 needs no change: every
new variable is optional.

## Round 1: the first delivery

Baseline `8e0f43f`, branch `feat/deployment-ci`. As written then, except for
the lines that say "round 2".

### Environment

| | |
| --- | --- |
| Computer | Mac (Apple Silicon, arm64), macOS 26.5 |
| Docker | Docker Desktop 29.3.0, Compose 5.1.0, 7.65 GiB of VM memory, "Enable host networking" off |
| Host tools | bash 3.2, Node 25.6.0, Go 1.25.7, Maven 3.9.12, OpenJDK 25 (so the Java tests ran in the Temurin 17 container), shellcheck 0.11.0, Google Chrome |
| Images | `node:24-alpine`, `maven:3.9-eclipse-temurin-17`, `eclipse-temurin:17-jre-jammy`, `golang:1.25-alpine`, `gcr.io/distroless/static-debian12:nonroot`, `caddy:2-alpine` (Caddy v2.11.9), `mysql:8.4`, `coturn/coturn:4.6.3` |
| Site under test | LAN mode, `https://172.17.138.141`, UDP port 50000, compose project `flow-deploy`, database `flow_deploy`. Round 2: `https://10.165.53.122` since 2026-12-05 |

The Java build uses Temurin 17 everywhere: in the image, in CI and for the
tests below. Node 24 is in the image and in CI; 25.6.0 is only on this host.

### Ports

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

### What was built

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

### Commands run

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
| `./flow backup`, `./flow restore FILE --yes` | a dump that restores; a user registered after the dump is gone afterwards. Round 2: the backup holds the certificate volume and a copy of `.env` as well |
| `./flow admin NAME` | ADMIN after the next login |
| `./flow upgrade --build` | dump, a record of the previous images, rebuild, health gate: 26 to 28 s |
| `./flow build`, `./flow` without arguments, `./flow nonsense` | the four images from cache in 1 s; the usage, exit 2; the usage and `error: unknown command nonsense`, exit 1. The usage also prints when the script is called as `./deploy/flow` from the repository root |
| rollback by image tag, UDP range, TURN | below |

### A clean checkout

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

### Acceptance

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

### A call between two browsers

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

### Tests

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

### TURN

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

### Rollback

A drill with image tags, which is the path for published images:

1. The image IDs of the four `flow/*:local` images were recorded.
2. `FLOW_IMAGE_TAG=next` and `./flow up --build` built and started another
   version: 25 s. All four containers ran the `:next` images.
3. `FLOW_IMAGE_TAG=local` and `./flow up`, no build: 24 s. All four containers
   were on the recorded image IDs again.

The database is not part of this path. When the old code cannot read the new
schema, `./flow restore` the dump `./flow upgrade` made first.

Round 2: this drill went back by tag because the two tags existed side by
side. A rebuild under the same tag deletes the old image on this Docker, so
`./flow upgrade` now keeps the previous images under a second tag, and
`./flow rollback` is a command of its own, exercised in the acceptance.

### Problems found while verifying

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

### Resource usage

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

### CI

`.github/workflows/ci.yml` runs on `ubuntu-latest`: a secret scan, the Java
tests against a MySQL 8.4 service, Go tests with `-race` on `./internal/...`
and the simulcast browser test skipped, the frontend build and
`test:diagnostics`, then the same compose files built on amd64 and booted once
with the edge checked over the internal CA. `.github/workflows/release.yml`
builds the five images for amd64 and arm64 on a `v*` tag, pushes them to GHCR
and attaches the `deploy/` directory to the release.

Both were linted with actionlint, not run on GitHub: nothing was pushed.

### Not run

- The workflows on GitHub, the amd64 build, and the multi-arch release.
- A public host: Let's Encrypt, a DNS name, a firewall, `./flow upgrade --pull`
  from a registry.
- The certificate steps on a physical Android or iPhone, and a call between
  two devices on two networks. The steps are written from the browser
  vendors' documented paths.
- A TURN relay at an address a phone can reach.
- A meeting with many participants, a long-running deployment, and a restore
  of the `caddy-data` volume (persistence over `down`/`up` is verified; a
  backup of that volume is not). Round 2: it is backed up and was restored.

A healthy HTTP check is not a WebRTC check. `./flow status` says the edge
answers; `deploy/test/e2e-https.js` says media flows from this computer.

### Evidence and redaction

`docs/deployment-evidence/` is committed with the branch. Before that: the
access log's client address and port are `REDACTED` and `0`; the call test's
report has every IPv4 address other than the site's as `x.x.x.x`; the TURN
credential is `REDACTED`. The acceptance fails when the value of a secret from
`.env` is anywhere in its evidence. The site address
`172.17.138.141` stays: it is this computer's.

### Support boundary

- One host. LAN with the internal CA, or one public DNS name with Let's
  Encrypt. No cluster, no second region, no e-mail, no OAuth.
- `./flow backup` is manual: a dump of MySQL. Round 2: the certificate
  volume and a copy of `.env` are in it as well, and it is still manual.
- Schema changes are additive and run on start, only for the database named in
  `FLOW_SCHEMA_CATALOGS`. A rollback across a schema change needs the dump
  made before the upgrade.
- Docker Desktop is fine for a trial on one computer. The turn profile there
  is not reachable at the computer's address.
- The simulcast browser test is not in CI, as agreed.

### Notes for integration

Round 2 adds:

- `FLOW_HTTP_PORT`, `FLOW_HTTPS_PORT`, `FLOW_REGISTER_CIDRS` and
  `FLOW_MYSQL_PERFORMANCE_SCHEMA` are new and optional. Without them the
  stack behaves as before, apart from the two `/sfu` paths and the log
  filter.
- `docs/collab/changes.md` has a request for a server-side switch that
  closes registration (`FLOW_REGISTRATION=open|closed`): the edge rule
  cannot tell visitors apart on a public host, nor on Docker Desktop.
- `deploy/test/device-checklist.md` is the test for real devices. Nothing in
  it was run with a second device.
- `./flow status` exits 1 in two cases, with every container healthy or
  not; before it exited 0. The site does not answer from this computer
  (after `./flow down`, or after the address of this computer changed), or
  it answers with a certificate that `flow-root.crt` does not cover (the
  certificate volume was lost or replaced). `./flow up`, `upgrade` and
  `rollback` end with the same check, so `./flow up` exits 1 right after
  `docker compose down -v` while the old `flow-root.crt` is still in
  `deploy/`: `./flow ca` exports the new root, `./flow restore` of a
  certificate archive brings the old one back. `./flow check` warns when
  `FLOW_SITE_ADDRESS` is an IPv4 address that is not one of this
  computer's, in LAN mode and with a local Docker engine only.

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
   filter; otherwise a token sent through that edge is logged. Round 2: the
   filter drops `Referer` as well, and the error log needs it too.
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
