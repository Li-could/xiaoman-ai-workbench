'use strict';
/**
 * 核心单元测试（P2-⑪，node:test 原生 runner，无第三方依赖）
 *   node --test test/
 *
 * 覆盖：canWrite 权限判定、scopeWhere 拼接、限流、permsFromBody 白名单、
 *      auditList 钳制、RAG provider/dim 过滤（P0-④）、派生物流、文本解码。
 *
 * 注意：必须在 require 任何 lib 之前把数据库切到独立 SQLite 临时文件，
 * 避免测试连到本地 MySQL 或污染 data/xiaoman.db。
 */
const os = require('os');
const path = require('path');
const fs = require('fs');

process.env.ENV_FILE = path.join(os.tmpdir(), 'xm-ignore-env-' + process.pid);
process.env.APP_SECRET = 'test-only';
process.env.DB_DRIVER = 'sqlite';
process.env.DB_FILE = path.join(os.tmpdir(), 'xiaoman-test-' + process.pid + '-' + Date.now() + '.db');
/* 强制走本地哈希向量，保证 RAG 用例确定性（本机 .env 可能配了真实 Embedding Key） */
process.env.EMBEDDING_API_KEY = '';
process.env.DASHSCOPE_API_KEY = '';

const { test, after } = require('node:test');
const assert = require('node:assert');

after(() => {
  require('../lib/db').close();
  try { fs.unlinkSync(process.env.DB_FILE); } catch (e) { /* ignore */ }
  try { fs.unlinkSync(process.env.DB_FILE + '-wal'); } catch (e) { /* ignore */ }
  try { fs.unlinkSync(process.env.DB_FILE + '-shm'); } catch (e) { /* ignore */ }
});

/* ---------------- canWrite：统一写权限（P0-①） ---------------- */
test('canWrite：管理员放行', () => {
  const { canWrite } = require('../lib/views');
  assert.deepStrictEqual(canWrite({ role: 'admin' }), { ok: true });
});

test('canWrite：未登录拒绝', () => {
  const { canWrite } = require('../lib/views');
  assert.strictEqual(canWrite(null).ok, false);
  assert.strictEqual(canWrite(null).reason, 'unauth');
});

test('canWrite：坐席未开通 ops 为只读', () => {
  const { canWrite } = require('../lib/views');
  const r = canWrite({ role: 'agent', permissions: JSON.stringify({ modules: ['overview'], ops: false, platforms: ['taobao'] }) });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'readonly');
});

test('canWrite：ops=true 且平台已授权则放行', () => {
  const { canWrite } = require('../lib/views');
  const r = canWrite({ role: 'agent', permissions: JSON.stringify({ modules: [], ops: true, platforms: ['taobao'] }) }, { platform: 'taobao' });
  assert.strictEqual(r.ok, true);
});

test('canWrite：ops=true 但平台未授权则拦截（诊断风险 A 的回归断言）', () => {
  const { canWrite } = require('../lib/views');
  const r = canWrite({ role: 'agent', permissions: JSON.stringify({ modules: [], ops: true, platforms: ['taobao'] }) }, { platform: 'jd' });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'platform');
});

test('canWrite：中文平台名按归一化匹配（淘宝 ↔ taobao）', () => {
  const { canWrite } = require('../lib/views');
  const r = canWrite({ role: 'agent', permissions: JSON.stringify({ modules: [], ops: true, platforms: ['taobao'] }) }, { platform: '淘宝' });
  assert.strictEqual(r.ok, true);
});

/* ---------------- scopeWhere：可见范围 SQL 片段 ---------------- */
test('scopeWhere：null 不拼接，空数组永远不匹配，正常走占位符', () => {
  const { scopeWhere } = require('../lib/views');
  assert.deepStrictEqual(scopeWhere(null, 'store_id'), { sql: '', params: [] });
  const empty = scopeWhere([], 'store_id');
  assert.ok(empty.sql.includes('1=0'));
  assert.deepStrictEqual(empty.params, []);
  const normal = scopeWhere(['a', 'b'], 'store_id');
  assert.ok(normal.sql.includes('IN (?,?)'));
  assert.deepStrictEqual(normal.params, ['a', 'b']);
});

/* ---------------- rateLimited：内存限流（P1-⑦） ---------------- */
test('rateLimited：超过阈值拒绝，独立 key 互不影响', () => {
  const { rateLimited } = require('../lib/http-helpers');
  const key = 'test:' + Date.now();
  assert.strictEqual(rateLimited(key, 2), false); // 1
  assert.strictEqual(rateLimited(key, 2), false); // 2
  assert.strictEqual(rateLimited(key, 2), true);  // 3 > 2
  assert.strictEqual(rateLimited(key + ':other', 2), false); // 新 key 重新计数
});

