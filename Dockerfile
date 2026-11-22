# Build stage
FROM node:24.22.3-bookworm@sha256:9d266751ca3d7fdbe651c878ffd5ad0a42fed49a18c283509267c97f025b7496 AS build
WORKDIR /src
COPY . ./

RUN corepack enable
# web 构建不需要 electron 桌面二进制；跳过其下载，避免 postinstall 去 GitHub 拉包失败。
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
# 布局同步：HttpService baseURL（不得以 / 结尾）。同源相对路径，由 viz.xs 网关
# 的 /api/layouts-sync/* 窄反代转发到平台 backend（sim/test 两环境同形）。
ENV API_URL=/api/layouts-sync
# yarn 缓存挂载：源码改动会让 COPY 层失效进而重跑 install，但 BuildKit cache mount 按目标路径持久化，
# 已下载的包不会再走外网重拉，迭代时 install 近乎秒过。
RUN --mount=type=cache,target=/src/.yarn/cache yarn install --immutable

RUN yarn run web:build:prod

# Release stage
FROM caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
WORKDIR /src
COPY --from=build /src/web/.webpack ./

EXPOSE 8080

COPY <<EOF /entrypoint.sh
# Optionally override the default layout with one provided via bind mount
mkdir -p /lichtblick
touch /lichtblick/default-layout.json
index_html=\$(cat index.html)
replace_pattern='/*LICHTBLICK_SUITE_DEFAULT_LAYOUT_PLACEHOLDER*/'
replace_value=\$(cat /lichtblick/default-layout.json)
echo "\${index_html/"\$replace_pattern"/\$replace_value}" > index.html

# Continue executing the CMD
exec "\$@"
EOF

ENTRYPOINT ["/bin/sh", "/entrypoint.sh"]
CMD ["caddy", "file-server", "--listen", ":8080"]
