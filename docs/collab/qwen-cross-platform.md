# Qwen4-Max — cross-platform client

Read `docs/collab/README.md`, `CONTEXT.md`, `docs/adr/0003-one-web-client.md`, and `docs/frontend-design.md` before editing. Keep the light ON AIR language. Do not restyle Flow into an admin console.

## Goal

Make the existing web client usable on a desktop browser, a narrow phone, a landscape phone, and a portrait phone. macOS Chrome and Safari, Windows Chrome or Edge, Android Chrome, and iPhone Safari are the targets. One Vue app. No new native project.

## You may edit

- `frontend/src/views/**`
- `frontend/src/components/**` except the annotation message names (`anno-*`)
- `frontend/src/styles/**`
- `frontend/index.html` for the viewport, theme color, and manifest link
- `frontend/public/**` for the manifest and icons
- `frontend/test/e2e/**` for layout and mobile checks
- `docs/product/compatibility-matrix.md` (create it)

## You may not edit

- `sfu/**`, `backend/**`, `sql/**`, `deploy/**`, `.github/**`
- `frontend/src/utils/sfu-client.js`
- `frontend/src/utils/connection-diagnostics.js`
- `frontend/src/utils/ice-config.js`
- `frontend/src/utils/public-config.js`
- Admission, signaling, or ICE behavior

`MeetingPage.vue` is shared. You own layout, touch targets, safe areas, and the keyboard. The principal session owns the connection copy that reads `connHint`, `failureTitle`, and `failureDetail`. If a layout change must move those, say so in `docs/collab/changes.md` instead of rewriting the diagnostic codes.

## Product requirements

- Home, login, register, create, and join work with a thumb and with a keyboard.
- The meeting shows the active speaker or the shared screen first, then the few controls that matter. Do not shrink the desktop grid and call it a phone layout.
- Use `env(safe-area-inset-*)` and a dynamic viewport (`dvh` or the visual viewport). The soft keyboard must not cover the join form or the control dock.
- Portrait and landscape each have a deliberate layout.
- Buttons are at least 44px, focusable, and labeled.
- `playsinline` stays on remote video.
- Resume `AudioContext` from a user gesture. Do not autoplay remote audio before that gesture if the browser blocks it.
- If `getDisplayMedia` is missing, hide screen share and say why. Do not sniff the User-Agent.
- A denied microphone can be retried. Backgrounding, lock, and a network change should surface the existing reconnect state, not a blank page.
- PWA: manifest, icons, install, and a cache that stores only static assets. Do not cache `/api`, tickets, or tokens.
- PWA install is not background calling and not system screen capture.

## How to tell what you actually ran

Record browser, version, and whether the device was real or simulated. Desktop WebKit in a phone-sized window is not an iPhone. iOS Simulator is not a physical iPhone. Write the manual steps a person will follow on a Mac, a Windows PC, an Android phone, and an iPhone, and leave a place to record what broke.

Use the ports in the collaboration README. Do not stop the processes on 8080, 7100, or 3000.

## Done when

- The layouts exist and have been exercised in at least Chrome and one WebKit-backed tool, with the limits written down.
- The diagnostic codes still appear when a connection fails.
- `node --test src/utils/connection-diagnostics.test.js src/utils/public-config.test.js` still passes.
- The branch builds with `npm run build`.

## Baseline after the deployment integration

The principal branch has integrated `feat/deployment-ci` (`7e6ca52`) and still has the simulcast extmap fix (`9328ddc`). The integration merge is `cb07c34ec3b5c239f20b8e61734bca6e73d5fe76`. `main` is still `860bf22`. Do not merge `feat/cross-platform` into the principal branch yet. Finish on your own branch, then hand back one commit for the principal session to integrate.

