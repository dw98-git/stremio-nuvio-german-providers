# German Providers — self-hosted Nuvio/Stremio addon server.
#
# The image only contains the runtime (server + prebuilt provider bundles +
# production deps). The scraper sources (src/, shared/, build.js, check.js)
# stay in the repo for maintenance but are excluded via .dockerignore.

FROM node:22-alpine

WORKDIR /app

# Install production dependencies first so this layer is cached separately
# from the code (faster rebuilds). cheerio + crypto-js are all the runtime
# needs; the provider bundles require() them.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Runtime code: the HTTP server, its helpers, and the prebuilt provider bundles.
COPY server.js ./
COPY lib ./lib
COPY providers ./providers
COPY LICENSE ./

# The server reads its config from the environment. PORT is the only one that
# matters for networking; TMDB_API_KEY is required for real results.
ENV PORT=7000 \
    NODE_ENV=production \
    UV_THREADPOOL_SIZE=16

EXPOSE 7000

# Liveness/readiness probe against the /health endpoint (busybox wget is in alpine).
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD wget -q -O - "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1 || exit 1

# Run as the non-root user provided by the node image.
USER node

CMD ["node", "server.js"]