'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：alerts
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

route('GET', '/api/alerts', async (c) => {
  const _sw = scopeWhere(scopedStoreIds(c.user), 'store_id');
  const items = all(`SELECT * FROM alerts WHERE tenant_id = ?${_sw.sql} ORDER BY created_at DESC`, c.tenant.id, ..._sw.params)
    .map((a) => ({
      id: a.id, convId: a.conv_id, customer: a.customer, storeId: a.store_id,
      type: a.type, level: a.level, text: a.text, handled: !!a.handled,
      time: relTime(a.created_at),
    }));
  return sendJSON(c.res, 200, {
    items,
    stats: {
      pending: items.filter((i) => !i.handled).length,
      high: items.filter((i) => i.level === 'high' && !i.handled).length,
      handled: items.filter((i) => i.handled).length,
    },
  });
});

route('POST', '/api/alerts/:id/handle', async (c) => {
  const row = get('SELECT * FROM alerts WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!row) return sendJSON(c.res, 404, { error: '预警不存在' });
  run('UPDATE alerts SET handled = 1 WHERE id = ?', row.id);
  audit(c.tenant.id, c.user, '处理对话预警', row.customer + ' / ' + row.type, c.ip);
  return sendJSON(c.res, 200, { ok: true });
});
