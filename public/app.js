// 在解析 body 前应用偏好。存储不可用时，手动选择仍在本页有效。
function initTheme() {
  const root = document.documentElement;
  const systemLight = window.matchMedia?.('(prefers-color-scheme: light)');
  const standalone = navigator.standalone || window.matchMedia?.('(display-mode: standalone)')?.matches;
  let choice;
  try {
    const saved = localStorage.getItem('review-theme');
    if (saved === 'light' || saved === 'dark') choice = saved;
  } catch { /* 使用入口默认值 */ }

  const currentTheme = () => choice ?? (!standalone && systemLight?.matches ? 'light' : 'dark');
  root.dataset.theme = currentTheme();

  document.addEventListener('DOMContentLoaded', () => {
    const button = document.querySelector('#theme');
    const toolbar = document.querySelector('meta[name="theme-color"]');
    function apply() {
      const theme = currentTheme();
      root.dataset.theme = theme;
      button.setAttribute('aria-label', theme === 'light' ? '切换到夜间模式' : '切换到日间模式');
      toolbar.content = getComputedStyle(root).getPropertyValue('--theme-color').trim();
    }
    apply();
    button.onclick = () => {
      choice = root.dataset.theme === 'dark' ? 'light' : 'dark';
      apply();
      try { localStorage.setItem('review-theme', choice); } catch { /* 仅本页生效 */ }
    };
    systemLight?.addEventListener?.('change', apply);
  });
}

initTheme();

function formatModified(mtime, currentYear) {
  if (!Number.isFinite(mtime)) return '';
  const date = new Date(mtime);
  if (Number.isNaN(date.getTime())) return '';
  const pad = n => String(n).padStart(2, '0');
  const year = date.getFullYear();
  const prefix = year === currentYear ? '' : String(year).padStart(4, '0') + '-';
  return prefix + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' +
    pad(date.getHours()) + ':' + pad(date.getMinutes());
}

