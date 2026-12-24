'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：inbox
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

route('GET', '/api/inbox/:code', async (c) => {
  const s = inbox.storeByCode(c.params.code);
  if (!s) return sendJSON(c.res, 404, { error: '咨询入口不存在或已关闭' });
  const ib = inbox.ensureInbox(s.id);
  return sendJSON(c.res, 200, {
    ok: true,
    store: { id: s.id, name: s.name, color: s.color, short: s.short },
    welcome: ib.welcome || `您好，这里是「${s.name}」的在线咨询，请描述您的问题，客服会尽快回复。`,
    ai: ib.ai,
  });
}, { auth: 'none' });

route('POST', '/api/inbox/:code/messages', async (c) => {
  const s = inbox.storeByCode(c.params.code);
  if (!s) return sendJSON(c.res, 404, { error: '咨询入口不存在或已关闭' });
  const text = String(c.body.text || '').trim();
  if (!text) return sendJSON(c.res, 400, { error: '消息内容为空' });
  const r = await inbox.receive({
    store: s,
    text,
    name: String(c.body.name || '').slice(0, 40),
    visitorId: String(c.body.visitor || c.body.visitorId || '').slice(0, 64),
    channel: 'consult',
    orderNo: String(c.body.orderNo || ''),
    ip: c.ip,
    ua: c.req.headers['user-agent'] || '',
  });
  return sendJSON(c.res, 200, { ok: true, ...r });
}, { auth: 'none' });

route('GET', '/api/inbox/:code/messages', async (c) => {
  const s = inbox.storeByCode(c.params.code);
  if (!s) return sendJSON(c.res, 404, { error: '咨询入口不存在或已关闭' });
  const visitor = inbox.makeVisitorId(c.query.get('visitor') || '', c.ip, c.req.headers['user-agent'] || '');
  const conv = inbox.conversationOf(s.id, visitor);
  if (!conv) return sendJSON(c.res, 200, { ok: true, convId: null, messages: [] });
  return sendJSON(c.res, 200, {
    ok: true,
    convId: conv.id,
    visitorId: visitor,
    messages: inbox.visitorMessages(conv.id, Number(c.query.get('after') || 0)),
  });
}, { auth: 'none' });
