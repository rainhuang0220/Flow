# Real devices on the LAN: test procedure

This is the procedure for accepting the deployment from devices that are
not the host: a Mac, a Windows computer, an Android phone, and what can be
said about an iPhone without one. Sections 1 to 7 are the LAN deployment.
Section 8 is the public site, `https://flow.plainlist.space`, where there is
no certificate to install and no Wi-Fi to share.

Two browser windows on the host computer (`deploy/test/e2e-https.js`) prove
the path page, edge and SFU with media on the published UDP port. They do not
prove Wi-Fi, a phone, or another network. **A call between two browsers on
this computer is not a LAN test.** This file is the test that is.

Everything below was written and partly run on one Mac with Docker Desktop.
Section 7 says exactly what was run there and what was not.

All commands are run from `deploy/` on the host.

## 1. Find the address the devices can open

```
./flow lan
```

It prints every address of this computer and marks the one in
`FLOW_SITE_ADDRESS` (the output of the moment this was written):

```
addresses of this computer:
  10.165.53.122   en0 (Wi-Fi), a DHCP lease that ends 12/05/2026 01:35:11
     ^ FLOW_SITE_ADDRESS, and SFU_NAT_IPS if it is 10.165.53.122
the site address 10.165.53.122 is an address of this computer.
macOS application firewall: Firewall is disabled. ...
devices on this network open
  http://10.165.53.122/flow-root.crt   the certificate ...
  https://10.165.53.122   the site itself
```

The address must be the one the devices reach, which is not the same as
"an address of this computer":

| Address | Reachable from a phone? |
| --- | --- |
| The Wi-Fi or Ethernet address of the network the phones are on (above: `en0`, 10.165.53.122) | yes, unless the Wi-Fi isolates clients (below) |
| `127.0.0.1`, `localhost` | never: that is the phone itself |
| `172.17.0.1` and other addresses of a bridge (`bridge100`, `docker0`, `veth`) | no: that is Docker's network. What counts is the interface, not the range: the address above is the Wi-Fi's because it is on `en0`, even though a Docker bridge inside the VM is `172.17.0.1` |
| A VPN address (`utun`, `ppp`, `tun`, often `10.x.x.x` or `198.18.x.x`) | no, unless the phone is in the same VPN |
| An address of another network interface (a second Wi-Fi, a USB tether) | only from that network |

Without `./flow lan`:

| Host | Command | Read |
| --- | --- | --- |
| macOS | `ipconfig getifaddr en0` | the address of the Wi-Fi interface (Ethernet is usually `en5` or `en7`: `ifconfig`) |
| Windows | `ipconfig` | the `IPv4 Address` under the Wi-Fi or Ethernet adapter, not under `vEthernet (WSL)` or `DockerNAT` |
| Linux | `ip -4 -o addr show scope global; ip route \| grep default` | the address of the interface the default route goes through, not `docker0` |

When the address is wrong, `./flow lan` says so and exits 1:

```
error: 172.17.138.141 is not an address of this computer, so no other device can open it here.
Set FLOW_SITE_ADDRESS (and SFU_NAT_IPS) to an address from the list above, then ./flow up
```

Change `FLOW_SITE_ADDRESS` and `SFU_NAT_IPS` in `.env`, run `./flow up`. The
root certificate stays with the `caddy-data` volume: phones that installed it
install nothing again (the acceptance script checks this).

The same is said by the two commands that are run anyway. `./flow check`
warns and names the address this computer has now; `./flow status` exits 1
after its line "the site does not answer from this computer", whether the
stack is up or not. The computer of this round changed its address in the
middle of the night: `./flow lan` said it at once, and the other two were
taught to say it afterwards (section 7).

The address above comes from DHCP and the lease ends. Before the test, make
the address fixed, or expect to repeat the previous paragraph after the next
lease: a DHCP reservation on the router for the host is the usual way.

Conditions on the network, which no command on the host can see:

- The devices are on the same Wi-Fi or LAN as the host. A phone on mobile
  data does not reach a private address.