function formatFileSize(size) {
  if (!Number.isFinite(size) || size < 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let unit = 0;
  // 按显示精度判断进位，避免出现 1024.0 KB。
  while (unit < units.length - 1 && Math.round(size * 10) / 10 >= 1024) {
    size /= 1024;
    unit++;
  }
  return size.toFixed(unit === 0 ? 0 : 1) + ' ' + units[unit];
}

document.addEventListener('DOMContentLoaded', () => {
  const screenArea = document.querySelector('#screen');
  const heading = document.querySelector('header h1');
  const listTitle = heading.textContent;
  let player, monitoring, notes;
  const unsaved = document.querySelector('#unsaved');
  const copy = unsaved.querySelector('textarea');
  const confirmation = document.querySelector('#confirm-dialog');
  const accept = document.querySelector('#confirm-accept');
  // 默认聚焦取消。仅明确点击危险操作才执行，Esc、换片及失效关闭均不提交。
  function confirmAction(title,message,label,trigger,action) {
    if (confirmation.open) return;
    document.querySelector('#confirm-title').textContent = title;
    document.querySelector('#confirm-message').textContent = message;
    accept.textContent = label;
    trigger.focus({preventScroll:true});
    accept.onclick = ()=>{
      confirmation.close();
      action();
    };
    confirmation.showModal();
  }
  document.querySelector('#confirm-cancel').onclick = ()=>confirmation.close();
  confirmation.onclose = ()=>{
    if (!confirmation.open) accept.onclick = null;
  };
  function discardCopy(next) {
    confirmAction('放弃草稿？','视频已变化，放弃后无法恢复未保存的文字。','放弃草稿',
      unsaved.querySelector('button'),()=>{
        copy.value = '';
        unsaved.hidden = true;
        next?.();
      });
  }
  unsaved.querySelector('button').onclick = ()=>discardCopy(()=>document.querySelector('#theme').focus());
  window.addEventListener('beforeunload', event => {
    if (unsaved.hidden && !notes?.dirty()) return;
    event.preventDefault();
    event.returnValue = true;
  });
  const statusLine = document.querySelector('#status');
  const notice = document.querySelector('#notice');
  const empty = document.querySelector('#empty');
  const list = document.querySelector('main > ul');
  const entry = document.querySelector('#video-entry').content.firstElementChild;
  const offline = '连接中断，请检查电脑上的审片服务和局域网。';
  let current = null;
  let lastList = '';
  let pending = null;
  let timer;

  const guide = document.querySelector('#guide');
  guide.querySelector('span').textContent = /iPhone|iPad|iPod/i.test(navigator.userAgent)
    ? '想一键打开审片？点 Safari 底部「分享」按钮 → 「添加到主屏幕」，图标即出现在桌面。'
    : '想一键打开审片？点浏览器菜单「⋯」→「添加到手机」或「添加到主屏幕」，图标即出现在桌面。本站自带日夜主题，建议关闭 Edge 的「网页深色模式」。';
  try { guide.hidden = !!localStorage.getItem('a2hs-tip'); } catch { guide.hidden = false; }
  guide.querySelector('button').onclick = () => {
    guide.hidden = true;
    try { localStorage.setItem('a2hs-tip','1'); } catch { /* 存储受限时仅本页关闭 */ }
  };

  function setTone(element, tone, message) {
    element.dataset.tone = tone;
    element.textContent = message;
  }

  function mediaURL(item) {
    return '/media/' + item.id + '/' + item.version;
  }

  function markSelection() {
    for (const button of list.querySelectorAll('button')) {
      if (button.dataset.id === current?.id) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    }
  }

  function clearSource(message) {
    if (message && notes?.dirty()) {
      copy.value = notes.draftText();
      unsaved.hidden = false;
    }
    current = null;
    dispose();
    heading.textContent = listTitle;
    notice.textContent = '';
    document.body.classList.remove('reviewing');
    screenArea.hidden = true;
    setTone(statusLine, 'warn', message);
    markSelection();
  }

  async function explainFailure(item) {
    if (item !== current) return;
    const code = player.error.code;
    if (![1,2,3,4].includes(code)) return setTone(notice,'warn','媒体加载失败，请重试。');
    if (code === 1) return setTone(notice,'info','已取消加载。');
    if (code === 2) return setTone(notice,'error','视频连接中断，请检查网络后重试。');
    setTone(notice, 'warn', '播放中断，请返回列表后重试。');
    try {
      const response = await fetch(mediaURL(item), { method: 'HEAD', cache: 'no-store',signal:monitoring.signal });
      if (item !== current) return;
      if (!response.ok) {
        setTone(notice, 'warn', '文件已变化、正在导出或无法读取，请稍后重新选择。');
        refresh();
      } else {
        setTone(notice, 'warn', (code === 3 ? '浏览器解码失败。' : '当前浏览器无法播放该封装或编码，也可能文件未完整导出。') +
          '请返回列表后重试，或在电脑导出 MP4（H.264 + AAC）。');
      }
    } catch {
      if (item === current) setTone(notice, 'error', offline);
    }
  }


  const mount = document.querySelector('#mount');
  const dialog = document.querySelector('#info-dialog');
  const settings = document.querySelector('details');
  const params = document.querySelector('#params');

  const summary = settings.querySelector('summary');
  // 触屏浏览器可能在抬手后才触发 :active。只同步按压外观，保留原生点击和滚动。
  for (const control of document.querySelectorAll('#back, summary, #skip button, #info')) {
    control.addEventListener('pointerdown', event => {
      if (event.isPrimary && event.button === 0) control.classList.add('is-pressed');
    });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave', 'lostpointercapture']) {
      control.addEventListener(type, () => control.classList.remove('is-pressed'));
    }
  }

  settings.addEventListener('toggle', () => {
    if (settings.open) settings.querySelector('.menu').scrollIntoView({ block: 'nearest' });
  });
  for (const type of ['pointerdown','click','focusin']) {
    document.addEventListener(type,event=>{
      if (settings.open && !settings.contains(event.target)) settings.open = false;
    },true);
  }
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !settings.open) return;
    settings.open = false;
    summary.focus({ preventScroll: true });
  });

  function dispose() {
    confirmation.close();
    monitoring?.abort();
    notes = null;
    dialog.close?.();
    dialog.removeAttribute('open');
    settings.open = false;
    if (player) {
      player.pause();
      player.removeAttribute('src');
      player.load();
      player = null;
    }
    mount.replaceChildren();
  }

  // Safari 工具栏、缩放或主屏幕启动可能改变可见区域，使用布局视口内的实际偏移。
  function syncViewport(panel) {
    const view = window.visualViewport;
    panel.style.width = (view?.width || window.innerWidth) + 'px';
    panel.style.setProperty('--view-width',panel.style.width);
    panel.style.setProperty('--view-height', (view?.height || window.innerHeight) + 'px');
    panel.style.left = (view?.offsetLeft || 0) + 'px';
    panel.style.top = (view?.offsetTop || 0) + 'px';
  }
  function syncOpenPanels() {
    for (const panel of document.querySelectorAll('#info-dialog[open], #frame-dialog[open]')) syncViewport(panel);
  }
  for (const type of ['resize','scroll']) window.visualViewport?.addEventListener(type,syncOpenPanels);
  window.addEventListener('resize',syncOpenPanels);

  function selectVideo(item) {
    // 只有列表页可以选片，重复触发的点击不能重建正在使用的播放器。
    if (current) return;
    if (!unsaved.hidden) return discardCopy(()=>selectVideo(item));
    current = {...item};
    const selection = current;
    const signal = (monitoring = new AbortController()).signal;
    heading.textContent = item.name.split('/').at(-1);
    document.body.classList.add('reviewing');
    screenArea.hidden = false;
    setTone(notice, 'info', '正在加载…');
    if (statusLine.textContent !== offline) statusLine.textContent = '';
    markSelection();
    const url = mediaURL(item);
    const video = player = document.createElement('video');
    video.controls = video.playsInline = true;
    video.setAttribute('controlslist','nodownload');
    mount.append(video);
    video.setAttribute('webkit-playsinline','');
    video.setAttribute('aria-label',item.name);
    const on = (event,fn)=>video.addEventListener(event,fn,{signal});
    on('error',()=>{ if (video.error) explainFailure(selection); });
    const clearLoading = () => {
      if (notice.textContent === '正在加载…' || notice.textContent === '缓冲中…') notice.textContent = '';
    };
    on('canplay', clearLoading);
    on('playing', clearLoading);
    on('waiting',()=>{ if (!video.paused) setTone(notice, 'info', '缓冲中…'); });
    video.src = url;
    const announce = reviewFeedback(signal);
    const timeline = reviewTimeline(video,selection,signal,(text,tone)=>announce(text,tone,'seek'));
    notes = reviewNotes(video,selection,signal,timeline,announce,confirmAction,syncViewport);
    params.replaceChildren();
    video.play().catch(error => {
      if (signal.aborted || error.name === 'AbortError' || video.error) return;
      if (error.name === 'NotAllowedError') setTone(notice, 'info', '请点击播放器的播放键。');
      else setTone(notice,'warn','播放未能开始，请点击播放键重试。');
    });
    window.scrollTo(0, 0);
  }

  const back = document.querySelector('#back');
  back.onclick = ()=>{
    if (notes?.dirty()) confirmAction('放弃草稿并返回？','未保存的备注内容将丢失。','放弃草稿',back,returnToList);
    else returnToList();
  };
  function returnToList() {
    const selected = list.querySelector('[aria-current]');
    clearSource('');
    selected?.focus();
  }
  document.querySelector('#info').onclick = ()=>{
    if (!current) return;
    settings.open = false;
    summary.focus({ preventScroll: true });
    // 同一次选片内，重开弹窗复用正在读取的请求或已显示的结果。
    if (!current.infoRequested) {
      const selection = current;
      selection.infoRequested = true;
      const content = document.createElement('div');
      content.textContent = '正在读取源文件…';
      params.replaceChildren(content);
      if (selection.name.includes('/')) {
        const path = document.createElement('div');
        path.className = 'source-path';
        path.textContent = '相对路径  '+selection.name;
        params.prepend(path);
      }
      inspectSource(player,mediaURL(selection),monitoring.signal,content).then(ok=>{
        if (!ok) selection.infoRequested = false;
      });
    }
    params.scrollTop = 0;
    syncViewport(dialog);
    if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
  };
  document.querySelector('#close').onclick = ()=>{ dialog.close?.(); dialog.open = false; };

  function render(items) {
    if (current) {
      const latest = items.find(item => item.id === current.id);
      if (!latest || latest.version !== current.version) {
        clearSource(latest ? '当前视频已更新，请重新点击文件名播放。' : '当前视频已移除，请重新选择。');
        window.scrollTo(0, 0);
      }
    }
    const year = new Date().getFullYear();
    const signature = JSON.stringify([year, items]);
    if (signature === lastList) return;
    lastList = signature;
    const focused = document.activeElement?.dataset.id;
    const fragment = document.createDocumentFragment();
    for (const item of items) {
      const row = document.createElement('li');
      const button = entry.cloneNode(true);
      button.dataset.id = item.id;
      const parts = item.name.split('/');
      button.querySelector('.video-name').textContent = parts.pop();
      button.querySelector('.video-folder').textContent = parts.join('/');
      button.querySelector('.video-meta').textContent =
        [formatModified(item.mtime, year), formatFileSize(item.size)].filter(Boolean).join(' · ');
      button.onclick = () => selectVideo(item);
      row.append(button);
      fragment.append(row);
    }
    list.replaceChildren(fragment);
    empty.hidden = items.length !== 0;
    markSelection();
    if (focused) list.querySelector('[data-id="' + focused + '"]')?.focus({ preventScroll: true });
  }

  async function refresh() {
    clearTimeout(timer);
    if (document.hidden || pending) return;
    notes?.refresh();
    pending = new AbortController();
    const timeout = setTimeout(() => pending.abort(), 6000);
    try {
      const response = await fetch('/api/videos', { cache: 'no-store', signal: pending.signal });
      if (!response.ok) {
        setTone(statusLine, 'error', await response.text());
        lastList = '';
        empty.hidden = true;
        list.replaceChildren();
        return;
      }
      const items = await response.json();
      if (lastList === '' || statusLine.textContent === offline) statusLine.textContent = '';
      render(items);
    } catch {
      setTone(statusLine, 'error', offline);
      empty.hidden = true;
      lastList = '';
    } finally {
      clearTimeout(timeout);
      pending = null;
      if (!document.hidden) timer = setTimeout(refresh, 4000);
    }
  }

  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('focus', refresh);
  window.addEventListener('online', refresh);
  window.addEventListener('offline', () => { setTone(statusLine, 'error', offline); });
  refresh();
});
