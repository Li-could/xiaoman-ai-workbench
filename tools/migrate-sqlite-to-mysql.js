'use strict';
// 仅离线使用。源库只读，新目标先在隔离环境验收，迁移失败可核对数据后重跑。
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
require('../lib/env').loadEnv();
const source = process.env.DB_FILE || path.join(process.env.XM_DATA_DIR || path.join(__dirname,'..','data'),'xiaoman.db');
if (!fs.existsSync(source)) throw Error('未找到 SQLite 源文件，请核对 DB_FILE');
if ((process.env.DB_DRIVER || 'mysql').toLowerCase()!=='mysql') throw Error('迁移目标必须是 MySQL');
process.env.DB_STRICT='1';
const sqlite = new DatabaseSync(source,{readOnly:true});
const db = require('../lib/db');
const q = name => '`' + name.replace(/`/g,'``') + '`';
let inserted=0, skipped=0;

// 重新登录。旧重置链接、旧平台待发送任务不能在新环境继续生效。
function migrateRow(table,row) {
  if (table==='conversations') {
    // 与启动时的历史字段回填保持一致，否则第二次核对会误报冲突。
    if (!row.created_at) row.created_at=row.updated_at;
    if (!row.transferred_at) row.transferred_at=row.status==='human' ? row.updated_at : '';
  }
  if (table==='users') {
    if ('reset_hash' in row) row.reset_hash=null;
    if ('reset_until' in row) row.reset_until=null;
  }
  if (table==='messages' && ['pending','sending'].includes(row.delivery)) row.delivery='failed';
  if (table==='bridge_outbox' && ['pending','sending'].includes(row.status)) row.status='failed';
  return row;
}

function migrate(table) {
  if (['sessions','login_challenges','sms_limits'].includes(table)) return;
  const schema = sqlite.prepare('PRAGMA table_info('+q(table)+')').all();
  if (!schema.length) return;
  const statement = sqlite.prepare('SELECT * FROM '+q(table));
  const cols = schema.map(c=>c.name);
  if (table==='conversations') {
    for (const name of ['created_at','transferred_at']) if (!cols.includes(name)) cols.push(name);
  }
  const names = cols.map(q).join(',');
  const keys = schema.filter(c=>c.pk).map(c=>c.name);
  const sql = 'INSERT INTO '+q(table)+' ('+names+') VALUES ('+cols.map(()=>'?').join(',')+')';
  let position=0;
  for (const raw of statement.iterate()) {
    position++;
    const row = migrateRow(table,raw);
    try {
      const result=db.run(sql,...cols.map(k=>row[k]));
      inserted+=result.changes;
    } catch (err) {
      if (err.code==='ER_DUP_ENTRY' && keys.length) {
        const where = keys.map(k=>q(k)+'=?').join(' AND ');
        const stored = db.get('SELECT '+names+' FROM '+q(table)+' WHERE '+where,...keys.map(k=>row[k]));
        if (stored && cols.every(k=>stored[k]===row[k])) { skipped++; continue; }
        if (stored) console.error('不一致的列',cols.filter(k=>stored[k]!==row[k]).join(','));
      }
      throw Error('表 '+table+' 的第 '+position+' 行写入失败，已停止迁移。请核对数据或主键冲突。错误类型 '+(err.code||err.name));
    }
  }
  if (position) console.log(table+'  '+position+' 行已核对');
}

try {
  if (!sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='users'").get()) {
    throw Error('文件不是小满业务库');
  }
  sqlite.exec('BEGIN');
  for (const table of db.tables) migrate(table);
  sqlite.exec('COMMIT');
  console.log('完成，新增 '+inserted+' 行，跳过 '+skipped+' 行相同数据。请重新登录并核对消息队列。');
} finally {
  sqlite.close();
  db.close();
}
