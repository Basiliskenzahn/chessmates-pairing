# Render auto-detects this Dockerfile and builds from it. Two-stage build:
#   stage 1 — compile bbpPairings from source (small C++ codebase, builds
#             in ~10 s; we pin to a release tag for reproducibility).
#   stage 2 — node:20-slim with the compiled binary copied in. No Java,
#             no compiler toolchain bloat in the final image.
#
# We compile from source rather than downloading a prebuilt release because
# the upstream releases page (github.com/BieremaBoyzProgramming/bbpPairings)
# doesn't always ship a Linux binary, and pinning a git tag is more
# reproducible than chasing release-asset URLs that occasionally rotate.

# ────────────────────────────────────────────────────────────────
# Stage 1 — Build bbpPairings (Apache-2.0, native C++ binary)
# ────────────────────────────────────────────────────────────────
FROM debian:bookworm-slim AS bbp-build

ARG BBP_REF=v5.0.1
# ^ Pin a release. Bump this to upgrade.

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git build-essential \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /src
RUN git clone --depth 1 --branch "${BBP_REF}" https://github.com/BieremaBoyzProgramming/bbpPairings.git . \
 && make

# Sanity check at build-time: the binary exists and is executable. The
# upstream Makefile names the output `bbpPairings.exe` even on Linux
# (a packaging quirk); we rename it on copy in stage 2 so callers don't
# need to know.
RUN test -x bbpPairings.exe || (echo "bbpPairings.exe was not produced" && ls -la && exit 1)

# ────────────────────────────────────────────────────────────────
# Stage 2 — Runtime image
# ────────────────────────────────────────────────────────────────
FROM node:20-slim

WORKDIR /app

# Install deps first so subsequent code-only edits don't bust the layer.
COPY package*.json ./
RUN npm install --omit=dev

# Copy the binary from the build stage. Keeping it under /app/vendor
# so the default BBP_BINARY=./vendor/bbpPairings path works without
# extra env-var wrangling.
RUN mkdir -p vendor
COPY --from=bbp-build /src/bbpPairings.exe ./vendor/bbpPairings
RUN chmod +x ./vendor/bbpPairings

# App code.
COPY . .

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "index.js"]
