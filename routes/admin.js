'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：admin
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

route('GET', '/api/admin/users', async (c) => {
  const rows = all('SELECT * FROM users WHERE tenant_id = ? ORDER BY rowid ASC', c.tenant.id);
  const stores = all('SELECT id,name,status,platform,color,short FROM stores WHERE tenant_id = ? ORDER BY rowid ASC', c.tenant.id);
  const storeMap = {};
  stores.forEach((s) => { storeMap[s.id] = s; });
  return sendJSON(c.res, 200, {
    users: rows.map((u) => {
      const ids = String(u.store_ids || '').split(',').map((x) => x.trim()).filter(Boolean);
      const mine = ids.map((id) => storeMap[id]).filter(Boolean);
      return {
        id: u.id, name: u.name, email: u.email, role: u.role, status: u.status,
        title: u.title, createdAt: u.created_at, lastLoginAt: u.last_login_at,
        points: Number(u.points == null ? 1000 : u.points),
        storeIds: mine.map((s) => s.id),
        storeCount: mine.length,
        storeOnline: mine.filter((s) => s.status === 'active').length,
        stores: mine.map((s) => ({ id: s.id, name: s.name, status: s.status, platform: s.platform, color: s.color, short: s.short })),
        permissions: auth.parsePermissions(u.permissions),
        online: require('../lib/shared-session').enabled ? null : !!(get('SELECT 1 AS x FROM sessions WHERE user_id = ? AND expires_at > ?', u.id, Date.now())),
      };
    }),
    allStores: stores.map((s) => ({ id: s.id, name: s.name, status: s.status, platform: s.platform, color: s.color, short: s.short })),
  });
}, { auth: 'admin' });

route('POST', '/api/admin/users', async (c) => {
  const name = String(c.body.name || '').trim();
  const email = String(c.body.email || '').trim().toLowerCase();
  const password = String(c.body.password || '');
  const role = c.body.role === 'admin' ? 'admin' : 'agent';
  if (name.length < 2) return sendJSON(c.res, 400, { error: '姓名至少 2 个字符' });
  if (!auth.validEmail(email)) return sendJSON(c.res, 400, { error: '邮箱格式不正确' });
  if (!auth.validNewPassword(password)) return sendJSON(c.res, 400, { error: '初始密码需为 12 至 256 位' });
  if (get('SELECT id FROM users WHERE email = ?', email)) {
    return sendJSON(c.res, 409, { error: '该邮箱已被使用' });
  }
  const id = uid('us');
  const points = c.body.points == null ? 1000 : Math.max(0, parseInt(c.body.points, 10) || 0);
  const storeIds = Array.isArray(c.body.storeIds) ? c.body.storeIds.map(String).filter(s => get('SELECT id FROM stores WHERE id=? AND tenant_id=?',s,c.tenant.id)).join(',') : '';
  const perms = permsFromBody(c.body);
  run(
    `INSERT INTO users (id,tenant_id,name,email,password,role,status,title,points,store_ids,permissions,created_at)
     VALUES (?,?,?,?,?,?,'active',?,?,?,?,?)`,
    id, c.tenant.id, name, email, auth.hashPassword(password), role,
    role === 'admin' ? '管理员' : '客服坐席', points, storeIds,
    role === 'admin' ? null : (perms === undefined ? null : perms), nowISO()
  );
  audit(c.tenant.id, c.user, '新增成员', email, c.ip);
  return sendJSON(c.res, 200, { ok: true, id });
}, { auth: 'admin' });

