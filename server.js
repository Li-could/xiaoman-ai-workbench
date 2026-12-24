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
try { seed.ensureDemoTenant(); } catch (e) { console.error('初始化演示数据失败：', e.message); }
/* 把历史（无分类）快捷短语升级为「分组 + 个人/团队」结构，仅对完全匹配旧集合的租户生效 */
try {
  const upgraded = all('SELECT id FROM tenants').filter((t) => seed.upgradeQuickReplies(t.id)).length;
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

/* ---------------- 认证 ---------------- */





/* ---------------- 启动数据（一次拉全） ---------------- */


/* ---------------- 会话 ---------------- */




/* ---------------- 售后工单 ---------------- */


/* ---------------- 店铺管理（真实平台接入） ---------------- */
const connectors = require('./lib/connectors');
const storeAuth = require('./lib/store-auth');
const sync = require('./lib/sync');
const secret = require('./lib/crypto');
const platforms = require('./lib/platforms');
const { learnItemKnowledge } = require('./lib/item-knowledge');
const notifyPush = require('./lib/notify-push');
const bridgeOutbox = require('./lib/bridge-outbox');
const inbox = require('./lib/inbox');

/** 回调基地址 / 店铺集成视图 / 单店统计：已下沉至 lib/biz-helpers.js */

/* 店铺详情：统计 + 商品列表（真实来自 shop_items） */

/* 手动添加商品（未接 API 的平台，或补录线上没有的商品资料） */

/* 删除商品（连同它被 AI 学到的知识一起清掉） */

/* 手动触发「AI 学习这个商品」 */

/* 编辑商品参数：AI 学习出来的产品介绍 / 规格 / 属性可人工修订 */

/**
 * 新增店铺：
 *   mode=api  —— 淘宝系，需 AppKey/AppSecret，走 OAuth 授权后读取真实数据
 *   mode=web  —— 其它平台，先在官方页面登录，本系统登记店铺（明确标注未接 API）
 */

/** 店铺接入详情：凭据脱敏信息 + 真实同步统计 + 最近调用日志 */

/** 重新拿授权链接（换账号或授权过期时用） */

/**
 * 真实连接自检：真调 taobao.shop.seller.get / taobao.user.seller.get
 * 返回淘宝原始错误码，不做任何假成功
 */

/** 同步真实数据：shop / orders / refunds / items / messages / all */

/* ==================================================================
   消息接收入口：让「别人发给店铺的消息」真正进到工作台
   ------------------------------------------------------------------
   · /c/<code>                  买家咨询页（免登录）
   · POST /api/inbox/:code/...  咨询页收发消息
   · POST /api/hooks/inbox/:tk  通用 Webhook，外部系统转发的消息从这里进
   · GET  /api/conversations/feed 工作台增量刷新（前端轮询即可实时看到）
   ================================================================== */

/** 令牌只给管理员看，普通坐席只拿咨询链接（inboxViewFor 已下沉至 lib/biz-helpers.js） */

/** 工作台增量刷新：返回最近变更的会话 + 新增消息 + 当前全量 id（供前端剔除已删除的会话） */

/** 店铺的对外接入口配置（管理员看得到完整 Webhook 令牌） */

/** 修改接入口：AI 首响开关、欢迎语 */

/** 重置 Webhook 令牌（令牌泄露时用，重置后旧地址立即失效） */

/* ---------------- 公开接口：买家咨询页（免登录） ---------------- */


/** 买家端增量拉取客服 / AI 的回复 */

/* ---------------- 公开接口：通用 Webhook（任何外部系统都能转发进来） ---------------- */
/**
 * 字段兼容：text/content/msg/message；name/customer/nick/buyer_nick；
 * visitor/visitor_id/openid/uid；order_no/tid；product/title
 */
/* GET 访问 Webhook 地址时给出使用说明（避免 DevTools/浏览器直接打开显示 404） */


/* 聊天图片代理：拼多多/淘宝等图片 CDN 有防盗链，浏览器直接引用会 403。
 * 只放行已知电商 CDN 域名（IMG_HOSTS 已下沉至 lib/biz-helpers.js）。 */


/* ---------------- 完整聊天记录导入（平台「聊天记录查询」页 → 工作台） ----------------
 * 扩展把买家账号 + 整段对话读出来推到这里：文字、图片、商品链接、系统提示都保留，
 * 时间用平台原始时间，工作台里就能看到和平台后台一致的完整聊天记录。
 */


/* ---------------- TMC 消息订阅：让平台事件真的能拉到（DEFAULT_TMC_TOPICS 已下沉） ---------------- */


/** 已订阅的 topic 列表 */

/**
 * 消息接收体检：逐项检查「为什么收不到消息」，给出可执行的修复动作
 */

/* ==================================================================
   浏览器消息桥：没有平台 API 时，本机浏览器登录店铺后台实时收消息
   ------------------------------------------------------------------
   扩展（extension/）在已登录的商家后台页面注入内容脚本，
   监听聊天列表 DOM，抓到新消息就 POST 到 /api/hooks/inbox/<token>，
   并周期性地向本接口报告心跳，工作台据此显示「网页监听中」状态。
   （bridgeState / SNAP_DIR 已下沉至 lib/biz-helpers.js）
   ================================================================== */




/* ---------------- 系统设置（DEFAULT_SYS_CFG 已下沉至 lib/biz-helpers.js） ---------------- */



/* ---------------- 店铺信息助手（向导采集结果持久化） ---------------- */

/** 清理缓存：删掉 7 天前的接口调用日志与已读通知，返回真实清理条数 */

/* ---------------- 快捷短语（真实读写 + 最近常用） ---------------- */


/** 使用一次：累加使用次数并记录时间，用于「最近常用」排序 */


/* ---------------- 通知群（真实绑定记录） ---------------- */

/**
 * 新增通知群：接收真实的群机器人 Webhook 地址。
 * 企业微信/钉钉/飞书的群机器人都在「群设置 -> 添加机器人」后给出 Webhook URL，
 * 用户把它粘贴进来，下一步由 /test 真实发一条消息验证连通性。
 */

/** 测试连通并绑定：真实向群机器人 Webhook 发送一条消息，成功才标记 active */


/* ---------------- 店铺通知群规则（rulesOf 已下沉） ---------------- */


/** 整组保存：前端直接提交排序后的规则数组，后端整体替换（保证顺序语义） */

/* ---------------- 清空店铺统计 ---------------- */

/* ---------------- 转人工记账 ---------------- */

/* ---------------- 订单详情（CARRIERS / deriveShipping / orderTimeline 已下沉） ---------------- */


/* ---------------- 对话质检：详情 / 复核 / 存知识 ---------------- */


/** 把一条质检对话的问答沉淀为知识（按范围落到账号/店铺/商品） */

/* 子账号可添加的平台 key 列表（allowedPlatforms 已下沉） */

/* ---------------- 平台清单（网页登录型） ---------------- */

/* ---------------- 单店配置（DEFAULT_STORE_CFG / storeOf 已下沉） ---------------- */



/* ---------------- 店铺知识（KB_TYPE_LABEL 已下沉） ---------------- */


/** 批量导入（来自 Excel/CSV 解析后的行，或直接粘贴） */




/* ---------------- 平台授权回调（浏览器跳转，不需要公网） ---------------- */

/** 平台能力清单（前端渲染"能做什么/还差什么权限"） */

/**
 * 新建店铺前先验证凭据：直接请求淘宝公共接口 taobao.time.get
 * 不落库、不消费任何消息，纯粹验证 AppKey / AppSecret / 签名
 */

/* 子账号能否管理某平台的店铺（canManageStorePlatform 已下沉） */



/* ---------------- 知识库 / 快捷话术 ---------------- */




/* ---------------- 看板 ---------------- */

/* ---------------- AI ---------------- */



// SSE：/api/ai/chat 与 /api/chat 等价（aiChatHandler 已下沉至 lib/biz-helpers.js）


/* ==================================================================
   AI 能力补齐：RAG 知识库 / SSE 对话（六层上下文 + Function Calling）/ 会话 / 审计
   ================================================================== */

/** 当前用户可访问的平台 key 列表（aiAllowedPlatforms 已下沉） */

/* ---------- 知识库：文档入库 / 检索 / 列表 / 删除 ---------- */



/* P0-④ 切换 Embedding provider 后重建当前租户全部向量，避免历史片段维度不匹配 */


/* ---------- 会话：列表 / 详情 / 删除 ---------- */



/* ---------- 工具审计 ---------- */

/* ---------- 工具定义（供前端展示能力清单） ---------- */

/* ==================================================================
   SSE 流式对话（chatCompletions / streamToCapture 已下沉至 lib/biz-helpers.js）
   ================================================================== */

/* ---------------- 后台管理 ---------------- */

/* 子账号权限序列化（permsFromBody 已下沉） */



/* 单独改密码：不要求其他资料，改完强制该账号所有会话失效 */




/* ==================================================================
   扩展模块：对话质检 / 信息通知 / 素材中心 / 对话预警 / Agent 工作流 / 数据概览
   （relTime / decodeTextFile / rtfToText / previewHtml 已下沉至 lib/biz-helpers.js）
   ================================================================== */

/* ---------------- 对话质检 ---------------- */


/* ---------------- 信息通知 ---------------- */



/* ---------------- 素材中心 ---------------- */



/* 素材预览：txt / doc(RTF) 渲染为可读 HTML 页面，pdf 内联供 iframe 查看，其余按原文件返回 */
/* 文本文件编码自动识别：BOM（UTF-8/UTF-16LE/BE）→ UTF-8 严格校验 → GBK 兜底 */
/* ---------------- 对话预警 ---------------- */


/* ---------------- AI Agent 工作流 ---------------- */



/* ---------------- 数据概览（登录后首页） ---------------- */

/* ==================================================================
   HTTP 入口
   ================================================================== */
const PAGES = {
  '/': 'index.html',
  '/login': 'login.html',
  '/register': 'register.html',
  '/app': 'app.html',
  '/admin': 'admin.html',
};

function serveFile(res, filePath, req) {
  fs.stat(filePath, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('404 Not Found'); return; }
    const ext = path.extname(filePath).toLowerCase();
    const noCache = ['.html', '.css', '.js', '.json'].includes(ext);
    /* ETag 协商缓存：内容没变直接 304，配合 no-cache 也能省掉重复传输 */
    const etag = 'W/"' + st.size + '-' + Math.floor(st.mtimeMs) + '"';
    const inm = req && req.headers['if-none-match'];
    if (inm && String(inm).includes(etag)) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': noCache ? 'no-cache' : 'public, max-age=604800' });
      res.end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': noCache ? 'no-cache' : 'public, max-age=604800',
      ETag: etag,
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  /* P1 性能：透明 gzip/Brotli 压缩（SSE/二进制自动直通，详见 lib/compress.js） */
  compress.wrapResponse(req, res);
  const u = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  const pathname = decodeURIComponent(u.pathname);
  const ip = (req.socket.remoteAddress || 'x').replace('::ffff:', '');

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
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !originAllowed(req)) {
      return sendJSON(res, 403, { error: '请求来源不被允许' });
    }
    const ctx = { req, res, ip, params: {}, query: u.searchParams, body: {} };
    const token = auth.tokenFromReq(req);
    ctx.token = token;
    /* 生产高并发：会话/租户查询走异步通道，不再阻塞事件循环（P1-⑤ 方案 B 热路径） */
    const row = await auth.userByTokenAsync(token);
    if (row) {
      ctx.user = row;
      ctx.tenant = await getAsync('SELECT * FROM tenants WHERE id = ?', row.tenant_id);
    }
    if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
      const ct = req.headers['content-type'] || '';
      if (ct.includes('multipart/form-data')) {
        try {
          const buf = await readBuffer(req, 256 * 1024 * 1024);
          const mp = parseMultipart(buf, ct);
          ctx.body = mp.fields;
          ctx.files = mp.files;
        } catch (e) {
          return sendJSON(res, 400, { error: '上传解析失败：' + e.message });
        }
      } else {
        try {
          /* 聊天记录导入可能一次推上千条，放宽到 8MB */
          const raw = await readBody(req, 8 * 1024 * 1024);
          ctx.body = raw ? JSON.parse(raw) : {};
        } catch (e) {
          return sendJSON(res, 400, { error: '请求体解析失败' });
        }
      }
    }

    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = r.re.exec(pathname);
      if (!m) continue;
      r.keys.forEach((k, i) => { ctx.params[k] = decodeURIComponent(m[i + 1]); });

      if (r.auth === 'user' && !ctx.user) return sendJSON(res, 401, { error: '登录状态已失效，请重新登录' });
      if (r.auth === 'admin' && (!ctx.user || ctx.user.role !== 'admin')) {
        return sendJSON(res, 403, { error: '需要管理员权限' });
      }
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
      try {
        return await r.fn(ctx);
      } catch (e) {
        console.error('[API]', pathname, e);
        return sendJSON(res, 500, { error: '服务端错误：' + e.message });
      }
    }
    return sendJSON(res, 404, { error: '接口不存在' });
  }

  /* ---------- 页面（带登录态校验） ---------- */
  if (req.method === 'GET' || req.method === 'HEAD') {
    /* 买家在线咨询页：/c/<店铺短码>，免登录 */
    if (/^\/c\/[a-z0-9_-]{4,24}\/?$/i.test(pathname)) {
      return serveFile(res, path.join(PUBLIC_DIR, 'consult.html'), req);
    }
    let rel = PAGES[pathname];
    if (rel) {
      const row = auth.userByToken(auth.tokenFromReq(req));
      if ((pathname === '/app' || pathname === '/admin') && !row) {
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
    if (!filePath.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('forbidden'); }
    return serveFile(res, filePath, req);
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('404 Not Found');
});

/* 端口被占用（多半是服务已在运行）时给出人话提示，而不是一大段堆栈 */
server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.log('');
    console.log(`  端口 ${PORT} 已被占用 —— 工作台服务很可能已经在运行了。`);
    console.log(`  请直接访问 http://127.0.0.1:${PORT} ；`);
    console.log(`  若要重启，先在任务管理器结束占用该端口的 node 进程，或改用 PORT=8788 node server.js。`);
    console.log('');
    process.exit(0);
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
function gracefulShutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`\n  收到 ${signal}，优雅退出中：停止接收新连接…`);
  try { poller.stop(); } catch (e) { /* ignore */ }
  server.close(() => {
    try { dbm.close(); } catch (e) { /* ignore */ }
    process.exit(0);
  });
  setTimeout(() => {
    try { server.closeAllConnections(); } catch (e) { /* ignore */ }
    try { dbm.close(); } catch (e) { /* ignore */ }
    process.exit(0);
  }, 10000).unref();
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

server.listen(PORT, async () => {
  /* 启动自清扫：把误抓进来的平台系统号/后台菜单会话清掉（旧版扩展、异常推送兜底） */
  try {
    const swept = await inbox.purgeSystemConversations();
    if (swept > 0) console.log(`  会话清扫   已清除 ${swept} 个平台系统号/菜单项会话`);
  } catch (e) {
    console.warn('  会话清扫失败：', e.message);
  }
  const demo = get('SELECT email FROM users WHERE email = ?', 'admin@xiaoman.ai');
  console.log('');
  console.log('  小满AI · 电商客服工作台 已启动');
  console.log('  ──────────────────────────────────────────');
  console.log(`  本地地址   http://127.0.0.1:${PORT}`);
  console.log(`  数据库     ${dbm.label}`);
  for (const n of dbm.info().notes) console.log(`             · ${n}`);
  if (demo) {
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
