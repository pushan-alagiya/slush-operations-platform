FROM node:22-alpine AS base
RUN corepack enable && corepack prepare pnpm@9.15.0 --activate
WORKDIR /app

COPY package.json pnpm-workspace.yaml turbo.json tsconfig.base.json ./
COPY packages ./packages
COPY apps/api ./apps/api
COPY apps/mcp-server ./apps/mcp-server
COPY workers/outbox ./workers/outbox

ARG APP_FILTER
ARG APP_DIR

RUN pnpm install --filter "${APP_FILTER}..." --no-frozen-lockfile
RUN pnpm --filter "${APP_FILTER}..." build

WORKDIR /app/${APP_DIR}
CMD ["pnpm", "start"]
