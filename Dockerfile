# Render auto-detects this Dockerfile and builds from it. We need both a
# Node runtime (Express) and a JRE (JaVaFo). The base is node:20-slim
# (Debian Bookworm) because it's small and adding OpenJDK on top stays
# under ~200 MB. The alternative — eclipse-temurin:17-jre-jammy as base —
# would force us to install Node manually, which is more friction.

FROM node:20-slim

# Install a headless JRE. default-jre-headless on Bookworm pulls in
# OpenJDK 17 which is what JaVaFo's documentation recommends. Clean apt
# caches in the same RUN so the layer stays small.
RUN apt-get update \
 && apt-get install -y --no-install-recommends default-jre-headless ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install deps first so subsequent code-only edits don't bust the layer.
COPY package*.json ./
RUN npm install --omit=dev

# App code + vendored jar. The jar is gitignored, so the build context
# expects the deploy environment to provide it — see README.md for the
# two options (commit-only-this-jar branch, or fetch-at-build-time).
COPY . .

# Render injects PORT at runtime, so this is just documentation.
EXPOSE 3000

# Render's healthcheck path defaults to "/" — we point it at /health
# via render.yaml or the dashboard. Failure on health = container restart.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "index.js"]
