# One Dockerfile, two targets from the same codebase:
#   app    -> Next.js standalone server
#   worker -> pg-boss worker + migrate/seed scripts
FROM node:26-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM deps AS build
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
# Next's type check needs ~2 GB, right at Node's default heap limit inside the build container
ENV NODE_OPTIONS=--max-old-space-size=4096
RUN npm run build && npm prune --omit=dev

FROM node:26-bookworm-slim AS app
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
# poppler-utils: pdftotext / pdfinfo / pdftoppm for the invoice finder (PDF text layer + page renders for OCR)
RUN apt-get update && apt-get install -y --no-install-recommends poppler-utils && rm -rf /var/lib/apt/lists/*
RUN useradd -r -u 1001 nextjs && mkdir -p /data/files && chown nextjs /data/files
COPY --from=build --chown=nextjs /app/.next/standalone ./
COPY --from=build --chown=nextjs /app/.next/static ./.next/static
COPY --from=build --chown=nextjs /app/public ./public
USER nextjs
EXPOSE 3000
CMD ["node", "server.js"]

FROM node:26-bookworm-slim AS worker
WORKDIR /app
ENV NODE_ENV=production
# poppler-utils: pdftotext / pdfinfo / pdftoppm for the invoice finder (PDF text layer + page renders for OCR)
RUN apt-get update && apt-get install -y --no-install-recommends poppler-utils && rm -rf /var/lib/apt/lists/*
RUN useradd -r -u 1001 worker && mkdir -p /data/files && chown worker /data/files
COPY --from=build --chown=worker /app/node_modules ./node_modules
COPY --from=build --chown=worker /app/dist ./dist
COPY --from=build --chown=worker /app/drizzle ./drizzle
COPY --from=build --chown=worker /app/package.json ./package.json
USER worker
CMD ["node", "dist/worker.mjs"]
