'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：connectors
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

route('GET', '/api/oauth/:platform/callback', async (c) => {
  const platformKey = connectors.normalize(c.params.platform);
  const back = (qs) => {
    c.res.writeHead(302, { Location: '/app?tab=stores&' + qs });
    c.res.end();
  };

  const oauthError = c.query.get('error');
  if (oauthError) {
    return back('connect=denied&msg=' + encodeURIComponent(c.query.get('error_description') || oauthError));
  }

  const storeId = secret.verifyState(c.query.get('state'));
  if (!storeId) return back('connect=fail&msg=' + encodeURIComponent('授权回调校验失败（state 无效或已过期），请重新发起授权'));

  const cred = storeAuth.getCred(storeId);
  if (!cred) return back('connect=fail&msg=' + encodeURIComponent('找不到该店铺的凭据记录'));

  const conn = connectors.get(platformKey);
  if (!conn) return back('connect=fail&msg=' + encodeURIComponent('平台适配器缺失：' + platformKey));

  const code = c.query.get('code');
  if (!code) return back('connect=fail&msg=' + encodeURIComponent('平台未返回 code'));

  const redirectUri = cred.redirectUri || callbackUrl(c, conn.key);
  const started = Date.now();
  try {
    const t = await conn.exchangeCode({
      appKey: cred.appKey, appSecret: cred.appSecret, code, redirectUri,
    });
    const now = Date.now();
    storeAuth.updateCred(storeId, {
      session: t.accessToken,
      refreshToken: t.refreshToken,
      tokenExpireAt: now + (t.expiresIn || 86400) * 1000,
      reExpireAt: now + (t.reExpiresIn || 0) * 1000,
      sellerUid: t.userId,
      sellerNick: t.userNick,
      authStatus: 'active',
      authError: '',
    });
    storeAuth.logCall({
      tenantId: cred.tenantId, storeId, platform: conn.key,
      method: 'oauth.authorization_code', ok: true, ms: Date.now() - started,
    });

    // 立刻用真实接口把店铺名 / 店标拉回来
    try {
      await sync.testConnection(storeId);
    } catch (e) {
      storeAuth.updateCred(storeId, { authError: ('授权成功但拉取店铺信息失败：' + e.message).slice(0, 500) });
    }

    return back('connect=ok&store=' + encodeURIComponent(storeId));
  } catch (e) {
    storeAuth.logCall({
      tenantId: cred.tenantId, storeId, platform: conn.key,
      method: 'oauth.authorization_code', ok: false, code: e.code, message: e.message, ms: Date.now() - started,
    });
    storeAuth.updateCred(storeId, {
      authStatus: 'error',
      authError: String(e.message).slice(0, 500),
    });
    return back('connect=fail&msg=' + encodeURIComponent(e.message));
  }
}, { auth: 'none' });

route('GET', '/api/connectors', async (c) => {
  return sendJSON(c.res, 200, { platforms: connectors.catalog() });
});

route('POST', '/api/connectors/:platform/probe', async (c) => {
  if (rateLimited('probe:' + c.tenant.id, 30)) return sendJSON(c.res, 429, { error: '验证过于频繁，请稍后再试' });
  const conn = connectors.get(c.params.platform);
  if (!conn) return sendJSON(c.res, 400, { error: '该平台暂未接入真实接口' });

  const appKey = String(c.body.appKey || '').trim();
  const appSecret = String(c.body.appSecret || '').trim();
  const env = String(c.body.env || 'prod') === 'sandbox' ? 'sandbox' : 'prod';
  if (!appKey || !appSecret) return sendJSON(c.res, 400, { error: 'AppKey 与 AppSecret 都要填' });

  const started = Date.now();
  const r = await conn.probeCredentials({ appKey, appSecret, env });
  storeAuth.logCall({
    tenantId: c.tenant.id, storeId: '', platform: conn.key,
    method: 'taobao.time.get', ok: r.ok, code: r.code, message: r.message, ms: Date.now() - started,
    detail: r.ok ? '' : JSON.stringify(r).slice(0, 500),
  });

  return sendJSON(c.res, 200, {
    ok: r.ok,
    credential_valid: r.ok,
    probe: r.ok ? { time: r.time, ms: r.ms } : null,
    errors: r.ok ? [] : [{ api: 'taobao.time.get', code: r.code, message: r.message, hint: r.hint, sub_code: r.sub_code }],
    note: r.ok
      ? '凭据有效。接下来保存并完成店铺授权，就能读取该店铺的真实订单与消息。'
      : '淘宝拒绝了这个凭据，请按提示核对后再试。',
  });
});
