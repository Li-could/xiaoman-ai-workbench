'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：hooks
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

route('GET', '/api/hooks/inbox/:token', async (c) => {
  const s = inbox.storeByToken(c.params.token);
  if (!s) return sendJSON(c.res, 404, { error: 'Webhook 令牌无效，请在店铺「消息接入」里复制最新地址' });
  return sendJSON(c.res, 200, {
    ok: true,
    store: { id: s.id, name: s.name },
    usage: '该地址为小满消息桥 Webhook，请以 POST JSON 方式推送消息，必填 text 和 visitor，可选 messageId（用于去重）、name、order_no、product、amount',
    example: { text: '买家消息内容', name: '买家昵称', visitor: 'buyer-123', messageId: 'evt-123' },
  });
}, { auth: 'none' });

route('POST', '/api/hooks/inbox/:token', async (c) => {
  const s = inbox.storeByToken(c.params.token);
  if (!s) return sendJSON(c.res, 404, { error: 'Webhook 令牌无效，请在店铺「消息接入」里复制最新地址' });
  const b = c.body || {};
  const text = String(b.text || b.content || b.msg || b.message || b.question || '').trim();
  if (!text) return sendJSON(c.res, 400, { error: '缺少消息内容（text / content / msg 任一）' });
  const channel = String(b.channel || 'webhook').slice(0, 24);
  const visitor = String(b.visitor || b.visitor_id || b.visitorId || b.openid || b.uid || b.buyer_id || '').trim();
  if (!visitor || visitor.length > 64) return sendJSON(c.res, 400, { error: '请提供稳定且不超过 64 字符的访客编号' });
  const externalId = String(b.messageId || b.eventId || b.message_id || '').trim();
  const eventKey = externalId ? require('node:crypto').createHash('sha256')
    .update(JSON.stringify([s.tenant_id, s.id, visitor, externalId])).digest('hex') : null;
  const prev = eventKey && get('SELECT id,conv_id FROM messages WHERE event_key=? AND tenant_id=?', eventKey, s.tenant_id);
  if (prev) return sendJSON(c.res, 200, { ok: true, duplicate: true, convId: prev.conv_id, messageId: prev.id });
  const r = await inbox.receive({
    store: s,
    text,
    name: String(b.name || b.customer || b.nick || b.buyer_nick || b.user || b.from || '').slice(0, 40),
    visitorId: visitor, eventKey,
    channel: channel.startsWith('web_') ? channel : 'webhook',
    orderNo: String(b.order_no || b.orderNo || b.tid || ''),
    product: String(b.product || b.title || b.item_title || ''),
    amount: String(b.amount || b.payment || ''),
    ip: c.ip,
    ua: c.req.headers['user-agent'] || '',
  });
  return sendJSON(c.res, 200, { ok: true, ...r });
}, { auth: 'none' });

route('POST', '/api/hooks/inbox/:token/thread', async (c) => {
  const s = inbox.storeByToken(c.params.token);
  if (!s) return sendJSON(c.res, 404, { error: 'Webhook 令牌无效，请在店铺「消息接入」里复制最新地址' });
  const b = c.body || {};
  try {
    const r = inbox.importThread({
      store: s,
      buyer: String(b.buyer || b.name || b.account || '').slice(0, 60),
      channel: String(b.channel || 'web_拼多多').slice(0, 24),
      visitorId: String(b.visitor || b.visitor_id || '').slice(0, 64),
      messages: b.messages,
    });
    return sendJSON(c.res, 200, { ok: true, ...r });
  } catch (e) {
    return sendJSON(c.res, 400, { ok: false, error: process.env.NODE_ENV === 'production' ? '聊天记录导入失败，请检查数据格式' : String(e.message || e) });
  }
}, { auth: 'none' });

route('GET', '/api/hooks/inbox/:token/thread', async (c) => {
  const s = inbox.storeByToken(c.params.token);
  if (!s) return sendJSON(c.res, 404, { error: 'Webhook 令牌无效' });
  return sendJSON(c.res, 200, {
    ok: true,
    store: { id: s.id, name: s.name },
    usage: '导入整段聊天记录：POST JSON，字段 buyer（买家账号）、messages[{role:customer|agent|system, kind:text|image|link, text, url, time}]',
    example: {
      buyer: '远***',
      channel: 'web_拼多多',
      messages: [
        { role: 'system', text: '[常见问题列表]', time: '2026-10-25 20:18:57' },
        { role: 'customer', kind: 'link', url: 'https://mobile.yangkeduo.com/goods.html?goods_id=964811899', time: '2026-10-25 20:19:01' },
        { role: 'agent', text: '在的哦', time: '2026-10-25 20:19:25' },
      ],
    },
  });
}, { auth: 'none' });
