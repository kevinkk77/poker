/**
 * Vite 配置
 *
 * 开发时后台前端跑在 5175 端口，/api 代理到管理后台服务（默认 http://localhost:4100，可用环境变量 API_TARGET 修改）。
 * 生产环境由 poker-admin/server 直接托管 dist/。
 */
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const target = process.env.API_TARGET || 'http://localhost:4100';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5175,
    // 允许引用仓库根目录的 shared/（金额格式化）
    fs: { allow: ['..', '../..'] },
    proxy: { '/api': target },
  },
});