/* ---------------- permsFromBody：权限序列化白名单 ---------------- */
test('permsFromBody：未传返回 undefined，模块/平台过滤白名单，ops 布尔化', () => {
  const { permsFromBody } = require('../lib/biz-helpers');
  assert.strictEqual(permsFromBody({}), undefined);
  assert.strictEqual(permsFromBody({ permissions: { ops: true } }), undefined);
  const out = JSON.parse(permsFromBody({
    permissions: { modules: ['overview', 'not-exist-module'], ops: 1, platforms: ['taobao', 'hack-platform'] },
  }));
  assert.deepStrictEqual(out.modules, ['overview']);
  assert.deepStrictEqual(out.platforms, ['taobao']);
  assert.strictEqual(out.ops, true);
});

/* ---------------- auditList：limit 钳制（P2-⑫） ---------------- */
test('auditList：limit 非数字回退默认，超大值钳制上限', () => {
  const db = require('../lib/db');
  const tools = require('../lib/tools');
  const tid = 'tn_test_audit';
  for (let i = 0; i < 5; i++) {
    db.run('INSERT INTO tool_audit (id,tenant_id,operator_id,operator_name,tool_name,params,status,result,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      'ta_test_' + i, tid, 'us_x', '测试员', 'query_order', '{}', 'done', '{}', db.nowISO());
  }
  assert.ok(tools.auditList(tid, 'not-a-number').length <= 100);
  assert.ok(tools.auditList(tid, 99999).length <= 500);
  assert.strictEqual(tools.auditList(tid, 3).length, 3);
  db.run('DELETE FROM tool_audit WHERE tenant_id = ?', tid);
});

/* ---------------- RAG provider/dim 过滤（P0-④） ---------------- */
test('rag.search：只召回与当前 provider/dim 匹配的片段', async () => {
  const db = require('../lib/db');
  const rag = require('../lib/rag');
  const tid = 'tn_test_rag';

  // 当前无 EMBEDDING_API_KEY → local 向量（512 维）
  const doc = await rag.ingest(tid, {
    title: '发货时效', platform: 'taobao', sourceType: 'text',
    content: '本店所有订单在付款后四十八小时内安排发货，默认中通快递，偏远地区顺延。',
  });
  assert.strictEqual(doc.embeddingProvider, 'local');

  const hit = await rag.search(tid, '多久发货', ['taobao'], 4);
  assert.ok(hit.chunks.length > 0, '本地向量应能命中刚入库的知识');

  // 模拟历史遗留：把片段标记为 dashscope / 1024 维（维度不一致）
  db.run("UPDATE knowledge_chunk SET embedding_provider = 'dashscope', embedding_dim = 1024 WHERE tenant_id = ?", tid);
  const miss = await rag.search(tid, '多久发货', ['taobao'], 4);
  assert.strictEqual(miss.chunks.length, 0, '维度不匹配的片段必须被过滤（宁可少召回，不可错召回）');

  // reindex 后恢复一致，重新可召回
  const re = await rag.reindex(tid);
  assert.ok(re.rebuilt > 0);
  const back = await rag.search(tid, '多久发货', ['taobao'], 4);
  assert.ok(back.chunks.length > 0, 'reindex 后应恢复召回');

  db.run('DELETE FROM knowledge_chunk WHERE tenant_id = ?', tid);
  db.run('DELETE FROM knowledge_doc WHERE tenant_id = ?', tid);
});

test('rag.search：平台维度隔离（jd 授权看不到 taobao 知识）', async () => {
  const db = require('../lib/db');
  const rag = require('../lib/rag');
  const tid = 'tn_test_rag2';
  await rag.ingest(tid, { title: '淘系规则', platform: 'taobao', sourceType: 'text', content: '淘宝店铺支持七天无理由退换货，定制类商品除外。' });
  const none = await rag.search(tid, '退换货规则', ['jd'], 4);
  assert.strictEqual(none.chunks.length, 0, '未授权平台不得召回其他平台知识');
  db.run('DELETE FROM knowledge_chunk WHERE tenant_id = ?', tid);
  db.run('DELETE FROM knowledge_doc WHERE tenant_id = ?', tid);
});

/* ---------------- 纯函数 ---------------- */
test('deriveShipping：同一单号派生结果稳定', () => {
  const { deriveShipping } = require('../lib/biz-helpers');
  const a = deriveShipping('TB20261224001');
  const b = deriveShipping('TB20261224001');
  assert.deepStrictEqual(a, b);
  assert.ok(a.tracking.length > 4);
});

test('chunkText：长文本按重叠窗口切分且不留空块', () => {
  const { chunkText } = require('../lib/rag');
  const text = '第一段内容。'.repeat(200);
  const chunks = chunkText(text, 100, 20);
  assert.ok(chunks.length > 1);
  chunks.forEach((c) => assert.ok(c.length > 0));
});

test('decodeTextFile：BOM 与 GBK 中文识别', () => {
  const { decodeTextFile } = require('../lib/biz-helpers');
  assert.strictEqual(decodeTextFile(Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from('你好', 'utf8')])), '你好');
  const gbk = Buffer.from([0xC4, 0xE3, 0xBA, 0xC3]); // “你好” GBK
  assert.strictEqual(decodeTextFile(gbk), '你好');
});
