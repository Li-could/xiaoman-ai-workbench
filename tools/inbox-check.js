'use strict';
// 使用临时库运行完整的收件、回复和权限测试，避免写入当前工作台。
const { spawnSync } = require('node:child_process');
const test = require('node:path').join(__dirname,'..','test','service.test.js');
const result = spawnSync(process.execPath,['--test',test],{stdio:'inherit'});
process.exitCode = result.status ?? 1;
