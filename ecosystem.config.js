/**
 * PM2 生产部署配置（推荐）：pm2 start ecosystem.config.js
 *
 * PM2 cluster 模式直接多开 server.js（各进程共享端口，PM2 负责守护/重载/日志）。
 * 与自带 cluster.js 二选一，不要叠加使用。
 *
 * 注意（接了真实淘宝 TMC 时）：
 *   PM2 无法按实例差异化环境变量，多进程会让 TMC 轮询重复拉取。
 *   处理：应用实例统一 TMC_POLL_MS=0 关闭轮询，另起一个单实例轮询进程：
 *     POLL_LEADER=1 pm2 start server.js --name xiaoman-poller --instances 1 \
 *       --node-args "" --update-env
 *   或部署架构允许时，直接用 `node cluster.js` + systemd 更省心。
 */
module.exports = {
  apps: [
    {
      name: 'xiaoman-workbench',
      script: './server.js',
      instances: 'max',
      exec_mode: 'cluster',
      max_memory_restart: '512M',
      kill_timeout: 10000,
      listen_timeout: 10000,
      exp_backoff_restart_delay: 1000,
      env: {
        NODE_ENV: 'production',
        TMC_POLL_MS: '0',
      },
    },
  ],
};
