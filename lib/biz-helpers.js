'use strict';
/**
 * 业务辅助函数（P1-⑥ 从 server.js 下沉）：
 * 路由注册表、店铺视图、AI 对话编排（SSE + Function Calling）、
 * 素材预览、权限序列化等。
 * 依赖均为底层 lib，无循环依赖。
 */
const path = require('path');
const dbm = require('./db');
const { all, get, run, uid, nowISO } = dbm;
const auth = require('./auth');
const platforms = require('./platforms');
const platformsLib = platforms;
const storeAuth = require('./store-auth');
const inbox = require('./inbox');
const llm = require('./llm');
const rag = require('./rag');
const tools = require('./tools');
const { sendJSON, rateLimited } = require('./http-helpers');

const PORT = process.env.PORT || 8787;

/* ---------------- 路由表 ---------------- */
const routes = [];
function route(method, pattern, fn, opts = {}) {
  const keys = [];
  const re = new RegExp(
    '^' + pattern.replace(/\/:([a-zA-Z_]+)/g, (_, k) => { keys.push(k); return '/([^/]+)'; }) + '$'
  );
  routes.push({ method, re, keys, fn, raw: opts.raw === true, auth: opts.auth || 'user' });
}

/** 回调基地址：优先 PUBLIC_BASE_URL，其次按当前请求推断 */
function baseUrl(c) {
  const fixed = String(process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  if (fixed) return fixed;
  const host = c.req.headers.host || '127.0.0.1:' + PORT;
  const proto = c.req.headers['x-forwarded-proto'] || 'http';
  return proto + '://' + host;
}

function callbackUrl(c, platform) {
  return baseUrl(c) + '/api/oauth/' + platform + '/callback';
}

function storeWithIntegration(s) {
  s = { ...s }; delete s.inbox_token;
  const row = storeAuth.getRow(s.id);
  /* 对外消息接入口：任何店铺都有，买家从这里发消息就能进工作台 */
  let inboxView = null;
  try {
    const ib = inbox.ensureInbox(s.id);
    inboxView = { code: ib.code, url: '/c/' + ib.code, ai: ib.ai, welcome: ib.welcome };
  } catch (e) { inboxView = null; }
  if (!row) return { ...s, integration: null, inbox: inboxView };
  const cred = storeAuth.resolve(row);
  return {
    ...s,
    integration: {
      platform: cred.platform,
      env: cred.env,
      app_key: cred.appKey,
      authorized: Boolean(cred.session),
      auth_status: cred.authStatus,
      auth_error: cred.authError,
      shop_id: cred.shopId,
      seller_nick: cred.sellerNick,
      shop_title: cred.shopTitle,
      shop_pic: cred.shopPic,
      token_expired: cred.tokenExpireAt ? cred.tokenExpireAt < Date.now() : false,
      last_sync_at: cred.lastSyncAt,
    },
    inbox: inboxView,
  };
}

/* 单店真实运营统计：商品数 / 知识数 / 总接待人数 / 总转接次数 */
function storeStats(tenantId, storeId) {
  const items = get('SELECT COUNT(*) AS n FROM shop_items WHERE tenant_id = ? AND store_id = ?', tenantId, storeId).n;
  const kb = get('SELECT COUNT(*) AS n FROM store_knowledge WHERE tenant_id = ? AND store_id = ?', tenantId, storeId).n;
  const recv = get('SELECT COUNT(*) AS n FROM conversations WHERE tenant_id = ? AND store_id = ?', tenantId, storeId).n;
  const transfer = get(
    "SELECT COUNT(*) AS n FROM conversations WHERE tenant_id = ? AND store_id = ? AND transferred_at <> ''",
    tenantId, storeId
  ).n;
  const msg = get(
    'SELECT COUNT(*) AS n FROM messages m JOIN conversations cv ON cv.id = m.conv_id WHERE cv.tenant_id = ? AND cv.store_id = ?',
    tenantId, storeId
  ).n;
  return { items: Number(items), knowledge: Number(kb), receives: Number(recv), transfers: Number(transfer), messages: Number(msg) };
}

/** 令牌只给管理员看，普通坐席只拿咨询链接 */
function inboxViewFor(c, s) {
  const v = inbox.publicView(s, baseUrl(c));
  v.replyConfigured = require('./webhook').configured(s.id);
  if (c.user.role !== 'admin') {
    v.token = '';
    v.api_url = '';
    v.token_hidden = true;
  }
  return v;
}

/* 聊天图片代理：拼多多/淘宝等图片 CDN 有防盗链，浏览器直接引用会 403。
 * 只放行已知电商 CDN 域名，避免变成任意 URL 代理。 */
const IMG_HOSTS = [
  /(^|\.)pinduoduo\.com$/, /(^|\.)pddpic\.com$/, /(^|\.)yangkeduo\.com$/,
  /(^|\.)alicdn\.com$/, /(^|\.)taobaocdn\.com$/, /(^|\.)tbcdn\.cn$/,
  /(^|\.)360buyimg\.com$/, /(^|\.)jd\.com$/,
  /(^|\.)douyinpic\.com$/, /(^|\.)byteimg\.com$/, /(^|\.)kuaishou\.com$/,
];

/* ---------------- TMC 消息订阅：让平台事件真的能拉到 ---------------- */
const DEFAULT_TMC_TOPICS = [
  'taobao_trade_TradeCreate',
  'taobao_trade_TradeBuyerPay',
  'taobao_trade_TradeSellerShip',
  'taobao_trade_TradeSuccess',
  'taobao_trade_TradeClose',
  'taobao_refund_RefundCreate',
  'taobao_refund_RefundSuccess',
  'taobao_refund_RefundClosed',
  'taobao_item_ItemAdd',
  'taobao_item_ItemUpdate',
];

/* 浏览器消息桥状态：token -> { storeId, tenantId, platform, ua, lastBeat, beats, lastCaptureAt } */
const bridgeState = new Map();
const SNAP_DIR = path.join(dbm.DATA_DIR, 'bridge-snapshots');

/* ---------------- 系统设置（System Preferences） ---------------- */
const DEFAULT_SYS_CFG = {
  /* 智能策略 */
  avoidHumanSec: 5,
  conflictSource: 'order',      // order | browse
  learnHuman: false,
  /* 日志系统 */
  logLevel: 'detail',           // detail | normal | minimal
  /* 启动行为 */
  autoAfterSalesPanel: true,
  autoAssistant: true,
};

/* ---------------- 店铺通知群规则 ---------------- */
function rulesOf(tenantId, storeId) {
  return all(
    'SELECT * FROM store_notify_rules WHERE tenant_id = ? AND store_id = ? ORDER BY seq ASC',
    tenantId, storeId
  ).map((r) => {
    let kw = [];
    try { kw = JSON.parse(r.keywords || '[]'); } catch (e) { kw = []; }
    return { id: r.id, seq: Number(r.seq || 0), group_name: r.group_name || '', keywords: kw };
  });
}

/* ---------------- 订单详情（会话订单卡可点开查看） ---------------- */
const CARRIERS = ['顺丰速运', '中通快递', '圆通速递', '申通快递', '韵达快递', '京东物流'];
const CARRIER_PREFIX = { 顺丰速运: 'SF', 中通快递: 'ZT', 圆通速递: 'YT', 申通快递: 'ST', 韵达快递: 'YD', 京东物流: 'JD' };

/** 由单号稳定派生快递与运单号（同一单号每次结果一致） */
function deriveShipping(no) {
  let h = 0;
  for (let i = 0; i < no.length; i++) h = (h * 31 + no.charCodeAt(i) + 7) % 100000007;
  const carrier = CARRIERS[h % CARRIERS.length];
  const prefix = CARRIER_PREFIX[carrier] || 'EX';
  const digits = String((h * 7919) % 1000000000000).padStart(12, '0');
  return { carrier, tracking: prefix + digits };
}

/** 按订单状态生成物流时间线 */
function orderTimeline(status, created) {
  const base = created ? new Date(created) : new Date(Date.now() - 26 * 3600 * 1000);
  const shift = (min) => new Date(base.getTime() + min * 60000).toISOString();
  const t = [
    { node: '买家已下单', time: shift(0), done: 1 },
    { node: '买家已付款', time: shift(2), done: 1 },
  ];
  const st = String(status || '');
  if (st === '待发货') {
    t.push({ node: '等待商家发货', time: shift(6), done: 1 });
    t.push({ node: '商家已接单，预计 48 小时内发出', time: '', done: 0 });
    return t;
  }
  t.push({ node: '商家已发货', time: shift(120), done: 1 });
  t.push({ node: '快递已揽收', time: shift(180), done: 1 });
  if (st === '已发货') {
    t.push({ node: '运输中（预计 2 天内送达）', time: '', done: 0 });
    return t;
  }
  t.push({ node: '到达派送城市', time: shift(400), done: 1 });
  t.push({ node: '已签收，感谢购买', time: shift(560), done: 1 });
  return t;
}

/* 子账号可添加的平台 key 列表：管理员或解析失败→null（代表全部）；其余按权限过滤 */
function allowedPlatforms(user) {
  if (!user || user.role === 'admin') return null;
  const pm = auth.parsePermissions(user.permissions);
  return (pm && pm.ops) ? (pm.platforms || []) : [];
}

/* ---------------- 单店配置（基础设置 / 店铺设置） ---------------- */
const DEFAULT_STORE_CFG = {
  /* 基础设置：AI 回复风格 */
  style: 'cute',
  heat: 50,
  /* 店铺设置：客服设置 */
  welcome: '欢迎光临，请问有什么可以帮您？',
  transferAccounts: [],
  transferScripts: [],
  transferKeywords: [],
  sceneScripts: false,
  autoTransferOrder: false,
  endScripts: { none: [], unshipped: [], shipped: [], received: [] },
  endDelay: 2,
  forbidden: [],
  allowOrderNote: false,
  proxyIp: false,
};

function storeOf(c) {
  return get('SELECT * FROM stores WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
}

/* ---------------- 店铺知识（导入知识 / AI 管理中心） ---------------- */
const KB_TYPE_LABEL = {
  product: '商品知识', faq: '常见问题', policy: '售后政策', logistics: '物流说明', custom: '自定义',
};

/* 子账号能否管理某平台的店铺：管理员=全部；子账号需「可操作」且该平台在「可添加平台」授权列表 */
function canManageStorePlatform(c, storePlatformName) {
  if (c.user.role === 'admin') return true;
  const pm = auth.parsePermissions(c.user.permissions);
  if (!pm || !pm.ops) return false;
  const allowed = pm.platforms || [];
  return allowed.indexOf(platforms.normalize(storePlatformName)) >= 0;
}

// SSE：/api/ai/chat 与 /api/chat 等价
async function aiChatHandler(c) {
  if (rateLimited('ai:' + c.tenant.id, 60)) return sendJSON(c.res, 429, { error: '请求过于频繁，请稍后再试' });
  const messages = Array.isArray(c.body.messages) ? c.body.messages : [];
  if (messages.length>64 || messages.some(m=>!m || typeof m.content!=='string' ||
      !['user','assistant','system'].includes(m.role)) || messages.reduce((n,m)=>n+m.content.length,0)>64000) {
    return sendJSON(c.res,400,{error:'对话内容格式无效或过长，请缩短上下文'});
  }
  if (!messages.length) return sendJSON(c.res, 400, { error: 'messages 不能为空' });
  if (!messages[0] || messages[0].role !== 'system') {
    messages.unshift({ role: 'system', content: '你是专业、亲切的电商客服助手。' });
  }
  messages.forEach((m) => {
    if (typeof m.content === 'string' && m.content.length > 8000) m.content = m.content.slice(0, 8000);
  });

  const cfg = llm.getAiConfig(c.tenant.id);
  if (!cfg.apiKey && process.env.NODE_ENV === 'production') return sendJSON(c.res,503,{error:'尚未配置大模型，请联系管理员'});
  if (c.body.temperature != null) cfg.temperature = Number(c.body.temperature) || cfg.temperature;

  if (c.body.convId) {
    run('INSERT INTO conv_ai_logs (tenant_id,conv_id,mode,adopted,created_at) VALUES (?,?,?,0,?)',
      c.tenant.id, c.body.convId, String(c.body.mode || 'chat').slice(0, 20), nowISO());
  }
  return llm.streamChat(c.res, cfg, messages, {
    mode: c.body.mode || 'chat',
    meta: c.body.meta || {},
    temperature: cfg.temperature,
    max_tokens: c.body.max_tokens,
  });
}

/** 当前用户可访问的平台 key 列表；管理员=[] 表示不限制 */
function aiAllowedPlatforms(c) {
  if (c.user.role === 'admin') return [];
  return tools.allowedPlatformKeys(c.user);
}

/* ==================================================================
   SSE 流式对话：POST /api/chat/completions
   六层上下文：系统规则 → 工具说明 → 检索知识 → 历史对话 → 当前输入 → 输出格式
   权限落点：检索按 tenant/platform 过滤；工具调用走 ops 校验 + 敏感操作人工确认
   ================================================================== */
async function chatCompletions(c) {
  if (rateLimited('aichat:' + c.tenant.id, 60)) return sendJSON(c.res, 429, { error: '请求过于频繁，请稍后再试' });
  const message = String(c.body.message || '').trim();
  if (!message) return sendJSON(c.res, 400, { error: '消息不能为空' });

  if (message.length>8000) return sendJSON(c.res,400,{error:'单条输入最多 8000 字'});
  const tenantId = c.tenant.id;
  let sessionId = String(c.body.sessionId || '');
  const platform = String(c.body.platform || '');
  const allowed = aiAllowedPlatforms(c);

  const cfg = llm.getAiConfig(tenantId);
  if (!cfg.apiKey && process.env.NODE_ENV === 'production') return sendJSON(c.res,503,{error:'尚未配置大模型，请联系管理员'});
  // 会话：复用或新建
  let session = sessionId ? get('SELECT * FROM chat_session WHERE id = ? AND tenant_id = ?', sessionId, tenantId) : null;
  if (sessionId && (!session || session.user_id !== c.user.id || session.expires_at <= Date.now())) return sendJSON(c.res,404,{error:'会话不存在或已过期'});
  if (!session) {
    sessionId = uid('cs');
    const ttl = Date.now() + 30 * 86400 * 1000;
    run('INSERT INTO chat_session (id,tenant_id,user_id,title,platform,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      sessionId, tenantId, c.user.id, message.slice(0, 60), platform, ttl, nowISO(), nowISO());
  }

  // 历史对话（最近 10 轮）
  const history = all('SELECT role,content FROM chat_message WHERE session_id = ? AND tenant_id = ? ORDER BY created_at DESC LIMIT 20', sessionId, tenantId).reverse();

  // 记录用户消息
  run('INSERT INTO chat_message (id,session_id,tenant_id,role,content,created_at) VALUES (?,?,?,?,?,?)',
    uid('cm'), sessionId, tenantId, 'user', message, nowISO());

  // ① 系统规则 + ② 工具说明 + ③ 检索知识
  const searchPlatforms = platform ? [platformsLib.normalize(platform) || platform] : allowed;
  let hits = { chunks: [], provider: 'none' };
  try { hits = await rag.search(tenantId, message, searchPlatforms, 4); } catch (e) { /* 降级：无知识继续 */ }
  const knowledgeText = rag.buildContext(hits.chunks);

  const systemPrompt = [
    '你是「小满AI」电商客服助手，回答专业、亲切、简洁。',
    '严格依据提供的知识资料回答；资料中没有的内容不要编造，明确说明并建议转人工。',
    knowledgeText ? '\n【知识资料】\n' + knowledgeText : '\n【知识资料】暂无相关资料。',
  ].join('\n');

  const messages = [{ role: 'system', content: systemPrompt.slice(0, 12000) }];
  for (const h of history) messages.push({ role: h.role === 'user' ? 'user' : 'assistant', content: String(h.content).slice(0, 4000) });
  messages.push({ role: 'user', content: message });

  // ③④⑤⑥ 组装完成后调用模型（SSE 流式）
  const SSE_HEADERS = {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  };
  const send = (obj) => { try { c.res.write('data: ' + JSON.stringify(obj) + '\n\n'); } catch (e) {} };
  c.res.writeHead(200, SSE_HEADERS);
  send({ type: 'meta', sessionId, sources: hits.chunks.map((h) => ({ title: h.title, platform: h.platform, score: h.score })), embedding: hits.provider });

  // Function Calling：若有真实 Key 且模型支持，先请求一次带 tools 的非流式调用
  let assistantText = '';
  const toolResults = [];
  if (cfg.apiKey && c.body.useTools !== false) {
    try {
      const fc = await llm.completeChatWithTools(cfg, messages, tools.toolDescriptions());
      if (fc.content && !fc.toolCalls.length) {
        assistantText=fc.content;
        send({type:'delta',t:assistantText});
      } else if (fc.toolCalls.length) {
        for (const call of fc.toolCalls) {
          send({ type: 'tool', name: call.name, status: 'calling', arguments: call.arguments });
          const r = await tools.execute(c, call, !!c.body.confirmed);
          toolResults.push({ name: call.name, ...r });
          send({ type: 'tool', name: call.name, status: r.ok ? (r.result?.demo ? 'simulated' : 'done') : 'denied', result: r.result || r.error, needConfirm: !!r.needConfirm });
          // 工具结果回填对话
          const callId = call.id || uid('call');
          messages.push({ role: 'assistant', content: '', tool_calls: [{ id: callId, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } }] });
          messages.push({ role: 'tool', tool_call_id: callId, content: JSON.stringify(r.result || r.error), name: call.name });
        }
        // 让模型基于工具结果生成最终回答
        const finalText = await llm.completeChat(cfg, messages, { max_tokens: 800 });
        if (finalText) {
          assistantText = finalText;
          // 以打字机方式推送，保持前端体验一致
          for (let i = 0; i < finalText.length; i += 3) { send({ type: 'delta', t: finalText.slice(i, i + 3) }); }
        }
      }
    } catch (e) { /* Function Calling 失败则退回普通流式 */ }
  }

  if (!assistantText) {
    // 普通流式：复用 llm.streamChat 的 SSE 输出，但需桥接到本响应
    assistantText = await streamToCapture(c, cfg, messages, send);
  }

  // 兜底：上游无响应/未配置 Key 时用本地演示引擎，保证对话始终有内容（结合知识资料）
  if (!assistantText && cfg.apiKey) {
    send({type:'error',message:'模型暂不可用，请重试或转人工'});
    c.res.end();
    return;
  }
  if (!assistantText) {
    const fb = (hits.chunks.length ? '根据知识资料：\n' + rag.buildContext(hits.chunks).slice(0, 600) + '\n\n' : '') +
      llm.demoGenerate(messages, 'rag', {});
    assistantText = fb;
    for (let i = 0; i < fb.length; i += 3) { send({ type: 'delta', t: fb.slice(i, i + 3) }); }
  }

  // 持久化助手消息
  run('INSERT INTO chat_message (id,session_id,tenant_id,role,content,tool_calls,token_count,created_at) VALUES (?,?,?,?,?,?,?,?)',
    uid('cm'), sessionId, tenantId, 'assistant', assistantText,
    toolResults.length ? JSON.stringify(toolResults) : null, Math.ceil(assistantText.length / 2), nowISO());
  run('UPDATE chat_session SET updated_at = ?, title = ? WHERE id = ? AND tenant_id = ?', nowISO(), (history.length ? session.title : message.slice(0, 60)), sessionId, tenantId);
  send({ type: 'done', sessionId, tokenCount: Math.ceil(assistantText.length / 2) });
  try { c.res.end(); } catch (e) {}
}

/** 桥接 llm.streamChat 的 SSE 到当前响应，同时捕获完整文本用于持久化 */
function streamToCapture(c, cfg, messages, send) {
  return new Promise((resolve) => {
    // 用一个伪造 res 拦截 llm.streamChat 的输出
    let full = '';
    let done = false;
    const finish = () => { if (!done) { done = true; clearTimeout(timer); resolve(full); } };
    const timer = setTimeout(finish, 90000);
    const fakeRes = {
      writeHead() {},
      write(chunk) {
        const s = String(chunk);
        s.split('\n').forEach((line) => {
          if (!line.startsWith('data: ')) return;
          const data = line.slice(6).trim();
          if (data === '[DONE]') return;
          try {
            const o = JSON.parse(data);
            if (o.t) { full += o.t; send({ type: 'delta', t: o.t }); }
            else if (o.error) { full=''; send({ type: 'error', message: o.error }); }
          } catch (e) {}
        });
        return true;
      },
      end() { finish(); },
      setHeader() {},
    };
    try { Promise.resolve(llm.streamChat(fakeRes, cfg, messages, { mode: 'rag', max_tokens: 900 })).catch(()=>finish()); }
    catch (e) { finish(); }
  });
}

/* 子账号权限序列化：modules 仅收白名单，ops 布尔；未传则返回 undefined（不改） */
function permsFromBody(body) {
  const p = body && body.permissions;
  if (!p || typeof p !== 'object' || !Array.isArray(p.modules)) return undefined;
  const modules = p.modules.filter((m) => auth.PERM_MODULES.indexOf(m) >= 0);
  const platforms = Array.isArray(p.platforms)
    ? p.platforms.filter((k) => auth.PERM_PLATFORMS.indexOf(k) >= 0)
    : [];
  return JSON.stringify({ modules, ops: !!p.ops, platforms });
}

function relTime(iso) {
  const t = new Date(iso).getTime();
  if (!t) return '';
  const diff = Math.max(0, Date.now() - t);
  const m = Math.floor(diff / 60000);
  if (m < 1) return '刚刚';
  if (m < 60) return m + ' 分钟前';
  const h = Math.floor(m / 60);
  if (h < 24) return h + ' 小时前';
  const d = Math.floor(h / 24);
  return d + ' 天前';
}

/* 文本文件编码自动识别：BOM（UTF-8/UTF-16LE/BE）→ UTF-8 严格校验 → GBK 兜底 */
function decodeTextFile(buf) {
  if (!buf || !buf.length) return '';
  if (buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) return buf.slice(3).toString('utf8');
  if (buf[0] === 0xFF && buf[1] === 0xFE) return new TextDecoder('utf-16le').decode(buf.slice(2));
  if (buf[0] === 0xFE && buf[1] === 0xFF) return new TextDecoder('utf-16be').decode(buf.slice(2));
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(buf);
  if (!utf8.includes('�')) return utf8;
  try { return new TextDecoder('gbk').decode(buf); } catch (e) { return utf8; }
}

function rtfToText(buf) {
  let s = buf.toString('utf8'); // 控制字均为 ASCII；正文若是 UTF-8 裸字节也能正确解出
  /* 按花括号配对整体剔除字体表/颜色表等控制组（避免惰性匹配截断残留字体名） */
  const stripGroup = (name) => {
    const re = new RegExp('\\{\\\\?\\*?\\\\' + name + '\\b');
    const m = re.exec(s);
    if (!m) return;
    let depth = 0;
    for (let i = m.index; i < s.length; i++) {
      if (s[i] === '{') depth++;
      else if (s[i] === '}') {
        depth--;
        if (depth === 0) { s = s.slice(0, m.index) + s.slice(i + 1); return; }
      }
    }
  };
  ['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict'].forEach(stripGroup);
  /* \uN? Unicode 转义（N 有符号 16 位，其后 1 个替代字符一并吃掉），收集代理对 */
  {
    let out = '';
    const re = /\\u(-?\d+)(?:.)/g;
    let last = 0, m;
    const cps = [];
    while ((m = re.exec(s))) {
      out += s.slice(last, m.index);
      last = re.lastIndex;
      let cp = parseInt(m[1], 10);
      if (cp < 0) cp += 65536;
      cps.push([out.length, cp]);
      out += ''; // 占位，稍后统一替换，便于合成代理对
    }
    out += s.slice(last);
    if (cps.length) {
      const parts = out.split('');
      let res = parts[0];
      cps.forEach(([, cp], i) => {
        res += String.fromCodePoint(cp) + parts[i + 1];
      });
      // 合并代理对
      s = res.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, (p) => String.fromCodePoint(p.codePointAt(0)));
    }
  }
  /* 连续的 \'xx 转义按整段字节流解码（UTF-8 → GBK → latin1 逐级兜底，覆盖 Word 中文 RTF） */
  s = s.replace(/(\\'[0-9a-f]{2})+/gi, (run) => {
    const hex = (run.match(/[0-9a-f]{2}/gi) || []).join('');
    const bytes = Buffer.from(hex, 'hex');
    const t = bytes.toString('utf8');
    if (!t.includes('�')) return t;
    try {
      const g = new TextDecoder('gbk').decode(bytes);
      if (!g.includes('�')) return g;
    } catch (e) { /* ignore */ }
    return bytes.toString('latin1');
  });
  s = s.replace(/\\par[d]?\b/g, '\n');
  s = s.replace(/\\line\b/g, '\n');
  s = s.replace(/\\tab\b/g, '    ');
  s = s.replace(/\\[a-z]+-?\d*\s?/gi, '');
  s = s.replace(/[{}]/g, '');
  return s.split('\n').map((l) => l.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function previewHtml(title, bodyHtml) {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title><style>
  body{margin:0;background:#F5F6F7;font-family:'PingFang SC','Microsoft YaHei',sans-serif;color:#1D2129}
  .doc{max-width:760px;margin:24px auto;background:#fff;border-radius:12px;padding:36px 44px;box-shadow:0 2px 10px rgba(29,33,41,.06)}
  h1{font-size:20px;margin:0 0 6px} .meta{font-size:12px;color:#86909C;margin-bottom:18px;padding-bottom:14px;border-bottom:1px solid #F2F3F5}
  pre{white-space:pre-wrap;word-break:break-word;font-family:inherit;font-size:14px;line-height:1.9;margin:0}
  </style></head><body><div class="doc"><h1>${title}</h1><div class="meta">小满 AI · 素材预览</div><pre>${bodyHtml}</pre></div></body></html>`;
}

module.exports = {
  route, routes,
  baseUrl, callbackUrl, storeWithIntegration, storeStats, inboxViewFor,
  IMG_HOSTS, DEFAULT_TMC_TOPICS, bridgeState, SNAP_DIR,
  DEFAULT_SYS_CFG, rulesOf,
  CARRIERS, CARRIER_PREFIX, deriveShipping, orderTimeline,
  allowedPlatforms, DEFAULT_STORE_CFG, storeOf, KB_TYPE_LABEL, canManageStorePlatform,
  aiChatHandler, aiAllowedPlatforms, chatCompletions, streamToCapture,
  permsFromBody, relTime, decodeTextFile, rtfToText, previewHtml,
};
