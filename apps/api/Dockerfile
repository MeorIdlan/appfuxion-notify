# syntax=docker/dockerfile:1

# --- dependencies (all workspaces, needed for the build) -------------------
FROM docker.io/library/node:24-alpine AS deps
WORKDIR /workspace
ENV NPM_CONFIG_AUDIT=false NPM_CONFIG_FUND=false
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
# The root postinstall generates the Prisma client, so the schema arrives first.
COPY apps/api/prisma apps/api/prisma
RUN npm ci

# --- build: shared package, Prisma client, Nest API ------------------------
FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN npm run build --workspace @appfuxion/shared \
 && npm run db:generate --workspace @appfuxion/api \
 && npm run build --workspace @appfuxion/api

# --- production dependencies only -----------------------------------------
FROM deps AS prod-deps
RUN npm prune --omit=dev

# --- runtime --------------------------------------------------------------
FROM docker.io/library/node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /workspace

COPY --from=prod-deps /workspace/node_modules ./node_modules
COPY --from=prod-deps /workspace/package.json ./package.json
COPY --from=prod-deps /workspace/package-lock.json ./package-lock.json
COPY --from=build /workspace/packages/shared/package.json packages/shared/package.json
COPY --from=build /workspace/packages/shared/dist packages/shared/dist
COPY --from=build /workspace/apps/api/package.json apps/api/package.json
COPY --from=build /workspace/apps/api/dist apps/api/dist
COPY --from=build /workspace/apps/api/prisma apps/api/prisma
COPY --from=build /workspace/apps/api/prisma7.config.ts apps/api/prisma7.config.ts
COPY apps/api/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

RUN chmod +x /usr/local/bin/docker-entrypoint.sh \
 && chown -R node:node /workspace/apps/api

USER node
WORKDIR /workspace/apps/api
EXPOSE 3000

ENTRYPOINT ["docker-entrypoint.sh"]
