# Allow local legacy builds without BuildKit to use the native platform.
ARG BUILDPLATFORM=linux/amd64

# Build the application and install production dependencies in separate stages.
FROM --platform=$BUILDPLATFORM node:24-trixie-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY packages/hub/package.json packages/hub/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/web/package.json packages/web/package.json
COPY packages/connector/package.json packages/connector/package.json
COPY packages/voice-gateway/package.json packages/voice-gateway/package.json
COPY packages/cli/package.json packages/cli/package.json
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM node:24-trixie-slim AS prod-deps
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY packages/hub/package.json packages/hub/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/web/package.json packages/web/package.json
COPY packages/connector/package.json packages/connector/package.json
COPY packages/voice-gateway/package.json packages/voice-gateway/package.json
COPY packages/cli/package.json packages/cli/package.json
RUN pnpm install --prod --frozen-lockfile

# Keep Corepack, pnpm, lockfiles, and build tools out of the runtime image.
FROM node:24-trixie-slim AS runtime
ARG EXTRA_NPM=""
ARG VERSION="dev"
ENV NODE_ENV=production
WORKDIR /app
LABEL org.opencontainers.image.title="agent-hub" \
      org.opencontainers.image.source="https://github.com/KrishCodesw/agent-f" \
      org.opencontainers.image.licenses="LicenseRef-MITNC-1.0" \
      org.opencontainers.image.version=$VERSION
RUN apt-get update \
    && apt-get upgrade -y \
    && rm -rf /var/lib/apt/lists/*
# Optional CLI for the runner image. The runner pins @opencode/cli 2.4.4 (spec 10.3).
# Remove npm and corepack from runtime; they are not needed and carry bundled dependencies.
RUN if [ -n "$EXTRA_NPM" ]; then npm install -g --no-fund --no-audit "$EXTRA_NPM" && npm cache clean --force; fi \
    && rm -rf /usr/local/lib/node_modules/npm \
       /usr/local/lib/node_modules/corepack \
       /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
       /usr/local/bin/pnpm /usr/local/bin/yarn /root/.npm
COPY --from=prod-deps /app/node_modules ./node_modules
COPY packages/hub/package.json packages/hub/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/web/package.json packages/web/package.json
COPY packages/connector/package.json packages/connector/package.json
COPY packages/voice-gateway/package.json packages/voice-gateway/package.json
COPY packages/cli/package.json packages/cli/package.json
COPY LICENSE /app/LICENSE
COPY THIRD_PARTY_NOTICES.md /app/THIRD_PARTY_NOTICES.md
COPY --from=build /app/dist ./dist
COPY --from=build /app/packages/hub/migrations ./dist/packages/hub/migrations
EXPOSE 8080 9100
CMD ["node", "dist/packages/hub/src/server.js"]
