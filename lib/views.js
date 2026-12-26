'use strict';
/**
 * 数据视图与权限视图函数（P1-⑥ 从 server.js 下沉）：
 * 会话/工单/消息视图组装、店铺可见范围、统一写权限判定。
 * 依赖 db / auth / platforms，均为底层模块，无循环依赖。
 */
const { all, get, allAsync } = require('./db');
const auth = require('./auth');
const platformsLib = require('./platforms');

/* P0-① 统一写权限判定：非管理员写操作必须 ops=true，且涉及平台时必须在授权平台白名单内。
   只在 route 拦截层调用一次，避免各接口各自为政。 */
const OPEN_WRITE_PATHS = ['/api/auth/login', '/api/auth/logout', '/api/auth/password',
  '/api/auth/links/remove','/api/auth/sms/request','/api/auth/sms/verify','/api/auth/wechat/start'];
function canWrite(user, opts = {}) {
  if (!user) return { ok: false, reason: 'unauth' };
  if (user.role === 'admin') return { ok: true };
  const perm = auth.parsePermissions(user.permissions);
  if (!perm || !perm.ops) return { ok: false, reason: 'readonly' };
  const platform = opts.platform;
  if (platform) {
    const key = platformsLib.normalize(platform) || platform;
    const allowed = (perm.platforms || []).slice();
    if (allowed.indexOf(key) < 0) return { ok: false, reason: 'platform', platform };
  }
  return { ok: true };
}
/* 从写请求里提取其目标平台：body.platform / body.platforms(单值) / body.storeId|id 关联店铺 */
function platformOf(ctx) {
  const b = ctx.body || {};
  if (b.platform) return String(b.platform);
  if (Array.isArray(b.platforms) && b.platforms.length === 1) return String(b.platforms[0]);
  const storeId = b.storeId || b.id || (ctx.params && ctx.params.id);
  if (storeId && ctx.user) {
    const s = get('SELECT platform FROM stores WHERE id = ? AND tenant_id = ?', storeId, ctx.user.tenant_id);
    if (s) return s.platform;
  }
  return '';
}

function parsePayload(v) {
  if (!v) return null;
  try { return JSON.parse(v); } catch { return null; }
}

function convView(r, byConv) {
  return {
    id: r.id,
    storeId: r.store_id,
    assigneeId: r.assignee_id || '',
    name: r.customer,
    tags: safeJSON(r.tags, []),
    order: r.order_no
      ? { no: r.order_no, product: r.order_product, amount: r.order_amount, status: r.order_status }
      : null,
    unread: r.unread,
    status: r.status,
    sentiment: r.sentiment,
    lastMsg: r.last_msg,
    lastTime: r.last_time,
    channel: r.channel || '',
    /* 消息带自增 id：前端据此增量追加，避免重复渲染 */
    messages: byConv[r.id] || [],
  };
}

function msgView(m) {
  return {
    id: m.id, delivery: m.delivery || "", authorId:m.author_id, createdAt:m.created_at,
    role: m.role, text: m.text, time: m.time,
    kind: m.kind || '',
    payload: parsePayload(m.payload),
  };
}

/* ---------------- 店铺数据可见范围（子账号按「可接管店铺」过滤） ----------------
 * 管理员 → null（全部可见）；子账号 → store_ids 勾选的店铺；一个都没勾 → 空数组（看不到任何店铺数据） */
function scopedStoreIds(user) {
  if (!user || user.role === 'admin') return null;
  return String(user.store_ids || '').split(',').map((x) => x.trim()).filter(Boolean);
}
/* 拼一段 AND store_id IN (...)；scope=null 时不拼接 */
function scopeWhere(scope, column) {
  if (scope === null || scope === undefined) return { sql: '', params: [] };
  if (!scope.length) return { sql: ` AND 1=0`, params: [] };
  return { sql: ` AND ${column} IN (${scope.map(() => '?').join(',')})`, params: scope };
}

function loadConversations(tenantId, scope) {
  const sw = scopeWhere(scope, 'store_id');
  const rows = all(`SELECT * FROM conversations WHERE tenant_id = ?${sw.sql} ORDER BY updated_at DESC`, tenantId, ...sw.params);
  const ids = rows.map((r) => r.id);
  const msgs = ids.length
    ? all(`SELECT id,conv_id,role,text,time,kind,payload,delivery,author_id,created_at FROM messages WHERE tenant_id = ? AND conv_id IN (${ids.map(() => '?').join(',')}) ORDER BY id ASC`, tenantId, ...ids)
    : [];
  const byConv = {};
  msgs.forEach((m) => (byConv[m.conv_id] = byConv[m.conv_id] || []).push(msgView(m)));
  return rows.map((r) => convView(r, byConv));
}

/**
 * 增量：只返回 since 之后有变动的会话（含完整消息，带 id）
 * 供工作台轮询，实现「买家发了消息，客服不用刷新页面就能看到」
 */
