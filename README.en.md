<p align="center">
  <a href="https://flow.plainlist.space/"><img src="frontend/public/icons/icon-192.png" width="64" alt="Flow"></a>
</p>

<h1 align="center">Flow</h1>

<p align="center">
  <b>Open-source voice meetings with screen sharing, live annotations, and on-device captions.</b>
</p>

<p align="center">
  WebRTC and a Go SFU relay audio and shared screens. Deploy with Docker Compose.
</p>

<p align="center">
  <a href="https://flow.plainlist.space/"><b>Meet online</b></a> ·
  <a href="https://flow.plainlist.space/?install=1"><b>Download</b></a> ·
  <a href="deploy/README.md"><b>Self-host</b></a>
</p>

<p align="center">
  <a href="README.md">简体中文</a> ·
  <a href="README.en.md"><b>English</b></a>
</p>

<p align="center">
  <a href="https://github.com/rainhuang0220/Flow/releases"><img height="19" src="https://img.shields.io/github/v/release/rainhuang0220/Flow?style=flat-square&amp;color=2563eb" alt="Latest release"></a>
  <a href="https://github.com/rainhuang0220/Flow/actions/workflows/ci.yml"><img height="19" src="https://img.shields.io/github/actions/workflow/status/rainhuang0220/Flow/ci.yml?branch=main&amp;style=flat-square&amp;label=CI" alt="CI on main"></a>
  <a href="LICENSE"><img height="19" src="https://img.shields.io/badge/license-MIT-202832?style=flat-square" alt="MIT license"></a>
  <a href="android/README.md"><img height="19" src="https://img.shields.io/badge/Android-10%2B-2563eb?style=flat-square" alt="Android 10+"></a>
</p>

## Use Flow

