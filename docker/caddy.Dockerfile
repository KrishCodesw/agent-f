# Allow local legacy builds without BuildKit to use the native platform.
ARG BUILDPLATFORM=linux/amd64

# Build a pinned Caddy release with patched Go dependencies.
FROM --platform=$BUILDPLATFORM golang:1.27.5-alpine AS caddy-build
ARG TARGETOS=linux
ARG TARGETARCH=amd64
RUN apk add --no-cache git
RUN go install github.com/caddyserver/xcaddy/cmd/xcaddy@v0.4.7
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH xcaddy build v2.11.9 \
    --replace github.com/smallstep/certificates=github.com/smallstep/certificates@v0.31.0 \
    --replace go.step.sm/crypto=go.step.sm/crypto@v0.95.0 \
    --replace github.com/klauspost/compress=github.com/klauspost/compress@v1.20.3 \
    --replace golang.org/x/net=golang.org/x/net@v0.65.0 \
    --output /usr/bin/caddy
RUN go version -m /usr/bin/caddy > /tmp/caddy-build-info \
    && grep -Fq 'go1.27.5' /tmp/caddy-build-info \
    && grep -Eq 'github.com/smallstep/certificates[[:space:]]+v0.31.0' /tmp/caddy-build-info \
    && grep -Eq 'go.step.sm/crypto[[:space:]]+v0.95.0' /tmp/caddy-build-info \
    && grep -Eq 'github.com/klauspost/compress[[:space:]]+v1.20.3' /tmp/caddy-build-info \
    && grep -Eq 'golang.org/x/net[[:space:]]+v0.65.0' /tmp/caddy-build-info \
    && grep -Eq 'github.com/go-jose/go-jose/v4[[:space:]]+v4.1.9' /tmp/caddy-build-info \
    && ! grep -Fq 'github.com/go-jose/go-jose/v3' /tmp/caddy-build-info

FROM --platform=$BUILDPLATFORM node:24-slim AS web
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile && pnpm --filter web build

FROM caddy:2.11.9-alpine
ARG VERSION="dev"
LABEL org.opencontainers.image.title="agent-hub-caddy" \
      org.opencontainers.image.source="https://github.com/KrishCodesw/agent-f" \
      org.opencontainers.image.licenses="LicenseRef-MITNC-1.0" \
      org.opencontainers.image.version=$VERSION
RUN apk upgrade --no-cache
COPY --from=caddy-build /usr/bin/caddy /usr/bin/caddy
COPY --from=web /repo/packages/web/dist /srv/web
COPY --from=web /repo/LICENSE /srv/LICENSE
COPY --from=web /repo/THIRD_PARTY_NOTICES.md /srv/THIRD_PARTY_NOTICES.md
COPY deploy/Caddyfile /etc/caddy/Caddyfile
