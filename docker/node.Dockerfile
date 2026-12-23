# Build the application and install production dependencies in separate stages.
FROM node:24-trixie-slim AS build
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

FROM node:24-trixie-slim AS prod-deps
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/hub/package.json packages/hub/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/web/package.json packages/web/package.json
COPY packages/connector/package.json packages/connector/package.json
COPY packages/voice-gateway/package.json packages/voice-gateway/package.json
RUN pnpm install --prod --frozen-lockfile

# Keep Corepack, pnpm, lockfiles, and build tools out of the runtime image.
FROM node:24-trixie-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY packages/hub/package.json packages/hub/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/web/package.json packages/web/package.json
COPY packages/connector/package.json packages/connector/package.json
COPY packages/voice-gateway/package.json packages/voice-gateway/package.json
COPY --from=build /app/dist ./dist
COPY --from=build /app/packages/hub/migrations ./dist/packages/hub/migrations
EXPOSE 8080 9100
CMD ["node", "dist/packages/hub/src/server.js"]
