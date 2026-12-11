# API + worker image (same image, different command). Build context: repository root.
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace @di/api --workspace @di/shared --include-workspace-root=false --no-audit --no-fund

FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN npm run build -w @di/shared && npm run build -w @di/api

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --omit=dev --workspace @di/api --workspace @di/shared --include-workspace-root=false --no-audit --no-fund \
 && npm cache clean --force
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/apps/api/dist apps/api/dist
COPY apps/api/migrations apps/api/migrations
RUN mkdir -p /data/uploads && chown -R node:node /data/uploads
USER node
EXPOSE 4000
# Apply migrations (advisory-locked, idempotent), then serve.
CMD ["sh", "-c", "node apps/api/dist/database/migrate.js && exec node apps/api/dist/server.js"]
