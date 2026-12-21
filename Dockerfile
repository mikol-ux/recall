# syntax=docker/dockerfile:1.7
FROM node:24-alpine AS base
WORKDIR /app

FROM base AS deps
COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/
COPY apps/worker/package.json ./apps/worker/
COPY packages/db/package.json ./packages/db/
COPY packages/shared/package.json ./packages/shared/
COPY packages/ai/package.json ./packages/ai/
# --omit=optional skips the ~100MB embedded-postgres binary in cloud containers
RUN npm ci --omit=optional

FROM deps AS source
COPY tsconfig.base.json ./
COPY packages ./packages
COPY apps ./apps
RUN chown -R node:node /app

FROM source AS api
USER node
ENV NODE_ENV=production
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health || exit 1
CMD ["npm", "run", "start", "-w", "@recall/api"]

FROM source AS worker
USER node
ENV NODE_ENV=production
EXPOSE 9100
HEALTHCHECK --interval=20s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:9100/health || exit 1
CMD ["npm", "run", "start", "-w", "@recall/worker"]
