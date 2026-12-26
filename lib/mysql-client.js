'use strict';
/**
 * MySQL 同步客户端（主线程侧）—— Worker 池化版（P1-⑤）
 *
 * 对外暴露与 node:sqlite 完全一致的同步 API：
 *   client.all(sql, params)  -> 行数组
 *   client.get(sql, params)  -> 单行或 null
 *   client.run(sql, params)  -> { changes, lastInsertRowid }
 *   client.exec(ddlText)     -> 逐条执行建表语句
 *
 * 池化改造：原来只有 1 个 Worker，所有查询串行排队；现在维护 N 个 Worker
 * （N = min(4, CPU 核数)，可用 DB_WORKERS 覆盖），Round-Robin 分发。
 * 每个 Worker 拥有独立的 SharedArrayBuffer signal / MessagePort / sleeper，
 * Atomics.wait 的等待时间从「排队 + 执行」降为「仅执行」，显著提升并发吞吐。
 *
 * 注意：主线程 JS 仍是单线程，Atomics.wait 期间主线程阻塞是这套同步桥的固有取舍；
 * 池化解决了「DB 查询排队」这一主要瓶颈，SSE 心跳等长连接场景建议配合异步化（目标方案 B）。
 */
const path = require('path');
const os = require('os');
const { Worker, MessageChannel, receiveMessageOnPort } = require('worker_threads');

const WORKER_FILE = path.join(__dirname, 'mysql-worker.js');

/** SQLite 写法 -> MySQL 写法 */
function translate(sql) {
  let s = String(sql);
  s = s.replace(/\bINSERT\s+OR\s+IGNORE\b/gi, 'INSERT IGNORE');
  s = s.replace(/\bINSERT\s+OR\s+REPLACE\b/gi, 'REPLACE');
  // rowid 只出现在 ORDER BY 里，MySQL 侧每张需要的表都有自增 seq 列
  s = s.replace(/(?<![\w`])rowid(?![\w`])/gi, 'seq');
  // MySQL 保留字（小写标识符，已加引号的不重复处理）
  s = s.replace(/(?<![\w`])read(?![\w`])/g, '`read`');
  s = s.replace(/(?<![\w`])key(?![\w`])/g, '`key`');
  return s;
}

function poolSize(cfg) {
  const configured = Number(cfg.workers || process.env.DB_WORKERS);
  if (Number.isFinite(configured) && configured > 0) return Math.min(configured, 16);
  const cpus = (os.cpus && os.cpus().length) || 2;
  return Math.max(1, Math.min(4, cpus)); // 默认最多 4 个 Worker，避免小机器过度创建
}

class MysqlClient {
  constructor(cfg) {
    this.cfg = cfg;
    this.workers = [];
    this.rr = 0;
    /* 异步查询的关联表：id -> {resolve, reject, timer, worker, id} */
    this._pending = new Map();
    this._seq = 0;
    const n = poolSize(cfg);

    for (let i = 0; i < n; i += 1) {
      const signalBuf = new SharedArrayBuffer(4);
      const signal = new Int32Array(signalBuf);
      const sleeper = new Int32Array(new SharedArrayBuffer(4));
      const { port1, port2 } = new MessageChannel();
      /* 异步通道：事件驱动，供 queryAsync 使用（同步通道保持原样） */
      const { port1: asyncPort1, port2: asyncPort2 } = new MessageChannel();
      const w = {
        index: i,
        signalBuf, signal, sleeper,
        port: port1,
        asyncPort: asyncPort1,
        workerError: null,
        worker: null,
      };
      const worker = new Worker(WORKER_FILE, {
        workerData: { port: port2, asyncPort: asyncPort2, signalSab: signalBuf, cfg, index: i },
        transferList: [port2, asyncPort2],
      });
      worker.on('error', (e) => {
        w.workerError = e;
        Atomics.store(w.signal, 0, 1);
        Atomics.notify(w.signal, 0);
        /* 拒掉该 Worker 上全部在途异步查询，避免请求悬挂 */
        for (const [, pending] of this._pending) {
          if (pending.worker === w) {
            clearTimeout(pending.timer);
            pending.reject(e);
            this._pending.delete(pending.id);
          }
        }
      });
      worker.unref();
      w.worker = worker;
      this.workers.push(w);

      /* 异步结果分发：按 id 唤醒对应 Promise */
      w.asyncPort.on('message', (msg) => {
        const pending = this._pending.get(msg.id);
        if (!pending) return;
        this._pending.delete(msg.id);
        clearTimeout(pending.timer);
        if (msg.ok) {
          pending.resolve(msg);
        } else {
          const err = new Error('MySQL 错误：' + msg.error);
          err.code = msg.code;
          pending.reject(err);
        }
      });
      w.asyncPort.unref();
    }

    // 等待全部 Worker 初始化完成（各 Worker 并行 boot，这里依次收割 ready 信号）
    const bootTimeout = cfg.bootTimeout || 20000;
    for (const w of this.workers) {
      const ready = this._awaitMessage(w, bootTimeout);
      if (!ready || ready.ready !== true) {
        this.end();
        throw new Error(
          (ready && ready.error) ||
          (w.workerError && w.workerError.message) ||
          `MySQL 工作线程 #${w.index} 初始化超时`
        );
      }
    }
  }

