'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：misc
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, allAsync, loadConversationsAsync, loadTicketsAsync, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

route('GET', '/api/bootstrap', async (c) => {
  const t = c.tenant.id;
  const can = key => require('../lib/access').visible(c.user,key);
  const scope = scopedStoreIds(c.user); /* 子账号只能看到被勾选的「可接管店铺」 */
  /* 生产高并发：六大读操作相互独立，全异步并行（P1-⑤ 方案 B 热路径）。
     原来串行 6 段查询每段都阻塞事件循环，并行后总耗时≈最长一段。 */
  const [storeRows, conversations, tickets, knowledgeRows, quickRows, agents] = await Promise.all([
    allAsync('SELECT * FROM stores WHERE tenant_id = ? ORDER BY sort ASC, rowid ASC', t),
    can('inbox') ? loadConversationsAsync(t,scope) : [],
    can('aftersales') ? loadTicketsAsync(t,scope) : [],
    allAsync('SELECT * FROM knowledge WHERE tenant_id = ? ORDER BY rowid ASC', t),
    allAsync('SELECT * FROM quick_replies WHERE tenant_id = ? ORDER BY sort ASC', t),
    allAsync("SELECT id,name,role,status,tenant_id,store_ids,permissions FROM users WHERE tenant_id = ? AND status='active' ORDER BY rowid ASC", t),
  ]);
  const stores = storeRows
    .filter((s) => !scope || scope.indexOf(String(s.id)) >= 0)
    .map((s) => {
      /* 对外消息接入口：每个店铺都有，买家从这里发消息就能进工作台 */
      let box = null;
      try {
        const ib = inbox.ensureInbox(s.id);
        box = { code: ib.code, url: '/c/' + ib.code, ai: ib.ai, welcome: ib.welcome };
      } catch (e) { box = null; }
      return { id: s.id, name: s.name, platform: s.platform, short: s.short, color: s.color, account: s.account, status: s.status, inbox: box };
    });
  const knowledge = knowledgeRows
    .map((k) => ({ id: k.id, q: k.q, a: k.a, materialId: k.material_id || '' }));
  const quickReplies = quickRows.map((q) => q.text);
  const cfg = llm.getAiConfig(t);
  let dash = getSetting(t, 'dashboard', null);
  /* 看板里的店铺排行 / 平台分布也只保留授权范围内的店铺 */
  if (dash && scope) {
    const allowedPlatforms = new Set(stores.map((s) => String(s.platform)));
    dash = {
      ...dash,
      storeRanking: (dash.storeRanking || []).filter((r) => scope.indexOf(String(r.storeId)) >= 0),
      platformDist: (dash.platformDist || []).filter((p) => allowedPlatforms.has(String(p.name))),
    };
  }

  return sendJSON(c.res, 200, {
    user: auth.safeUser(c.user, c.tenant),
    tenant: { id: c.tenant.id, name: c.tenant.name },
    brand: { name: '小满AI', product: '电商客服工作台', version: require('../package.json').version },
    stores, conversations, tickets, knowledge: can('knowledge') ? knowledge : [], quickReplies: can('inbox') ? quickReplies : [],
    dashboard: can('dashboard') && !scope && process.env.NODE_ENV !== 'production' ? dash : null,
    ai: llm.publicAi(cfg),
    team: (!can('inbox') ? [] : agents).map((a) => ({ id: a.id, name: a.name, role: a.role,
      eligibleStores: storeRows.filter(s => (!scope || scope.includes(s.id)) && require('../lib/service').eligible(a,s)).map(s => s.id) })),
    feedSince: c.startedAt, production: process.env.NODE_ENV === 'production',
  });
});

route('GET', '/api/img', async (c) => {
  const raw = String(c.query.get('u') || '');
  let u;
  try { u = new URL(raw); } catch (e) { return sendJSON(c.res, 400, { error: '图片地址无效' }); }
  if (!/^https?:$/.test(u.protocol)) return sendJSON(c.res, 400, { error: '只支持 http/https' });
  if (!IMG_HOSTS.some((re) => re.test(u.hostname))) {
    return sendJSON(c.res, 403, { error: '该域名不在图片代理白名单内：' + u.hostname });
  }
  try {
    const r = await fetch(u.toString(), {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36',
        Referer: u.origin + '/',
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      },
      redirect: 'error', signal: AbortSignal.timeout(9000),
    });
    if (!r.ok) return sendJSON(c.res, 502, { error: '图片源返回 ' + r.status });
    if (!/^image\/(png|jpeg|gif|webp|avif)(;|$)/i.test(r.headers.get('content-type') || '')) return sendJSON(c.res,415,{error:'不是受支持的图片'});
    const chunks = [];
    let total = 0;
    for await (const chunk of r.body) {
      total += chunk.length;
      if (total > 8388608) return sendJSON(c.res,413,{error:'图片过大'});
      chunks.push(chunk);
    }
    const buf = Buffer.concat(chunks);
    if (!buf.length) return sendJSON(c.res, 502, { error: '图片为空' });
    if (buf.length > 8 * 1024 * 1024) return sendJSON(c.res, 413, { error: '图片过大' });
    c.res.writeHead(200, {
      'Content-Type': r.headers.get('content-type') || 'image/jpeg',
      'Content-Length': buf.length,
      'Cache-Control': 'public, max-age=86400',
    });
    c.res.end(buf);
  } catch (e) {
    return sendJSON(c.res, 502, { error: '图片拉取失败：' + String(e.message || e) });
  }
}, { auth: 'none' });
