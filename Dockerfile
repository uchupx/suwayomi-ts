# suwayomi-ts — run with bun for speed (single static build step, native runtime)
FROM docker.io/oven/bun:latest

WORKDIR /app

# deps first for layer caching (server runtime needs no devDeps)
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY tsconfig.json ./
COPY sdk/ sdk/
COPY sources/ sources/
COPY server/ server/
COPY scripts/ scripts/
# work/ and settings/ are deliberately NOT copied: both are gitignored, so a
# fresh clone cannot supply them. The server runtime needs neither — catalog
# flags must already be baked into server/catalog.json by `bun run catalog`
# on the host, and settings/server.json is created at first write.
RUN if [ ! -f server/catalog.json ]; then \
  echo "ERROR: server/catalog.json missing in build context — run 'bun run catalog' on the host before building" >&2; \
  exit 1; \
fi

ENV SUWAYOMI_DATADIR=/data \
    SUWAYOMI_HOSTNAME=0.0.0.0 \
    SUWAYOMI_PORT=4567

VOLUME /data
EXPOSE 4567

HEALTHCHECK --interval=30s --timeout=10s --start-period=5s \
  CMD ["bun", "-e", "const r=await fetch('http://127.0.0.1:4567/api/v1/settings/about');process.exit(r.ok?0:1)"]

CMD ["bun", "server/main.ts"]
