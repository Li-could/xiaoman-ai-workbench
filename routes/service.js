'use strict';
const { route, sendJSON, scopedStoreIds, scopeWhere, audit, all, get, run, nowISO, setSetting, dbm } = require('../lib/route-context');
const service = require('../lib/service');
const webhook = require('../lib/webhook');

route('GET', '/api/service/policy', c => sendJSON(c.res, 200, service.policy(c.tenant.id)), { auth: 'admin' });
route('PUT', '/api/service/policy', c => {
  const { high, normal, low, words } = c.body;
  if (![high,normal,low].every(n => Number.isInteger(n) && n >= 1 && n <= 720) ||
      !Array.isArray(words) || words.length > 100 || words.some(w => typeof w !== 'string' || !w.trim() || w.length > 32)) {
    return sendJSON(c.res, 400, { error: '时限须为 1 至 720 个整小时，最多 100 个敏感词，每个 1 至 32 字' });
  }
  const rules = { high, normal, low, words: [...new Set(words.map(w => w.trim()))] };
  setSetting(c.tenant.id, 'service-policy', rules);
  audit(c.tenant.id, c.user, '调整工单时限与敏感词', rules.words.length + ' 个词', c.ip);
  sendJSON(c.res, 200, rules);
}, { auth: 'admin' });

route('POST', '/api/conversations/:id/assign', c => {
  const t = c.tenant.id;
  const conv = get('SELECT * FROM conversations WHERE id=? AND tenant_id=?', c.params.id, t);
  if (!conv) return sendJSON(c.res, 404, { error: '会话不存在' });
  const store = get('SELECT * FROM stores WHERE id=? AND tenant_id=?', conv.store_id, t);
  const id = String(c.body.userId || '');
  const user = id && get('SELECT * FROM users WHERE id=? AND tenant_id=?', id, t);
  const admin = c.user.role === 'admin';
  if (!store || (!admin && id !== c.user.id) || (id && (!user || !service.eligible(user, store)))) {
    return sendJSON(c.res, 403, { error: '请选择有该店接待权限的在职坐席' });
  }
  const now = nowISO();
  const result = run(`UPDATE conversations SET assignee_id=?, status=?, updated_at=?, transferred_at=?
    WHERE id=? AND tenant_id=?` + (admin ? '' : " AND assignee_id=''"),
    id, id ? 'human' : 'waiting', now, now, conv.id, t);
  if (!result.changes) return sendJSON(c.res, 409, { error: '会话已被领取，请刷新' });
  audit(t, c.user, '分配会话', conv.id + ' → ' + (user?.name || '未分配'), c.ip);
  sendJSON(c.res, 200, { assigneeId: id, status: id ? 'human' : 'waiting' });
});

route('POST', '/api/conversations/:id/retry', c => {
  const cv = get('SELECT * FROM conversations WHERE id=? AND tenant_id=?', c.params.id, c.tenant.id);
  if (!cv) return sendJSON(c.res,404,{error:'会话不存在'});
  const id = Number(c.body.messageId);
  if (!Number.isSafeInteger(id) || id <= 0) return sendJSON(c.res,400,{error:'消息编号无效'});
  const bridge = require('../lib/bridge-outbox');
  let queued = false;
  if (bridge.isBridgeChannel(cv.channel)) {
    queued = bridge.retry(cv,id);
  } else {
    if (cv.channel !== 'webhook' || !webhook.configured(cv.store_id)) return sendJSON(c.res,409,{error:'该店未配置回传地址'});
    queued = run("UPDATE messages SET delivery='pending', attempts=0,next_try=0 WHERE id=? AND tenant_id=? AND conv_id=? AND delivery IN ('failed','unconfigured')",
      id,c.tenant.id,cv.id).changes;
  }
  if (!queued) return sendJSON(c.res, 409, { error: '消息未处于失败状态' });
  audit(c.tenant.id, c.user, '重新投递回复', cv.id, c.ip);
  sendJSON(c.res, 200, { ok: true });
});

route('POST', '/api/conversations/:id/ticket', c => {
  const t = c.tenant.id;
  const cv = get('SELECT * FROM conversations WHERE id=? AND tenant_id=?', c.params.id, t);
  if (!cv) return sendJSON(c.res, 404, { error: '会话不存在' });
  const reason = String(c.body.reason || '').trim().slice(0,500);
  if (!reason) return sendJSON(c.res, 400, { error: '请输入售后问题' });
  const priority = ['high','normal','low'].includes(c.body.priority) ? c.body.priority : 'normal';
  const id = dbm.uid('tk'), now = nowISO();
  const due = service.sla({ priority, created_at: now }, service.policy(t)).dueAt;
  dbm.transaction([
    [`INSERT INTO tickets (id,tenant_id,store_id,type,type_label,status,priority,customer,order_no,product,amount,reason,created_at,updated_at,due_at)
      VALUES (?,?,?,'other','售后咨询','pending',?,?,?,?,?,?,?,?,?)`,
      id,t,cv.store_id,priority,cv.customer,cv.order_no,cv.order_product,cv.order_amount,reason,now,now,due],
    ['INSERT INTO ticket_events (tenant_id,ticket_id,time,text,actor) VALUES (?,?,?,?,?)',t,id,dbm.nowHM(),'从客服会话创建',c.user.name],
  ]);
  audit(t,c.user,'创建售后工单',id,c.ip);
  sendJSON(c.res, 201, { id, dueAt: due });
});

function csvCell(val) {
  let s = String(val ?? '');
  if (/^[\s\u0000-\u001f]*[=+@\-＝＋＠－]/u.test(s) || /^\d{12,}$/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g,'""') + '"';
}
route('GET', '/api/reports/:kind', c => {
  const t = c.tenant.id;
  const sw = scopeWhere(scopedStoreIds(c.user), 'store_id');
  const rules = service.policy(t);
  const types = {
    tickets: ['tickets', ['工单','店铺','订单号','状态','优先级','创建时间','截止时间','履约情况'],
      r => [r.id,r.store_id,r.order_no,r.status,r.priority,r.created_at,service.sla(r,rules).dueAt,service.sla(r,rules).sla]],
    qc: ['qc_reviews', ['质检','店铺','坐席','分数','风险项','复核状态','时间'],
      r => [r.id,r.store_id,r.agent,r.score,r.issues,r.status,r.created_at]],
    conversations: ['conversations', ['会话','店铺','渠道','状态','负责人','未读数','创建时间'],
      r => [r.id,r.store_id,r.channel,r.status,r.assignee_id,r.unread,r.created_at]],
  };
  const kind = c.params.kind;
  if (!Object.hasOwn(types,kind)) return sendJSON(c.res,404,{ error: '报表不存在' });
  const [table,headers,project] = types[kind];
  const rows = all(`SELECT * FROM ${table} WHERE tenant_id=?${sw.sql} ORDER BY created_at DESC LIMIT 50001`,t,...sw.params);
  if (rows.length > 50000) return sendJSON(c.res,413,{error:'导出超过 5 万条，请联系管理员分批导出'});
  audit(t,c.user,'导出报表',kind + ' / ' + rows.length,c.ip);
  c.res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Cache-Control':'no-store',
    'Content-Disposition':'attachment; filename="xiaoman-' + kind + '.csv"'});
  c.res.end('\uFEFF' + [headers,...rows.map(project)].map(row => row.map(csvCell).join(',')).join('\r\n'));
});