route('PUT', '/api/admin/users/:id', async (c) => {
  const u = get('SELECT * FROM users WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!u) return sendJSON(c.res, 404, { error: '成员不存在' });
  if (u.id === c.user.id && c.body.status === 'disabled') {
    return sendJSON(c.res, 400, { error: '不能禁用自己' });
  }
  if (u.id === c.user.id && c.body.role === 'agent') return sendJSON(c.res,400,{error:'不能降级自己的管理员权限'});
  if (c.body.password && !auth.validNewPassword(c.body.password)) {
    return sendJSON(c.res, 400, { error: '密码需为 12 至 256 位' });
  }
  const changes = [[
    'UPDATE users SET name = ?, role = ?, status = ?, title = ? WHERE id = ?',
    String(c.body.name || u.name),
    ['admin', 'agent'].includes(c.body.role) ? c.body.role : u.role,
    ['active', 'disabled'].includes(c.body.status) ? c.body.status : u.status,
    String(c.body.title ?? u.title),
    u.id
  ]];
  if (c.body.password) changes.push(['UPDATE users SET password = ? WHERE id = ?', auth.hashPassword(c.body.password), u.id]);
  if (c.body.status === 'disabled' || c.body.password) auth.revokeSessions(u.id, changes);
  else run(...changes[0]);
  if (c.body.points !== undefined) {
    const pts = Math.max(0, parseInt(c.body.points, 10) || 0);
    run('UPDATE users SET points = ? WHERE id = ?', pts, u.id);
  }
  if (Array.isArray(c.body.storeIds)) {
    const ids = c.body.storeIds.map(String).filter(Boolean);
    const valid = ids.filter((id) => get('SELECT id FROM stores WHERE id = ? AND tenant_id = ?', id, c.tenant.id));
    run('UPDATE users SET store_ids = ? WHERE id = ?', valid.join(','), u.id);
  }
  const perms = permsFromBody(c.body);
  if (perms !== undefined && u.role !== 'admin') {
    run('UPDATE users SET permissions = ? WHERE id = ?', perms, u.id);
    /* 不踢会话：子账号下次刷新页面/重新登录后按新权限渲染 */
  }
  audit(c.tenant.id, c.user, '修改成员', u.email, c.ip);
  return sendJSON(c.res, 200, { ok: true });
}, { auth: 'admin' });

route('POST', '/api/admin/users/:id/password', async (c) => {
  const u = get('SELECT * FROM users WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!u) return sendJSON(c.res, 404, { error: '成员不存在' });
  const pwd = String(c.body.password || '');
  if (!auth.validNewPassword(pwd)) return sendJSON(c.res, 400, { error: '密码需为 12 至 256 位' });
  auth.revokeSessions(u.id, [['UPDATE users SET password = ? WHERE id = ?', auth.hashPassword(pwd), u.id]]);
  audit(c.tenant.id, c.user, '修改密码', u.email, c.ip);
  return sendJSON(c.res, 200, { ok: true });
}, { auth: 'admin' });

route('DELETE', '/api/admin/users/:id', async (c) => {
  const u = get('SELECT * FROM users WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!u) return sendJSON(c.res, 404, { error: '成员不存在' });
  if (u.id === c.user.id) return sendJSON(c.res, 400, { error: '不能删除自己' });
  const admins = get("SELECT COUNT(*) AS n FROM users WHERE tenant_id = ? AND role='admin' AND status='active'", c.tenant.id).n;
  if (u.role === 'admin' && admins <= 1) return sendJSON(c.res, 400, { error: '至少保留一名管理员' });
  auth.revokeSessions(u.id,[
    ['DELETE FROM login_links WHERE user_id=?',u.id],
    ['DELETE FROM login_challenges WHERE user_id=?',u.id],
  ]);
  run('DELETE FROM users WHERE id = ?', u.id);
  audit(c.tenant.id, c.user, '删除成员', u.email, c.ip);
  return sendJSON(c.res, 200, { ok: true });
}, { auth: 'admin' });

route('GET', '/api/admin/stats', async (c) => {
  const t = c.tenant.id;
  const n = (sql, ...a) => get(sql, ...a).n;
  const aiTotal = n('SELECT COUNT(*) AS n FROM conv_ai_logs WHERE tenant_id = ?', t);
  const aiAdopted = n('SELECT COUNT(*) AS n FROM conv_ai_logs WHERE tenant_id = ? AND adopted = 1', t);
  return sendJSON(c.res, 200, {
    stats: {
      users: n('SELECT COUNT(*) AS n FROM users WHERE tenant_id = ?', t),
      activeUsers: n("SELECT COUNT(*) AS n FROM users WHERE tenant_id = ? AND status='active'", t),
      stores: n('SELECT COUNT(*) AS n FROM stores WHERE tenant_id = ?', t),
      conversations: n('SELECT COUNT(*) AS n FROM conversations WHERE tenant_id = ?', t),
      messages: n('SELECT COUNT(*) AS n FROM messages WHERE tenant_id = ?', t),
      tickets: n('SELECT COUNT(*) AS n FROM tickets WHERE tenant_id = ?', t),
      knowledge: n('SELECT COUNT(*) AS n FROM knowledge WHERE tenant_id = ?', t),
      aiCalls: aiTotal,
      aiAdoption: aiTotal ? Math.round((aiAdopted / aiTotal) * 100) : 0,
      aiConfigured: !!llm.getAiConfig(t).apiKey,
    },
    tenant: { id: c.tenant.id, name: c.tenant.name, createdAt: c.tenant.created_at },
  });
}, { auth: 'admin' });

route('GET', '/api/admin/logs', async (c) => {
  const rows = all('SELECT * FROM audit_logs WHERE tenant_id = ? ORDER BY id DESC LIMIT 60', c.tenant.id);
  return sendJSON(c.res, 200, { logs: rows });
}, { auth: 'admin' });
