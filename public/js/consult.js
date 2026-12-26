'use strict';
(() => {
  const code = location.pathname.split('/')[2] || '';
  const $ = id => document.getElementById(id);
  const base = '/api/inbox/' + encodeURIComponent(code);
  const key = 'xm_nick_' + code;
  const lang = (new URLSearchParams(location.search).get('lang') || localStorage.getItem('xm_lang') || navigator.language).startsWith('en') ? 'en' : 'zh';
  const t = (zh,en) => lang === 'en' ? en : zh;
  document.documentElement.lang = lang;
  $('language').value = lang;
  $('language').onchange = () => {
    const url = new URL(location.href);
    url.searchParams.set('lang',$('language').value);
    sessionStorage.setItem('xm_draft_' + code,$('input').value);
    localStorage.setItem('xm_lang',$('language').value);
    location.replace(url);
  };
  $('shopName').textContent = t('正在连接…','Connecting…');
  $('shopShort').textContent = '…';
  $('shopSub').textContent = '';
  $('close').textContent = t('关闭','Close');
  $('input').value = sessionStorage.getItem('xm_draft_' + code) || '';
  sessionStorage.removeItem('xm_draft_' + code);
  $('input').placeholder = t('请输入您的问题…','Type a message…');
  $('nick').placeholder = t('怎么称呼您','Your name');
  $('nick').value = localStorage.getItem(key) || '';
  $('send').textContent = t('发送','Send');
  const lock = value => { $('send').disabled = value; $('choose').disabled = value; };
  lock(true);
  $('choose').title = t('发送图片，最大 5 MB','Send image, up to 5 MB');
  $('choose').setAttribute('aria-label',$('choose').title);
  $('hint').textContent = t('客服可查看本次咨询记录，请勿发送密码或验证码。','Support can read this chat. Never share passwords or login codes.');
  let last = 0, pulling = false, currentStatus = '';
  function reception(status) {
    currentStatus = status;
    $('handoff').hidden = status !== 'ai';
    $('shopSub').textContent = status === 'ai' ? t('AI 助手接待','AI support') :
      status === 'waiting' ? t('等待人工接待','Waiting for an agent') : t('人工客服接待','Customer support');
  }
  $('handoff').textContent = t('转人工','Talk to an agent');
  $('handoff').onclick = async () => {
    $('handoff').disabled = true;
    try {
      const result = await json(base+'/handoff',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({name:$('nick').value.trim()})});
      reception(result.status);
      await pull();
    } catch {
      add($('msgs'),'sys',t('转接未确认，请稍后重试。','Please retry the transfer shortly.'));
    } finally { $('handoff').disabled = false; }
  };
  function add(parent, cls, text) {
    const d = document.createElement('div');
    d.className = cls;
    if (text) d.textContent = text;
    parent.appendChild(d);
    return d;
  }
  async function json(url, options) {
    const response = await fetch(url,options);
    if (!response.ok) throw new Error(String(response.status));
    return response.json();
  }
  async function pull() {
    if (pulling || document.hidden) return;
    pulling = true;
    try {
      const previous = currentStatus;
      const data = await json(base + '/messages?after=' + last);
      if (data.status && previous === currentStatus) reception(data.status);
      const removed = t('客服撤回了一条消息','Support withdrew a message');
      for (const id of data.recalled || []) {
        const el = $('chat-' + id);
        if (el && !el.classList.contains('recalled')) {
          el.textContent = removed;
          el.classList.add('recalled');
        }
      }
      for (const m of data.messages || []) {
        if (Number(m.id) <= last) continue;
        const row = add($('msgs'),'msg' + (m.role==='customer' ? ' me' : ''));
        const container = add(row,'');
        const names = {agent:t('客服','Support'), ai:t('智能助手','AI assistant'),customer:t('我','Me')};
        add(container,'who',names[m.role] || t('系统','System'));
        const bubble = add(container,'bubble');
        bubble.id = 'chat-' + m.id;
        if (m.kind === 'attachment') {
          const link = document.createElement('a'), img = document.createElement('img');
          img.src = link.href = base + '/images/' + encodeURIComponent(m.imageId);
          img.alt = t('咨询图片','Chat image');
          img.onload = () => { if (last===Number(m.id)) $('scroller').scrollTop = $('scroller').scrollHeight; };
          link.target = '_blank'; link.rel = 'noopener noreferrer';
          link.append(img); bubble.append(link);
        } else if (m.kind === 'handoff') {
          bubble.textContent = t('已申请转人工','Requested an agent');
        } else if (m.kind === 'recalled') {
          bubble.classList.add('recalled'); bubble.textContent = removed;
        } else bubble.textContent = m.text;
        add(bubble,'time',m.time);
        last = Number(m.id);
        $('scroller').scrollTop = $('scroller').scrollHeight;
      }
    } catch { /* 下轮重试 */ }
    finally { pulling = false; }
  }
  async function send() {
    const text = $('input').value.trim(), name = $('nick').value.trim();
    if (!text || $('send').disabled) return;
    localStorage.setItem(key,name);
    lock(true);
    try {
      await json(base + '/messages',{ method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({text,name}) });
      if ($('input').value.trim() === text) $('input').value = '';
      await pull();
    } catch {
      add($('msgs'),'sys',t('未确认送达，请核对记录后重试。','Delivery unconfirmed. Check the chat before retrying.'));
    } finally { lock(false); }
  }
  $('choose').onclick = () => $('photo').click();
  $('photo').onchange = async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file || $('choose').disabled) return;
    if (!['image/jpeg','image/webp','image/png'].includes(file.type) || file.size>5242880) {
      add($('msgs'),'sys',t('请选择 5 MB 以内的 JPG、PNG 或 WebP 图片。','Use a JPG, PNG or WebP image up to 5 MB.'));
      return;
    }
    if (!confirm(t('确认发送图片？请遮住与咨询无关的个人信息。','Send this image? Hide any unrelated personal information.'))) return;
    lock(true);
    try {
      await json(base+'/images',{method:'POST',body:file});
      await pull();
    } catch (err) {
      add($('msgs'),'sys',err.message==='429' ? t('发送过快，请稍后再试。','Please try again in a minute.') :
        t('图片未确认送达，请检查记录后压缩重试或发送文字。','Upload unconfirmed. Check the chat, then try a smaller image or text.'));
    } finally { lock(false); }
  };
  $('send').onclick = send;
  $('input').onkeydown = e => {
    if (e.key === 'Enter' && !e.isComposing && !e.shiftKey) { e.preventDefault(); send(); }
  };
  json(base).then(j => {
    document.title = j.store.name + t(' · 在线咨询',' · Support');
    $('shopName').textContent = j.store.name;
    $('shopShort').textContent = (j.store.short || j.store.name).slice(0,1);
    reception(j.ai ? 'ai' : 'human');
    $('welcome').textContent = j.welcome || t('您好，请描述您的问题，客服会尽快回复。','Welcome! How can we help you today?');
    $('welcome').classList.add('show');
    lock(false);
    pull();
    setInterval(pull,2500);
  }).catch(() => {
    $('shopName').textContent = t('暂时无法连接店铺','Unable to connect');
    add($('msgs'),'err',t('请检查咨询链接或刷新后重试。','Check the link or reload this page.'));
  });
})();
