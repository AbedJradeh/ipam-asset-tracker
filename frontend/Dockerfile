# syntax=docker/dockerfile:1.7
# Multi-stage: build (Vite) -> unprivileged nginx serving the SPA, terminating TLS and proxying /api + /health.
ARG NODE_VERSION=26
FROM node:${NODE_VERSION}-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM nginxinc/nginx-unprivileged:1.29-alpine AS runtime
ARG APP_VERSION=dev
USER root
RUN apk add --no-cache openssl \
 && mkdir -p /etc/nginx/certs && chown 101:101 /etc/nginx/certs && chmod 700 /etc/nginx/certs \
 && rm -f /etc/nginx/conf.d/default.conf
COPY nginx/templates/ /etc/nginx/templates/
COPY nginx/snippets/ /etc/nginx/snippets/
COPY --chmod=755 nginx/15-tls-cert.sh /docker-entrypoint.d/15-tls-cert.sh
COPY --from=build /app/dist /usr/share/nginx/html
LABEL org.opencontainers.image.title="ipam-web" org.opencontainers.image.version="${APP_VERSION}"
ENV API_UPSTREAM=api:3000 SERVER_NAME=_ HTTPS_REDIRECT_PORT="" TLS_SELF_SIGNED_CN=localhost AUTH_MODE=none
USER 101
EXPOSE 8080 8443
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/nginx-health >/dev/null || exit 1
