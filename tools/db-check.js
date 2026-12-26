'use strict';
/**
 * 数据库连通性自检
 *   node tools/db-check.js
 *
 * 会打印：当前驱动、连接目标、全部业务表的行数及中文参数查询结果。
 */
const dbm = require('../lib/db');

const info = dbm.info();

console.log('');
console.log('  数据库自检');
console.log('  ──────────────────────────────────────────');
console.log('  驱动      ' + info.driver);
console.log('  目标      ' + info.label);
for (const n of info.notes) console.log('  说明      ' + n);
if (info.mysql) {
  console.log('  地址      ' + info.mysql.host + ':' + info.mysql.port);
  console.log('  账号      ' + info.mysql.user);
  console.log('  库名      ' + info.mysql.database);
}
console.log('  ──────────────────────────────────────────');

const TABLES = dbm.tables;

let total = 0;
for (const t of TABLES) {
  const n = dbm.get('SELECT COUNT(*) AS n FROM ' + t).n;
  total += n;
  console.log('  ' + t.padEnd(16) + String(n).padStart(6) + ' 行');
}
console.log('  ──────────────────────────────────────────');
console.log('  合计              ' + String(total).padStart(6) + ' 行');

// 避免创建或清空用户库中的同名测试表。
const sample = '中文参数测试·小满AI';
const back = dbm.get('SELECT ? AS txt',sample);
const ok = back && back.txt===sample;
console.log('  中文参数查询  ' + (ok ? '正常' : '异常'));
dbm.close();
if (!ok) process.exitCode = 1;
