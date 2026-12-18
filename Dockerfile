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
RUN npm ci

FROM deps AS source
COPY tsconfig.base.json ./
COPY packages ./packages
COPY apps ./apps

FROM source AS api
ENV NODE_ENV=production
EXPOSE 3000
CMD ["npm", "run", "start", "-w", "@recall/api"]

FROM source AS worker
ENV NODE_ENV=production
EXPOSE 9100
CMD ["npm", "run", "start", "-w", "@recall/worker"]