- Guest Wi-Fi with client isolation blocks phone to computer traffic even on
  the same subnet. Symptom in section 6: the download of the certificate
  times out.
- A VPN on the phone sends the traffic elsewhere. Turn it off for the test.
- The site address is IPv4. The Wi-Fi has to carry IPv4.
- A corporate network may put phones and computers in different VLANs even
  when the addresses look alike. Section 6 tells the two cases apart.
- A Mac that sleeps stops answering. Keep it awake (`caffeinate -dims` in a
  terminal) for the duration of the test.

## 2. Install the root certificate, after checking it

LAN mode means Caddy's internal CA. No device trusts it until its root is
installed. The download goes over plain HTTP, so **whoever controls the
network in between could hand out a different root**: a root that is
installed trusts that party for every HTTPS site the device opens. Compare
the fingerprint before installing, every time, and say so to whoever tests.

On the host:

```
./flow ca
```

```
wrote flow-root.crt. SHA-256 fingerprint of the certificate:
  <64 hexadecimal characters, in pairs>
SHA-256 of the file flow-root.crt, which is what the download below contains:
  <64 hexadecimal characters>
phones and other computers on this network download it from
  http://10.165.53.122/flow-root.crt
...
```

Leave this on the host's screen. The second value is the one to compare on
the device: it is the hash of the file as downloaded. (The first is the hash
of the certificate inside it; they are two things and two values, and both
differ from deployment to deployment.)

On the device, download `http://<site address>/flow-root.crt` in the browser
that will be used for the call. Until the root is installed, `https://<site
address>` says that the connection is not private. That is expected and is
the next step.

| Device | Compare the file with the second value | Install |
| --- | --- | --- |
| Windows | `certutil -hashfile flow-root.crt SHA256` in a terminal, in the Downloads folder | Double-click the file, Install Certificate, Current user, "Place all certificates in the following store", Browse, Trusted Root Certification Authorities. Edge and Chrome trust it after that |
| macOS | `shasum -a 256 ~/Downloads/flow-root.crt` | `sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain flow-root.crt`. Or double-click, find it in Keychain Access under "Certificates", Get Info, Trust, "Always Trust" |
| Android | A file manager with a hash of the file, or: copy the file to the host over USB and run `./flow ca --verify FILE` there | Settings, Security, Encryption & credentials, Install a certificate, CA certificate, "Install anyway", the file. Chrome trusts it after that. Firefox for Android has long had its own certificate store, with a setting to use the system's; not tested here, so use Chrome for the test |
| iPhone, iPad | No hash tool. Copy the file to the host over USB and run `./flow ca --verify FILE` there | Safari downloads the file; then Settings, Profile Downloaded, Install; then Settings, General, About, Certificate Trust Settings, enable full trust for the root. See section 5 before claiming a result |

`./flow ca --verify FILE` on the host compares a file with what this
deployment serves:

```
match: /path/flow-root.crt is byte for byte the root certificate this deployment hands out.
match: /path/other.crt holds this deployment's root certificate in another encoding.
NO MATCH: /path/other.crt is not the root certificate of this deployment (its SHA-256 is ...).
  Do not install it: the network between that device and this computer may have replaced it.
```

When the values differ: stop. Do not install. Find out what is between the
device and the host (a captive portal, a proxy, a VPN, a repeater with a
different DNS) before going on.

After the install, open `https://<site address>` again: the browser shows a
lock and no warning. Only then can the page open a microphone or a camera.

A device whose clock is wrong refuses the certificate. The certificate of
the site is valid for twelve hours and renewed by the edge, so a phone
with a date that is off by hours fails here: check the date and the time
zone on the device.

A device that has to lose the root later: Windows (`certmgr.msc`, Trusted
Root Certification Authorities, delete), macOS (`Keychain Access`, delete),
Android (Settings, Security, Encryption & credentials, User credentials,
delete), iOS (Settings, General, VPN & Device Management, remove the profile).

