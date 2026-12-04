# Caddy terminates HTTPS, and media UDP stays direct

Browsers expose the microphone only on HTTPS, or on localhost. A LAN page served as `http://192.168.x.x` therefore cannot be the product, and telling people to disable browser security is not a deployment mode. Caddy is the edge: one origin for the static app, `/api`, and `/sfu` signaling. Nginx would also terminate TLS, but Caddy issues local and public certificates with less configuration, which matches a self-hosted install.

Signaling through that proxy does not move RTP. The SFU advertises an IPv4 address (`SFU_NAT_IPS`) and either one UDP mux port or a port range. Coturn is optional. When it is enabled, Spring mints a username of `expiry:userId` and a password of base64(HMAC-SHA1(secret, username)). The shared secret is not sent to the browser, and there is no anonymous relay.

`/internal` is not routed by the edge. Spring and the SFU bind on loopback. Vite remains the local development server only.
