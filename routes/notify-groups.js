'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：notify-groups
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

route('GET', '/api/notify-groups', async (c) => {
  const kw = String(c.query.get('q') || '').trim().toLowerCase();
  let rows = all('SELECT * FROM notify_groups WHERE tenant_id = ? ORDER BY created_at ASC', c.tenant.id);
  if (kw) rows = rows.filter((r) => String(r.name).toLowerCase().indexOf(kw) >= 0);
  return sendJSON(c.res, 200, {
    items: rows.map((r) => ({
      id: r.id, name: r.name, channel: r.channel || 'wecom',
      chat_id: r.chat_id || '', webhookSet: !!r.webhook_url,
      notify_count: Number(r.notify_count || 0),
      status: r.status || 'pending', last_notify_at: r.last_notify_at || '',
      created_at: r.created_at,
    })),
    total: rows.length,
  });
});

route('POST', '/api/notify-groups', async (c) => {
  const name = String((c.body || {}).name || '').trim();
  if (!name) return sendJSON(c.res, 400, { error: '请填写通知群名称' });
  const channel = String((c.body || {}).channel || 'wecom');
  if (!['wecom', 'dingtalk', 'feishu'].includes(channel)) return sendJSON(c.res, 400, { error: '不支持的群类型' });
  const webhook_url = String((c.body || {}).webhook_url || '').trim();
  if (!/^https?:\/\//i.test(webhook_url)) {
    return sendJSON(c.res, 400, { error: '请填写以 http(s):// 开头的群机器人 Webhook 地址' });
  }
  const id = uid('ng');
  run(
    'INSERT INTO notify_groups (id,tenant_id,name,channel,chat_id,webhook_url,notify_count,status,last_notify_at,created_at) VALUES (?,?,?,?,?,?,0,?,?,?)',
    id, c.tenant.id, name, channel, '', webhook_url, 'pending', '', nowISO()
  );
  audit(c.tenant.id, c.user, '新增通知群', name + '（' + channel + '）', c.ip);
  return sendJSON(c.res, 200, { ok: true, id, name, channel, status: 'pending' });
});

route('POST', '/api/notify-groups/:id/test', async (c) => {
  const g = get('SELECT * FROM notify_groups WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!g) return sendJSON(c.res, 404, { error: '通知群不存在' });
  try {
    await notifyPush.testGroup(c.tenant.id, g.id);
    return sendJSON(c.res, 200, { ok: true, status: 'active' });
  } catch (e) {
    return sendJSON(c.res, 200, { ok: false, status: 'error', error: e.message });
  }
});

route('DELETE', '/api/notify-groups/:id', async (c) => {
  const row = get('SELECT * FROM notify_groups WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!row) return sendJSON(c.res, 404, { error: '通知群不存在' });
  run('DELETE FROM notify_groups WHERE id = ? AND tenant_id = ?', row.id, c.tenant.id);
  run('DELETE FROM store_notify_rules WHERE tenant_id = ? AND group_name = ?', c.tenant.id, row.name);
  audit(c.tenant.id, c.user, '删除通知群', row.name, c.ip);
  return sendJSON(c.res, 200, { ok: true });
});
