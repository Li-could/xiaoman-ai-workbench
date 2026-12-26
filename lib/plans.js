'use strict';
const unlimited = { name:'未设置套餐', baseFen:0, included:0, extraFen:0, limit:0 };
function plans(env=process.env) {
  let entries;
  try { entries=JSON.parse(env.BILLING_PLANS || '{}'); }
  catch { throw Error('BILLING_PLANS 必须是 JSON 对象'); }
  if (!entries || typeof entries!=='object' || Array.isArray(entries)) throw Error('BILLING_PLANS 格式无效');
  for (const [tenant,p] of Object.entries(entries)) {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(tenant) || !p || typeof p.name!=='string' || !p.name.trim() ||
        p.name.length>64 || ![p.baseFen,p.included,p.extraFen,p.limit].every(v=>Number.isInteger(v) && v>=0 && v<=10000000) ||
        (p.limit && p.limit<p.included)) throw Error('请检查套餐名称、月费、免费次数、超额单价与硬上限');
  }
  return entries;
}
function plan(t) {
  const entries=plans();
  return Object.hasOwn(entries,t)?entries[t]:unlimited;
}
module.exports={plans,plan};
