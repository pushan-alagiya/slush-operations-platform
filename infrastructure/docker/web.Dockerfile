FROM node:22-alpine AS base
RUN corepack enable && corepack prepare pnpm@9.15.0 --activate
WORKDIR /app

COPY package.json pnpm-workspace.yaml turbo.json tsconfig.base.json ./
COPY packages ./packages
COPY apps/web ./apps/web

RUN pnpm install --filter "@slush/web..." --no-frozen-lockfile
RUN pnpm --filter "@slush/web..." build

WORKDIR /app/apps/web
EXPOSE 3100
CMD ["pnpm", "start"]
