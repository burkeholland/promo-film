FROM node:22-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=dependencies /app/node_modules ./node_modules
COPY . .
RUN npm run build
RUN npm prune --omit=dev

# The render machine: `az acr build --target render`. It gets no fonts from the image. The
# Windows fonts the kit measures against come from private storage when a render starts.
FROM node:22-bookworm-slim AS render
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium ffmpeg fontconfig ca-certificates \
 && rm -rf /var/lib/apt/lists/*
# Projects look for Edge under PROGRAMFILES; this stand-in runs Chromium with the same flags.
RUN mkdir -p /opt/edge/Microsoft/Edge/Application \
 && printf '#!/bin/sh\nexec /usr/bin/chromium --no-sandbox --disable-dev-shm-usage --font-render-hinting=none "$@"\n' \
      > /opt/edge/Microsoft/Edge/Application/msedge.exe \
 && chmod 755 /opt/edge/Microsoft/Edge/Application/msedge.exe
ENV PROGRAMFILES=/opt/edge \
    PROMO_FILM_BROWSER=/opt/edge/Microsoft/Edge/Application/msedge.exe \
    NODE_ENV=production
WORKDIR /app
COPY deploy/render-fonts.conf /etc/fonts/conf.d/50-promo-film.conf
COPY worker/render.mjs ./worker/render.mjs
USER node
CMD ["node", "worker/render.mjs"]

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    PREVIEW_PORT=3001 \
    GATEWAY_PORT=8080 \
    PROMO_STUDIO_HOST=127.0.0.1 \
    PROMO_PREVIEW_HOST=127.0.0.1 \
    PROMO_GATEWAY_HOST=0.0.0.0 \
    PROMO_VIDEO_DIR=/app/.data/videos
# The app code stays owned by root so the running user cannot rewrite it; only the data
# directory (disk milestones and the repo cache) is writable by the node user.
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/.next ./.next
COPY --from=build /app/src ./src
COPY --from=build /app/server ./server
COPY --from=build /app/mcp ./mcp
COPY --from=build /app/template ./template
COPY --from=build /app/drizzle ./drizzle
COPY --from=build /app/next.config.ts /app/tsconfig.json /app/package.json ./
RUN mkdir -p /app/.data/videos && chown -R node:node /app/.data
USER node
EXPOSE 3000 3001 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# Run node directly (not through npm) so SIGTERM from Container Apps reaches the server.
CMD ["node", "--import", "tsx", "server/index.ts"]