  /** 轮询选择下一个 Worker（Round-Robin） */
  _next() {
    const w = this.workers[this.rr % this.workers.length];
    this.rr = (this.rr + 1) % this.workers.length;
    return w;
  }

  /** 阻塞等待指定 Worker 通知 */
  _awaitNotify(w, timeout) {
    const r = Atomics.wait(w.signal, 0, 0, timeout);
    Atomics.store(w.signal, 0, 0);
    return r !== 'timed-out';
  }

  /** 同步取回指定 Worker port 上的消息 */
  _takeMessage(w) {
    for (let i = 0; i < 2000; i += 1) {
      const got = receiveMessageOnPort(w.port);
      if (got && got.message !== undefined) return got.message;
      Atomics.wait(w.sleeper, 0, 0, 1);
    }
    return null;
  }

  _awaitMessage(w, timeout) {
    if (!this._awaitNotify(w, timeout)) return null;
    return this._takeMessage(w);
  }

  /**
   * 执行一条 SQL
   * @returns {{rows: any[], affectedRows?: number, insertId?: number}}
   */
  batch(statements, guard = null) {
    const prepare = ([sql, ...params]) => [translate(sql), params.map(normValue)];
    return this.query('transaction', [], statements.map(prepare), guard && prepare(guard)).results;
  }

  query(sql, params, batch, guard) {
    const w = this._next();
    const translated = translate(sql);
    if (w.workerError) throw w.workerError;
    w.port.postMessage({ sql: translated, params: (params || []).map(normValue), batch, guard });
    const ok = this._awaitNotify(w, this.cfg.queryTimeout || 60000);
    if (!ok) {
      // 超时后销毁该通道，防止迟到的查询结果被下一次请求消费。
      w.workerError = new Error('MySQL 查询通道已关闭，请重启服务');
      w.worker.terminate();
      throw new Error('MySQL 查询超时（worker #' + w.index + '，' + String(sql).slice(0, 90) + '…）');
    }
    const msg = this._takeMessage(w);
    if (!msg) throw new Error('MySQL 未返回结果（worker #' + w.index + '，' + String(sql).slice(0, 60) + '…）');
    if (!msg.ok) {
      const err = new Error('MySQL 错误：' + msg.error + ' | SQL: ' + String(sql).slice(0, 120));
      err.code = msg.code;
      throw err;
    }
    return msg;
  }

  /**
   * 异步执行一条 SQL（不阻塞主线程事件循环）——生产高并发热路径专用。
   * 与同步 query 共用 Worker 池 Round-Robin，但走独立 MessageChannel，
   * 支持多查询并发在途（受每 Worker 连接池 connectionLimit 约束）。
   */
  queryAsync(sql, params) {
    const w = this._next();
    if (w.workerError) return Promise.reject(w.workerError);
    const id = ++this._seq;
    const timeoutMs = this.cfg.queryTimeout || 60000;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        reject(new Error('MySQL 异步查询超时（worker #' + w.index + '，' + String(sql).slice(0, 90) + '…）'));
      }, timeoutMs);
      if (timer.unref) timer.unref();
      this._pending.set(id, { id, resolve, reject, timer, worker: w });
      try {
        w.asyncPort.postMessage({ id, sql: translate(sql), params: (params || []).map(normValue) });
      } catch (e) {
        clearTimeout(timer);
        this._pending.delete(id);
        reject(e);
      }
    });
  }

  async allAsync(sql, params) {
    const r = await this.queryAsync(sql, params);
    return r.rows || [];
  }

  async getAsync(sql, params) {
    const r = await this.queryAsync(sql, params);
    const rows = r.rows || [];
    return rows.length ? rows[0] : null;
  }

  async runAsync(sql, params) {
    const r = await this.queryAsync(sql, params);
    return { changes: r.affectedRows || 0, lastInsertRowid: r.insertId || 0 };
  }

  all(sql, params) {
    return this.query(sql, params).rows || [];
  }

  get(sql, params) {
    const rows = this.query(sql, params).rows || [];
    return rows.length ? rows[0] : null;
  }

  run(sql, params) {
    const r = this.query(sql, params);
    return { changes: r.affectedRows || 0, lastInsertRowid: r.insertId || 0 };
  }

  exec(ddl) {
    const parts = String(ddl)
      .split(';')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    for (const stmt of parts) {
      // 多行 DDL 里的纯注释语句跳过
      if (/^--/.test(stmt) && !/\bCREATE\b|\bALTER\b|\bINSERT\b/i.test(stmt)) continue;
      this.query(stmt, []);
    }
  }

  end() {
    for (const w of this.workers) {
      try { w.worker.terminate(); } catch (e) { /* ignore */ }
    }
    this.workers = [];
    /* 进程退出前拒掉全部在途异步查询 */
    for (const [, pending] of this._pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error('MySQL 客户端已关闭'));
    }
    this._pending.clear();
  }

  /** 池信息（供启动日志/健康检查展示） */
  info() {
    return { workers: this.workers.length };
  }
}

/** undefined -> null；布尔 -> 0/1；对象 -> JSON 字符串（与 SQLite 路径保持一致） */
function normValue(v) {
  if (v === undefined) return null;
  if (v === true) return 1;
  if (v === false) return 0;
  if (typeof v === 'object' && v !== null) return JSON.stringify(v);
  if (typeof v === 'bigint') return Number(v);
  return v;
}

module.exports = { MysqlClient, translate, poolSize };