## 3. The call, from real devices

Do this with at least one phone. A computer on the same network can be the
host of the meeting; the host computer of the deployment can be the other
side, but then say so in the record.

What the client is, so that "expected" is read right: a meeting is audio with
avatars. There is no camera in this product. A computer can share its screen,
and the others watch it and draw on it; a phone does not start a share (the
client blocks it on iOS and Android). So "the other side hears it" is the
check, and "video" below means the shared screen.

Write down before starting, for each device: model, OS version, browser and
version, Wi-Fi network name, mobile data on or off, VPN on or off.

| # | Step | Expected | If not |
| --- | --- | --- | --- |
| 1 | On the computer, register an account and log in at `https://<site address>` | The page opens with a lock | Section 6, first two rows |
| 2 | Create a meeting, copy the invitation link | A meeting page: your avatar, the microphone on | Microphone not allowed: the browser's site settings |
| 3 | On the phone, open the invitation link. Or, separately, log in and join with the room number and the password | The phone asks for the microphone, then joins | 6, rows three and four |
| 4 | Speak on each side | The other side hears it, both ways | 6, row five |
| 5 | On the computer, share a screen, draw on the shared screen | The phone shows the screen and the drawing | Product issue, not deployment: record browser and OS |
| 6 | On the phone, look at the share button; mute, unmute | The share button is marked as not available on a phone; mute and unmute each work | Product issue |
| 7 | Press the home button on the phone, wait 20 seconds, come back | The phone is in the meeting again, without reloading | Reconnect: product issue; record the time |
| 8 | Let the computer leave the meeting | The phone keeps the meeting, and is the host | Product issue |
| 9 | Lock and unlock the phone during a call | Audio resumes | 6, row six |

While the call runs, on the host:

```
./flow traffic
```

```
sfu: {"max_peers":500,"peers":2,"rooms":1,"service":"flow-sfu","status":"ok"}
its network in the last 5 seconds: received 31 KiB/s, sent 18 KiB/s
```

The shape of the two lines; the rates are from the call between two browser
windows on the host computer, not from a phone. `peers` is the number of
devices connected to the SFU, `received` what the SFU gets from them over
UDP. At rest both rates are about `0 B/s` (a few bytes per second of health
checks inside Docker). Zero received while a phone sends means its UDP does
not reach the published port: row five in section 6.

And:

```
./flow access 30
```

```
last requests at the edge: time, client as the edge sees it, method, path (ticket values removed), status, user agent
12-04 23:58:33  <client address>:<port>  GET    /sfu/health                              200   Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7 ...
12-04 23:58:34  <client address>:<port>  GET    /sfu/ws?ticket=REDACTED                  101   Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7 ...
```

The shape of the lines: these two are from the browsers of the e2e run on
the host computer, with the client address replaced. A phone's line ends
with its own user agent (`Android`, the model). The client address is the
device's own on a Linux host. On Docker Desktop every request from this
computer carried one address of the forward, and a phone's request was
never seen there (section 4): write down what the phone's line shows. With
the same address for the phone, `FLOW_REGISTER_CIDRS` cannot tell devices
apart on this host.

To record at the end of a run:

| Field | Value |
| --- | --- |
| Date, time | |
| Host: OS, Docker version, deployment address | |
| Device 1: model, OS version, browser and version | |
| Device 2: model, OS version, browser and version | |
| Network: same Wi-Fi, router model if known, guest network or not | |
| Certificate fingerprint compared before installing | yes / no |
| Steps 1 to 9: pass, fail, not done | |
| `./flow traffic` during the call: peers, received, sent | |
| The address `./flow access` shows for the phone | |
| `chrome://webrtc-internals` saved when a step failed | file name |

