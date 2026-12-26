'use strict';
require('../lib/env').loadEnv();
const production = require('../lib/production');
if (process.env.NODE_ENV !== 'production') throw new Error('请先设置 NODE_ENV=production，使用独立生产库');
production.validate();
const db = require('../lib/db');
const auth = require('../lib/auth');
try {
  const email = (process.env.INIT_ADMIN_EMAIL || '').trim().toLowerCase();
  const pw = process.env.INIT_ADMIN_PASSWORD || '';
  if (!auth.validEmail(email) || email.length>190 || !auth.validNewPassword(pw)) throw Error('请通过临时环境变量提供 INIT_ADMIN_EMAIL 和 12 至 256 位 INIT_ADMIN_PASSWORD');
  if (db.get('SELECT id FROM users LIMIT 1')) throw Error('库中已有成员，初始化工具仅支持空库');
  const id = db.uid('tn'), stamp = db.nowISO();
  db.transaction([
    ['INSERT INTO tenants (id,name,created_at) VALUES (?,?,?)',id,process.env.INIT_TEAM || '小满工作台',stamp],
    [`INSERT INTO users (id,tenant_id,name,email,password,role,status,title,created_at)
      VALUES (?,?,?,?,?,'admin','active','工作空间所有者',?)`,db.uid('us'),id,'管理员',email,auth.hashPassword(pw),stamp],
  ]);
  console.log('管理员已初始化，请清除初始化环境变量后启动工作台。');
} finally { db.close(); }
