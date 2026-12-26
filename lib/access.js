'use strict';
const { get } = require('./db');
const auth = require('./auth');
const { scopedStoreIds, canWrite } = require('./views');

const modules = {
  conversations:'inbox', orders:'inbox', tickets:'aftersales', knowledge:'knowledge', sessions:'knowledge',
  chat:'knowledge', qc:'qc', alerts:'alerts', notifications:'notify', materials:'materials',
  dashboard:'dashboard', overview:'overview', flows:'flows','quick-replies':'inbox',
  'store-knowledge':'stores','shop-items':'stores',
};
const resources = {
  conversations:['conversations','id'],tickets:['tickets','id'],qc:['qc_reviews','id'],
  alerts:['alerts','id'],'store-knowledge':['store_knowledge','id'],'shop-items':['shop_items','num_iid'],
  notifications:['notifications','id'],
};

function visible(user, name) {
  if (user.role === 'admin') return true;
  const perm = auth.parsePermissions(user.permissions);
  return perm ? perm.modules.includes(name) : false;
}

// 从持久化的实际目标确定店铺，不能用请求体中的平台名替代授权。
function permitted(c, pathname) {
  const user = c.user;
  if (user.role === 'admin') return true;
  const [, , group, item, action] = pathname.split('/');
  const write = c.req.method !== 'GET';
  if (group === 'auth' || group === 'bootstrap') return true;
  if (['system','notify-groups','shop-profile','admin','service'].includes(group) ||
      pathname === '/api/tools/audit' || pathname === '/api/knowledge/reindex' ||
      (pathname === '/api/ai/config' && write) || (group === 'flows' && write)) return false;
  if (group === 'stores' && ['integration','authorize','sync','snapshot','bridge','inbox-diagnosis','tmc','test'].includes(action)) return false;
  if (group === 'stores' && action === 'inbox' && write) return false;
  if (group === 'stores' && !visible(user,'stores') && !visible(user,'workspace') &&
      !(action === 'knowledge' && !write && visible(user,'inbox'))) return false;
  if (group === 'conversations' && action === 'ticket' && !visible(user,'aftersales')) return false;
  if (group === 'reports' && !visible(user,modules[item])) return false;
  if (modules[group] && !visible(user,modules[group]) && pathname !== '/api/chat') return false;
  if ((pathname === '/api/chat' || (group === 'ai' && write)) && !['inbox','aftersales','knowledge'].some(key=>visible(user,key))) return false;
  let storeId = group === 'stores' && item ? c.params.id : '';
  const target = Object.hasOwn(resources,group) && resources[group];
  if (target && (c.params.id || c.params.numIid)) {
    const [table, col] = target;
    const row = get(`SELECT store_id FROM ${table} WHERE tenant_id=? AND ${col}=?`, user.tenant_id, c.params.id || c.params.numIid);
    if (!row?.store_id) return false;
    storeId = row.store_id;
  }
  if (c.body.convId && ['ai','chat'].includes(group)) {
    const row = get('SELECT store_id FROM conversations WHERE tenant_id=? AND id=?',user.tenant_id,c.body.convId);
    if (!row) return false;
    storeId = row.store_id;
  }
  if (!storeId) return true;
  if (!scopedStoreIds(user).includes(storeId)) return false;
  const store = get('SELECT platform FROM stores WHERE tenant_id=? AND id=?',user.tenant_id,storeId);
  return !!store && (!write || canWrite(user,store).ok);
}
module.exports = { visible, permitted };
