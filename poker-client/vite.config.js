/**
 * Vite 配置
 *
 * 开发时前端跑在 5173 端口，把 /api（HTTP 接口）和 /socket.io（WebSocket）代理到后端，
 * 这样前端代码里直接写相对路径即可，不存在跨域问题。
 * 后端地址默认 http://localhost:4000，可用环境变量 API_TARGET 修改。
 */
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const target = process.env.API_TARGET || 'http://localhost:4000';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    host: true, // 监听所有网卡，局域网内其他电脑/手机也能访问
    // 允许引用仓库根目录的 shared/ 规则代码
    fs: { allow: ['..'] },
    proxy: {
      '/api': target,
      '/socket.io': { target, ws: true }, // ws: true 表示同时代理 WebSocket
    },
  },
});
