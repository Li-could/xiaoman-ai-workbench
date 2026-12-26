'use strict';
(() => {
  let token = new URLSearchParams(location.hash.slice(1)).get('reset');
  if (token) history.replaceState(null,'',location.pathname);
  function mode(reset) {
    show('');
    $('otherMethods').hidden = $('loginForm').hidden = $('demoArea').hidden = true;
    $('recoveryForm').hidden = false;
    $('title').textContent = reset ? '设置新密码' : '找回密码';
    $('intro').textContent = reset ? '提交后，所有设备上的旧登录都会失效。' : '重置链接将在 15 分钟内有效。';
    $('mailField').hidden = reset;
    $('passwordFields').hidden = !reset;
    $('recoverBtn').textContent = reset ? '确认新密码' : '发送重置邮件';
    $('mail').value = $('email').value;
    $(reset ? 'newPassword' : 'mail').focus();
  }
  $('forgotLink').onclick = async () => {
    try {
      const status = await (await fetch('/api/auth/recovery')).json();
      if (!status.enabled) return show('暂未开启邮箱找回，请联系工作空间管理员重置密码。');
      mode(false);
    } catch { show('服务暂不可用，请稍后再试。'); }
  };
  $('backLogin').onclick = () => location.replace('/login');
  if (token) mode(true);
  $('recoveryForm').onsubmit = async e => {
    e.preventDefault();
    const btn = $('recoverBtn');
    if (btn.disabled) return;
    const password = $('newPassword').value, email = $('mail').value.trim();
    if (token && (password.trim().length<12 || password.length>256)) return show('新密码需为 12 至 256 位');
    if (token && password!==$('repeatPassword').value) return show('两次输入的密码不一致');
    if (!token && (!email || !$('mail').checkValidity())) return show('请填写有效邮箱');
    btn.disabled = true;
    try {
      const res = await fetch('/api/auth/'+(token?'reset':'forgot'),{
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify(token ? {token,password} : {email}),
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || '请稍后再试');
      if (token) {
        token = null;
        $('newPassword').value = $('repeatPassword').value = $('password').value = '';
        $('recoveryForm').hidden = true;
        $('loginForm').hidden = $('demoArea').hidden = false;
        $('otherMethods').hidden = $('useSMS').hidden && $('useWX').hidden;
        $('title').textContent = '欢迎回来';
        $('intro').textContent = '请使用新密码重新登录';
        show('密码已重置，旧登录已失效。','ok');
        $('email').focus();
      } else {
        show('若邮箱已绑定可用账号，系统将发送重置链接。请检查收件箱和垃圾邮件。','ok');
        btn.hidden = true;
      }
    } catch (err) { show(err.message || '服务暂不可用，请稍后再试。'); }
    finally { btn.disabled = false; }
  };
})();
