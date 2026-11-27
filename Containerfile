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
COPY settings/ settings/
# index flags for a from-scratch catalog regen; host-catalog builds ignore it
COPY work/index.min.json work/

# host-generated server/catalog.json (+ flags from work/index.min.json) ships in
# the build context; only regenerate when absent — regenerating without work/
# would strip pkg/apk/nsfw fidelity (work is dockerignored)
RUN if [ ! -f server/catalog.json ]; then bun scripts/gen-catalog.ts; fi

ENV SUWAYOMI_DATADIR=/data \
    SUWAYOMI_HOSTNAME=0.0.0.0 \
    SUWAYOMI_PORT=4567

VOLUME /data
EXPOSE 4567

HEALTHCHECK --interval=30s --timeout=10s --start-period=5s \
  CMD ["bun", "-e", "const r=await fetch('http://127.0.0.1:4567/api/v1/settings/about');process.exit(r.ok?0:1)"]

CMD ["bun", "server/main.ts"]
