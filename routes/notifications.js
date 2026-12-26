'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：notifications
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

route('GET', '/api/notifications', async (c) => {
  const t = c.tenant.id;
  const sw = scopeWhere(scopedStoreIds(c.user), 'store_id');
  const items = all('SELECT * FROM notifications WHERE tenant_id = ?' + sw.sql + ' ORDER BY created_at DESC', t, ...sw.params)
    .map((n) => ({
      id: n.id, type: n.type, title: n.title, body: n.body,
      level: n.level, read: !!n.read, time: relTime(n.created_at),
    }));
  return sendJSON(c.res, 200, { items, unread: items.filter((i) => !i.read).length });
});

route('POST', '/api/notifications/read-all', async (c) => {
  const sw = scopeWhere(scopedStoreIds(c.user), 'store_id');
  run('UPDATE notifications SET read = 1 WHERE tenant_id = ?' + sw.sql, c.tenant.id, ...sw.params);
  return sendJSON(c.res, 200, { ok: true });
});

route('POST', '/api/notifications/:id/read', async (c) => {
  run('UPDATE notifications SET read = 1 WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  return sendJSON(c.res, 200, { ok: true });
});
