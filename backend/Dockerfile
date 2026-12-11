# syntax=docker/dockerfile:1.7
# Multi-stage: deps (prod-only node_modules) -> runtime (non-root, no npm cache, no dev deps, no tests).
ARG NODE_VERSION=26
FROM node:${NODE_VERSION}-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:${NODE_VERSION}-alpine AS runtime
ARG APP_VERSION=dev
ENV NODE_ENV=production PORT=3000 APP_VERSION=${APP_VERSION}
WORKDIR /app
COPY --from=deps --chown=root:root /app/node_modules ./node_modules
COPY --chown=root:root package.json ./
COPY --chown=root:root src ./src
LABEL org.opencontainers.image.title="ipam-api" org.opencontainers.image.version="${APP_VERSION}"
USER node
EXPOSE 3000
# Liveness only: a DB outage must not make Docker restart-loop the API; readiness lives at /health.
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health/live >/dev/null || exit 1
CMD ["node", "src/server.js"]
