'use strict';
/**
 * 小满AI · 生产多进程启动器（无 PM2 依赖）
 *
 *   node cluster.js            # 按 CPU 核数派生（上限 8）
 *   WEB_CONCURRENCY=4 node cluster.js
 *
 * 为什么需要它：业务 DB 访问经 Worker + Atomics.wait 同步桥接，
 * 单次查询期间事件循环被占住，单进程吞吐有上限；多进程把并发放大 N 倍，
 * 也是零停机重载与单进程崩溃自愈的基础。
 *
 * 进程模型：
 *   主进程  —— 派生/守护工作进程，60 秒内重启 >10 次则整体退出防爆闪；
 *   工作进程 —— 各自加载 server.js 共享同一端口（OS 层分发），
 *              首个进程为 leader（POLL_LEADER=1），独占 TMC 消息轮询；
 *              leader 死亡时由继任工作进程自动接任。
 *
 * 会话存于数据库，任意工作进程都可服务任意请求，无需粘性会话。
 * 注意：SQLite 模式仅供开发，生产集群请使用 MySQL（见 docs/上线部署指南）。
 */
const cluster = require('cluster');
const os = require('os');
const { loadEnv } = require('./lib/env');
loadEnv();
require('./lib/production').validate();

const NUM = process.env.NODE_ENV !== 'production' || process.env.DB_DRIVER === 'sqlite' ? 1 : Math.max(1, Math.min(
  parseInt(process.env.WEB_CONCURRENCY || '', 10) || Math.min(os.cpus().length || 1, 8),
  32
));
const PORT = process.env.PORT || 8787;

if (cluster.isPrimary) {
  console.log('');
  console.log('  小满AI · 集群模式');
  console.log('  ──────────────────────────────────────────');
  console.log(`  主进程     pid=${process.pid}，派生 ${NUM} 个工作进程，端口 ${PORT}`);

  const restarts = [];
  let leaderAlive = false;

  function forkWorker() {
    const isLeader = !leaderAlive;
    const worker = cluster.fork({ POLL_LEADER: isLeader ? '1' : '0' });
    if (isLeader) {
      leaderAlive = true;
      console.log(`  工作进程   pid=${worker.process.pid}（leader：负责 TMC 轮询）`);
    }
    worker.on('exit', (code, signal) => {
      if (shuttingDown) return;
      if (isLeader) {
        leaderAlive = false;
        console.warn('  [集群] leader 进程退出，将选举新 leader');
      }
      restarts.push(Date.now());
      while (restarts.length && Date.now() - restarts[0] > 60000) restarts.shift();
      console.warn(`  [集群] 工作进程 ${worker.process.pid} 退出（${signal || code}），1 秒后重启`);
      if (restarts.length > 10) {
        console.error('  [集群] 60 秒内重启超过 10 次，主进程退出（请检查 data/runtime-errors.log）');
        process.exit(1);
      }
      setTimeout(() => { if (!shuttingDown) forkWorker(); }, 1000);
    });
  }

  for (let i = 0; i < NUM; i++) forkWorker();

  let shuttingDown = false;
  function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n  [集群] 主进程收到 ${signal}，通知全部工作进程优雅退出…`);
    for (const id of Object.keys(cluster.workers)) {
      try { cluster.workers[id].process.kill('SIGTERM'); } catch (e) { /* ignore */ }
    }
    setTimeout(() => process.exit(0), 12000).unref();
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
} else {
  /* 工作进程：加载完整服务（server.js 内部已注册 SIGTERM/SIGINT 优雅退出） */
  require('./server.js');
}
