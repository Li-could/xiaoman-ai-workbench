'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：bridge
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

route('POST', '/api/bridge/beat', async (c) => {
  const token = String(c.body.token || c.query.get('token') || '').trim();
  const s = inbox.storeByToken(token);
  if (!s) return sendJSON(c.res, 404, { error: '桥接令牌无效，请在店铺「消息接入」里复制最新地址' });
  const now = Date.now();
  const key = 'beat:' + secret.fingerprint(token);
  const prev = getSetting(s.tenant_id,key,{});
  setSetting(s.tenant_id,key, {
    storeId: s.id,
    tenantId: s.tenant_id,
    platform: String(c.body.platform || s.platform || '').slice(0, 40),
    page: String(c.body.page || prev.page || '').split(/[?#]/)[0].slice(0, 200),
    ua: String(c.req.headers['user-agent'] || '').slice(0, 200),
    lastBeat: now,
    beats: (prev.beats || 0) + 1,
    lastCaptureAt: Number(c.body.capturedAt || 0) || prev.lastCaptureAt || 0,
  });
  return sendJSON(c.res, 200, { ok: true, store: { id: s.id, name: s.name }, serverTime: now });
}, { auth: 'none' });

route('POST', '/api/bridge/replies', async (c) => {
  const token = String(c.body.token || c.query.get('token') || '').trim();
  const s = inbox.storeByToken(token);
  if (!s) return sendJSON(c.res, 404, { error: '桥接令牌无效' });
  const rows = bridgeOutbox.pending(s.id, Number(c.body.limit) || 10);
  return sendJSON(c.res, 200, {
    ok: true,
    replies: rows.map((r) => ({
      id: r.id, convId: r.conv_id, visitor: r.visitor_id,
      name: r.customer, text: r.text, at: r.created_at,
      lastCustomer: r.last_customer || '',
    })),
  });
}, { auth: 'none' });

route('POST', '/api/bridge/replies/ack', async (c) => {
  const token = String(c.body.token || c.query.get('token') || '').trim();
  const s = inbox.storeByToken(token);
  if (!s) return sendJSON(c.res, 404, { error: '桥接令牌无效' });
  const result = bridgeOutbox.ack(s.id, c.body.sent || [], c.body.failed || []);
  return sendJSON(c.res, 200, { ok: true, ...result });
}, { auth: 'none' });

route('POST', '/api/bridge/snapshot', async (c) => {
  const token = String(c.body.token || '').trim();
  const s = inbox.storeByToken(token);
  if (!s) return sendJSON(c.res, 404, { error: '桥接令牌无效' });
  const data = c.body.data || {};
  const raw = JSON.stringify({ at: nowISO(), store: s.name, data });
  try {
    fs.mkdirSync(SNAP_DIR, { recursive: true });
    fs.writeFileSync(path.join(SNAP_DIR, s.id + '.json'), raw);
  } catch (e) {
    return sendJSON(c.res, 500, { error: '诊断数据保存失败：' + e.message });
  }
  return sendJSON(c.res, 200, { ok: true, bytes: raw.length });
}, { auth: 'none' });
