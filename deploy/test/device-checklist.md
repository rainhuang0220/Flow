# Real devices on the LAN: test procedure

This is the procedure for accepting the deployment from devices that are
not the host: a Mac, a Windows computer, an Android phone, and what can be
said about an iPhone without one.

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
`FLOW_SITE_ADDRESS`:

```
addresses of this computer:
  172.17.138.141   en0 (Wi-Fi), a DHCP lease that ends 12/07/2026 17:19:01
     ^ FLOW_SITE_ADDRESS, and SFU_NAT_IPS if it is 172.17.138.141
the site address 172.17.138.141 is an address of this computer.
macOS application firewall: Firewall is disabled. ...
devices on this network open
  http://172.17.138.141/flow-root.crt   the certificate ...
  https://172.17.138.141   the site itself
```

The address must be the one the devices reach, which is not the same as
"an address of this computer":

| Address | Reachable from a phone? |
| --- | --- |
| The Wi-Fi or Ethernet address of the network the phones are on (above: `en0`, 172.17.138.141) | yes, unless the Wi-Fi isolates clients (below) |
| `127.0.0.1`, `localhost` | never: that is the phone itself |
| `172.17.0.1` and other addresses of a bridge (`bridge100`, `docker0`, `veth`) | no: that is Docker's network. What counts is the interface, not the range: `172.17.138.141` above is the Wi-Fi's, on `en0` |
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
error: 192.168.1.50 is not an address of this computer, so no other device can open it here.
Set FLOW_SITE_ADDRESS (and SFU_NAT_IPS) to an address from the list above, then ./flow up
```

Change `FLOW_SITE_ADDRESS` and `SFU_NAT_IPS` in `.env`, run `./flow up`. The
root certificate stays with the `caddy-data` volume: phones that installed it
install nothing again (the acceptance script checks this).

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
  http://172.17.138.141/flow-root.crt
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

A device that has to lose the root later: Windows (`certmgr.msc`, Trusted
Root Certification Authorities, delete), macOS (`Keychain Access`, delete),
Android (Settings, Security, Encryption & credentials, User credentials,
delete), iOS (Settings, General, VPN & Device Management, remove the profile).

## 3. The call, from real devices

Do this with at least one phone. A computer on the same network can be the
host of the meeting; the host computer of the deployment can be the other
side, but then say so in the record.

Write down before starting, for each device: model, OS version, browser and
version, Wi-Fi network name, mobile data on or off, VPN on or off.

| # | Step | Expected | If not |
| --- | --- | --- | --- |
| 1 | On the computer, register an account and log in at `https://<site address>` | The page opens with a lock | Section 6, first two rows |
| 2 | Create a meeting, copy the invitation link | A meeting page with your camera | Camera not allowed: the browser's site settings |
| 3 | On the phone, open the invitation link. Or, separately, log in and join with the room number and the password | The phone asks for the camera and the microphone, then joins | 6, rows three and four |
| 4 | Speak on each side | The other side hears it; the video moves both ways | 6, row five |
| 5 | On the computer, share a screen, draw on the shared screen | The phone shows the screen and the drawing | Product issue, not deployment: record browser and OS |
| 6 | On the phone, switch between the cameras, mute, unmute | Each works | Product issue |
| 7 | Press the home button on the phone, wait 20 seconds, come back | The phone is in the meeting again, without reloading | Reconnect: product issue; record the time |
| 8 | Let the computer leave the meeting | The phone keeps the meeting, and is the host | Product issue |
| 9 | Lock and unlock the phone during a call | Audio and video resume | 6, row six |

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
  request from this computer is logged with one internal address (on this
  machine `143.204.181.92`), also a request bound by hand to the Wi-Fi
  address. That address is not one of this computer's: it belongs to the
  forward. A request from another device was never seen. If a phone shows the same
  address, `./flow access` cannot tell devices apart, and
  `FLOW_REGISTER_CIDRS` cannot allow some networks and refuse others on
  Docker Desktop. A rule of the application that counts by client address
  counts one client for everybody there. Section 3 says where to look.
- **The containers cannot reach the host's LAN address.** A request from
  inside a container to `https://172.17.138.141` times out: the VM's
  network overlaps with it here (`172.17.0.0/16` is a Docker bridge inside the
  VM). Nothing in the stack needs that path; a debugging `curl` does.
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
| Everything worked yesterday, today nothing | `./flow lan` | The DHCP lease ended and the address changed: put the new address in `.env`, `./flow up`. Phones need nothing again (same root), but the invitation links of yesterday name the old address |

Two commands that look at the two halves of the path:

```
./flow status        # the containers, and whether the edge answers over HTTPS
./flow traffic       # the SFU: how many peers, what arrives and leaves over UDP
```

## 7. What was run for this file, and what was not

Run on this computer (Mac, macOS 26.5, Docker Desktop 29.3.0), against the
compose project `flow-deploy`:

| Check | Result |
| --- | --- |
| Is `172.17.138.141` the address of a physical interface of this computer? | Yes: `en0`, Wi-Fi, `172.17.138.141/17` with the default gateway `172.17.128.1`. It is not a Docker address (the VM's networks are `172.17.0.0/16` for its bridge and `172.22.0.0/16` for the compose network) and not a loopback address |
| Is the lease fixed? | No. `./flow lan` prints a DHCP lease that ends 12/07/2026 17:19 |
| Do the services listen on every interface? | Yes: `docker compose ps` publishes `0.0.0.0:80`, `0.0.0.0:443`, `0.0.0.0:50000/udp`; MySQL, Spring and the SFU on `127.0.0.1` only. `lsof` shows Docker's process on UDP 50000 |
| Does the host firewall let it through? | The macOS application firewall is disabled. No other firewall was examined |
| Does UDP reach the SFU through the published port? | From this computer only: 300 datagrams of 1000 bytes in 6 s to `172.17.138.141:50000`, and `./flow traffic` read 37 KiB/s received against 0 B/s at rest |
| Does a container reach the host's LAN address? | No: `wget` from a container on the compose network to `http://172.17.138.141/flow-root.crt` timed out |
| The address a client has at the edge | Every request from this computer is logged with the one address `143.204.181.92`, also a request bound by hand to the Wi-Fi address (`curl --interface`). That address is not one of this computer's (`ifconfig` lists `127.0.0.1` and `172.17.138.141`), so it belongs to the forward. **A request from another device was never seen** |

Not run, by anyone, in this round:

- A request from any other physical device to this computer. **Whether another
  device on this network reaches `172.17.138.141` is not verified.** The
  network here is a large /17 with many clients, where isolation between
  clients is possible; section 6 tells it apart in one step.
- The certificate steps on Android, Windows, macOS as a device, and iOS.
  They are the vendors' documented paths.
- A call between two physical devices, and anything in section 5.
