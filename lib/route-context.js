'use strict';
/**
 * 路由共享上下文（P1-⑥ 路由拆分）
 *
 * server.js 在完成所有顶层依赖（DB 封装、鉴权、AI、辅助函数等）定义后，
 * 用 Object.assign 把它们注入本对象；各 routes/*.js 模块在顶部解构本对象，
 * 从而让路由函数体无需改动即可访问原先的闭包变量。
 *
 * 加载顺序至关重要：server.js 必须在所有顶层定义完成之后、主循环之前
 * 先填充本对象，再 require 路由模块（路由模块加载时即执行 route() 注册）。
 */
module.exports = {};
