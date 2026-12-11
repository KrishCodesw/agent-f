# Not used while Docker is deferred. See docs/LOCAL.md.
FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/hub/package.json packages/hub/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/web/package.json packages/web/package.json
COPY packages/connector/package.json packages/connector/package.json
COPY packages/voice-gateway/package.json packages/voice-gateway/package.json
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/hub/package.json packages/hub/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/web/package.json packages/web/package.json
COPY packages/connector/package.json packages/connector/package.json
COPY packages/voice-gateway/package.json packages/voice-gateway/package.json
RUN pnpm install --prod --frozen-lockfile
COPY --from=build /app/dist ./dist
COPY --from=build /app/packages/hub/migrations ./dist/packages/hub/migrations
EXPOSE 8080 9100
CMD ["node", "dist/packages/hub/src/server.js"]
