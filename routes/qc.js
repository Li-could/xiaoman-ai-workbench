'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：qc
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

route('GET', '/api/qc/:id/detail', async (c) => {
  const row = get('SELECT * FROM qc_reviews WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!row) return sendJSON(c.res, 404, { error: '质检记录不存在' });
  const conv = get('SELECT * FROM conversations WHERE tenant_id = ? AND customer = ? ORDER BY updated_at DESC', c.tenant.id, row.customer);
  const msgs = conv
    ? all('SELECT role,text,time,created_at FROM messages WHERE conv_id = ? ORDER BY id ASC', conv.id)
    : [];
  return sendJSON(c.res, 200, {
    review: {
      id: row.id, customer: row.customer, store_id: row.store_id, agent: row.agent,
      score: Number(row.score || 0), level: row.level, status: row.status,
      created_at: row.created_at, snippet: row.snippet || '', reply: row.reply || '',
    },
    conv: conv ? { id: conv.id, order_no: conv.order_no, order_product: conv.order_product, created_at: conv.created_at } : null,
    messages: msgs.map((m) => ({ role: m.role, text: m.text, time: m.time })),
  });
});

route('POST', '/api/qc/:id/review', async (c) => {
  const row = get('SELECT * FROM qc_reviews WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!row) return sendJSON(c.res, 404, { error: '质检记录不存在' });
  const score = Math.max(0, Math.min(100, Number((c.body || {}).score || row.score)));
  const note = String((c.body || {}).note || '');
  const level = score >= 90 ? 'excellent' : score >= 75 ? 'good' : score >= 60 ? 'pass' : 'risk';
  run(
    "UPDATE qc_reviews SET score = ?, level = ?, status = 'done', reply = ? WHERE id = ? AND tenant_id = ?",
    score, level, note || row.reply || '', row.id, c.tenant.id
  );
  audit(c.tenant.id, c.user, '质检复核', `${row.customer} / ${score}分`, c.ip);
  return sendJSON(c.res, 200, { ok: true, score, level });
});

route('POST', '/api/qc/:id/to-knowledge', async (c) => {
  const row = get('SELECT * FROM qc_reviews WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!row) return sendJSON(c.res, 404, { error: '质检记录不存在' });

  const b = c.body || {};
  const name = String(b.name || '').trim();
  const scope = String(b.scope || 'store');       // account | store | product
  const content = String(b.content || '').trim();
  if (!name) return sendJSON(c.res, 400, { error: '请填写知识名称' });
  if (!content) return sendJSON(c.res, 400, { error: '请填写知识内容' });

  if (scope === 'account') {
    const id = uid('kb');
    const maxSeq = get('SELECT COALESCE(MAX(seq),0) AS m FROM knowledge');
    run(
      'INSERT INTO knowledge (id,tenant_id,q,a,created_at) VALUES (?,?,?,?,?)',
      id, c.tenant.id, name, content, nowISO()
    );
    audit(c.tenant.id, c.user, '对话沉淀知识（账号）', name, c.ip);
    return sendJSON(c.res, 200, { ok: true, scope, id });
  }

  const storeId = String(b.store_id || row.store_id || '');
  if (!storeId) return sendJSON(c.res, 400, { error: '缺少店铺信息' });
  const id = uid('sk');
  run(
    'INSERT INTO store_knowledge (id,tenant_id,store_id,type,product_id,question,answer,status,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    id, c.tenant.id, storeId,
    scope === 'product' ? 'product' : 'faq',
    String(b.product_id || ''),
    name, content, 'on', nowISO()
  );
  audit(c.tenant.id, c.user, scope === 'product' ? '对话沉淀知识（商品）' : '对话沉淀知识（店铺）', name, c.ip);
  return sendJSON(c.res, 200, { ok: true, scope, id, store_id: storeId });
});

route('GET', '/api/qc', async (c) => {
  const t = c.tenant.id;
  const scope = scopedStoreIds(c.user);
  const sw = scopeWhere(scope, 'store_id');
  const rows = all(`SELECT * FROM qc_reviews WHERE tenant_id = ?${sw.sql} ORDER BY created_at DESC`, t, ...sw.params);
  const items = rows.map((r) => {
    const conv = get('SELECT * FROM conversations WHERE tenant_id = ? AND customer = ? ORDER BY updated_at DESC', t, r.customer);
    const msgCount = conv ? Number(get('SELECT COUNT(*) AS n FROM messages WHERE conv_id = ?', conv.id).n || 0) : 0;
    return {
      id: r.id, customer: r.customer, storeId: r.store_id, agent: r.agent,
      score: r.score, level: r.level, issues: safeJSON(r.issues, []),
      snippet: r.snippet, reply: r.reply, status: r.status,
      productId: conv ? (conv.order_product || '—') : '—',
      msgCount,
      time: relTime(r.created_at), createdAt: r.created_at,
    };
  });
  const avg = items.length ? Math.round(items.reduce((a, b) => a + b.score, 0) / items.length) : 0;
  return sendJSON(c.res, 200, {
    items,
    stats: {
      total: items.length,
      avg,
      risk: items.filter((i) => i.level === 'risk').length,
      pending: items.filter((i) => i.status === 'pending').length,
      excellent: items.filter((i) => i.level === 'excellent').length,
    },
  });
});

route('POST', '/api/qc/:id/review', async (c) => {
  const row = get('SELECT * FROM qc_reviews WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!row) return sendJSON(c.res, 404, { error: '质检记录不存在' });
  run("UPDATE qc_reviews SET status = 'done' WHERE id = ?", row.id);
  audit(c.tenant.id, c.user, '复核对话质检', row.customer, c.ip);
  return sendJSON(c.res, 200, { ok: true, status: 'done' });
});
