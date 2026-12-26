'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：stores
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

route('GET', '/api/stores', async (c) => {
  const scope = scopedStoreIds(c.user);
  const rows = all('SELECT * FROM stores WHERE tenant_id = ? ORDER BY sort ASC, rowid ASC', c.tenant.id)
    .filter((s) => !scope || scope.indexOf(String(s.id)) >= 0);
  const allTotal = get('SELECT COUNT(*) AS n FROM stores WHERE tenant_id = ?', c.tenant.id).n;
  const platform = String(c.query.get('platform') || '').trim();
  const kw = String(c.query.get('q') || '').trim().toLowerCase();

  let list = rows;
  if (platform && platform !== '全部平台' && platform !== 'all') {
    list = list.filter((s) => String(s.platform) === platform);
  }
  if (kw) list = list.filter((s) => String(s.name).toLowerCase().indexOf(kw) >= 0);

  return sendJSON(c.res, 200, {
    stores: list.map((s) => ({ ...storeWithIntegration(s), stats: storeStats(c.tenant.id, s.id) })),
    total: list.length,
    all_total: scope ? rows.length : allTotal,
    supported: connectors.catalog(),
    platforms: Array.from(new Set(rows.map((s) => s.platform))),
  });
});

route('GET', '/api/stores/:id/detail', async (c) => {
  const scope = scopedStoreIds(c.user);
  const s = get('SELECT * FROM stores WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!s || (scope && scope.indexOf(String(s.id)) < 0)) return sendJSON(c.res, 404, { error: '店铺不存在' });

  const kw = String(c.query.get('q') || '').trim();
  let sql = 'SELECT * FROM shop_items WHERE tenant_id = ? AND store_id = ?';
  const args = [c.tenant.id, s.id];
  if (kw) { sql += ' AND (title LIKE ? OR num_iid LIKE ?)'; args.push('%' + kw + '%', '%' + kw + '%'); }
  sql += ' ORDER BY title ASC';

  /* 每个商品已被 AI 学进知识库多少条 */
  const kbMap = {};
  for (const r of all(
    "SELECT product_id, COUNT(*) AS n FROM store_knowledge WHERE tenant_id = ? AND store_id = ? AND type = 'product' GROUP BY product_id",
    c.tenant.id, s.id
  )) kbMap[r.product_id] = Number(r.n);

  const items = all(sql, ...args).map((r) => ({
    num_iid: r.num_iid,
    title: r.title || '',
    price: r.price || '',
    num: Number(r.num || 0),
    pic_url: r.pic_url || '',
    status: r.status || '',
    description: r.description || '',
    specs: r.specs || '',
    attrs: r.attrs || '',
    synced_at: r.synced_at || '',
    kb_count: kbMap[r.num_iid] || 0,
  }));

  return sendJSON(c.res, 200, {
    store: storeWithIntegration(s),
    stats: storeStats(c.tenant.id, s.id),
    items,
    total: items.length,
  });
});

route('POST', '/api/stores/:id/items', async (c) => {
  const s = get('SELECT * FROM stores WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!s) return sendJSON(c.res, 404, { error: '店铺不存在' });
  const b = c.body || {};
  const title = String(b.title || '').trim();
  if (!title) return sendJSON(c.res, 400, { error: '商品名称必填' });

  let numIid = String(b.num_iid || '').trim();
  if (!numIid) numIid = '9' + String(Date.now()).slice(-9) + String(Math.floor(Math.random() * 90) + 10);
  const exists = get('SELECT num_iid FROM shop_items WHERE num_iid = ? AND tenant_id = ?', numIid, c.tenant.id);
  if (exists) return sendJSON(c.res, 400, { error: '该商品 ID 已存在' });

  run(
    `INSERT INTO shop_items (num_iid,tenant_id,store_id,title,price,num,outer_id,pic_url,status,modified,description,specs,attrs,synced_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    numIid, c.tenant.id, s.id, title.slice(0, 500), String(b.price || ''), Number(b.num || 0), '',
    String(b.pic_url || ''), 'onsale', '', String(b.description || ''), String(b.specs || ''), String(b.attrs || ''), nowISO()
  );

  const learned = learnItemKnowledge(c.tenant.id, s.id, {
    num_iid: numIid, title, price: b.price, description: b.description, specs: b.specs, attrs: b.attrs,
  });
  audit(c.tenant.id, c.user, '新增商品', title, c.ip);
  return sendJSON(c.res, 200, { ok: true, num_iid: numIid, learned });
});

route('POST', '/api/stores', async (c) => {
  const platformRaw = String(c.body.platform || '').trim();
  const mode = String(c.body.mode || 'api') === 'web' ? 'web' : 'api';

  /* 先确定平台 key，再做权限校验（管理员可添加全部；子账号需有「可操作」权限且该平台在「可添加平台」列表） */
  let platKey = null, platName = platformRaw;
  if (mode === 'web') {
    const cat = platforms.get(platforms.normalize(platformRaw));
    if (!cat) return sendJSON(c.res, 400, { error: '未知平台：' + platformRaw });
    platKey = cat.key; platName = cat.name;
  } else {
    const conn = connectors.get(platformRaw);
    if (!conn) {
      return sendJSON(c.res, 400, {
        error: `平台「${platformRaw || '未选择'}」还没有接入开放平台 API。目前已完成真实 API 对接的是：` +
          connectors.catalog().map((x) => x.name).join('、'),
        unsupported_platform: true,
        supported: connectors.catalog().map((x) => x.name),
      });
    }
    platKey = conn.key; platName = conn.name;
  }

  if (c.user.role !== 'admin') {
    const pm = auth.parsePermissions(c.user.permissions);
    const allowed = (pm && pm.ops) ? (pm.platforms || []) : [];
    if (allowed.indexOf(platKey) < 0) {
      return sendJSON(c.res, 403, {
        error: `你没有被授权添加「${platName}」平台的店铺。请联系管理员在「子账号管理 → 编辑」中为该账号开通「可添加平台」权限。`,
        need_platform_perm: true, platform: platKey,
      });
    }
  }

  const cat = platforms.get(platforms.normalize(platformRaw));
  const conn = connectors.get(platformRaw);

  /* ---------- 网页登录模式（不接 API） ---------- */
  if (mode === 'web') {
    if (!cat) return sendJSON(c.res, 400, { error: '未知平台：' + platformRaw });
    const name = String(c.body.name || '').trim() || cat.name + '店铺';
    const id = uid('st');
    const maxSort = get('SELECT COALESCE(MAX(sort),0) AS m FROM stores WHERE tenant_id = ?', c.tenant.id);
    run(
      `INSERT INTO stores (id,tenant_id,name,platform,short,color,account,status,sort,created_at)
       VALUES (?,?,?,?,?,?,?,'active',?,?)`,
      id, c.tenant.id, name.slice(0, 160), cat.name, cat.short, cat.color,
      String(c.body.account || '网页登录').slice(0, 120), (maxSort.m || 0) + 1, nowISO()
    );
    audit(c.tenant.id, c.user, '新增店铺（网页登录）', name + ' / ' + cat.name, c.ip);
    return sendJSON(c.res, 200, {
      ok: true, id, mode: 'web',
      note: `${cat.name} 目前为网页登录登记：可以在线登录官方后台，但未接开放平台 API，` +
        '因此不会自动产生真实订单/消息数据。要接真实数据需申请该平台开放平台权限。',
    });
  }

  /* ---------- API 接入模式 ---------- */
  if (!conn) {
    return sendJSON(c.res, 400, {
      error: `平台「${platformRaw || '未选择'}」还没有接入开放平台 API。目前已完成真实 API 对接的是：` +
        connectors.catalog().map((x) => x.name).join('、'),
      unsupported_platform: true,
      supported: connectors.catalog().map((x) => x.name),
    });
  }

  const appKey = String(c.body.appKey || '').trim();
  const appSecret = String(c.body.appSecret || '').trim();
  if (!appKey || !appSecret) {
    return sendJSON(c.res, 400, {
      error: '真实接入需要开放平台应用的 AppKey 与 AppSecret。请到 ' + conn.docs + ' 创建应用后填写。',
      need_credentials: true,
    });
  }
  if (appKey.length < 6) return sendJSON(c.res, 400, { error: 'AppKey 格式不正确（一般为一串数字）' });
  if (appSecret.length < 8) return sendJSON(c.res, 400, { error: 'AppSecret 格式不正确（通常为 32 位）' });

  const env = String(c.body.env || 'prod') === 'sandbox' ? 'sandbox' : 'prod';
  const name = String(c.body.name || '').trim() || '待授权店铺';
  const color = String(c.body.color || '#FF5000');
  const redirectUri = callbackUrl(c, conn.key);
  const id = uid('st');

  run(
    `INSERT INTO stores (id,tenant_id,name,platform,short,color,account,status,sort,created_at)
     VALUES (?,?,?,?,?,?,?,'pending',?,?)`,
    id, c.tenant.id, name.slice(0, 160), conn.name, name.slice(0, 1) || '淘', color, '', 99, nowISO()
  );

  storeAuth.createCred({
    storeId: id, tenantId: c.tenant.id, platform: conn.key, env,
    appKey, appSecret, redirectUri, authStatus: 'pending',
  });

  const state = secret.signState(id);
  const authorizeUrl = conn.authorizeUrl({ appKey, redirectUri, state });

  audit(c.tenant.id, c.user, '新增店铺（待授权）', name + ' / ' + conn.name, c.ip);
  return sendJSON(c.res, 200, {
    ok: true,
    id,
    mode: 'api',
    authorize_url: authorizeUrl,
    redirect_uri: redirectUri,
    env,
    note: '请在打开的淘宝授权页完成登录授权，回调成功后店铺才会真正生效。',
  });
});

route('GET', '/api/stores/:id/integration', async (c) => {
  const s = get('SELECT * FROM stores WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!s) return sendJSON(c.res, 404, { error: '店铺不存在' });

  const row = storeAuth.getRow(s.id);
  if (!row) {
    /* 无平台 AppKey 时：若浏览器消息桥已绑定（有过心跳），视为「网页桥接」绑定态 */
    const ib = inbox.ensureInbox(s.id);
    const rec = getSetting(s.tenant_id,'beat:' + secret.fingerprint(ib.token),null);
    if (rec && rec.beats > 0) {
      const online = (Date.now() - rec.lastBeat) < 60000;
      return sendJSON(c.res, 200, {
        store: s,
        integration: {
          platform: 'bridge',
          env: '网页桥接',
          app_key: '—',
          authorized: true,
          auth_status: online ? '网页监听中' : '桥已绑定（当前离线）',
          auth_error: '',
          shop_id: '',
          seller_nick: rec.platform || '',
          shop_title: s.name,
          shop_pic: '',
          token_expired: false,
          last_sync_at: rec.lastCaptureAt ? new Date(rec.lastCaptureAt).toISOString() : null,
        },
        capabilities: [
          { key: 'message_in', name: '接收买家消息', desc: '扩展监听店铺后台聊天列表，实时推送到工作台' },
          { key: 'message_out', name: '回复回写平台', desc: 'AI/人工回复由扩展自动填入平台聊天框并发送' },
        ],
        stats: null,
        logs: [],
        hint: '',
      });
    }
    return sendJSON(c.res, 200, {
      store: s,
      integration: null,
      capabilities: connectors.catalog(),
      stats: null,
      logs: [],
      hint: '该店铺尚未绑定任何平台应用。没有开放平台 AppKey 时，可在下方「消息接收」里安装浏览器消息桥——本地登录店铺后台即可收发真实消息，无需 API。',
    });
  }

  const cred = storeAuth.resolve(row);
  const conn = connectors.get(cred.platform);
  const logs = all(
    'SELECT method,ok,code,message,ms,created_at FROM connector_logs WHERE store_id = ? ORDER BY seq DESC LIMIT 30',
    s.id
  );
  return sendJSON(c.res, 200, {
    store: s,
    integration: storeAuth.publicView(cred),
    capabilities: conn ? conn.CAPABILITIES : [],
    stats: sync.stats(s.id),
    logs,
    callback_url: callbackUrl(c, cred.platform),
  });
});

route('GET', '/api/stores/:id/authorize', async (c) => {
  const cred = storeAuth.getCred(c.params.id);
  if (!cred || cred.tenantId !== c.tenant.id) return sendJSON(c.res, 404, { error: '该店铺没有平台凭据' });
  const conn = connectors.get(cred.platform);
  if (!conn) return sendJSON(c.res, 400, { error: '平台暂不支持授权' });

  const redirectUri = callbackUrl(c, conn.key);
  storeAuth.updateCred(cred.storeId, { redirectUri });
  const state = secret.signState(cred.storeId);
  return sendJSON(c.res, 200, {
    authorize_url: conn.authorizeUrl({ appKey: cred.appKey, redirectUri, state }),
    redirect_uri: redirectUri,
    app_key: cred.appKey,
  });
});

route('POST', '/api/stores/:id/test', async (c) => {
  const s = get('SELECT * FROM stores WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!s) return sendJSON(c.res, 404, { error: '店铺不存在' });
  try {
    const r = await sync.testConnection(s.id);
    return sendJSON(c.res, 200, r);
  } catch (e) {
    return sendJSON(c.res, 400, {
      ok: false,
      error: e.message,
      code: e.code || '',
      hint: e.hint || '',
      sub_code: e.subCode || '',
    });
  }
});

route('POST', '/api/stores/:id/sync', async (c) => {
  const s = get('SELECT * FROM stores WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!s) return sendJSON(c.res, 404, { error: '店铺不存在' });
  if (!canManageStorePlatform(c, s.platform)) return sendJSON(c.res, 403, { error: `你没有「${s.platform}」平台的店铺管理权限，请联系管理员在「子账号管理 → 编辑 → 可添加平台」中开通` });
  if (!storeAuth.getRow(s.id)) return sendJSON(c.res, 400, { error: '该店铺未绑定平台应用，无法同步真实数据' });

  const scope = String(c.body.scope || 'all');
  const days = Math.min(90, Math.max(1, Number(c.body.days || 7)));
  try {
    let result;
    if (scope === 'all') result = await sync.syncAll(s.id, { days });
    else if (scope === 'shop') result = await sync.testConnection(s.id);
    else if (scope === 'orders') result = await sync.syncOrders(s.id, { days });
    else if (scope === 'refunds') result = await sync.syncRefunds(s.id);
    else if (scope === 'items') result = await sync.syncItems(s.id);
    else if (scope === 'messages') result = await sync.pullMessages(s.id, { quantity: Number(c.body.quantity || 100) });
    else return sendJSON(c.res, 400, { error: '未知的同步范围：' + scope });

    audit(c.tenant.id, c.user, '同步平台数据', `${s.name} / ${scope}`, c.ip);
    return sendJSON(c.res, 200, { ok: true, scope, result, stats: sync.stats(s.id) });
  } catch (e) {
    return sendJSON(c.res, 400, {
      ok: false, error: e.message, code: e.code || '', sub_code: e.subCode || '', hint: e.hint || '',
    });
  }
});

route('GET', '/api/stores/:id/inbox', async (c) => {
  const s = get('SELECT * FROM stores WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!s) return sendJSON(c.res, 404, { error: '店铺不存在' });
  return sendJSON(c.res, 200, {
    ok: true,
    store: { id: s.id, name: s.name },
    inbox: inboxViewFor(c, s),
    stats: {
      conversations: get('SELECT COUNT(*) AS n FROM conversations WHERE store_id = ?', s.id).n,
      today: get(
        'SELECT COUNT(*) AS n FROM conversations WHERE store_id = ? AND created_at >= ?',
        s.id, new Date(Date.now() - 86400000).toISOString()
      ).n,
      messages_24h: get(
        'SELECT COUNT(*) AS n FROM messages WHERE tenant_id = ? AND conv_id IN (SELECT id FROM conversations WHERE store_id = ?) AND created_at >= ?',
        c.tenant.id, s.id, new Date(Date.now() - 86400000).toISOString()
      ).n,
    },
  });
});

route('POST', '/api/stores/:id/inbox', async (c) => {
  const s = get('SELECT * FROM stores WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!s) return sendJSON(c.res, 404, { error: '店铺不存在' });
  const patch = {};
  if (c.body.ai !== undefined) patch.inbox_ai = c.body.ai ? 1 : 0;
  if (c.body.welcome !== undefined) patch.inbox_welcome = String(c.body.welcome).slice(0, 200);
  if (!Object.keys(patch).length) return sendJSON(c.res, 400, { error: '没有需要修改的配置' });
  const sets = Object.keys(patch).map((k) => `${k} = ?`).join(', ');
  run(`UPDATE stores SET ${sets} WHERE id = ?`, ...Object.values(patch), s.id);
  audit(c.tenant.id, c.user, '配置消息接入口', `${s.name} / AI首响:${c.body.ai ? '开' : '关'}`, c.ip);
  return sendJSON(c.res, 200, { ok: true, inbox: inboxViewFor(c, get('SELECT * FROM stores WHERE id = ?', s.id)) });
});

route('POST', '/api/stores/:id/inbox/reset', async (c) => {
  if (c.user.role !== 'admin') return sendJSON(c.res, 403, { error: '仅管理员可重置' });
  const s = get('SELECT * FROM stores WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!s) return sendJSON(c.res, 404, { error: '店铺不存在' });
  run('UPDATE stores SET inbox_token = ? WHERE id = ?', 'ik_' + require('crypto').randomBytes(16).toString('hex'), s.id);
  audit(c.tenant.id, c.user, '重置消息接入令牌', s.name, c.ip);
  return sendJSON(c.res, 200, { ok: true, inbox: inboxViewFor(c, get('SELECT * FROM stores WHERE id = ?', s.id)) });
});

route('POST', '/api/stores/:id/tmc/subscribe', async (c) => {
  const s = get('SELECT * FROM stores WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!s) return sendJSON(c.res, 404, { error: '店铺不存在' });
  const cred = storeAuth.getCred(s.id);
  if (!cred) return sendJSON(c.res, 400, { error: '该店铺未绑定平台应用，无法订阅平台消息' });
  if (!cred.session) return sendJSON(c.res, 400, { error: '店铺尚未授权，请先完成授权再订阅消息' });
  const conn = connectors.get(cred.platform);
  if (!conn || !conn.tmcUserPermit) return sendJSON(c.res, 400, { error: '该平台不支持消息订阅' });

  const raw = c.body.topics;
  const topics = Array.isArray(raw) && raw.length
    ? raw.map((x) => String(x).trim()).filter(Boolean)
    : DEFAULT_TMC_TOPICS;

  try {
    const args = await storeAuth.connArgs(cred);
    const r = await conn.tmcUserPermit(args, { topics });
    storeAuth.logCall({
      tenantId: c.tenant.id, storeId: s.id, platform: cred.platform,
      method: 'taobao.tmc.user.permit', ok: true, code: 'topics:' + topics.length, ms: r.ms || 0,
    });
    audit(c.tenant.id, c.user, '订阅平台消息', `${s.name} / ${topics.length} 个 topic`, c.ip);
    return sendJSON(c.res, 200, { ok: true, topics, result: r.data, request_id: r.requestId });
  } catch (e) {
    storeAuth.logCall({
      tenantId: c.tenant.id, storeId: s.id, platform: cred.platform,
      method: 'taobao.tmc.user.permit', ok: false, code: e.code, message: e.message,
    });
    return sendJSON(c.res, 400, {
      ok: false, error: e.message, code: e.code || '', sub_code: e.subCode || '', hint: e.hint || '',
    });
  }
});

route('GET', '/api/stores/:id/tmc/topics', async (c) => {
  const s = get('SELECT * FROM stores WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!s) return sendJSON(c.res, 404, { error: '店铺不存在' });
  const cred = storeAuth.getCred(s.id);
  if (!cred || !cred.session) return sendJSON(c.res, 200, { ok: true, topics: [], note: '店铺尚未授权' });
  const conn = connectors.get(cred.platform);
  if (!conn || !conn.tmcUserGet) return sendJSON(c.res, 200, { ok: true, topics: [] });
  try {
    const args = await storeAuth.connArgs(cred);
    const r = await conn.tmcUserGet(args);
    const d = (r.data && (r.data.topics || r.data)) || {};
    const list = Array.isArray(d) ? d : (d.topic || d.topics || []);
    return sendJSON(c.res, 200, {
      ok: true,
      topics: (Array.isArray(list) ? list : [list]).map((t) => (typeof t === 'string' ? t : (t && t.topic_name) || '')).filter(Boolean),
    });
  } catch (e) {
    return sendJSON(c.res, 400, { ok: false, error: e.message, code: e.code || '', hint: e.hint || '' });
  }
});

route('GET', '/api/stores/:id/inbox-diagnosis', async (c) => {
  const s = get('SELECT * FROM stores WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!s) return sendJSON(c.res, 404, { error: '店铺不存在' });

  const ib = inbox.ensureInbox(s.id);
  const cred = storeAuth.getCred(s.id);
  const pollMs = Number(process.env.TMC_POLL_MS === undefined ? 60000 : process.env.TMC_POLL_MS);
  const since24 = new Date(Date.now() - 86400000).toISOString();

  const convCount = get('SELECT COUNT(*) AS n FROM conversations WHERE store_id = ?', s.id).n;
  const conv24 = get('SELECT COUNT(*) AS n FROM conversations WHERE store_id = ? AND created_at >= ?', s.id, since24).n;
  const msg24 = get(
    'SELECT COUNT(*) AS n FROM messages WHERE tenant_id = ? AND conv_id IN (SELECT id FROM conversations WHERE store_id = ?) AND created_at >= ?',
    c.tenant.id, s.id, since24
  ).n;
  const lastTmc = get('SELECT MAX(created_at) AS m FROM tmc_messages WHERE store_id = ?', s.id);
  const logs = all(
    "SELECT method,ok,code,message,created_at FROM connector_logs WHERE store_id = ? AND method LIKE '%tmc%' ORDER BY seq DESC LIMIT 5",
    s.id
  );

  const issues = [];
  if (!cred) {
    issues.push({
      level: 'block', title: '店铺未绑定平台应用',
      detail: '这个店铺是历史/示例数据，没有 AppKey，平台消息不可能进来。',
      fix: '重新添加店铺并填写开放平台 AppKey / AppSecret，完成授权。',
    });
  } else if (!cred.session) {
    issues.push({
      level: 'block', title: '店铺尚未授权',
      detail: 'AppKey 已登记，但没有卖家授权（session），平台不会向本应用推送任何消息。',
      fix: '点「重新授权」用卖家账号登录并同意授权。',
    });
  } else {
    if (cred.authStatus !== 'active') {
      issues.push({
        level: 'warn', title: '授权状态异常：' + cred.authStatus,
        detail: String(cred.authError || '最近一次接口调用失败').slice(0, 300),
        fix: '按错误提示处理（常见：接口权限未申请 / 应用未上线 / token 过期需重新授权）。',
      });
    }
    if (!pollMs || pollMs < 5000) {
      issues.push({
        level: 'block', title: '平台消息轮询已关闭',
        detail: 'TMC_POLL_MS = ' + pollMs + '，系统不会主动去拉平台消息。',
        fix: '在 .env 里设置 TMC_POLL_MS=60000 并重启服务。',
      });
    }
    if (!msg24 && !conv24) {
      issues.push({
        level: 'warn', title: '近 24 小时没有收到任何消息',
        detail: '常见原因有三个：① 开放平台还没订阅 topic；② 该店铺当天没有真实交易/退款事件；③ 接口权限未审批。',
        fix: '点「订阅平台消息」一键开通 topic，再到店铺后台真实下单或申请退款验证。',
      });
    }
    issues.push({
      level: 'info', title: '买家聊天消息受平台限制',
      detail: '淘宝/天猫的买家聊天（旺旺/千牛 IM）不在开放平台公开接口内，个人/自用型应用拿不到，需服务市场签约客服能力。',
      fix: '用本店铺的「在线咨询链接」承接买家咨询：任何人打开链接发消息都会实时进入工作台。',
    });
  }

  const failed = logs.filter((l) => !l.ok);
  if (failed.length) {
    issues.push({
      level: 'warn', title: '最近有失败的平台消息调用',
      detail: failed.map((l) => `[${l.code || ''}] ${l.method} ${String(l.message || '').slice(0, 120)}`).join(' | '),
      fix: '到开放平台核对消息服务权限与 topic 订阅状态。',
    });
  }

  return sendJSON(c.res, 200, {
    ok: true,
    store: { id: s.id, name: s.name, platform: s.platform },
    inbox: inboxViewFor(c, s),
    platform: {
      bound: Boolean(cred),
      authorized: Boolean(cred && cred.session),
      auth_status: cred ? cred.authStatus : 'none',
      tmc_group: cred ? cred.tmcGroup : '',
      last_sync_at: cred ? cred.lastSyncAt : null,
      polling_ms: pollMs,
      last_tmc_at: lastTmc ? lastTmc.m : null,
    },
    recent: { conversations: convCount, conversations_24h: conv24, messages_24h: msg24 },
    logs,
    issues,
  });
});

route('GET', '/api/stores/:id/snapshot', async (c) => {
  const s = get('SELECT * FROM stores WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!s) return sendJSON(c.res, 404, { error: '店铺不存在' });
  const f = path.join(SNAP_DIR, s.id + '.json');
  if (!fs.existsSync(f)) return sendJSON(c.res, 404, { error: '还没有收到诊断数据，请在扩展弹窗点「上传页面诊断」' });
  let snap = null;
  try { snap = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return sendJSON(c.res, 500, { error: '诊断数据损坏' }); }
  return sendJSON(c.res, 200, { ok: true, snapshot: snap });
});

route('GET', '/api/stores/:id/bridge', async (c) => {
  const s = get('SELECT * FROM stores WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!s) return sendJSON(c.res, 404, { error: '店铺不存在' });
  const ib = inbox.ensureInbox(s.id);
  const rec = getSetting(s.tenant_id,'beat:' + secret.fingerprint(ib.token),null);
  const now = Date.now();
  const online = Boolean(rec && (now - rec.lastBeat) < 65000);
  return sendJSON(c.res, 200, {
    ok: true,
    online,
    last_beat_at: rec ? new Date(rec.lastBeat).toISOString() : null,
    beats: rec ? rec.beats : 0,
    last_capture_at: rec && rec.lastCaptureAt ? new Date(rec.lastCaptureAt).toISOString() : null,
    platform: rec ? rec.platform : '',
    page: rec ? rec.page : '',
    hook_url: baseUrl(c) + '/api/hooks/inbox/' + ib.token,
    beat_url: baseUrl(c) + '/api/bridge/beat',
  });
});

route('GET', '/api/stores/:id/notify-rules', async (c) => {
  const s = get('SELECT * FROM stores WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!s) return sendJSON(c.res, 404, { error: '店铺不存在' });
  const groups = all('SELECT id,name FROM notify_groups WHERE tenant_id = ? ORDER BY created_at ASC', c.tenant.id);
  return sendJSON(c.res, 200, {
    rules: rulesOf(c.tenant.id, s.id),
    groups: groups.map((g) => ({ id: g.id, name: g.name })),
    stats: storeStats(c.tenant.id, s.id),
  });
});

route('PUT', '/api/stores/:id/notify-rules', async (c) => {
  const s = get('SELECT * FROM stores WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!s) return sendJSON(c.res, 404, { error: '店铺不存在' });
  const rules = Array.isArray((c.body || {}).rules) ? c.body.rules : [];

  run('DELETE FROM store_notify_rules WHERE tenant_id = ? AND store_id = ?', c.tenant.id, s.id);
  rules.forEach((r, i) => {
    run(
      'INSERT INTO store_notify_rules (id,tenant_id,store_id,seq,group_name,keywords,created_at) VALUES (?,?,?,?,?,?,?)',
      uid('nr'), c.tenant.id, s.id, i,
      String(r.group_name || ''), JSON.stringify(Array.isArray(r.keywords) ? r.keywords : []),
      nowISO()
    );
  });
  audit(c.tenant.id, c.user, '更新通知群规则', `${s.name} / ${rules.length} 条`, c.ip);
  return sendJSON(c.res, 200, { ok: true, rules: rulesOf(c.tenant.id, s.id) });
});

route('POST', '/api/stores/:id/reset-stats', async (c) => {
  const s = get('SELECT * FROM stores WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!s) return sendJSON(c.res, 404, { error: '店铺不存在' });
  run("UPDATE conversations SET transferred_at = '' WHERE tenant_id = ? AND store_id = ?", c.tenant.id, s.id);
  audit(c.tenant.id, c.user, '清空店铺统计', s.name, c.ip);
  return sendJSON(c.res, 200, { ok: true, stats: storeStats(c.tenant.id, s.id) });
});

route('GET', '/api/platforms', async (c) => {
  const allowed = allowedPlatforms(c.user);
  return sendJSON(c.res, 200, {
    platforms: platforms.PLATFORMS.map((p) => ({
      key: p.key, name: p.name, short: p.short, color: p.color,
      login_url: p.loginUrl, backend_url: p.backendUrl,
      api: p.api, api_note: p.apiNote,
      embed: p.embed !== false, embed_note: p.embedNote || '',
      addable: allowed === null || allowed.indexOf(p.key) >= 0,
    })),
  });
});

route('GET', '/api/stores/:id/settings', async (c) => {
  const s = storeOf(c);
  if (!s) return sendJSON(c.res, 404, { error: '店铺不存在' });
  const saved = getSetting(c.tenant.id, 'storecfg:' + s.id, {});
  return sendJSON(c.res, 200, { store: storeWithIntegration(s), settings: { ...DEFAULT_STORE_CFG, ...saved } });
});

route('PUT', '/api/stores/:id/settings', async (c) => {
  const s = storeOf(c);
  if (!s) return sendJSON(c.res, 404, { error: '店铺不存在' });
  const saved = getSetting(c.tenant.id, 'storecfg:' + s.id, {});
  const next = { ...DEFAULT_STORE_CFG, ...saved, ...(c.body || {}) };
  /* 只接受已知字段，避免脏数据无限膨胀 */
  const clean = {};
  for (const k of Object.keys(DEFAULT_STORE_CFG)) {
    if (next[k] !== undefined) clean[k] = next[k];
  }
  setSetting(c.tenant.id, 'storecfg:' + s.id, clean);
  return sendJSON(c.res, 200, { ok: true, settings: clean });
});

route('GET', '/api/stores/:id/knowledge', async (c) => {
  const s = storeOf(c);
  if (!s) return sendJSON(c.res, 404, { error: '店铺不存在' });
  let sql = 'SELECT * FROM store_knowledge WHERE tenant_id = ? AND store_id = ?';
  const args = [c.tenant.id, s.id];
  const type = String(c.query.get('type') || '');
  if (type && type !== 'all') { sql += ' AND type = ?'; args.push(type); }
  const kw = String(c.query.get('q') || '').trim();
  if (kw) { sql += ' AND (question LIKE ? OR answer LIKE ? OR product_id LIKE ?)'; args.push(`%${kw}%`, `%${kw}%`, `%${kw}%`); }
  sql += ' ORDER BY created_at DESC, id DESC LIMIT 500';
  const rows = all(sql, ...args);
  return sendJSON(c.res, 200, {
    items: rows.map((r) => ({
      id: r.id, type: r.type, typeLabel: KB_TYPE_LABEL[r.type] || r.type,
      productId: r.product_id, question: r.question, answer: r.answer,
      status: r.status, createdAt: r.created_at,
    })),
    types: Object.keys(KB_TYPE_LABEL).map((k) => ({ key: k, label: KB_TYPE_LABEL[k] })),
  });
});

route('POST', '/api/stores/:id/knowledge/import', async (c) => {
  const s = storeOf(c);
  if (!s) return sendJSON(c.res, 404, { error: '店铺不存在' });
  const rows = Array.isArray(c.body.rows) ? c.body.rows : [];
  if (!rows.length) return sendJSON(c.res, 400, { error: '没有可导入的行' });
  if (rows.length > 2000) return sendJSON(c.res, 400, { error: '单次最多导入 2000 行' });

  const type = String(c.body.type || 'product');
  const replace = Boolean(c.body.replace);
  if (replace) run('DELETE FROM store_knowledge WHERE tenant_id = ? AND store_id = ? AND type = ?', c.tenant.id, s.id, type);

  let ok = 0;
  const skipped = [];
  for (const r of rows) {
    const question = String(r.question || '').trim();
    const answer = String(r.answer || '').trim();
    if (!question || !answer) { skipped.push(r); continue; }
    run(
      'INSERT INTO store_knowledge (id,tenant_id,store_id,type,product_id,material_id,question,answer,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      uid('sk'), c.tenant.id, s.id, type,
      String(r.product_id || r.productId || '').slice(0, 80), String(r.material_id || '').slice(0, 64),
      question.slice(0, 500), answer.slice(0, 20000), 'off', nowISO()
    );
    ok += 1;
  }
  audit(c.tenant.id, c.user, '导入店铺知识', `${s.name} / ${ok} 条`, c.ip);
  return sendJSON(c.res, 200, { ok: true, imported: ok, skipped: skipped.length });
});

route('POST', '/api/stores/:id/knowledge', async (c) => {
  const s = storeOf(c);
  if (!s) return sendJSON(c.res, 404, { error: '店铺不存在' });
  const question = String(c.body.question || '').trim();
  const answer = String(c.body.answer || '').trim();
  if (!question || !answer) return sendJSON(c.res, 400, { error: '问题与答案都要填写' });
  const id = uid('sk');
  run(
    'INSERT INTO store_knowledge (id,tenant_id,store_id,type,product_id,material_id,question,answer,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    id, c.tenant.id, s.id, String(c.body.type || 'product'), String(c.body.productId || '').slice(0, 80), String(c.body.materialId || '').slice(0, 64),
    question.slice(0, 500), answer.slice(0, 20000), 'off', nowISO()
  );
  return sendJSON(c.res, 200, { ok: true, id });
});

route('PUT', '/api/stores/:id', async (c) => {
  const s = get('SELECT * FROM stores WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!s) return sendJSON(c.res, 404, { error: '店铺不存在' });
  if (!canManageStorePlatform(c, s.platform)) return sendJSON(c.res, 403, { error: '仅管理员或被授权该平台的子账号可管理店铺' });
  run('UPDATE stores SET name = ?, platform = ?, account = ?, status = ? WHERE id = ?',
    String(c.body.name || s.name), String(c.body.platform || s.platform),
    String(c.body.account ?? s.account), String(c.body.status || s.status), s.id);
  audit(c.tenant.id, c.user, '修改店铺', s.name, c.ip);
  return sendJSON(c.res, 200, { ok: true });
});

route('DELETE', '/api/stores/:id', async (c) => {
  const s = get('SELECT * FROM stores WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!s) return sendJSON(c.res, 404, { error: '店铺不存在' });
  if (!canManageStorePlatform(c, s.platform)) return sendJSON(c.res, 403, { error: '仅管理员或被授权该平台的子账号可管理店铺' });
  storeAuth.deleteCred(c.params.id);
  run('DELETE FROM stores WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  audit(c.tenant.id, c.user, '删除店铺', c.params.id, c.ip);
  return sendJSON(c.res, 200, { ok: true });
});
