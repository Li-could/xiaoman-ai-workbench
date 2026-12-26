'use strict';
// 网页桥接的待发记录与工作台消息一起保存。超时无法判断平台是否已发送，避免自动补发。
const { get, all, transaction, nowISO } = require('./db');

function isBridgeChannel(channel) {
  return String(channel || '').startsWith('web_');
}

function queueStatement(conv, text, key) {
  return [`INSERT INTO bridge_outbox (tenant_id,store_id,conv_id,visitor_id,customer,text,status,created_at,message_key)
    VALUES (?,?,?,?,?,?,'pending',?,?)`, conv.tenant_id,conv.store_id,conv.id,conv.visitor_id || '',
    String(conv.customer || '').slice(0,120),text,nowISO(),key];
}

function transition(row, from, to, error = '') {
  const now = nowISO();
  const results = transaction([
    [`UPDATE bridge_outbox SET status=?,error=?,claimed_at=?,sent_at=? WHERE id=? AND store_id=?`,
      to, String(error).slice(0,500), to === 'sending' ? now : row.claimed_at,
      to === 'sent' ? now : null, row.id, row.store_id],
    ['UPDATE messages SET delivery=? WHERE tenant_id=? AND conv_id=? AND event_key=?',
      to,row.tenant_id,row.conv_id,row.message_key],
    ['UPDATE conversations SET updated_at=? WHERE tenant_id=? AND id=?',now,row.tenant_id,row.conv_id],
  ], ['SELECT id FROM bridge_outbox WHERE id=? AND store_id=? AND status=?',row.id,row.store_id,from]);
  return results.length > 0;
}

function pending(storeId, limit = 10) {
  const cutoff = new Date(Date.now()-120000).toISOString();
  for (const row of all("SELECT * FROM bridge_outbox WHERE store_id=? AND status='sending' AND claimed_at<? LIMIT 50",storeId,cutoff)) {
    transition(row,'sending','failed','未收到扩展回执，补发前请核对平台');
  }
  const rows = all(`SELECT o.*,
            (SELECT m.text FROM messages m WHERE m.conv_id=o.conv_id AND m.role='customer'
              AND m.kind='text' ORDER BY m.id DESC LIMIT 1) AS last_customer
       FROM bridge_outbox o
      WHERE o.store_id=? AND o.status='pending'
        AND NOT EXISTS (SELECT 1 FROM bridge_outbox p WHERE p.store_id=o.store_id
          AND p.conv_id=o.conv_id AND p.id<o.id AND p.status IN ('pending','sending'))
      ORDER BY o.id LIMIT ?`,storeId,Math.max(1,Math.min(Math.floor(Number(limit) || 10),50)));
  return rows.filter(row => transition(row,'pending','sending'));
}

function ack(storeId, sentIds, failed) {
  let sent = 0, rejected = 0;
  const find = id => get("SELECT * FROM bridge_outbox WHERE id=? AND store_id=? AND status='sending'",Number(id)||0,storeId);
  for (const id of Array.isArray(sentIds) ? sentIds.slice(0,50) : []) {
    const row = find(id);
    if (row && transition(row,'sending','sent')) sent++;
  }
  for (const item of Array.isArray(failed) ? failed.slice(0,50) : []) {
    const row = find(item?.id);
    if (row && transition(row,'sending','failed',item.error || '扩展未确认发送')) rejected++;
  }
  return { sent, failed:rejected };
}

function retry(conv, messageId) {
  const msg = get("SELECT event_key,text FROM messages WHERE id=? AND conv_id=? AND tenant_id=? AND delivery='failed'",
    messageId,conv.id,conv.tenant_id);
  if (!msg?.event_key) return false;
  // 重试使用全新队列编号，迟到的旧回执不能确认新任务。
  return transaction([
    ["UPDATE messages SET delivery='pending' WHERE id=?",messageId],
    queueStatement(conv,msg.text,msg.event_key),
    ['UPDATE conversations SET updated_at=? WHERE id=? AND tenant_id=?',nowISO(),conv.id,conv.tenant_id],
  ], ["SELECT id FROM messages WHERE id=? AND conv_id=? AND tenant_id=? AND delivery='failed'",messageId,conv.id,conv.tenant_id]).length > 0;
}

module.exports = { isBridgeChannel, queueStatement, pending, ack, retry };
