'use strict';
const db = require('./db');
const { get, all, run, uid, nowISO, nowHM, getSetting, transaction } = db;
const { canWrite, scopedStoreIds } = require('./views');
const { parsePermissions } = require('./auth');
const defaults = { high: 2, normal: 24, low: 48, words: ['私下转账', '加微信付款', '保证赔付', '绝对有效', '滚蛋'] };

function policy(tenant) {
  return { ...defaults, ...getSetting(tenant, 'service-policy', {}) };
}

function sla(ticket, rules, now = Date.now()) {
  const start = Date.parse(ticket.created_at);
  const hours = rules[ticket.priority] || rules.normal;
  const due = Date.parse(ticket.due_at) || (start + hours * 3600000);
  if (!Number.isFinite(due)) return { dueAt: '', sla: 'unknown' };
  const done = ticket.status === 'done';
  const remaining = due - (done ? Date.parse(ticket.updated_at) : now);
  return {
    dueAt: new Date(due).toISOString(),
    sla: done ? (remaining < 0 ? 'late' : 'met') :
      remaining < 0 ? 'overdue' : remaining <= 3600000 ? 'soon' : 'open',
  };
}

function eligible(user, store) {
  if (user.status !== 'active' || user.tenant_id !== store.tenant_id) return false;
  if (user.role === 'admin') return true;
  return scopedStoreIds(user).includes(store.id) && canWrite(user, { platform: store.platform }).ok
    && parsePermissions(user.permissions).modules.includes('inbox');
}

// 质检只标记风险，保留原始内容与会话关系，供人工复核。
function inspect(conv, role, text, actor) {
  const words = policy(conv.tenant_id).words;
  const normalize = s => String(s).normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
  const value = normalize(text);
  const hits = words.filter(word => value.includes(normalize(word))).slice(0, 5);
  if (!hits.length) return [];
  const stamp = nowISO();
  const issues = hits.map(w => '敏感词·' + w);
  return [
    [`INSERT INTO qc_reviews (id,tenant_id,store_id,conv_id,customer,agent,score,level,issues,snippet,reply,status,created_at)
      VALUES (?,?,?,?,?,?,50,'risk',?,?,?,'pending',?)`, uid('qc'), conv.tenant_id, conv.store_id, conv.id,
      conv.customer, actor, JSON.stringify(issues), role === 'customer' ? text : conv.last_msg, role === 'customer' ? '' : text, stamp],
    [`INSERT INTO alerts (id,tenant_id,store_id,conv_id,customer,type,level,text,handled,created_at)
      VALUES (?,?,?,?,?,'敏感词','high',?,0,?)`, uid('al'), conv.tenant_id, conv.store_id, conv.id, conv.customer,
      actor + ' · ' + hits.join('、') + ' | ' + text.slice(0, 300), stamp],
  ];
}

// 消息本身就是待回传记录。保存消息、更新会话、风险记录在同一事务内完成。
function record(conv, role, text, { actor, authorId = null, image = null, kind = 'text', payload = null, eventKey = null, replyTo = null } = {}) {
  const inbound = role === 'customer';
  if (image) {
    if (conv.channel !== 'consult') throw Error('图片仅限自有咨询页');
    kind = 'attachment';
    payload = JSON.stringify({ imageId:image.id });
  }
  const outbox = require('./bridge-outbox');
  const bridge = !inbound && outbox.isBridgeChannel(conv.channel);
  const delivery = bridge ? 'pending' : !inbound && conv.channel === 'webhook'
    ? (require('./webhook').configured(conv.store_id) ? 'pending' : 'unconfigured') : '';
  const time = nowHM(), stamp = nowISO();
  // 人工接管、新进线和工作流可能在其他进程发生。锁定会话后校验，失败时整批放弃。
  const guard = role === 'ai' ? [
    `SELECT c.id FROM conversations c JOIN stores s ON s.id=c.store_id AND s.tenant_id=c.tenant_id
      WHERE c.id=? AND c.tenant_id=? AND c.status='ai' AND s.inbox_ai=1 AND s.status='active'
        AND ?=(SELECT MAX(m.id) FROM messages m WHERE m.conv_id=c.id AND m.tenant_id=c.tenant_id)`,
    conv.id, conv.tenant_id, replyTo,
  ] : image ? require('./chat-images').capacity(conv.store_id,conv.tenant_id,image.bytes) : null;
  if (role === 'ai') eventKey = 'ai:' + replyTo;
  else if (bridge) eventKey = 'bridge:' + require('node:crypto').randomUUID();
  const [,result] = transaction([
    inbound
      ? ['UPDATE conversations SET last_msg=?,last_time=?,updated_at=?,unread=unread+1 WHERE id=? AND tenant_id=?',
        text.slice(0,500), time, stamp, conv.id, conv.tenant_id]
      : ['UPDATE conversations SET updated_at=?,unread=0,status=? WHERE id=? AND tenant_id=?',
        stamp, role === 'agent' ? 'human' : 'ai', conv.id, conv.tenant_id],
    [`INSERT INTO messages (tenant_id,conv_id,role,text,time,kind,payload,created_at,event_key,delivery,author_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`, conv.tenant_id, conv.id, role, text, time, kind, payload, stamp, eventKey, delivery,authorId],
    ...(image ? [[`INSERT INTO chat_images (id,tenant_id,store_id,conv_id,byte_count,content,created_at)
      VALUES (?,?,?,?,?,?,?)`,image.id,conv.tenant_id,conv.store_id,conv.id,image.bytes,image.base64,stamp]] : []),
    ...(image && inbound ? [["UPDATE conversations SET status='waiting' WHERE tenant_id=? AND id=? AND status='ai'",conv.tenant_id,conv.id]] : []),
    ...(bridge ? [outbox.queueStatement(conv,text,eventKey)] : []),
    ...inspect(conv, role, text, actor || (inbound ? '顾客' : 'AI')),
  ], guard);
  if (!result) return null;
  return { id: Number(result.lastInsertRowid), role, text, time, kind, delivery,authorId,createdAt:stamp, ...(image ? {payload:{imageId:image.id}} : {}) };
}

module.exports = { policy, sla, eligible, record };
