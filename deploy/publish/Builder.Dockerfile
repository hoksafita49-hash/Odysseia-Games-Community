# 仅用于创建隔离构建机的基础镜像。先在受控环境审核并预取，发布时只按核准摘要本地运行。
FROM node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
RUN apt-get update && apt-get install -y --no-install-recommends python3 && apt-get clean
RUN npm install --global --ignore-scripts --no-fund --no-audit pnpm@12.30.1
WORKDIR /opt/frozen
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN pnpm fetch --ignore-scripts --store-dir /opt/store && chmod -R a+rX /opt/store
RUN cp -R /root/.cache/pnpm /opt/pnpm-cache && chmod -R a+rX /opt/pnpm-cache
COPY deploy/community/vps/production/release.py /opt/release.py
COPY deploy/community/vps/production/release_seven.py /opt/release_seven.py
RUN chmod 0555 /opt/release.py /opt/release_seven.py
USER 65532:65532
WORKDIR /tmp
