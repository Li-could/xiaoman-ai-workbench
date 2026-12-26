'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：sessions
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

route('GET', '/api/sessions', async (c) => {
  const rows = all('SELECT id,title,platform,created_at,updated_at FROM chat_session WHERE tenant_id = ? AND user_id=? AND expires_at>? ORDER BY updated_at DESC LIMIT 100', c.tenant.id, c.user.id, Date.now());
  return sendJSON(c.res, 200, { sessions: rows });
});

route('GET', '/api/sessions/:id', async (c) => {
  const s = get('SELECT * FROM chat_session WHERE id = ? AND tenant_id = ? AND user_id=? AND expires_at>?', c.params.id, c.tenant.id,c.user.id,Date.now());
  if (!s) return sendJSON(c.res, 404, { error: '会话不存在' });
  const msgs = all('SELECT id,role,content,tool_calls,token_count,created_at FROM chat_message WHERE session_id = ? AND tenant_id = ? ORDER BY created_at ASC', c.params.id, c.tenant.id);
  return sendJSON(c.res, 200, { session: s, messages: msgs.map((m) => ({ ...m, toolCalls: m.tool_calls ? (() => { try { return JSON.parse(m.tool_calls); } catch (e) { return null; } })() : null })) });
});

route('DELETE', '/api/sessions/:id', async (c) => {
  if (!get('SELECT id FROM chat_session WHERE user_id=? AND id=? AND tenant_id=?', c.user.id,c.params.id,c.tenant.id)) return sendJSON(c.res,404,{error:'会话不存在'});
  dbm.transaction([
    ['DELETE FROM chat_message WHERE session_id=? AND tenant_id=?',c.params.id,c.tenant.id],
    ['DELETE FROM chat_session WHERE id=? AND tenant_id=? AND user_id=?',c.params.id,c.tenant.id,c.user.id],
  ]);
  return sendJSON(c.res, 200, { ok: true });
});
