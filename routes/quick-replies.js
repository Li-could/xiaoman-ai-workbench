'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：quick-replies
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

route('GET', '/api/quick-replies', async (c) => {
  const scope = String(c.query.get('scope') || '');
  const kw = String(c.query.get('q') || '').trim();
  let sql = 'SELECT id,text,category,scope,use_count,used_at,sort FROM quick_replies WHERE tenant_id = ?';
  const args = [c.tenant.id];
  if (scope === 'personal' || scope === 'team') { sql += ' AND scope = ?'; args.push(scope); }
  if (kw) { sql += ' AND (text LIKE ? OR category LIKE ?)'; args.push('%' + kw + '%', '%' + kw + '%'); }
  sql += ' ORDER BY sort ASC, use_count DESC';

  const rows = all(sql, ...args).map((r) => ({
    id: r.id, text: r.text, category: r.category || '通用', scope: r.scope || 'personal',
    use_count: Number(r.use_count || 0), used_at: r.used_at || '',
  }));

  /* 分组：保持分组首次出现顺序 */
  const order = [];
  const map = {};
  for (const r of rows) {
    if (!map[r.category]) { map[r.category] = []; order.push(r.category); }
    map[r.category].push(r);
  }

  /* 最近常用：按 used_at 倒序取真实使用过的前 10 条 */
  const recent = rows
    .filter((r) => r.used_at)
    .sort((a, b) => String(b.used_at).localeCompare(String(a.used_at)))
    .slice(0, 10)
    .map((r) => r.text);

  return sendJSON(c.res, 200, {
    replies: rows,
    groups: order.map((name) => ({ name, items: map[name].map((r) => r.text) })),
    recent,
    total: rows.length,
    scopes: {
      personal: rows.filter((r) => r.scope === 'personal').length,
      team: rows.filter((r) => r.scope === 'team').length,
    },
  });
});

route('POST', '/api/quick-replies', async (c) => {
  const text = String((c.body || {}).text || '').trim();
  if (!text) return sendJSON(c.res, 400, { error: '短语内容不能为空' });
  if (text.length > 500) return sendJSON(c.res, 400, { error: '短语内容超过 500 字上限' });
  const category = String((c.body || {}).category || '通用').trim() || '通用';
  const scope = (c.body || {}).scope === 'team' ? 'team' : 'personal';
  const maxRow = get('SELECT MAX(sort) AS m FROM quick_replies WHERE tenant_id = ?', c.tenant.id);
  const nextSort = Number((maxRow && maxRow.m) || 0) + 1;
  const id = uid('qr');
  run(
    'INSERT INTO quick_replies (id,tenant_id,text,category,scope,use_count,used_at,sort) VALUES (?,?,?,?,?,0,\'\',?)',
    id, c.tenant.id, text, category, scope, nextSort
  );
  audit(c.tenant.id, c.user, '新增快捷短语', text.slice(0, 40), c.ip);
  return sendJSON(c.res, 200, { ok: true, id, text, category, scope });
});

route('POST', '/api/quick-replies/:id/use', async (c) => {
  const row = get('SELECT * FROM quick_replies WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!row) return sendJSON(c.res, 404, { error: '短语不存在' });
  run(
    'UPDATE quick_replies SET use_count = use_count + 1, used_at = ? WHERE id = ? AND tenant_id = ?',
    nowISO(), c.params.id, c.tenant.id
  );
  return sendJSON(c.res, 200, { ok: true, text: row.text, use_count: Number(row.use_count || 0) + 1 });
});

route('DELETE', '/api/quick-replies/:id', async (c) => {
  const row = get('SELECT * FROM quick_replies WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!row) return sendJSON(c.res, 404, { error: '短语不存在' });
  run('DELETE FROM quick_replies WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  audit(c.tenant.id, c.user, '删除快捷短语', row.text.slice(0, 40), c.ip);
  return sendJSON(c.res, 200, { ok: true });
});

route('POST', '/api/quick-replies', async (c) => {
  const text = String(c.body.text || '').trim();
  if (!text) return sendJSON(c.res, 400, { error: '内容为空' });
  const id = uid('qr');
  const max = get('SELECT COALESCE(MAX(sort),0) AS m FROM quick_replies WHERE tenant_id = ?', c.tenant.id);
  run('INSERT INTO quick_replies (id,tenant_id,text,sort) VALUES (?,?,?,?)', id, c.tenant.id, text, (max.m || 0) + 1);
  return sendJSON(c.res, 200, { ok: true, id });
});

route('DELETE', '/api/quick-replies/:id', async (c) => {
  run('DELETE FROM quick_replies WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  return sendJSON(c.res, 200, { ok: true });
});
