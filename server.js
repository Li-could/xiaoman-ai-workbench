'use strict';
/**
 * 小满AI · 电商客服工作台 —— 完整后端（零依赖）
 *
 * 能力：
 *   · 用户注册 / 登录 / 登出 / 改密（scrypt + HttpOnly Session Cookie）
 *   · 多租户数据隔离（每个账号一个工作空间，注册即带演示数据）
 *   · 会话聚合 / 消息收发 / 未读 / 转人工
 *   · 售后工单 / 状态流转 / 处理记录
 *   · 店铺、知识库、快捷话术管理
 *   · 数据看板（真实工单与会话计数 + 运营基线）
 *   · AI：OpenAI 兼容代理 + SSE 流式（未配 Key 走演示引擎）、模型配置、连接测试
 *   · 后台管理：成员管理（角色/禁用/重置密码）、系统统计、操作日志
 *
 * 启动：node server.js     默认 http://127.0.0.1:8787
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

/* 在项目根 .env 里读取配置（PORT / DB_* / TMC_POLL_MS 等）。
   在解析 PORT 之前调用，确保 node server.js 无需手动导出环境变量即可生效。 */
const { loadEnv } = require('./lib/env');
loadEnv();
const production = process.env.NODE_ENV === 'production';
require('./lib/production').validate();

const dbm = require('./lib/db');
const { all, get, run, uid, nowISO, nowHM, getSetting, setSetting, audit, getAsync } = dbm;
const auth = require('./lib/auth');
const seed = require('./lib/seed');
const llm = require('./lib/llm');
const poller = require('./lib/poller');
const autoReply = require('./lib/auto-reply');
const flowEngine = require('./lib/flow-engine');
const { productImage } = require('./lib/product-images');
const rag = require('./lib/rag');
const tools = require('./lib/tools');
const platformsLib = require('./lib/platforms');
const compress = require('./lib/compress');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = process.env.PORT || 8787;

/* 首次启动：初始化演示账号 + 演示租户 */
if (production) require('./lib/production').checkUsers(dbm, auth);
else if (process.env.POLL_LEADER !== '0') seed.ensureDemoTenant();
/* 把历史（无分类）快捷短语升级为「分组 + 个人/团队」结构，仅对完全匹配旧集合的租户生效 */
try {
  const upgraded = production ? 0 : all('SELECT id FROM tenants').filter((t) => seed.upgradeQuickReplies(t.id)).length;
  if (upgraded) console.log(`快捷短语结构已升级：${upgraded} 个租户`);
} catch (e) { console.error('升级快捷短语失败：', e.message); }

/* ==================================================================
   通用工具（P1-⑥ 已下沉至 lib/http-helpers.js / lib/views.js / lib/biz-helpers.js）
   ================================================================== */
const { MIME, logFatal, ALLOWED_ORIGINS, applyCORS, originAllowed, sendJSON, readBody, readBuffer, parseMultipart, buckets, RATE_WINDOW_MS, RATE_TTL_MS, rateLimited } = require('./lib/http-helpers');
const { OPEN_WRITE_PATHS, canWrite, platformOf, parsePayload, convView, msgView, scopedStoreIds, scopeWhere, loadConversations, feedConversations, loadTickets, safeJSON, loadConversationsAsync, feedConversationsAsync, loadTicketsAsync } = require('./lib/views');
const { route, routes, baseUrl, callbackUrl, storeWithIntegration, storeStats, inboxViewFor, IMG_HOSTS, DEFAULT_TMC_TOPICS, bridgeState, SNAP_DIR, DEFAULT_SYS_CFG, rulesOf, CARRIERS, CARRIER_PREFIX, deriveShipping, orderTimeline, allowedPlatforms, DEFAULT_STORE_CFG, storeOf, KB_TYPE_LABEL, canManageStorePlatform, aiChatHandler, aiAllowedPlatforms, chatCompletions, streamToCapture, permsFromBody, relTime, decodeTextFile, rtfToText, previewHtml } = require('./lib/biz-helpers');
process.on('uncaughtException', (err) => logFatal('uncaughtException', err));
process.on('unhandledRejection', (reason) => logFatal('unhandledRejection', reason));

