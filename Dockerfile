FROM oven/bun:1-alpine

LABEL org.opencontainers.image.source="https://github.com/nilsan/cnc-files" \
      org.opencontainers.image.licenses="MPL-2.0"

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY src/ ./src/

ENV HOST=0.0.0.0 \
    PORT=3119 \
    FILES_DIR=/files

USER bun
EXPOSE 3119

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s \
  CMD ["bun", "-e", "const r = await fetch('http://127.0.0.1:3119/healthz'); process.exit(r.ok ? 0 : 1)"]

CMD ["bun", "run", "src/server.ts"]
