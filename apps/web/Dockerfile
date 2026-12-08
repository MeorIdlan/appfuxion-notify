# syntax=docker/dockerfile:1

# --- dependencies ----------------------------------------------------------
FROM docker.io/library/node:24-alpine AS deps
WORKDIR /workspace
ENV NPM_CONFIG_AUDIT=false NPM_CONFIG_FUND=false
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/web/package.json apps/web/
COPY apps/api/package.json apps/api/
# The root postinstall generates the API's Prisma client; the schema must exist.
COPY apps/api/prisma apps/api/prisma
RUN npm ci

# --- build ----------------------------------------------------------------
FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY design design
COPY apps/web apps/web
RUN npm run build --workspace @appfuxion/web

# --- runtime --------------------------------------------------------------
# Unprivileged nginx: master and workers run as uid 101, no root at all.
FROM docker.io/nginxinc/nginx-unprivileged:1.29-alpine AS runtime
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /workspace/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
