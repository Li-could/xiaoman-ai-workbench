'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：overview
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

route('GET', '/api/overview', async (c) => {
  const t = c.tenant.id;
  const scope = scopedStoreIds(c.user); /* 子账号：只统计被授权的店铺 */
  const swConv = scopeWhere(scope, 'cv.store_id');
  const sw = scopeWhere(scope, 'store_id');
  const dash = !scope && process.env.NODE_ENV !== 'production' ? getSetting(t, 'dashboard', null) : null;
  const {total,used,remain} = require('../lib/billing').statement(t);
  const stores = all('SELECT * FROM stores WHERE tenant_id = ? ORDER BY sort ASC, rowid ASC', t)
    .filter((s) => !scope || scope.indexOf(String(s.id)) >= 0)
    .map((s) => {
    const conv = get('SELECT COUNT(*) AS n FROM conversations WHERE tenant_id = ? AND store_id = ?', t, s.id).n;
    const unread = get('SELECT COALESCE(SUM(unread),0) AS n FROM conversations WHERE tenant_id = ? AND store_id = ?', t, s.id).n;
    const msg = get(
      'SELECT COUNT(*) AS n FROM messages m JOIN conversations cv ON cv.id = m.conv_id WHERE cv.tenant_id = ? AND cv.store_id = ?',
      t, s.id
    ).n;
    const credRow = storeAuth.getRow(s.id);
    const cred = credRow ? storeAuth.resolve(credRow) : null;
    return {
      id: s.id, name: s.name, platform: s.platform, short: s.short, color: s.color,
      account: s.account, status: s.status, conversations: conv, unread, messages: msg,
      integration: cred ? {
        platform: cred.platform,
        authorized: Boolean(cred.session),
        auth_status: cred.authStatus,
        auth_error: cred.authError,
        shop_pic: cred.shopPic,
        seller_nick: cred.sellerNick,
        env: cred.env,
        last_sync_at: cred.lastSyncAt,
      } : null,
    };
  });
  /* ---------- 今日实时运营指标（全部来自真实表） ---------- */
  const d0 = new Date();
  d0.setHours(0, 0, 0, 0);
  const todayISO = d0.toISOString();

  const onlineStores = stores.filter((s) => s.status === 'active').length;
  const totalStores = stores.length;

  const todayInbound = get(
    `SELECT COUNT(*) AS n FROM conversations WHERE tenant_id = ?${sw.sql} AND created_at >= ?`, t, ...sw.params, todayISO
  ).n;
  const todayTransfer = get(
    `SELECT COUNT(*) AS n FROM conversations WHERE tenant_id = ?${sw.sql} AND transferred_at >= ?`, t, ...sw.params, todayISO
  ).n;
  const conversion = todayInbound ? Math.round((todayTransfer / todayInbound) * 1000) / 10 : 0;

  /* 昨日同期：用于计算真实的环比变化 */
  const y0 = new Date(d0.getTime() - 86400000);
  const yInbound = get(
    `SELECT COUNT(*) AS n FROM conversations WHERE tenant_id = ?${sw.sql} AND created_at >= ? AND created_at < ?`,
    t, ...sw.params, y0.toISOString(), todayISO
  ).n;
  const yTransfer = get(
    `SELECT COUNT(*) AS n FROM conversations WHERE tenant_id = ?${sw.sql} AND transferred_at >= ? AND transferred_at < ?`,
    t, ...sw.params, y0.toISOString(), todayISO
  ).n;
  const pct = (now, prev) => (prev ? Math.round(((now - prev) / prev) * 1000) / 10 : (now ? 100 : 0));

  /* 今日对话走势：按小时聚合（消息时间即会话发生时间） */
  const trendLabels = [];
  const trendValues = [];
  const nowHour = new Date().getHours();
  for (let h = 0; h <= nowHour; h++) {
    const hh = String(h).padStart(2, '0');
    const n = get(
      `SELECT COUNT(*) AS n FROM messages m
         JOIN conversations cv ON cv.id = m.conv_id
        WHERE cv.tenant_id = ?${swConv.sql} AND m.created_at >= ? AND m.time LIKE ?`,
      t, ...swConv.params, todayISO, hh + ':%'
    ).n;
    trendLabels.push(hh + ':00');
    trendValues.push(Number(n));
  }

  /* 对话 TOP 榜：按店铺消息量排序 */
  const topStores = stores
    .map((s) => ({ id: s.id, name: s.name, short: s.short, color: s.color, platform: s.platform, count: s.messages }))
    .filter((x) => x.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);

  const qcAvg = get('SELECT ROUND(AVG(score)) AS v FROM qc_reviews WHERE tenant_id = ?' + sw.sql, t, ...sw.params);
  const accuracy = qcAvg && qcAvg.v !== null && qcAvg.v !== undefined ? Number(qcAvg.v) : 0;

  /* 智能词库：账号级知识 / 店铺级知识（非商品）/ 商品级知识 */
  const lexAccount = get('SELECT COUNT(*) AS n FROM knowledge WHERE tenant_id = ?', t).n;
  const lexStore = get(
    "SELECT COUNT(*) AS n FROM store_knowledge WHERE tenant_id = ? AND type <> 'product'" + sw.sql, t, ...sw.params
  ).n;
  const lexProduct = get(
    "SELECT COUNT(*) AS n FROM store_knowledge WHERE tenant_id = ? AND type = 'product'" + sw.sql, t, ...sw.params
  ).n;

  return sendJSON(c.res, 200, {
    stores,
    quota: { total, used, remain },
    stats: {
      stores_online: onlineStores,
      stores_total: totalStores,
      today_inbound: Number(todayInbound),
      today_transfer: Number(todayTransfer),
      conversion,
      yesterday: { inbound: Number(yInbound), transfer: Number(yTransfer) },
      delta: {
        inbound: pct(Number(todayInbound), Number(yInbound)),
        transfer: pct(Number(todayTransfer), Number(yTransfer)),
      },
      accuracy,
      trend: { labels: trendLabels, values: trendValues },
      top_stores: topStores,
      lexicon: {
        account: Number(lexAccount),
        store: Number(lexStore),
        product: Number(lexProduct),
        total: Number(lexAccount) + Number(lexStore) + Number(lexProduct),
      },
    },
    kpis: (dash && dash.kpis) || [],
    pendingAlerts: get('SELECT COUNT(*) AS n FROM alerts WHERE tenant_id = ? AND handled = 0' + sw.sql, t, ...sw.params).n,
    pendingQc: get("SELECT COUNT(*) AS n FROM qc_reviews WHERE tenant_id = ? AND status = 'pending'" + sw.sql, t, ...sw.params).n,
    pendingTickets: get(`SELECT COUNT(*) AS n FROM tickets WHERE tenant_id = ?${sw.sql} AND status = 'pending'`, t, ...sw.params).n,
    unreadNotices: get('SELECT COUNT(*) AS n FROM notifications WHERE tenant_id = ? AND read = 0' + sw.sql, t, ...sw.params).n,
  });
});
