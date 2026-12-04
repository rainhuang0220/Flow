# Deployment modes

Flow has three network modes. An HTTP reverse proxy does not carry WebRTC
media. Signaling is TCP (HTTPS or WSS). Media is UDP, or TURN over UDP/TCP
when direct UDP cannot get through.

| Mode | Page | Signaling | Media | Status on this machine |
| --- | --- | --- | --- | --- |
| Local development | Vite `localhost:3000` | Vite proxies `/api` and `/sfu` | Host ICE on loopback | Verified before this change |
| LAN | Caddy `deploy/Caddyfile.lan` | Same origin `/api`, `/sfu` | `SFU_NAT_IPS` plus a UDP port or range | Config and unit tests. No second device yet |
| Public self-host | Caddy `deploy/Caddyfile.public` | Same, with a public certificate | Public IPv4, or Coturn | Not deployed. No public host in this session |

Do not put Spring or the SFU on a public port. Do not proxy `/internal`.
The historical database `txhy_meeting` is not part of any of these modes.

## Local development

`scripts/dev.sh` starts Spring on `127.0.0.1:8080`, the SFU on `127.0.0.1:7100`,
and Vite on port 3000. Leave `SFU_NAT_IPS` and `FLOW_PUBLIC_BASE_URL` empty.
Vite is a development server. It is not the production frontend.

## LAN

1. Build the Vue app (`npm run build` in `frontend`). Serve `frontend/dist` with Caddy.
2. Install Caddy's local CA on every phone and computer that will join.
   `http://192.168.x.x` is not enough: Chrome and Safari block the microphone
   outside a secure context.
3. Set `FLOW_PUBLIC_BASE_URL` to the HTTPS origin, and add that origin to
   `FLOW_CORS_ORIGINS`.
4. Set `SFU_NAT_IPS` to the host's LAN IPv4. Set `SFU_UDP_MUX_PORT` or
   `SFU_UDP_PORT_MIN` / `SFU_UDP_PORT_MAX`. Open that UDP on the host firewall.
5. Keep `SFU_BIND` and Spring on loopback. Caddy is the only listener on 443.

## Public self-host

Same shape as LAN, with `deploy/Caddyfile.public` and a DNS name Caddy can
certify. Set `SFU_NAT_IPS` to the public IPv4 that actually receives the UDP
ports. If guests are behind a strict NAT, run Coturn from
`deploy/turn/turnserver.conf.example` and set `FLOW_TURN_URLS` plus
`FLOW_TURN_SECRET`. Browsers receive a username that expires. They never
receive the shared secret.

`SFU_TURN_USERNAME` / `SFU_TURN_CREDENTIAL` are only for the SFU process
itself. Prefer `SFU_NAT_IPS` when the SFU host is directly reachable.

## What is not claimed

This directory does not start Docker, does not obtain a public certificate,
and does not prove a call between two physical networks. The current
evidence is in `docs/product/acceptance-matrix.md`.
