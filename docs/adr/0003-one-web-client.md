# One web client, no native app yet

macOS, Windows, Android, and iPhone share the Vue client. A native Android or iOS app would be a second media stack and a second release process before the web client is reliable on a phone. Native screen capture (MediaProjection, ReplayKit) can sit behind the client later if `getDisplayMedia` is missing. That boundary is a later decision. It is not a reason to start two app projects now.

The client detects features from the browser APIs it can call, not from the User-Agent string. A phone that cannot capture its screen does not get a button that always fails.

PWA install is a home-screen shell. It does not grant background calling, a system screen recorder, or extra audio routing.