Checkpoint: `0a6efd181556190aa3402686d7793cd3ab8dd384` (`docs(collab): close SchemaPatch catalog requests`). It contains merge `cb07c34ec3b5c239f20b8e61734bca6e73d5fe76`. Later media commits on the principal branch are not part of your baseline. From `~/Desktop/Flow-worktrees/cross-platform`:

```
git merge cb07c34ec3b5c239f20b8e61734bca6e73d5fe76
```

Do not merge `feat/client-crossplatform` (`74fee8e`). After the baseline commit exists, its SHA is the checkpoint. Merging `cb07c34` alone brings SchemaPatch and not this note; merge the baseline commit so the note and the code arrive together.

`docs/collab/changes.md` will conflict with `95c3e64`. Keep the resolved "SchemaPatch catalogs" section from the principal branch. Delete the hard-coded three-name snippet. Do not edit `SchemaPatch.java` yourself.

`9ba8da7` already reads `flow.schema.catalogs` / `FLOW_SCHEMA_CATALOGS`. The default remains `flow_capstone,flow_capstone_test`. Add one line to `frontend/test/xplat/start-backend.sh` before `mvn spring-boot:run`:

```
export FLOW_SCHEMA_CATALOGS=flow_cross_platform
```

Leave `SPRING_DATASOURCE_URL` on `flow_cross_platform`, `SERVER_PORT` on 8180, and the SFU on 7200. Do not point this session at `flow_capstone`, `flow_capstone_test`, or `txhy_meeting`. Do not add `flow_cross_platform` to the Java default. GLM's deployment uses `FLOW_SCHEMA_CATALOGS=flow_deploy` in `deploy/docker-compose.yml`; that line is already there.

The principal session will not edit `frontend/src/**` while you are on this baseline. Your acceptance checkpoint, on the updated branch, is:

- the 20-cell browser matrix
- the control-plane integration probes
- mobile history and the admin page

Record the commit those runs used. The principal session integrates that commit only after those three exist. Simulcast and load measurements stay on the principal branch.

## RC3.0 real-device rectification — acceptance checkpoint (2026-12-07)

Branch `feat/cross-platform`, HEAD `1398490` (not pushed, not merged). Round commits:

- `337713e` P0: screen share without a mic (a real `MediaStream` in `replaceVideoTrack`) + host self-grant (reuses `floor/grant`, `screen/grant`; capture-in-gesture → grant → publish).
- `10db3d5` P1: one restrained invite entry (topbar 邀请 → click-to-reveal dialog with number/link/copy); the waiting card is no longer a permanent pitch.
- `38d1f05` P1: product walk in user order; fixed the waiting-card centering (the `rise-in` transform clobbered `translateX`) and the clipped mobile invite dialog; copy jargon.
- `c13dd19` regression fix: `onShareButton` defers start/stop into the share queue (rapid double-click determinism) — restores the baseline invariant the P0 refactor had broken.
- `1398490` joint-regression evidence.

The three acceptance runs, on `1398490`:

- browser matrix `--full`: **30/30** (8 layout chromium/webkit × desktop/mobile/tablet/landscape, 2 media, 20 gates). `evidence/matrix.json`.
- control-plane integration: **13/13**. `evidence/control-plane.json`.
- mobile history + admin (390×844): **5/5**. `evidence/history-admin-mobile.json`.

Also: diagnostics/public-config unit 7/7; `vite build` ok. P0 native-crash RED kept at `evidence/red/share-no-mic.json`; walk re-captured in user order (17 steps, desktop + mobile PNGs under `evidence/walk/`).

No backend/sfu contract change was needed: grant-to-self is already legal under the frozen floor contract, and the single full-resolution screen publish is kept (simulcast off).

Not verified (left to the user / manual gates): the real OS `getDisplayMedia` picker (cannot be automated headlessly); physical iPhone/Safari (webkit here is the playwright WebKit build, not a real device); the subjective 60/75 quality threshold. The `sfu-client.js` edit is flagged in `docs/collab/changes.md` for the principal to reconcile against the simulcast/continuity work.