/* ==================================================================
   路由表（P1-⑥ route/routes 已下沉至 lib/biz-helpers.js）
   ================================================================== */

const connectors = require('./lib/connectors');
const storeAuth = require('./lib/store-auth');
const sync = require('./lib/sync');
const secret = require('./lib/crypto');
const platforms = require('./lib/platforms');
const { learnItemKnowledge } = require('./lib/item-knowledge');
const notifyPush = require('./lib/notify-push');
const bridgeOutbox = require('./lib/bridge-outbox');
const inbox = require('./lib/inbox');

const { permitted } = require('./lib/access');

const PAGES = {
  '/': 'index.html',
  '/login': 'login.html',
  '/register': 'register.html',
  '/app': 'app.html',
  '/account': 'account.html',
  '/admin': 'admin.html',
};

function serveFile(res, filePath, req, privateFile = false) {
  fs.stat(filePath, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('404 Not Found'); return; }
    const ext = path.extname(filePath).toLowerCase();
    const noCache = ['.html', '.css', '.js', '.json'].includes(ext);
    /* ETag 协商缓存：内容没变直接 304，配合 no-cache 也能省掉重复传输 */
    const etag = 'W/"' + st.size + '-' + Math.floor(st.mtimeMs) + '"';
    const inm = req && req.headers['if-none-match'];
    if (inm && String(inm).includes(etag)) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': privateFile ? 'private, no-store' : noCache ? 'no-cache' : 'public, max-age=604800' });
      res.end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': privateFile ? 'private, no-store' : noCache ? 'no-cache' : 'public, max-age=604800',
      ETag: etag,
    });
    fs.createReadStream(filePath).on('error', () => res.destroy()).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(err => {
    const status = err.status === 503 ? 503 : 500;
    console.error('[HTTP]', status, err.code || err.name, production ? '' : err.stack);
    if (res.headersSent || res.writableEnded) { if (!res.writableEnded) res.end(); return; }
    sendJSON(res, status, { error: status === 503 ? '会话服务暂不可用' : '服务暂不可用，请稍后重试' });
  });
});
async function handle(req, res) {
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','same-origin');
  res.setHeader('X-Frame-Options','SAMEORIGIN');
  applyCORS(req,res);
  /* P1 性能：透明 gzip/Brotli 压缩（SSE/二进制自动直通，详见 lib/compress.js） */
  compress.wrapResponse(req, res);
  let u, pathname;
  try {
    u = new URL(req.url, 'http://localhost');
    pathname = decodeURIComponent(u.pathname);
    if (pathname.includes('\0') || pathname.includes('\\') || pathname.includes('//') ||
        pathname.split('/').some(part => part === '.' || part === '..')) throw new Error();
  } catch { return sendJSON(res,400,{error:'请求路径无效'}); }
  const peer = (req.socket.remoteAddress || 'x').replace('::ffff:', '');
  const proxyIP = req.headers['x-real-ip'];
  const ip = process.env.TRUST_LOCAL_PROXY === '1' && ['127.0.0.1','::1'].includes(peer) &&
    require('node:net').isIP(proxyIP) ? proxyIP : peer;

  if (req.method === 'OPTIONS') {
    /* P0-②：只回显白名单 Origin，移除通配 '*' */
    const headers = { 'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type,Authorization' };
    if (ALLOWED_ORIGINS.indexOf(req.headers.origin || '') >= 0) {
      headers['Access-Control-Allow-Origin'] = req.headers.origin;
      headers['Access-Control-Allow-Credentials'] = 'true';
      headers['Vary'] = 'Origin';
    }
    res.writeHead(204, headers);
    res.end();
    return;
  }

  /* ---------- API ---------- */
  if (pathname.startsWith('/api/')) {
    /* P0-②：状态变更接口做同源/白名单 Origin 校验 */
    const bridgeRequest = /^\/api\/(bridge\/|hooks\/inbox\/)/.test(pathname) &&
      /^chrome-extension:\/\/[a-p]{32}$/.test(req.headers.origin || '') && !req.headers.cookie;
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !bridgeRequest && !originAllowed(req)) {
      return sendJSON(res, 403, { error: '请求来源不被允许' });
    }
    const ctx = { req, res, ip, startedAt: new Date(Date.now()-1000).toISOString(), params: {}, query: u.searchParams, body: {} };
    const handler = routes.find(r => r.method === req.method && r.re.test(pathname));
    if (!handler) return sendJSON(res,404,{error:'接口不存在'});
    const token = handler.auth === 'none' && !pathname.startsWith('/api/auth/') ? null : auth.tokenFromReq(req);
    ctx.token = token;
    /* 生产高并发：会话/租户查询走异步通道，不再阻塞事件循环（P1-⑤ 方案 B 热路径） */
    const row = await auth.userByTokenAsync(token);
    if (row) {
      ctx.user = row;
      ctx.tenant = await getAsync('SELECT * FROM tenants WHERE id = ?', row.tenant_id);
    }
    if (handler.auth === 'user' && !ctx.user) return sendJSON(res,401,{error:'请先登录'});
    if (handler.auth === 'admin' && ctx.user?.role !== 'admin') return sendJSON(res,403,{error:'需要管理员权限'});
    if (!handler.raw && ['POST', 'PUT', 'PATCH'].includes(req.method)) {
      const ct = req.headers['content-type'] || '';
      if (ct.includes('multipart/form-data')) {
        try {
          if (pathname !== '/api/materials' || !ctx.user || !canWrite(ctx.user).ok || !permitted(ctx,pathname)) return sendJSON(res,403,{error:'未授权上传'});
          const buf = await readBuffer(req, 32 * 1024 * 1024);
          const mp = parseMultipart(buf, ct);
          ctx.body = mp.fields;
          ctx.files = mp.files;
        } catch (e) {
          return sendJSON(res, 400, { error: '上传解析失败：' + e.message });
        }
      } else {
        try {
          /* 聊天记录导入可能一次推上千条，放宽到 8MB */
          const raw = await readBody(req, (/^\/api\/(inbox|auth)\//.test(pathname)) ? 16384 : 8 * 1024 * 1024);
          ctx.body = raw ? JSON.parse(raw) : {};
          if (!ctx.body || typeof ctx.body !== 'object' || Array.isArray(ctx.body)) throw Error();
        } catch (e) {
          return sendJSON(res, 400, { error: '请求体解析失败' });
        }
      }
    }

    const m = handler.re.exec(pathname);
    handler.keys.forEach((k,i) => { ctx.params[k] = m[i+1]; });
    if (handler.auth !== 'none' && !permitted(ctx,pathname)) return sendJSON(res,403,{error:'当前账号无权访问该资源'});
    if (handler.auth !== 'none') {
      /* P0-① 统一写权限拦截：白名单路径外的写操作一律经 canWrite 判定（ops + 平台授权）。
         放在此处而非 body 解析前，是为了让 platformOf 能读取 body 与路径参数里的平台。 */
      if (ctx.user && ctx.user.role !== 'admin' && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !OPEN_WRITE_PATHS.includes(pathname)) {
        const check = canWrite(ctx.user, { platform: platformOf(ctx) });
        if (!check.ok) {
          if (check.reason === 'platform') {
            return sendJSON(res, 403, { error: '当前账号未被授权操作「' + check.platform + '」平台，请联系管理员' });
          }
          return sendJSON(res, 403, { error: '当前账号为只读权限（仅可查看），请联系管理员在「子账号管理 → 编辑」中开通操作权限' });
        }
      }
    }
    return handler.fn(ctx);
  }

  /* ---------- 页面（带登录态校验） ---------- */
  if (req.method === 'GET' || req.method === 'HEAD') {
    /* 买家在线咨询页：/c/<店铺短码>，免登录 */
    if (/^\/c\/[a-z0-9_-]{4,24}\/?$/i.test(pathname)) {
      return serveFile(res, path.join(PUBLIC_DIR, 'consult.html'), req);
    }
    if (production && /^\/(?:register(?:\.html)?|showcase\.html)$/i.test(pathname)) {
      res.writeHead(404); return res.end();
    }
    if (production && /^\/(?:login(?:\.html)?|index\.html)?$/i.test(pathname)) {
      const file = pathname.toLowerCase().includes('login') ? 'login.html' : 'index.html';
      const html = fs.readFileSync(path.join(PUBLIC_DIR,file),'utf8')
        .replace(/<!-- DEMO START -->[\s\S]*?<!-- DEMO END -->/g,'')
        .replace(/\/\/ DEMO START[\s\S]*?\/\/ DEMO END/g,'');
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
      return res.end(html);
    }
    if (pathname.toLowerCase() === '/xiaoman-bridge.zip') {
      const user = await auth.userByTokenAsync(auth.tokenFromReq(req));
      if (user?.role !== 'admin') return sendJSON(res,403,{error:'请使用管理员账号下载'});
      return serveFile(res,path.join(PUBLIC_DIR,'xiaoman-bridge.zip'),req,true);
    }
    let rel = Object.hasOwn(PAGES,pathname) && PAGES[pathname];
    if (rel) {
      const row = await auth.userByTokenAsync(auth.tokenFromReq(req));
      if ((pathname === '/app' || pathname === '/admin' || pathname === '/account') && !row) {
        res.writeHead(302, { Location: '/login' });
        return res.end();
      }
      if (pathname === '/admin' && row && row.role !== 'admin') {
        res.writeHead(302, { Location: '/app' });
        return res.end();
      }
      if ((pathname === '/login' || pathname === '/register') && row) {
        res.writeHead(302, { Location: '/app' });
        return res.end();
      }
      return serveFile(res, path.join(PUBLIC_DIR, rel), req);
    }

    // 静态资源（防目录穿越）
    const safe = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '').replace(/^\/+/, '');
    const filePath = path.join(PUBLIC_DIR, safe);
    if (!filePath.startsWith(PUBLIC_DIR + path.sep) || (production && /\.html$/i.test(safe) && !['consult.html','taobao-verify.html'].includes(safe))) { res.writeHead(403); return res.end('forbidden'); }
    if (/^\/uploads\/up_/i.test(pathname) || (production && /^\/uploads\//i.test(pathname))) {
      const user = await auth.userByTokenAsync(auth.tokenFromReq(req));
      if (!user || !require('./lib/access').visible(user,'materials') ||
          !get('SELECT id FROM materials WHERE tenant_id=? AND content=?',user.tenant_id,pathname)) {
        res.writeHead(404); return res.end();
      }
      res.setHeader('Content-Security-Policy',"sandbox; default-src 'none'");
      return serveFile(res,filePath,req,true);
    }
    // 生产环境不开放未登记的扩展包、配置文件或静态备份。
    if (production && !/^\/(?:(?:css|fonts|img|js|vendor)\/[\w.-]+\.(?:css|js|svg|eot|ttf|woff2?)|3\.4\.17\.js|font-awesome\.min\.css|customer-service\.png|whc\.png|taobao-verify\.html|consult\.html)$/.test(pathname)) {
      res.writeHead(404); return res.end();
    }
    return serveFile(res, filePath, req);
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('404 Not Found');
}

/* 端口被占用（多半是服务已在运行）时给出人话提示，而不是一大段堆栈 */
server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.log('');
    console.log(`  端口 ${PORT} 已被占用 —— 工作台服务很可能已经在运行了。`);
    console.log(`  请直接访问 http://127.0.0.1:${PORT} ；`);
    console.log(`  若要重启，先在任务管理器结束占用该端口的 node 进程，或改用 PORT=8788 node server.js。`);
    console.log('');
    process.exit(1);
  }
  console.error('服务启动失败：', err);
  process.exit(1);
});


