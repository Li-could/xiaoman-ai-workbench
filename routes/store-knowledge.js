'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：store-knowledge
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

route('POST', '/api/store-knowledge/:id/toggle', async (c) => {
  const row = get('SELECT * FROM store_knowledge WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!row) return sendJSON(c.res, 404, { error: '知识不存在' });
  const next = row.status === 'on' ? 'off' : 'on';
  run('UPDATE store_knowledge SET status = ? WHERE id = ?', next, row.id);
  return sendJSON(c.res, 200, { ok: true, status: next });
});

route('DELETE', '/api/store-knowledge/:id', async (c) => {
  run('DELETE FROM store_knowledge WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  return sendJSON(c.res, 200, { ok: true });
});
