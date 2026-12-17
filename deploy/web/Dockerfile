# The built Vue app served by Caddy. Vite is a development server; production
# is static files plus the /api and /sfu reverse proxies in the Caddyfiles.
FROM --platform=$BUILDPLATFORM node:24-alpine AS build
WORKDIR /src/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
COPY LICENSE /src/LICENSE
COPY tools/meeting-transcript/ /src/tools/meeting-transcript/
RUN npm run build

# Keep the verified model cache independent of changes to the Vue bundle.
FROM --platform=$BUILDPLATFORM python:3.12-alpine AS caption-models
RUN apk add --no-cache curl
WORKDIR /src/frontend
COPY frontend/scripts/ scripts/
RUN python3 scripts/build-captions.py

FROM caddy:2-alpine
# openssl is for the container health check: a real TLS handshake with the
# site's server name, so the service only reports healthy once a certificate
# is served. BusyBox wget would send SNI 127.0.0.1, which has no certificate.
RUN apk add --no-cache openssl
COPY deploy/Caddyfile.lan deploy/Caddyfile.public /etc/flow/
COPY --from=build /src/frontend/dist /var/lib/flow/frontend
COPY --from=caption-models /src/frontend/dist/captions-v1 /var/lib/flow/frontend/captions-v1
EXPOSE 80 443
