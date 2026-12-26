'use strict';
/**
 * MySQL 同步桥 —— 工作线程侧
 *
 * 为什么需要它：整个业务代码（server.js / lib/*.js）是按「同步数据库」写的
 * （node:sqlite 本身就是同步 API）。mysql2 只有异步 API，为了不把 90+ 处
 * 调用点全部改成 async/await（极易漏 await 造成静默 bug），这里用一个
 * worker_threads + SharedArrayBuffer/Atomics 的同步桥接：
 *
 *   主线程 postMessage(sql) → Atomics.wait 阻塞
 *   工作线程执行查询 → postMessage(结果) → Atomics.notify 唤醒主线程
 *
 * 语义与原来的 SQLite 同步调用完全一致，主线程仍然一次只跑一条 SQL。
 */
const { workerData } = require('worker_threads');
const mysql = require('mysql2/promise');

const { port, asyncPort, signalSab, cfg } = workerData;
const signal = new Int32Array(signalSab);

function notify() {
  Atomics.store(signal, 0, 1);
  Atomics.notify(signal, 0);
}

let pool = null;

async function init() {
  // 1) 先不带库名连接，确保目标库存在
  const boot = await mysql.createConnection({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    charset: 'utf8mb4',
    connectTimeout: cfg.connectTimeout || 8000,
  });
  try {
    /* P1-⑤：池化后多个 Worker 并发建库，IF NOT EXISTS 幂等但可能撞元数据锁，
       这里容错——建库失败也可能是别的 Worker 已建好，后续 SELECT 1 会兜底校验。 */
    await boot.query(
      'CREATE DATABASE IF NOT EXISTS `' + String(cfg.database).replace(/`/g, '') + '` ' +
      'CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci'
    );
  } catch (e) {
    if (e && e.code !== 'ER_DB_CREATE_EXISTS') console.warn('  [mysql-worker] 建库提示：', e.message);
  } finally {
    await boot.end();
  }

  // 2) 建连接池（每个 Worker 独立池；connectionLimit 按池数量摊薄，避免总连接数膨胀）
  pool = mysql.createPool({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database: cfg.database,
    charset: 'utf8mb4',
    waitForConnections: true,
    connectionLimit: cfg.connectionLimit || 4,
    queueLimit: 0,
    dateStrings: true,
    connectTimeout: cfg.connectTimeout || 8000,
    enableKeepAlive: true,
    keepAliveInitialDelay: 0,
  });

  const conn = await pool.getConnection();
  try {
    await conn.query('SELECT 1');
  } finally {
    conn.release();
  }
}

port.on('message', async (msg) => {
  try {
    if (msg.batch) {
      const conn = await pool.getConnection();
      const results = [];
      try {
        await conn.beginTransaction();
        if (msg.guard) {
          const [sql, params] = msg.guard;
          const [rows] = await conn.query(sql + ' FOR UPDATE', params);
          if (!rows.length) {
            await conn.rollback();
            port.postMessage({ ok: true, results });
            return;
          }
        }
        for (const [sql, params] of msg.batch) {
          const [r] = await conn.query(sql, params);
          results.push({ changes: r.affectedRows, lastInsertRowid: r.insertId });
        }
        await conn.commit();
        port.postMessage({ ok: true, results });
      } catch (e) { await conn.rollback(); throw e; }
      finally { conn.release(); }
      return;
    }
    const [rows] = await pool.query(msg.sql, msg.params || []);
    if (Array.isArray(rows)) {
      port.postMessage({ ok: true, rows });
    } else {
      port.postMessage({
        ok: true,
        rows: [],
        affectedRows: rows.affectedRows || 0,
        insertId: typeof rows.insertId === 'number' ? rows.insertId : 0,
        warningStatus: rows.warningStatus || 0,
      });
    }
  } catch (e) {
    port.postMessage({
      ok: false,
      error: (e && e.message) || String(e),
      code: (e && e.code) || 'MYSQL_ERROR',
    });
  } finally {
    notify();
  }
});

init()
  .then(() => port.postMessage({ ready: true }))
  .catch((e) => port.postMessage({ ready: false, error: (e && e.message) || String(e), code: (e && e.code) || '' }))
  .finally(notify);

/* 异步通道（生产高并发）：带关联 id 的查询，主线程不阻塞事件循环。
   与上面的同步通道共用同一连接池，互不影响。 */
if (asyncPort) {
  asyncPort.on('message', async (msg) => {
    const id = msg && msg.id;
    try {
      const [rows] = await pool.query(msg.sql, msg.params || []);
      if (Array.isArray(rows)) {
        asyncPort.postMessage({ id, ok: true, rows });
      } else {
        asyncPort.postMessage({
          id,
          ok: true,
          rows: [],
          affectedRows: rows.affectedRows || 0,
          insertId: typeof rows.insertId === 'number' ? rows.insertId : 0,
        });
      }
    } catch (e) {
      asyncPort.postMessage({
        id,
        ok: false,
        error: (e && e.message) || String(e),
        code: (e && e.code) || 'MYSQL_ERROR',
      });
    }
  });
}
