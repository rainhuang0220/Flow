# Go SFU. The build stage compiles for the target platform from the build
# platform; the runtime image has no shell and runs as nonroot.
FROM --platform=$BUILDPLATFORM golang:1.25-alpine AS build
ARG TARGETOS
ARG TARGETARCH
WORKDIR /src/sfu
COPY sfu/go.mod sfu/go.sum ./
RUN go mod download
COPY sfu/ ./
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH GOTOOLCHAIN=local \
    go build -trimpath -ldflags "-s -w" -o /out/flow-sfu ./cmd/server
WORKDIR /src/healthcheck
COPY deploy/sfu/healthcheck/ ./
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH GOTOOLCHAIN=local \
    go build -trimpath -ldflags "-s -w" -o /out/healthcheck .

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/flow-sfu /flow-sfu
COPY --from=build /out/healthcheck /healthcheck
EXPOSE 7100
USER nonroot
ENTRYPOINT ["/flow-sfu"]
