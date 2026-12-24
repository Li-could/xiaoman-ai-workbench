'use strict';
/**
 * 小满AI · 原生压测脚本（零依赖）
 *
 *   node tools/load-test.js [选项]
 *
 * 选项（也可用环境变量）：
 *   --url=http://127.0.0.1:8787   目标服务（LT_URL）
 *   --concurrency=50              并发连接数（LT_CONCURRENCY，默认 50）
 *   --duration=10                 压测秒数（LT_DURATION，默认 10）
 *   --path=/api/health            单一路径（默认混合压测：健康检查/静态页/大静态资源）
 *   --gzip                        带 Accept-Encoding: gzip（模拟浏览器）
 *
 * 示例：
 *   node tools/load-test.js --concurrency=100 --duration=15 --gzip
 *   LT_URL=http://127.0.0.1:8790 node tools/load-test.js   # 打集群
 */
const http = require('http');

const args = Object.fromEntries(
  process.argv.slice(2)
    .filter((a) => a.startsWith('--'))
    .map((a) => { const i = a.indexOf('='); return i < 0 ? [a.slice(2), true] : [a.slice(2, i), a.slice(i + 1)]; })
);

const TARGET = String(args.url || process.env.LT_URL || 'http://127.0.0.1:8787');
const CONCURRENCY = Math.max(1, Number(args.concurrency || process.env.LT_CONCURRENCY || 50));
const DURATION_S = Math.max(1, Number(args.duration || process.env.LT_DURATION || 10));
const GZIP = args.gzip !== undefined;
const COOKIE = args.cookie ? String(args.cookie) : null;
const PATHS = args.path
  ? [String(args.path)]
  : ['/api/health', '/login', '/js/app.js', '/api/health', '/login']; // 混合：动态 JSON + 静态页 + 大资源

const u = new URL(TARGET);
const agent = new http.Agent({
  keepAlive: true,
  maxSockets: CONCURRENCY,
  maxFreeSockets: CONCURRENCY,
});

let done = 0;
let errors = 0;
const latencies = [];
const byStatus = {};
let bytesTotal = 0;
let stop = false;

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

function worker() {
  if (stop) return;
  const path = PATHS[Math.floor(Math.random() * PATHS.length)];
  const started = process.hrtime.bigint();
  const req = http.request(
    {
      hostname: u.hostname,
      port: u.port,
      path,
      method: 'GET',
      agent,
      headers: {
        ...(GZIP ? { 'Accept-Encoding': 'gzip' } : {}),
        ...(COOKIE ? { Cookie: COOKIE } : {}),
      },
    },
    (res) => {
      let size = 0;
      res.on('data', (c) => { size += c.length; });
      res.on('end', () => {
        const ms = Number(process.hrtime.bigint() - started) / 1e6;
        latencies.push(ms);
        byStatus[res.statusCode] = (byStatus[res.statusCode] || 0) + 1;
        bytesTotal += size;
        done++;
        worker();
      });
    }
  );
  req.on('error', () => {
    errors++;
    done++;
    worker();
  });
  req.setTimeout(10000, () => req.destroy(new Error('timeout')));
  req.end();
}

console.log('');
console.log('  小满AI · 压测');
console.log('  ──────────────────────────────────────────');
console.log(`  目标       ${TARGET}`);
console.log(`  并发       ${CONCURRENCY}    时长 ${DURATION_S}s    gzip ${GZIP ? '开' : '关'}`);
console.log(`  路径       ${PATHS.join(', ')}`);
console.log('');

const t0 = Date.now();
for (let i = 0; i < CONCURRENCY; i++) worker();

const timer = setInterval(() => {
  const elapsed = (Date.now() - t0) / 1000;
  if (elapsed >= DURATION_S) {
    stop = true;
    clearInterval(timer);
    /* 等在途请求收尾，最多 3 秒 */
    const wait = setInterval(() => {
      if (latencies.length + 0 >= done || Date.now() - t0 > (DURATION_S + 3) * 1000) {
        clearInterval(wait);
        report(elapsed);
      }
    }, 50);
  }
}, 100);

function report(elapsed) {
  const sorted = latencies.slice().sort((a, b) => a - b);
  const ok = done - errors;
  console.log('  ──────────────────────────────────────────');
  console.log(`  完成请求   ${done}（成功 ${ok}，失败 ${errors}）`);
  console.log(`  吞吐       ${(ok / elapsed).toFixed(1)} req/s    带宽 ${(bytesTotal / 1024 / 1024 / elapsed).toFixed(2)} MB/s`);
  console.log(`  延迟 ms    p50=${percentile(sorted, 50).toFixed(1)}  p95=${percentile(sorted, 95).toFixed(1)}  p99=${percentile(sorted, 99).toFixed(1)}  max=${(sorted[sorted.length - 1] || 0).toFixed(1)}`);
  console.log(`  状态分布   ${JSON.stringify(byStatus)}`);
  console.log('');
  agent.destroy();
  process.exit(errors > done * 0.05 ? 1 : 0); // 错误率 >5% 判失败
}
