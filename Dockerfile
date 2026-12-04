# ── base ─────────────────────────────────────────────────────────────────────
# mysql2 is pure JS — no native build tools needed
# The DeltaTrack diff engine is a Python package pinned in requirements.txt,
# installed into its own venv; DELTATRACK_PYTHON points the app at it.
FROM node:24-alpine AS base
WORKDIR /app
RUN apk add --no-cache python3 curl
COPY requirements.txt ./
RUN python3 -m venv /opt/deltatrack \
 && /opt/deltatrack/bin/pip install --no-cache-dir -r requirements.txt
ENV DELTATRACK_PYTHON=/opt/deltatrack/bin/python3

# ── deps ─────────────────────────────────────────────────────────────────────
# Use npm install (not npm ci) so Docker-only workflows can add packages via
# package.json without needing to regenerate the lock file on the host.
FROM base AS deps
COPY package.json ./
RUN npm install

# ── ci / dev ─────────────────────────────────────────────────────────────────
# Source baked in — used for dev server, typecheck, and tests.
# docker compose watch syncs changes from host into /app/src and /app/public.
FROM deps AS ci
COPY . .
EXPOSE 3000
CMD ["npm", "run", "dev"]

# ── build ────────────────────────────────────────────────────────────────────
FROM ci AS build
RUN npm run build

# ── runtime ──────────────────────────────────────────────────────────────────
# DeltaTrack diff_service.py + the engine's venv for inline diff and section
# requests. Background diffs are primarily handled by diff-worker (ci stage), but
# the web container may still spawn Python for uncached compare requests.
FROM node:24-alpine AS runtime
WORKDIR /app
RUN apk add --no-cache python3
COPY --from=base /opt/deltatrack /opt/deltatrack
ENV DELTATRACK_PYTHON=/opt/deltatrack/bin/python3
ENV NODE_ENV=production
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public
COPY --from=build /app/scripts/diff_service.py ./scripts/diff_service.py
EXPOSE 3000
CMD ["node", "server.js"]
