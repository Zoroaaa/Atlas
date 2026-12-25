# syntax=docker/dockerfile:1.7
# Atlas 单机部署镜像：保留 Cloudflare Workers 部署路径，本文件只用于 Linux + Docker 运行形态。
# 三个目标阶段：
#   build   → 安装依赖、构建前端与 Node 后端单文件产物
#   nginx   → 托管前端静态资源与本地封面目录（/media）
#   runtime → Node 运行时（默认目标），提供 /api、/proxy，可选直接托管静态资源

FROM node:24-bookworm-slim AS build
WORKDIR /app

# 只在依赖清单变化时重装依赖；仓库是 npm workspaces，必须在根目录安装
COPY package.json package-lock.json ./
COPY backend/package.json backend/package.json
COPY frontend/package.json frontend/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN npm ci

COPY . .

# 自托管默认把站内代理指到同源 /proxy；需要独立代理子域时用 --build-arg VITE_PROXY_SERVER=... 覆盖
ARG VITE_PROXY_SERVER=/proxy
ENV VITE_PROXY_SERVER=${VITE_PROXY_SERVER}

RUN npm run build --workspace=frontend \
 && npm run build:node --workspace=backend

# ── Nginx 静态站点 ───────────────────────────────────────
FROM nginx:1.27-alpine AS nginx
RUN rm -f /etc/nginx/conf.d/default.conf
COPY deploy/nginx/atlas.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/frontend/dist /usr/share/nginx/html
EXPOSE 80

# ── Node 运行时 ──────────────────────────────────────────
FROM node:24-bookworm-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    PORT=8787 \
    HOST=0.0.0.0 \
    DATABASE_PATH=/data/atlas.sqlite3 \
    MEDIA_LOCAL_DIR=/data/media \
    STATIC_DIR=/app/frontend/dist \
    AUTO_MIGRATE=true

# Node 产物已通过 esbuild 打包全部依赖，运行阶段不需要 node_modules
COPY --from=build /app/backend/dist/server.mjs /app/backend/dist/server.mjs
COPY --from=build /app/backend/scripts/db-tools.mjs \
     /app/backend/scripts/start.mjs \
     /app/backend/scripts/migrate.mjs \
     /app/backend/scripts/seed.mjs \
     /app/backend/scripts/healthcheck.mjs \
     /app/backend/scripts/
COPY --from=build /app/database /app/database
COPY --from=build /app/frontend/dist /app/frontend/dist

RUN mkdir -p /data/media && chown -R node:node /data
USER node

EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "/app/backend/scripts/healthcheck.mjs"]

CMD ["node", "--disable-warning=ExperimentalWarning", "/app/backend/scripts/start.mjs"]