function feedConversations(tenantId, sinceIso, scope) {
  const sw = scopeWhere(scope, 'store_id');
  const rows = all(
    `SELECT * FROM conversations WHERE tenant_id = ?${sw.sql} AND updated_at > ? ORDER BY updated_at DESC`,
    tenantId, ...sw.params, sinceIso
  );
  if (!rows.length) return [];
  const ph = rows.map(() => '?').join(',');
  const msgs = all(
    `SELECT id,conv_id,role,text,time,kind,payload,delivery,author_id,created_at FROM messages WHERE tenant_id = ? AND conv_id IN (${ph}) ORDER BY id ASC`,
    tenantId, ...rows.map((r) => r.id)
  );
  const byConv = {};
  msgs.forEach((m) => (byConv[m.conv_id] = byConv[m.conv_id] || []).push(msgView(m)));
  return rows.map((r) => convView(r, byConv));
}

function loadTickets(tenantId, scope) {
  const sw = scopeWhere(scope, 'store_id');
  const rows = all(`SELECT * FROM tickets WHERE tenant_id = ?${sw.sql} ORDER BY rowid ASC`, tenantId, ...sw.params);
  const evts = all('SELECT ticket_id,time,text,actor FROM ticket_events WHERE tenant_id = ? ORDER BY id ASC', tenantId);
  const byT = {};
  evts.forEach((e) => (byT[e.ticket_id] = byT[e.ticket_id] || []).push({ time: e.time, text: e.text, actor: e.actor }));
  const service = require('./service');
  const rules = service.policy(tenantId);
  return rows.map((t) => ({
    ...service.sla(t, rules),
    id: t.id, storeId: t.store_id, type: t.type, typeLabel: t.type_label,
    status: t.status, priority: t.priority, customer: t.customer, orderNo: t.order_no,
    product: t.product, amount: t.amount, reason: t.reason, createdAt: t.created_at,
    timeline: byT[t.id] || [],
  }));
}

/* ---------------- 异步变体（生产高并发热路径） ----------------
   与同步版逻辑一致，仅把查询换成 allAsync，让事件循环在查询期间可服务其他请求。 */

async function loadConversationsAsync(tenantId, scope) {
  const sw = scopeWhere(scope, 'store_id');
  const rows = await allAsync(`SELECT * FROM conversations WHERE tenant_id = ?${sw.sql} ORDER BY updated_at DESC`, tenantId, ...sw.params);
  const ids = rows.map((r) => r.id);
  const msgs = ids.length
    ? await allAsync(`SELECT id,conv_id,role,text,time,kind,payload,delivery,author_id,created_at FROM messages WHERE tenant_id = ? AND conv_id IN (${ids.map(() => '?').join(',')}) ORDER BY id ASC`, tenantId, ...ids)
    : [];
  const byConv = {};
  msgs.forEach((m) => (byConv[m.conv_id] = byConv[m.conv_id] || []).push(msgView(m)));
  return rows.map((r) => convView(r, byConv));
}

async function feedConversationsAsync(tenantId, sinceIso, scope) {
  const sw = scopeWhere(scope, 'store_id');
  const rows = await allAsync(
    `SELECT * FROM conversations WHERE tenant_id = ?${sw.sql} AND updated_at > ? ORDER BY updated_at DESC`,
    tenantId, ...sw.params, sinceIso
  );
  if (!rows.length) return [];
  const ph = rows.map(() => '?').join(',');
  const msgs = await allAsync(
    `SELECT id,conv_id,role,text,time,kind,payload,delivery,author_id,created_at FROM messages WHERE tenant_id = ? AND conv_id IN (${ph}) ORDER BY id ASC`,
    tenantId, ...rows.map((r) => r.id)
  );
  const byConv = {};
  msgs.forEach((m) => (byConv[m.conv_id] = byConv[m.conv_id] || []).push(msgView(m)));
  return rows.map((r) => convView(r, byConv));
}

async function loadTicketsAsync(tenantId, scope) {
  const sw = scopeWhere(scope, 'store_id');
  const [rows, evts] = await Promise.all([
    allAsync(`SELECT * FROM tickets WHERE tenant_id = ?${sw.sql} ORDER BY rowid ASC`, tenantId, ...sw.params),
    allAsync('SELECT ticket_id,time,text,actor FROM ticket_events WHERE tenant_id = ? ORDER BY id ASC', tenantId),
  ]);
  const byT = {};
  evts.forEach((e) => (byT[e.ticket_id] = byT[e.ticket_id] || []).push({ time: e.time, text: e.text, actor: e.actor }));
  const service = require('./service');
  const rules = service.policy(tenantId);
  return rows.map((t) => ({
    ...service.sla(t, rules),
    id: t.id, storeId: t.store_id, type: t.type, typeLabel: t.type_label,
    status: t.status, priority: t.priority, customer: t.customer, orderNo: t.order_no,
    product: t.product, amount: t.amount, reason: t.reason, createdAt: t.created_at,
    timeline: byT[t.id] || [],
  }));
}

function safeJSON(s, dft) {
  try { return JSON.parse(s); } catch (e) { return dft; }
}

module.exports = {
  OPEN_WRITE_PATHS, canWrite, platformOf,
  parsePayload, convView, msgView,
  scopedStoreIds, scopeWhere,
  loadConversations, feedConversations, loadTickets, safeJSON,
  loadConversationsAsync, feedConversationsAsync, loadTicketsAsync,
};
