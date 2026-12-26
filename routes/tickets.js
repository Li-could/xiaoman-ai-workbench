'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：tickets
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

route('POST', '/api/tickets/:id/status', async (c) => {
  const status = ['pending', 'processing', 'done'].includes(c.body.status) ? c.body.status : null;
  if (!status) return sendJSON(c.res, 400, { error: '状态不合法' });
  const t = get('SELECT * FROM tickets WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!t) return sendJSON(c.res, 404, { error: '工单不存在' });
  const _scope = scopedStoreIds(c.user);
  if (_scope && _scope.indexOf(String(t.store_id)) < 0) {
    return sendJSON(c.res, 403, { error: '该工单所属店铺不在你的授权范围内' });
  }
  if (status === t.status) return sendJSON(c.res, 200, { ok: true, ...require('../lib/service').sla(t, require('../lib/service').policy(c.tenant.id)) });
  const updated = nowISO();
  const service = require('../lib/service');
  const result = service.sla({ ...t, status, updated_at: updated },service.policy(c.tenant.id));
  run('UPDATE tickets SET status = ?, updated_at = ?, due_at=? WHERE id = ?', status, updated, result.dueAt, t.id);
  run('INSERT INTO ticket_events (tenant_id,ticket_id,time,text,actor) VALUES (?,?,?,?,?)',
    c.tenant.id, t.id, '今天 ' + nowHM(),
    '状态更新为「' + { pending: '待处理', processing: '处理中', done: '已完成' }[status] + '」',
    c.user.name);
  return sendJSON(c.res, 200, { ok: true, ...result });
});

route('POST', '/api/tickets/:id/events', async (c) => {
  const text = String(c.body.text || '').slice(0, 500).trim();
  if (!text) return sendJSON(c.res, 400, { error: '内容为空' });
  const _tk = get('SELECT * FROM tickets WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!_tk) return sendJSON(c.res, 404, { error: '工单不存在' });
  if (_tk) {
    const _scope = scopedStoreIds(c.user);
    if (_scope && _scope.indexOf(String(_tk.store_id)) < 0) {
      return sendJSON(c.res, 403, { error: '该工单所属店铺不在你的授权范围内' });
    }
  }
  run('INSERT INTO ticket_events (tenant_id,ticket_id,time,text,actor) VALUES (?,?,?,?,?)',
    c.tenant.id, c.params.id, '今天 ' + nowHM(), text, c.user.name);
  return sendJSON(c.res, 200, { ok: true });
});
