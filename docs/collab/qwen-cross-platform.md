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
