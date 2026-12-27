# 一体化镜像：构建前端，由 Node 服务同时提供页面、API 和 WebSocket
FROM node:22-alpine AS build
WORKDIR /app
COPY shared ./shared
COPY poker-client/package*.json ./poker-client/
RUN npm install --prefix poker-client
COPY poker-client ./poker-client
RUN npm run build --prefix poker-client

FROM node:22-alpine
WORKDIR /app
# 容器里内部接口要监听 0.0.0.0，后台容器才连得进来；4010 只在容器之间的网络里用，不要 -p 映射到宿主机
ENV NODE_ENV=production PORT=4000 DATA_DIR=/data INTERNAL_HOST=0.0.0.0 INTERNAL_PORT=4010
COPY shared ./shared
COPY poker-server/package*.json ./poker-server/
RUN npm install --omit=dev --prefix poker-server
COPY poker-server ./poker-server
COPY --from=build /app/poker-client/dist ./poker-client/dist
VOLUME /data
EXPOSE 4000
# 内部接口（后台用），不要映射出去
EXPOSE 4010
CMD ["node", "poker-server/src/index.js"]
