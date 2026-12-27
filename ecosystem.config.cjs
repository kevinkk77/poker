/**
 * pm2 配置：游戏服务 + 管理后台
 *
 *   npm run build && npm run build:admin   先构建两个前端（由各自的服务托管）
 *   pm2 start ecosystem.config.cjs          启动（或 npm run pm2:start）
 *   pm2 logs poker-server / pm2 logs poker-admin
 *   pm2 restart ecosystem.config.cjs        改代码后重启
 *   pm2 save                                保存进程列表，配合 pm2 startup 开机自启
 *
 * 环境变量仍然从 poker-server/.env、poker-admin/server/.env 读取。
 * poker-server 只能跑一个进程（内存缓存 + 写库，一个库只能有一个写入者），不要改成 cluster 多实例。
 */
module.exports = {
  apps: [
    {
      name: 'poker-server',
      cwd: __dirname,
      script: 'poker-server/src/index.js',
      exec_mode: 'fork',
      instances: 1,
      env: { NODE_ENV: 'production' },
      kill_timeout: 10000, // 留时间退回牌桌上的趣豆、把内存里的数据写回 MySQL
      max_memory_restart: '1G',
      time: false, // 日志自带时间（src/logger.js），pm2 不再加
    },
    {
      name: 'poker-admin',
      cwd: __dirname,
      script: 'poker-admin/server/src/index.js',
      exec_mode: 'fork',
      instances: 1,
      env: { NODE_ENV: 'production' },
      max_memory_restart: '512M',
      time: true,
    },
  ],
};
