# syntax=docker/dockerfile:1

FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/tsconfig.json ./packages/shared/
COPY packages/shared/src ./packages/shared/src
COPY apps/relay-server/package.json apps/relay-server/tsconfig.json ./apps/relay-server/
COPY apps/relay-server/src ./apps/relay-server/src

# Remove test-only workspace devDependency (@app/crypto-node) so relay builds standalone
RUN node -e "const fs=require('node:fs'); const f='apps/relay-server/package.json'; const p=JSON.parse(fs.readFileSync(f,'utf8')); if(p.devDependencies) delete p.devDependencies['@app/crypto-node']; fs.writeFileSync(f, JSON.stringify(p,null,2));"
RUN npm install --no-audit --no-fund
RUN npm run build --workspace=@app/shared && npm run build --workspace=@app/relay-server
RUN npm prune --omit=dev

FROM node:22-alpine AS runner
WORKDIR /app

LABEL org.opencontainers.image.title="Ferb's Signal Relay Server" \
      org.opencontainers.image.description="Self-hosted zero-knowledge 2-person relay server for Ferb's Signal (PQXDH + SPQR)" \
      org.opencontainers.image.source="https://github.com/Sladow324/Ferb-s-Signal" \
      org.opencontainers.image.licenses="AGPL-3.0-only"

ENV NODE_ENV=production \
    PORT=8787 \
    HOST=0.0.0.0 \
    TLS_ENABLED=true \
    TLS_CERT_DIR=/data/tls \
    RELAY_STATE_FILE=/data/relay-state.json \
    RELAY_ATTACHMENTS_DIR=/data/attachments

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/apps/relay-server/package.json ./apps/relay-server/package.json
COPY --from=builder /app/apps/relay-server/dist ./apps/relay-server/dist

RUN mkdir -p /data/tls /data/attachments && chown -R node:node /app /data
USER node

VOLUME ["/data"]
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "const isTls = process.env.TLS_ENABLED === 'true' || process.env.TLS_ENABLED === '1'; const mod = isTls ? require('node:https') : require('node:http'); const req = mod.get({ hostname: '127.0.0.1', port: process.env.PORT || 8787, path: '/health', rejectUnauthorized: false }, (res) => process.exit(res.statusCode === 200 ? 0 : 1)); req.on('error', () => process.exit(1));"

CMD ["node", "apps/relay-server/dist/src/index.js"]