Open an invitation link in your browser or enter a meeting number on the [Flow website](https://flow.plainlist.space/). Click the blue dot after **FLOW** to open [client downloads](https://flow.plainlist.space/?install=1) without signing in. The dialog includes installation instructions and SHA-256 checksums.

- **Android 10 or later** · [Download the native v0.1.0 APK](https://github.com/rainhuang0220/Flow/releases/download/v0.1.0/Flow-Android-0.1.0.apk). Install it over the previous version and sign in under the profile tab (我的). If you used the earlier WebView app, follow the [import guide](android/README.md) to recover local notes and transcripts.
- **macOS and Windows** · [Download the 0.1.0-dev builds](https://github.com/rainhuang0220/Flow/releases/tag/clients-0.1.0-dev). The macOS builds are not notarized. The Windows builds are unsigned.

The packaged clients connect to the public Flow service. For a self-hosted instance, use a browser. The [v0.1.0 release](https://github.com/rainhuang0220/Flow/releases/tag/v0.1.0) includes the deployment files, Linux amd64 and arm64 images, and import instructions.

## Project documentation

[Local development](docs/product/development.md) · [Requirements](docs/product/requirements.md) · [System design](docs/product/system-design.md) · [Progress and Gantt chart](docs/product/progress.md) · [Development standards](docs/product/development-standards.md)

## Key features

- **Meeting management** — Create, join, and end meetings. Set a password, see who’s in the room, transfer the host role, and review your meeting history.
- **Live audio** — Talk with multiple participants over WebRTC, control your microphone, check audio devices, and diagnose connection issues.
- **Screen sharing and annotation** — Share a desktop, window, or browser tab and annotate it together in real time. Switch between sharper detail and smoother motion while sharing. Click the network icon next to the meeting name to see the resolution and frame rate your device is sending or decoding.
- **Meeting modes** — Choose open discussion or a moderated meeting. In moderated meetings, the host controls speaking and screen sharing separately.
- **Messages and invitations** — Chat with the room, manage friends, send direct messages, and invite people to meetings. With Web Push enabled on a supported device, tap a system notification to open the invitation and join.
- **[Meeting notes](docs/product/meeting-evidence.md)** — On the web, click **Screenshot** or press `Alt+X` to capture the shared screen with visible annotations. Press `Alt+N` to show or hide your local Markdown notes. With your meeting microphone muted, press `Alt+V` to dictate and press it again to insert the text. You can also enable `Tab` shortcuts in Settings. Choose **Open MD** to edit a copy of a local file. Press `⌘+S` or `Ctrl+S` to save locally. Choose **Export** to save a Markdown, Word DOC, or PDF file, or export a single screenshot with task instructions.
- **[Personal captions and meeting transcripts](frontend/scripts/CAPTIONS.md)** — Chinese and English captions, translation, and transcription run on your device. Only you see your personal captions. When the host starts transcription, each participant must consent or leave the meeting. The transcript includes only what each participant says after consenting. The host can review, correct, and export the transcript locally.
- **Cross-platform access** — Use the native Android app on Android 10 or later, or open Flow in a desktop or mobile browser. Install the web app as a PWA on your desktop or home screen. The macOS and Windows clients are available as development builds.

## Architecture

Spring Boot manages identity, meeting membership, and permissions. A selective forwarding unit (SFU) handles WebRTC connections and forwards media. Clients request a short-lived admission ticket through the REST API before connecting to the SFU. The server keeps room state and media publishing permissions in sync.

<table>
  <thead>
    <tr>
      <th width="140">Component</th>
      <th>Stack</th>
      <th>Responsibilities</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td nowrap><a href="frontend/">Web client</a></td>
      <td>Vue 3, Vite, Pinia</td>
      <td>Meeting UI, media capture, WebRTC signaling, messaging, and annotations</td>
    </tr>
    <tr>
      <td nowrap><a href="android/">Android client</a></td>
      <td>Android View, WebRTC, MediaProjection, ONNX Runtime</td>
      <td>Native meeting UI, live audio, screen sharing, and on-device captions and translation</td>
    </tr>
    <tr>
      <td nowrap><a href="backend/">Control plane</a></td>
      <td>Java 17, Spring Boot, Spring Security, MyBatis</td>
      <td>REST API, JWT authentication, meeting management, invitations, and access control</td>
    </tr>
    <tr>
      <td nowrap><a href="sfu/">Media service</a></td>
      <td>Go, Pion WebRTC</td>
      <td>SFU forwarding, WebSocket signaling, media publishing, and subscriptions</td>
    </tr>
    <tr>
      <td nowrap>Storage</td>
      <td>MySQL</td>
      <td>Users, meetings, attendance records, and relationships</td>
    </tr>
    <tr>
      <td nowrap><a href="deploy/">Deployment and networking</a></td>
      <td>Docker Compose, Caddy, optional Coturn</td>
      <td>HTTPS termination, reverse proxying, service orchestration, and TURN relay</td>
    </tr>
  </tbody>
</table>

Browsers use HTTPS for the web app and REST API, and WebSocket for media signaling. WebRTC media usually travels directly to the SFU over UDP, bypassing the HTTP reverse proxy. On restricted networks, configure STUN or TURN to help clients connect.

## Quick start

### Self-host with Docker Compose

You’ll need Docker, Compose v2, and a host your clients can reach. To run Flow on a local network, use the following commands.

```bash
git clone --branch v0.1.0 --depth 1 https://github.com/rainhuang0220/Flow.git
cd Flow/deploy

./flow init
./flow check
./flow up --build
./flow status
```

`./flow init` generates the deployment configuration and service secrets. Once the services start, open the configured HTTPS address. For a LAN deployment, install and verify the local CA certificate on each client device. For a public deployment, configure a domain name, a trusted HTTPS certificate, and publicly reachable SFU media ports.

The [self-hosting guide](deploy/README.md) covers configuration, registration policies, certificates, TURN, backups, and upgrades. On a Linux host that already runs Nginx and MySQL, you can also [run the services directly](deploy/native/README.md).

### Local development

We recommend JDK 17, Maven, Go 1.25, Node.js 24, and MySQL. Start MySQL, then run these commands from the repository root.

```bash
cp .env.example .env.local
# Set the database connection and service secrets in .env.local.

(cd frontend && npm ci)
./scripts/init-db.sh
./scripts/dev.sh
```

The development script starts Vite on port 3000, Spring Boot on 8080, and the SFU on 7100. Open [http://localhost:3000](http://localhost:3000).

Before testing captions or dictation locally for the first time, run `python3 frontend/scripts/build-captions.py --dist frontend/public` from the repository root to serve the models from the same origin as the app. For release builds, follow the [packaging instructions](frontend/scripts/CAPTIONS.md).

See the [local development guide](docs/product/development.md) for database initialization, ports, and test configuration.

## Current status and limitations

Flow v0.1.0 supports voice meetings and collaboration on shared screens. Camera video is currently unavailable.

<table>
  <thead>
    <tr>
      <th width="140">Area</th>
      <th>Current support</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td nowrap>Meeting size</td>
      <td>Up to 20 participants in open discussions and 50 in moderated meetings. Media quality depends on devices and network conditions.</td>
    </tr>
    <tr>
      <td nowrap>Mobile</td>
      <td>Join meetings, view shared screens, and annotate by touch. The native Android 10+ app can share your screen with system permission. Mobile browsers need screen capture support to start sharing.</td>
    </tr>
    <tr>
      <td nowrap>Background invitations</td>
      <td>Web Push requires browser permission, server-side VAPID configuration, and a reachable push service. On iOS, install a web app that supports Web Push.</td>
    </tr>
    <tr>
      <td nowrap>Media and scaling</td>
      <td>Testing continues on physical desktop and mobile devices, recovery on poor networks, and long meetings. Recording and multi-node SFU deployments are not yet supported.</td>
    </tr>
  </tbody>
</table>

On December 21, 2026, all 50 simulated participants disconnected at minute 28 of a [local 180-minute test](docs/product/meeting-quality-automation.md). The cause remains unknown. This scenario has yet to pass.

For more on compatibility and test coverage, see [known client limitations](docs/client/known-limitations.md) and [media engineering notes](docs/product/media-engineering.md).

## Development and testing

The repository includes Java integration tests, Go signaling and media tests, frontend unit tests, Android JVM tests, cross-browser tests, and deployment acceptance scripts.

```bash
(cd tools/meeting-transcript && python3.12 -m unittest discover)
(cd backend && mvn test)
(cd sfu && go test ./...)
(cd frontend && npm run test:diagnostics && npm run test:chat && npm run build)
bash android/tests/run.sh
```

Backend tests require a [separate test database](docs/product/development.md). For Android tests, set `ANDROID_HOME`, install SDK Platform 35, and run `bash android/build.sh` once to cache dependencies. See the [testing guide](frontend/test/xplat/README.md) for cross-browser and end-to-end tests. Check [GitHub Actions](https://github.com/rainhuang0220/Flow/actions) for CI results.

## Toolkit

| Tool | Status | Description | GitHub |
| --- | --- | --- | --- |
| PlainList | Stable (v3.0.0) | Task planner | <https://github.com/rainhuang0220/PlainList> |
| ***Flow*** | [v0.1.0](https://github.com/rainhuang0220/Flow/releases/tag/v0.1.0) | Voice meetings and screen sharing | <https://github.com/rainhuang0220/Flow> |
| Untitled | 🔨 Concept (0%) | Personal cloud storage | <https://github.com/rainhuang0220/Untitled> |
| DocxEditor | 🔨 In progress (35%) | Document editor | <https://github.com/rainhuang0220/docxeditor> |
| whereToken | 🔨 In progress (75%) | Token usage dashboard | <https://github.com/rainhuang0220/whereToken> |

## License

Flow is available under the [MIT License](LICENSE).

## Audio forwarding across three SFUs

| [20 local peers](docs/product/meeting-benchmarks.md#20-人同机音频转发 "Test setup, timing and CPU measurement") · [18 runs](docs/product/meeting-records/evidence/relay-audio.jsonl "Raw results from all 18 runs") | [Flow SFU](docs/product/meeting-benchmarks.md#单连接的收益 "Five paired trials of single vs. dual connections") | [Janus VideoRoom](https://janus.conf.meetecho.com/docs/videoroom.html) | [Jitsi Videobridge](https://github.com/jitsi/jitsi-videobridge/blob/master/doc/rest-colibri2.md) |
| --- | ---: | ---: | ---: |
| Median latency (ms) | **0.68** | 0.77 | 1.13 |
| P95 latency (ms) | **1.36** | 1.73 | 2.01 |
| Server CPU (one core) | **6.8%** | 13.0% | 28.8% |

## Five meeting platforms compared

| [Specifications](docs/product/meeting-benchmarks.md#云会议资料与表格口径 "Duration, capacity, screen quality and symbols")<br>2026-12-19 | [Flow](docs/product/meeting-benchmarks.md#五款产品怎么比 "Meeting modes, media services and captions")<br>Self-hosted | [Tencent Meeting](https://meeting.tencent.com/buy/?mid=web.p.ygw.gmzn)<br>Free | [Feishu Meetings](https://www.feishu.cn/hc/zh-CN/articles/778360370936-视频会议常见上限)<br>Basic · verified | [Jitsi Meet](https://github.com/jitsi/jitsi-meet/blob/master/config.js "Screen sharing settings")<br>Self-hosted | [Nextcloud Talk](https://portal.nextcloud.com/article/Nextcloud-Talk/High-Performance-Backend/Requirements)<br>Self-hosted · HPB |
| --- | :---: | :---: | :---: | :---: | :---: |
| Duration (min) | **∞** | 40 | 60 | **∞** | **∞** |
| Participant limit | 50 | **100** | 25 | — | — |
| [Share resolution](docs/product/meeting-benchmarks.md#会中切换共享画质 "Receiver-side screen sharing tests") | **2.5K** | **2.5K** | 2K | Configurable | Auto-negotiated |
| [Frame rate](docs/product/meeting-benchmarks.md#云会议资料与表格口径 "Frame rates and resolutions are listed separately") (fps) | **30** | **30** | **30** | **30** | — |
| Camera video | No | **Yes** | **Yes** | **Yes** | **Yes** |
| [Live captions](docs/product/meeting-benchmarks.md#对照表的公开依据 "Caption availability and sources") | **Built in** | Limited-time trial | Business plan or higher | Add Jigasi | Add a transcription app |
| Media server | Flow SFU | Vendor-hosted | Vendor-hosted | Videobridge | Janus |