/* ==================================================================
   P1-⑥ 路由按域拆分：注入共享上下文并加载路由模块
   必须在所有顶层定义完成后、主循环前执行（路由模块加载即注册）。
   ================================================================== */
Object.assign(require('./lib/route-context'), { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid, allAsync: dbm.allAsync, getAsync: dbm.getAsync, runAsync: dbm.runAsync, loadConversationsAsync, feedConversationsAsync, loadTicketsAsync });
const routeManifest = require('./routes/_manifest.json');
for (const domain of routeManifest) require('./routes/' + domain + '.js');

/* 生产化：Keep-Alive 超时必须大于常见 LB/Nginx 的 60s，
   否则会出现「服务端先断、代理复用到半死连接」的偶发 502 */
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

/* 优雅退出：停止接收新连接 → 等进行中请求完成 → 释放 DB 连接池。
   PM2 reload / cluster 主进程转发信号时走这里，10 秒兜底强断。 */
let closing = false;
const webhookTimer = require('./lib/webhook').start();
function gracefulShutdown(signal) {
  if (closing) return;
  closing = true;
  clearInterval(webhookTimer);
  console.log(`\n  收到 ${signal}，优雅退出中：停止接收新连接…`);
  try { poller.stop(); } catch (e) { /* ignore */ }
  server.close(() => {
    require('./lib/shared-session').close();
    try { dbm.close(); } catch (e) { /* ignore */ }
    process.exit(0);
  });
  setTimeout(() => {
    try { server.closeAllConnections(); } catch (e) { /* ignore */ }
    require('./lib/shared-session').close();
    try { dbm.close(); } catch (e) { /* ignore */ }
    process.exit(0);
  }, 10000).unref();
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

server.listen(Number(PORT), process.env.HOST || '127.0.0.1', async () => {
  /* 启动自清扫：把误抓进来的平台系统号/后台菜单会话清掉（旧版扩展、异常推送兜底） */
  try {
    const swept = !production && process.env.PURGE_DEMO_NOISE === '1' ? await inbox.purgeSystemConversations() : 0;
    if (swept > 0) console.log(`  会话清扫   已清除 ${swept} 个平台系统号/菜单项会话`);
  } catch (e) {
    console.warn('  会话清扫失败：', e.message);
  }
  const demo = !production && get('SELECT email FROM users WHERE email = ?', 'admin@xiaoman.ai');
  console.log('');
  console.log('  小满AI · 电商客服工作台 已启动');
  console.log('  ──────────────────────────────────────────');
  console.log(`  访问地址   ${process.env.PUBLIC_BASE_URL || 'http://127.0.0.1:' + server.address().port}`);
  console.log(`  数据库     ${dbm.label}`);
  for (const n of dbm.info().notes) console.log(`             · ${n}`);
  if (process.env.NODE_ENV !== 'test' && !production && demo) {
    console.log('  演示账号   admin@xiaoman.ai / xiaoman123   （管理员）');
    console.log('             agent@xiaoman.ai / xiaoman123   （客服坐席）');
  }
  console.log(`  平台接入   淘宝/天猫 TOP（真实接口，凭据加密存储）`);
  /* 多进程模式下只有 leader 进程跑 TMC 轮询（cluster.js 会给首个工作进程
     注入 POLL_LEADER=1，其余为 0），避免每个进程重复拉取同一份平台消息 */
  if (process.env.POLL_LEADER !== '0') {
    const poll = poller.start(process.env.TMC_POLL_MS === undefined ? 60000 : Number(process.env.TMC_POLL_MS));
    console.log(`  消息拉取   ${poll.started ? 'TMC 轮询已开启 · 每 ' + Math.round(poll.intervalMs / 1000) + ' 秒' : '已关闭（TMC_POLL_MS）'}`);
  } else {
    console.log('  消息拉取   本进程不轮询（集群非 leader，由 leader 进程负责）');
  }
  console.log('  ──────────────────────────────────────────');
  console.log('');
});

module.exports = { server, gracefulShutdown };
