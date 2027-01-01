# 仅在干净源码上构建。下面三个参数是公开的版本元数据。
FROM node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS base
FROM base AS builder
WORKDIR /work
RUN npm install --ignore-scripts --no-audit --no-fund -g pnpm@12.30.1
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN pnpm fetch --ignore-scripts
COPY . .
RUN pnpm install --offline --frozen-lockfile --ignore-scripts && pnpm exec tsc -b
ARG ODYSSEIA_ORIGIN
ARG ODYSSEIA_SOURCE_URL
ARG ODYSSEIA_REVISION
RUN node deploy/selfhost/binding.mjs && pnpm build:six-web && node deploy/selfhost/select.mjs
WORKDIR /bundle
RUN pnpm install --offline --frozen-lockfile --ignore-scripts --prod

FROM nginx:1.29.8-alpine@sha256:5616878291a2eed594aee8db4dade5878cf7edcb475e59193904b198d9b830de AS edge
COPY --from=builder /work/deploy/selfhost/site.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /work/apps/web/.cache/six-client/dist/ /usr/share/nginx/html/
ENTRYPOINT ["nginx", "-g", "daemon off;"]

FROM base AS runtime
RUN usermod -l game-runner -d /home/game-runner -m node
WORKDIR /home/game-runner/odysseia/production/releases/current-build
COPY --from=builder /bundle/ ./
RUN ln -s releases/current-build ../../current
CMD ["node","deploy/selfhost/boot.mjs","api"]
