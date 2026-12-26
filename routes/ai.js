'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：ai
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

route('GET', '/api/ai/config', async (c) => {
  return sendJSON(c.res, 200, llm.publicAi(llm.getAiConfig(c.tenant.id)));
});

route('POST', '/api/ai/config', async (c) => {
  let cfg;
  try { cfg = llm.saveAiConfig(c.tenant.id, c.body || {}); }
  catch (err) { return sendJSON(c.res,400,{ error: err.message.startsWith('MySQL') ? '保存模型配置失败' : err.message }); }
  audit(c.tenant.id, c.user, '更新 AI 配置', cfg.model, c.ip);
  return sendJSON(c.res, 200, { ok: true, ...llm.publicAi(cfg) });
});

route('GET', '/api/ai/models', async (c) => {
  const r = await llm.listModels(llm.getAiConfig(c.tenant.id));
  return sendJSON(c.res, 200, r);
});

route('POST', '/api/ai/chat', aiChatHandler);

route('POST', '/api/chat', aiChatHandler);

route('POST', '/api/ai/adopt', async (c) => {
  if (c.body.convId) {
    const row = get('SELECT id FROM conv_ai_logs WHERE tenant_id=? AND conv_id=? ORDER BY id DESC LIMIT 1',c.tenant.id,c.body.convId);
    if (row) run('UPDATE conv_ai_logs SET adopted=1 WHERE id=? AND tenant_id=?',row.id,c.tenant.id);
  }
  return sendJSON(c.res, 200, { ok: true });
});

route('POST', '/api/chat/completions', chatCompletions);
