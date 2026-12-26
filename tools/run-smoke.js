'use strict';
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'xm-smoke-'));
Object.assign(process.env, {
  NODE_ENV: 'test', XM_DATA_DIR:dir, PORT:'0', HOST:'127.0.0.1', DB_DRIVER:'sqlite', DB_FILE:path.join(dir,'test.db'),
  ENV_FILE:path.join(dir,'test.env'), WECHAT_ENABLED:'0',SMS_ENABLED:'0',BILLING_PLANS:'{}',PASSWORD_RESET_EMAIL:'0', REDIS_URL:'', APP_SECRET:'local-smoke-test', REPLY_WEBHOOKS:'',
  TMC_POLL_MS:'0', LLM_API_KEY:'', EMBEDDING_API_KEY:'', DASHSCOPE_API_KEY:'',
});
const { server } = require('../server');
server.once('listening', () => {
  process.env.XM_TEST_BASE = 'http://127.0.0.1:' + server.address().port;
  const child = require('node:child_process').fork(path.join(__dirname,'smoke-test.js'),[],{silent:false});
  child.on('exit', code => {
    server.close(() => {
      require('../lib/db').close();
      fs.rmSync(dir,{recursive:true,force:true});
      process.exitCode = code ?? 1;
    });
  });
});
