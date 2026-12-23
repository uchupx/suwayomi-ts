# suwayomi-ts — run with bun for speed (single static build step, native runtime)
FROM docker.io/oven/bun:latest

WORKDIR /app

# deps first for layer caching (server runtime needs no devDeps)
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY tsconfig.json ./
COPY sdk/ sdk/
COPY themes/ themes/
COPY sources/ sources/
COPY server/ server/
COPY scripts/ scripts/
# work/ and settings/ are deliberately NOT copied. sources/ and server/catalog.json
# are gitignored too, so this image builds from a host working tree that has been
# ported and cataloged (`bun run catalog`), never from a bare clone. The check below
# turns a missing catalog into a build error instead of a server with 0 sources;
# settings/server.json is created at first write.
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
