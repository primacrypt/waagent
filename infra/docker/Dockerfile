# One image for api, workers and migrations. The command decides the role.
FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages ./packages
COPY apps/api ./apps/api
COPY apps/worker ./apps/worker
RUN pnpm install --frozen-lockfile && pnpm -r build && pnpm deploy --filter @ordexhaust/api --prod --legacy /out/api && pnpm deploy --filter @ordexhaust/worker --prod --legacy /out/worker && pnpm deploy --filter @ordexhaust/db --prod --legacy /out/db && cp -r packages/db/migrations /out/db/migrations

FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
RUN useradd -r -u 10001 ordexhaust
COPY --from=build /out /app
USER ordexhaust
# default: API. Override with: node worker/dist/main.js  |  node db/dist/migrate-cli.js
CMD ["node", "api/dist/main.js"]
