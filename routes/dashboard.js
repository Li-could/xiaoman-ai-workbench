'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：dashboard
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

route('GET', '/api/dashboard', async (c) => {
  const t = c.tenant.id;
  const scope = scopedStoreIds(c.user);
  const swCv = scopeWhere(scope, 'store_id');
  const base = getSetting(t, 'dashboard', {});
  const convCount = get(`SELECT COUNT(*) AS n FROM conversations WHERE tenant_id = ?${swCv.sql}`, t, ...swCv.params).n;
  const unread = get(`SELECT COALESCE(SUM(unread),0) AS n FROM conversations WHERE tenant_id = ?${swCv.sql}`, t, ...swCv.params).n;
  const tk = all(`SELECT status, COUNT(*) AS n FROM tickets WHERE tenant_id = ?${swCv.sql} GROUP BY status`, t, ...swCv.params);
  const tkMap = { pending: 0, processing: 0, done: 0 };
  tk.forEach((r) => (tkMap[r.status] = r.n));
  const swM = scopeWhere(scope, 'cv.store_id');
  const msgCount = get(
    `SELECT COUNT(*) AS n FROM messages m JOIN conversations cv ON cv.id = m.conv_id WHERE cv.tenant_id = ?${swM.sql}`,
    t, ...swM.params
  ).n;
  return sendJSON(c.res, 200, {
    ...base,
    live: {
      conversations: convCount,
      unread,
      messages: msgCount,
      tickets: { ...tkMap, total: tkMap.pending + tkMap.processing + tkMap.done },
    },
    afterSales: {
      ...(base.afterSales || {}),
      total: tkMap.pending + tkMap.processing + tkMap.done,
      pending: tkMap.pending,
      processing: tkMap.processing,
      done: tkMap.done,
    },
  });
});
