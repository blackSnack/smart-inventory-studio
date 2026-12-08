FROM node:22-alpine AS builder

ARG GITHUB_SHA=""
WORKDIR /build

COPY package.json package-lock.json tsconfig.json ./
COPY src ./src
COPY catalog ./catalog
RUN npm ci --ignore-scripts --no-audit --no-fund && npm run build:core

COPY web/package.json web/package-lock.json web/release-history.json web/tsconfig.json web/vite.config.ts web/index.html ./web/
COPY web/scripts ./web/scripts
COPY web/src ./web/src
RUN npm --prefix web ci --ignore-scripts --no-audit --no-fund \
 && if [ -n "$GITHUB_SHA" ]; then GITHUB_SHA="$GITHUB_SHA" npm --prefix web run build:gateway; else npm --prefix web run build:gateway; fi

FROM node:22-alpine

RUN apk add --no-cache openssl

WORKDIR /app
COPY --from=builder /build/package.json ./package.json
COPY --from=builder /build/dist ./dist
COPY --from=builder /build/catalog ./catalog
COPY --from=builder /build/web/dist ./web/dist
COPY gateway/package.json ./gateway/package.json
COPY gateway/src ./gateway/src
COPY gateway/docker-entrypoint.mjs ./gateway/docker-entrypoint.mjs
RUN printf '#!/bin/sh\nexec node /app/gateway/docker-entrypoint.mjs "$@"\n' > /usr/local/bin/gateway-cli && chmod +x /usr/local/bin/gateway-cli

ENV NODE_ENV=production \
    GATEWAY_CONFIG=/data/gateway.config.json \
    GATEWAY_DATA_DIR=/data/state \
    GATEWAY_HOST=127.0.0.1 \
    GATEWAY_PORT=8443 \
    GATEWAY_TLS_MODE=local-ca

VOLUME ["/data"]
EXPOSE 8443

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "const fs=require('node:fs');const c=JSON.parse(fs.readFileSync(process.env.GATEWAY_CONFIG||'/data/gateway.config.json','utf8'));process.env.NODE_TLS_REJECT_UNAUTHORIZED='0';fetch('https://'+c.host+':'+c.port+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["node", "/app/gateway/docker-entrypoint.mjs"]
