# Build Caddy from a pinned release with patched Go dependencies.
FROM golang:1.27.5-alpine AS caddy-build
RUN apk add --no-cache git
RUN go install github.com/caddyserver/xcaddy/cmd/xcaddy@v0.4.7
RUN xcaddy build v2.11.9 \
    --with github.com/smallstep/certificates@v0.31.0 \
    --with github.com/klauspost/compress@v1.20.3 \
    --with golang.org/x/net@v0.65.0 \
    --output /usr/bin/caddy
RUN go version -m /usr/bin/caddy > /tmp/caddy-build-info \
    && grep -Fq 'go1.27.5' /tmp/caddy-build-info \
    && grep -Fq 'github.com/smallstep/certificates v0.31.0' /tmp/caddy-build-info \
    && grep -Fq 'github.com/klauspost/compress v1.20.3' /tmp/caddy-build-info \
    && grep -Fq 'golang.org/x/net v0.65.0' /tmp/caddy-build-info \
    && grep -Fq 'github.com/go-jose/go-jose/v4 v4.1.9' /tmp/caddy-build-info \
    && ! grep -Fq 'github.com/go-jose/go-jose/v3' /tmp/caddy-build-info

FROM node:24-slim AS web
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile && pnpm --filter web build

FROM caddy:2.11.9-alpine
COPY --from=caddy-build /usr/bin/caddy /usr/bin/caddy
COPY --from=web /repo/packages/web/dist /srv/web
COPY deploy/Caddyfile /etc/caddy/Caddyfile