A step that fails is a result. Record it with the device data and the
`webrtc-internals` file rather than retrying until it passes once: in Chrome,
open `chrome://webrtc-internals` during the call and use its "Create dump"
button for a JSON file of the connection; Safari has the same under the
"WebRTC" tab of its Develop menu (Safari, Settings, Advanced, "Show features
for web developers").

## 4. Docker Desktop for Mac and Windows: what is different

The deployment runs in a Linux VM on those systems. For devices on the LAN:

- **Published ports are forwarded** from macOS or Windows into the VM by a
  Docker process (`com.docker.backend` listens on 80, 443 and the UDP port).
  A device reaches the service through that; it does not go through the VM's
  network itself.
- **UDP works through that forward, as far as this computer can show.** From
  this computer, 300 datagrams of 1000 bytes sent in 6 s to
  `172.17.138.141:50000` showed as 37 KiB/s received at the SFU, against
  `0 B/s` at rest (section 7). A datagram from a phone takes the same
  forward; the Wi-Fi and the path to the computer before that are not tested
  here.
- **The address of a client at the edge is not the device's own.** Every
  request from this computer is logged with one address
  (the same on both networks this computer was on during the round; its value
  is left out of this document), also a request bound by hand to the Wi-Fi address. That
  address is not one of this computer's, and it is not the edge's doing: a
  throwaway Caddy container outside the deployment, on a port published on
  every interface, logged the same address for a plain request from this
  computer (section 7). It is what the forward gives to connections from
  this computer. With a port published on loopback only, the same request
  is logged with the bridge gateway, `172.17.0.1`. A request from another
  device was never seen. If a phone shows the same address, `./flow
  access` cannot tell devices apart, and `FLOW_REGISTER_CIDRS` cannot allow
  some networks and refuse others on Docker Desktop. A rule of the
  application that counts by client address counts one client for everybody
  there. Section 3 says where to look.
- **Whether a container reaches the host's LAN address depends on the
  network.** On `172.17.138.141/17` a request from inside a container to
  that address timed out: the VM's bridge is `172.17.0.0/16`, which lies
  inside that network. On `10.165.53.122/24` the same request, from the
  Spring container to `http://10.165.53.122/flow-root.crt`, answered at
  once with the root (section 7). Nothing in the stack needs that path; a
  debugging `curl` from a container does. A host whose own network lies
  inside `172.17.0.0/16` is the case where that path is closed.
- **The TURN profile is not reachable at the host's address**, as
  `./flow check` warns. Coturn in the VM's network listens on the VM's
  addresses. A relay that phones can reach needs a Linux host or Coturn on
  the host itself (`deploy/turn/turnserver.conf.example`).
- **It is a VM with a memory limit** (7.65 GiB here, in Docker Desktop's
  settings). The numbers in `docs/deployment.md` are from that VM, not from a
  production host.

A Linux host with Docker Engine has no such forward: its published ports
are the kernel's own mapping, so the edge is expected to see each device's
address and `FLOW_REGISTER_CIDRS` to work there. Not tested here, there
being no Linux machine. That is the deployment to test when the host is a
Linux machine.

## 5. iPhone and iPad: compatibility on paper, and its boundary

No iPhone was available for this round. Nothing below is a result.

What the deployment gives iOS, which is the same as for every device: HTTPS
from Caddy's internal CA with a certificate for the site address, and media
over the published UDP port. What iOS requires for it, from Apple's and the
browser vendors' documentation, not from a test here:

| Need | iOS | Written from |
| --- | --- | --- |
| A trusted certificate for the site address | The root is installed as a profile, then **enabled by hand** under Settings, General, About, Certificate Trust Settings. Without that second step Safari still refuses the site | Apple's documentation of the trust settings |
| A secure context for the camera and the microphone | Safari gives `getUserMedia` only on HTTPS it trusts and only after a user gesture. A page that failed the certificate check gives no camera, whatever the page says | WebKit documentation |
| Peer connection with the SFU | `RTCPeerConnection` is in Safari since iOS 11 | WebKit documentation |
| Screen sharing (`getDisplayMedia`) | Depends on the iOS version: MDN's compatibility data lists Safari on iOS 27 as supporting it, and earlier versions as not supporting it. On a version without it the button cannot work on a phone | MDN's compatibility data for `getDisplayMedia` (browser-compat-data issue 30654); not tested |
| Staying in a call in the background | Safari suspends a page in the background. Expect a reconnect when the phone comes back, which is step 7 | Known WebKit behaviour; not tested |
| Firefox and Chrome on iOS | In most regions they must use WebKit, so their certificate behaviour is Safari's. In the European Union they may ship their own engine since iOS 17.4: untested either way | Apple's App Store rules |

A test on an iPhone, when there is one, is section 3 with the iOS
certificate steps of section 2, and its result is recorded as what it is:
one device, one iOS version, one browser. Until then the deployment is
"compatible on paper with iOS", and not "tested on iPhone".

## 6. Diagnosis

Start with what the phone shows.

| Symptom on the device | Check on the host | Meaning and next step |
| --- | --- | --- |
| `http://<site address>/flow-root.crt` does not download; "connection timed out" or "refused" | `./flow status`; `./flow access 10` right after the phone tried | `./flow status` unhealthy: the stack is down, `./flow up`. Healthy and the request is in `./flow access`: the network is fine and the address is right. Healthy and nothing in `./flow access`: the packet never arrived: another network, guest Wi-Fi with isolation, a VPN on the phone, a firewall on the host, or the host's address changed (`./flow lan`) |
| `https://<site address>` says the connection is not private | `./flow ca` | The root is not installed on that device, or the fingerprint was not compared and a different root was refused: section 2 |
| The page opens, the camera is not asked for and not allowed | `./flow access`: is the page `https://`? | The page is on `http://` or the certificate is not trusted; a camera needs a secure context. The address in the invitation link has to be the `https://` one |
| The phone shows "connecting" and does not get in, or is in the room without others seeing it | `./flow traffic` during the attempt | `peers` does not count the phone and `received` is `0 B/s`: its UDP does not reach the port. Check the port in `.env` (`SFU_UDP_MUX_PORT` or the range) against `docker compose ps` (published on every interface), a VPN on the phone, and a router that blocks UDP between clients. With `peers` counting it and rates moving, the media path is there: product side, save `chrome://webrtc-internals` |
| In the meeting, the other side is black or silent | `./flow traffic`; `./flow logs sfu --tail 50` | Received moves, sent does not: the SFU gets media and sends none; a log of the SFU says why. Both move: look at the receiving device (volume, mute, permissions) |
| The call drops after a minute, then returns | `./flow ps`, `./flow access` | A container restarting (`ps` shows it); or the phone switched from Wi-Fi to mobile data, which is a new network: record it |
| Everything worked yesterday, today nothing | `./flow status` (exits 1), then `./flow lan` | The DHCP lease ended and the address changed: put the new address in `FLOW_SITE_ADDRESS` and `SFU_NAT_IPS`, then `./flow up`. Phones need nothing again (same root), but the invitation links of yesterday name the old address. This happened on the computer of this round (section 7) |

Two commands that look at the two halves of the path:

```
./flow status        # the containers, and whether the edge answers over HTTPS
./flow traffic       # the SFU: how many peers, what arrives and leaves over UDP
```

## 7. What was run for this file, and what was not

Run on this computer (Mac, macOS 26.5, Docker Desktop 29.3.0), against the
compose project `flow-deploy`. The computer was on two networks while this
was written, and changed from one to the other while the stack ran. Both are
listed, because that change is the case section 6 starts with.

| | Network A | Network B |
| --- | --- | --- |
| `en0`, Wi-Fi | `172.17.138.141/17`, gateway `172.17.128.1` | `10.165.53.122/24`, gateway `10.165.53.218` |
| DHCP lease | until 2026-12-07 17:19:01 | from 2026-12-05 00:35:12 to 01:35:11, then renewed with the same address to 02:05:09 |
| Site address in `.env` | `172.17.138.141`, until 2026-12-05 00:53 | `10.165.53.122`, since |

| Check | Result |
| --- | --- |
| Is the site address the address of a physical interface of this computer? | Yes on both networks: `en0`, Wi-Fi, as `./flow lan` lists. Neither is a Docker address (the VM's networks are `172.17.0.0/16` for its bridge and `172.22.0.0/16` for the compose network), neither a loopback address |
| What happened when the address changed | At 00:35:12 on 2026-12-05 the computer went from network A to B with the stack running. At 00:49 `./flow lan` said that `172.17.138.141` is not an address of this computer, and the site did not answer. `FLOW_SITE_ADDRESS` and `SFU_NAT_IPS` were changed at 00:53, `./flow up` recreated three containers at 00:54, and the site answered at the new address with the same root certificate. At that moment `./flow check` printed no warning and `./flow status` said the edge did not answer but exited 0. Both were changed afterwards; the acceptance checks them now (its steps 11 and 12) |
| Is the lease fixed? | No: one hour on network B. The address of this computer changed the same night this checklist was written |
| Do the services listen on every interface? | Yes: `docker compose ps` publishes `0.0.0.0:80`, `0.0.0.0:443`, `0.0.0.0:50000/udp`; MySQL, Spring and the SFU on `127.0.0.1` only. `lsof` shows Docker's process on UDP 50000 |
| Does the host firewall let it through? | The macOS application firewall is disabled. No other firewall was examined |
| Does UDP reach the SFU through the published port? | From this computer only. Network A: 300 datagrams of 1000 bytes in 6 s to `172.17.138.141:50000`, and `./flow traffic` read 37 KiB/s received against 0 B/s at rest. Network B: the call test of two Chrome windows nominated `udp 10.165.53.122:50000` on both sides, and each side received 100 packets of audio |
| Does a container reach the host's LAN address? | Network A: no, `wget` from a container on the compose network to `http://172.17.138.141/flow-root.crt` timed out. Network B: yes, from the Spring container to `http://10.165.53.122/flow-root.crt`, the 627 bytes of the root at once |
| The address a client has at the edge | Every request from this computer is logged with one address (the same on both networks; its value is left out of this document), also a request bound by hand to the Wi-Fi address (`curl --interface`), and also to a throwaway Caddy container outside the deployment. With a port published on loopback only, the same request is logged as `172.17.0.1`. That address is not one of this computer's, so it belongs to the forward. **A request from another device was never seen** |

The outputs are in `docs/deployment-evidence/20261204-235100/` (network A),
`20261205-005000-address-change/` (the change and the probes) and
`20261205-010118/` (network B). The call test of two Chrome windows is in
each as `e2e-https-console.log` only.

`docs/deployment-evidence/e2e-https/`, with the screenshots and
`result.json`, is not from these runs. It is the run of the RC1 candidate
(project `flow-accept`, 2026-12-05 02:17, site `10.165.53.122:19443`, UDP
port 50100): the same test on another deployment of this repository.

Not run, by anyone, in this round:

- A request from any other physical device to this computer. **Whether another
  device on this network reaches `10.165.53.122` is not verified.** Section 6
  tells a wrong address, an isolating access point and a VPN apart in one
  step.
- The certificate steps on Android, Windows, macOS as a device, and iOS.
  They are the vendors' documented paths.
- A call between two physical devices, and anything in section 5.

## 8. The public site: macOS, Windows and Android on any network

`https://flow.plainlist.space` is the same product on a public host, on
release `9dd6d7e` (RC3.0.1) since 2026-12-07 12:10:07 CST (`docs/deployment.md`,
RC3.0.1). `90f224a` (RC3.0, from 01:37:25 the same day) stays on the host for
a rollback, and so does `bb529b84` (RC2.1, from 2026-12-06 18:02:25). Three
things differ from sections 1 to 6:

- **Nothing to install.** The certificate is Let's Encrypt's and chains to
  ISRG Root X1, which Apple, Google and Microsoft trust. No root to download
  and no fingerprint to compare. A browser that warns about the certificate
  is a finding to record, not a step to get past.
- **Any network.** The device needs no Wi-Fi in common with anybody: TLS out
  on 443 and UDP out to `175.24.134.228:54100` are the whole path. Mobile
  data is the network to try first: it is where a meeting is most likely to
  be wanted, and it is the one no test has run on.
- **Nothing to run on the host.** `./flow traffic` and `./flow access` belong
  to the compose deployment. When a step fails, record the time and keep
  `chrome://webrtc-internals`; the rest is read on the host by whoever has
  access to it.

What was run there before this checklist, all from one computer on one
network: `deploy/test/public-accept.sh` passed 57 of 57 checks twice, and
`deploy/test/e2e-public.js` made a call between two browsers of Playwright
(Chromium): audio both ways, the screen, the annotation, the reconnect, the
handover of the host and the history, each in bytes and packets that the
browsers decoded (`docs/deployment-evidence/2026-12-06-public/call.txt`).
**No physical device was used, so every line below is unrun.**

Write down for each device: model, OS version, browser and version, the
network (a Wi-Fi name or a mobile operator), VPN on or off, date and time.

| # | Step | Expected | If not |
| --- | --- | --- | --- |
| 1 | Open `https://flow.plainlist.space` | The page opens with a lock and no warning | A certificate warning: stop, and record the device, its date and its OS version |
| 2 | Register an account and log in. A password of two characters or more is accepted | The home page of the account | A 403 on registering: the owner closed registration (`FLOW_REGISTRATION`) |
| 3 | Create a meeting. On the other device, register a second account, log in, and join with the room number and the password, or open the link the host copies | Both are in the meeting. The microphone is asked for and allowed | The microphone is not asked for: the browser's site settings for it |
| 4 | Speak on each side | The other side hears it, both ways | "Connecting" that does not end: that network lets no UDP out to the host. Record the network; a relay is the fix, on the host |
| 5 | On a computer, share a screen and draw on it | The other device shows the screen and the drawing | Product issue: record browser and OS |
| 6 | Mute and unmute on one device | The other side hears it stop and return | Product issue |
| 7 | On a phone, press home, wait 20 seconds, come back | In the meeting again, without a reload | A reconnect is expected on return; record the time |
| 8 | Let the first device leave the meeting | The other keeps the meeting and is the host | Product issue |
| 9 | End the meeting | The other device is out, and the history lists the meeting as ended | Product issue |
| 10 | On a phone, look at the share button | Marked as not available on a phone: the product has no camera, and a phone does not share a screen | Product issue |

| Device | Browser for the test | Notes: from the vendors' documentation, not from a run |
| --- | --- | --- |
| macOS | Safari, then Chrome | Screen share needs the macOS permission for Screen Recording as well (System Settings, Privacy and Security). `chrome://webrtc-internals` shows the pairs in Chrome; Safari has them under its Develop menu, WebRTC |
| Windows | Edge, then Chrome | The microphone has a switch of its own in the Windows settings (Privacy, Microphone), apart from the browser's |
| Android | Chrome | Screen share from a phone is blocked by the product, so steps 5 and 10 read as "not available", by design. The other steps are the same. Switching Wi-Fi to mobile data mid-call is a new network: expect a reconnect (step 7) |

To look at the path on a device, in Chrome: `chrome://webrtc-internals`
during the call, the table "ICE candidate pairs". The pair in use has
`175.24.134.228:54100` as its remote candidate and `bytesReceived` that grows.
No such pair, or a pair that stays "in progress", is the network of step 4.

Record at the end:

| Field | Value |
| --- | --- |
| Date, time, device 1 and device 2: model, OS, browser and version | |
| Network of each: Wi-Fi or mobile data, operator, VPN | |
| Steps 1 to 10: pass, fail, not done | |
| The pair in use, from `chrome://webrtc-internals`, with its bytes | |
| `chrome://webrtc-internals` saved when a step failed | file name |

**The iPhone, on paper only.** Nothing below is a result.

- The engine was run, not the device: the WebKit build of Playwright passed
  the 20-cell matrix of RC1 on a local deployment, media and layout included
  (`docs/product/rc1.md`, at `6cdf483`). That is the engine of Safari and not
  an iPhone, and it was not run against the public site.
- What iOS needs is met on paper: a certificate from a CA that Apple trusts,
  so there is no profile to install and nothing to enable by hand (neither
  the profile of section 2 nor the trust setting of section 5); WebRTC in
  Safari since iOS 11; the microphone after a user gesture.
- When an iPhone is at hand: the ten steps above, in Safari, recorded as what
  it is, one device, one iOS version, one browser.

### 9. The hosted meeting and the administrator's page, since RC3.0

Since release `90f224a` (2026-12-07) the home page offers two kinds of
meeting, and the host can change a meeting from one to the other while
everybody stays in it.

- **自由讨论** (open) is the meeting of steps 1 to 10.
- **主持会议** (hosted) gives the speaking right and the screen right to one
  participant each. The others press `举手发言` or `申请共享`; the host opens
  the `发言权` panel and presses `批准` or `拒绝`; a holder can let a right go
  (`让出发言权`, `让出共享权`) or give it to somebody; the host presses `撤销`.

Steps 11 to 18 were run between two browsers of one computer through the
public site (`deploy/test/e2e-rc3-public.js`; `docs/deployment.md`, RC3.0),
with a drawn picture in place of a monitor. They were not run on a device,
and a real monitor is the difference: its size is what the device has, and
the picture that has to leave both screens at step 16 is that monitor's.

| # | Step | Expected | If not |
| --- | --- | --- | --- |
| 11 | On a computer, create a meeting with **主持会议** chosen and wait alone | `主持会议` at the top; the `发言权` panel says 收听中; no red banner | A banner while alone and silent: record its text, the browser and the time |
| 12 | On the other device, join and press `举手发言`. On the host, open `发言权` and press `拒绝`; let the member ask again and press `批准` | After `拒绝` the member is back at 收听中; after `批准` it reads 已获发言权, and its microphone is still closed | Product issue: record which side |
| 13 | The member presses the microphone button and speaks | It reads 发言中, the host hears it, and the host's own microphone is closed | Product issue |
| 14 | The host presses `撤销` beside 发言 | Nobody holds it; the member's microphone closes by itself; the host stops hearing the member | Product issue |
| 15 | The member presses `申请共享`, the host approves, the member presses the screen button and picks a window | The host sees that window, sharp, with one picture; `批注` draws on both | The screen button is marked as not available: a phone, by design |
| 16 | The member stops sharing; then shares again, and the host presses `撤销` beside 共享 | In both cases the picture leaves both screens at once and nothing of it stays | Product issue: record the time |
| 17 | The host presses `自由讨论` in the `发言权` panel | `自由讨论` at the top; no microphone opens by itself; each one presses its microphone button to speak | Product issue |
| 18 | The host leaves the meeting | The other device reads `结束会议` and has the `发言权` panel of a host | Product issue |

One more, which the script recorded and did not try: while holding the floor,
switch the network off and on, or reload the page. The right stays and the
microphone is off, as `docs/product/floor-control.md` says. Press the
microphone button and speak: the other device hears you again.

**The administrator's page.** `/admin` opens for the administrator's
account only; that account is the owner's. What was run on the public site
without it (`deploy/test/admin-page-public.js`): not logged in, the address
goes to the login page; logged in as an ordinary account, the page says
没有权限 and shows nothing of the service, and its two APIs answer 403. The
page as the administrator shows it was not rendered by any test. Log in
with it on a computer: the page opens, its health part says the database and
the SFU are `ok`, and its audit list names the meetings that changed mode
(`MODE_SWITCH`) and the rooms the reconciler ended (`RECONCILE_*`).

Record for steps 11 to 18 and the page: device, OS, browser and version, the
network, date and time, pass, fail or not done.
