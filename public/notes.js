// 每次选片独立持有请求、草稿和定位状态。切换时由播放器的同一信号释放。
function reviewNotes(video, item, signal) {
  const url = '/api/notes/' + item.id + '/' + item.version;
  const $ = selector => document.querySelector(selector);
  const add = $('#note-add');
  const list = $('#note-list');
  const status = $('#note-status');
  const problem = $('#note-problem');
  const errorBox = $('#note-error');
  const form = $('#note-form');
  const input = $('#note-text');
  const save = $('#note-save');
  const cancel = $('#note-cancel');
  const hint = $('#note-hint');
  const feedback = $('#note-feedback');
  const on = (target,type,fn) => target.addEventListener(type,fn,{signal});
  const ready = () => !video.error && video.readyState >= 1 && Number.isFinite(video.duration) && video.duration > 0;
  const dirty = () => !!draft && input.value !== (draft.original ?? '');
  let draft, rows, reading, writing, seeking, seekTimer;
  let conflict = false;
  let openTools, toastTimer;

  function time(ms) {
    const seconds = Math.floor(ms/1000);
    const parts = [Math.floor(seconds/60)%60,seconds%60];
    if (seconds >= 3600) parts.unshift(Math.floor(seconds/3600));
    return parts.map(n=>String(n).padStart(2,'0')).join(':');
  }

  function announce(text,tone='info') {
    clearTimeout(toastTimer);
    if (tone !== 'info') {
      status.textContent = '';
      problem.querySelector('span').textContent = text;
      problem.hidden = false;
      problem.scrollIntoView({block:'nearest'});
      return;
    }
    status.textContent = text;
    if (text && !text.endsWith('…')) {
      toastTimer = setTimeout(()=>{ status.textContent = ''; },1800);
    }
  }

  function validate() {
    const length = [...input.value.trim()].length;
    $('#note-length').textContent = length + ' / 500';
    hint.textContent = length > 500 ? '最多输入 500 字。' : length ? '' : '请输入 1–500 字的备注。';
    hint.toggleAttribute('data-invalid',length > 500);
    input.setAttribute('aria-invalid',String(length > 500 || (!length && !!input.value)));
    save.disabled = !length || length > 500 || !!writing || conflict;
  }

  function controls() {
    add.disabled = !ready() || !!draft || !!writing;
    for (const button of list.querySelectorAll('button')) {
      button.disabled = button.classList.contains('note-time') ? !ready() : !!writing || !!draft;
    }
    input.readOnly = cancel.disabled = !!writing;
    save.textContent = writing && draft ? '保存中…' : '保存';
    form.setAttribute('aria-busy',String(!!writing));
    validate();
  }

  function closeOptions(restore=false) {
    if (!openTools) return;
    const trigger = openTools.querySelector('.note-more');
    trigger.setAttribute('aria-expanded','false');
    openTools.querySelector('.note-options').hidden = true;
    openTools = null;
    if (restore) trigger.focus({preventScroll:true});
  }

  function toggleOptions(tools,keyboard) {
    const closing = openTools === tools;
    closeOptions();
    if (closing) return;
    openTools = tools;
    const panel = tools.querySelector('.note-options');
    tools.querySelector('.note-more').setAttribute('aria-expanded','true');
    panel.hidden = false;
    const rect = tools.getBoundingClientRect();
    const view = window.visualViewport;
    const top = view?.offsetTop ?? 0;
    const below = (view?.height ?? innerHeight) + top - rect.bottom;
    panel.classList.toggle('above',below < panel.offsetHeight + 24 && rect.top - top > below);
    panel.scrollIntoView({block:'nearest'});
    if (keyboard) panel.querySelector('.note-edit').focus({preventScroll:true});
  }

  function showRows(next) {
    if (rows && rows.length === next.length &&
        next.every((n,i)=>n.id === rows[i].id && n.revision === rows[i].revision)) return;
    rows = next;
    $('#note-count').textContent = '（' + rows.length + '）';
    $('#note-empty').hidden = !!rows.length;
    const active = document.activeElement;
    const focusId = active.closest('#note-list li')?.dataset.note;
    const focusClass = active.closest('.note-tools') ? 'note-more' : active.classList[0];
    closeOptions();
    const fragment = document.createDocumentFragment();
    const template = $('#note-row').content.firstElementChild;
    list.classList.toggle('has-hours',rows.some(n=>n.timeMs >= 3600000));
    for (const [index,n] of rows.entries()) {
      const row = template.cloneNode(true);
      row.dataset.note = n.id;
      const jump = row.querySelector('.note-time');
      jump.textContent = time(n.timeMs);
      jump.onclick = ()=>seek(n.timeMs);
      jump.setAttribute('aria-label','跳转到 ' + jump.textContent);
      row.querySelector('p').textContent = n.text;
      const state = row.querySelector('.note-state');
      state.querySelector('span').textContent = n.done ? '已处理' : '未处理';
      state.setAttribute('aria-checked',String(n.done));
      state.onclick = ()=>write('PATCH',{revision:n.revision,done:!n.done},n.id);
      state.title = n.done ? '恢复未处理' : '标记已处理';
      const tools = row.querySelector('.note-tools');
      const more = tools.querySelector('.note-more');
      const options = tools.querySelector('.note-options');
      options.id = 'note-options-'+n.id;
      more.setAttribute('aria-controls',options.id);
      more.setAttribute('aria-label','第 '+(index+1)+' 条备注的更多操作，'+jump.textContent);
      more.onclick = event=>toggleOptions(tools,event.detail===0);
      tools.querySelector('.note-edit').onclick = ()=>{
        closeOptions();
        begin(n);
      };
      tools.querySelector('.note-delete').onclick = ()=>{
        closeOptions(true);
        if (confirm('确定删除 ' + time(n.timeMs) + ' 的这条备注？')) write('DELETE',{revision:n.revision},n.id);
      };
      fragment.append(row);
    }
    list.replaceChildren(fragment);
    controls();
    if (focusId) (list.querySelector('[data-note="'+focusId+'"] .'+focusClass) || add).focus({preventScroll:true});
  }

  async function request(controller,method='GET',body,id) {
    const timeout = setTimeout(()=>controller.abort(),8000);
    try {
      const res = await fetch(url+(id ? '/'+id : ''),{
        method,signal:controller.signal,cache:'no-store',
        headers:body ? {'X-Review':'notes','Content-Type':'application/json'} : {},
        body:JSON.stringify(body)
      });
      if (!res.ok) throw Object.assign(new Error(await res.text()),{status:res.status});
      return await res.json();
    } catch (error) {
      if (error.status) throw error;
      throw new Error('连接中断或超时，请检查局域网和电脑上的审片服务。');
    } finally { clearTimeout(timeout); }
  }

  function showError(message) {
    errorBox.querySelector('span').textContent = message;
    errorBox.hidden = false;
  }

  async function refresh(manual=false) {
    if (reading || writing || signal.aborted || document.hidden) return;
    const task = reading = new AbortController();
    if (manual) announce('正在刷新备注…');
    try {
      const data = await request(task);
      if (signal.aborted || reading !== task) return;
      showRows(data);
      if (manual) errorBox.hidden = true;
      if (manual || status.textContent === '正在读取备注…') announce('');
      if (conflict && draft?.id) {
        const current = rows.find(n=>n.id === draft.id);
        feedback.textContent = current
          ? '备注已变化。下方已显示最新内容，请核对后再保存，或取消编辑。'
          : '这条备注已被删除。请复制未保存的文字，再取消编辑。';
        if (current) {
          draft.revision = current.revision;
          conflict = false;
          validate();
        }
      }
    } catch (error) {
      if (signal.aborted || reading !== task) return;
      if (manual || !rows) announce('');
      showError('备注读取失败。'+error.message);
    } finally {
      if (reading === task) reading = null;
    }
  }

  async function write(method,body,id) {
    if (writing || signal.aborted) return;
    reading?.abort();
    reading = null;
    const previous = document.activeElement.closest('#note-list li')?.dataset.note;
    writing = new AbortController();
    controls();
    feedback.textContent = '';
    announce(method === 'DELETE' ? '正在删除…' : '正在保存…');
    let reload = false;
    try {
      const next = await request(writing,method,body,id);
      if (signal.aborted) return;
      writing = null;
      showRows(next);
      errorBox.hidden = problem.hidden = true;
      if (draft) finish();
      else if (previous && document.activeElement === document.body)
        (list.querySelector('[data-note="'+previous+'"] .note-state') || add).focus({preventScroll:true});
      announce(method === 'DELETE' ? '备注已删除' : '备注已保存');
    } catch (error) {
      if (signal.aborted) return;
      const message = (method === 'DELETE' ? '删除未确认。' : '保存未确认。')+error.message;
      if (draft) {
        announce('');
        feedback.textContent = message;
      } else announce(message,'error');
      if (error.status === 409) {
        conflict = !!draft?.id;
        reload = true;
      }
    } finally {
      if (!signal.aborted) {
        writing = null;
        controls();
        if (reload) refresh();
      }
    }
  }

  function reveal() {
    if (!draft) return;
    const view = window.visualViewport;
    const top = view?.offsetTop ?? 0;
    const bottom = top + (view?.height ?? innerHeight);
    // 键盘只收缩可视视口的设备需要额外的页尾滚动距离。
    $('#notes').style.setProperty('--keyboard-space',Math.max(0,innerHeight-(view?.height ?? innerHeight))+'px');
    const rect = form.getBoundingClientRect();
    if (rect.bottom > bottom || rect.top < top) {
      const delta = rect.height > bottom-top ? input.getBoundingClientRect().top-top-4
        : rect.bottom > bottom ? rect.bottom-bottom+8 : rect.top-top-8;
      window.scrollBy(0,delta);
    }
  }

  function begin(note) {
    if (draft || writing) return;
    if (note) draft = {id:note.id,revision:note.revision,timeMs:note.timeMs,original:note.text};
    else {
      if (!ready()) return announce('请等待视频加载完成。','warn');
      const timeMs = Math.round(video.currentTime*1000);
      video.pause();
      if (timeMs > 604800000) return announce('仅支持 7 天以内的时间点。','warn');
      // 普通局域网 HTTP 也可用，不依赖安全上下文的 randomUUID。
      const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
      draft = {requestId,timeMs};
    }
    form.querySelector('label').textContent = (note ? '编辑备注' : '添加备注')+' · '+time(draft.timeMs);
    input.value = draft.original ?? '';
    feedback.textContent = '';
    announce('');
    form.hidden = false;
    controls();
    input.focus({preventScroll:true});
    reveal();
  }

  function finish() {
    const id = draft.id;
    if (!id) video.pause();
    draft = null;
    conflict = false;
    form.hidden = true;
    $('#notes').style.removeProperty('--keyboard-space');
    input.value = '';
    feedback.textContent = '';
    controls();
    const trigger = id && list.querySelector('[data-note="'+id+'"] .note-more');
    (trigger || add).focus({preventScroll:true});
  }

  function endSeek(message,tone) {
    if (!seeking) return;
    clearTimeout(seekTimer);
    seeking.abort();
    seeking = null;
    announce(message,tone);
  }

  async function seek(ms) {
    if (!ready() || ms/1000 > video.duration) return announce('视频尚未就绪或时间超出片长，无法定位。','warn');
    seeking?.abort();
    clearTimeout(seekTimer);
    const task = seeking = new AbortController();
    announce('正在定位…');
    seekTimer = setTimeout(()=>endSeek('定位超时，请检查网络后重试。','warn'),10000);
    try {
      // 防止两次列表轮询之间源已被替换。HEAD 不重载播放器，也不请求视频正文。
      const res = await fetch(video.src,{method:'HEAD',signal:task.signal,cache:'no-store'});
      if (task.signal.aborted) return;
      if (!res.ok) return endSeek('无法定位。'+(res.status === 409 || res.status === 404 ?
        '视频已更新或移除。' : '视频无法读取。'),'warn');
      if (!ready() || ms/1000 > video.duration) return endSeek('视频尚未就绪或时间超出片长。','warn');
      video.addEventListener('seeked',()=>{
        if (Math.abs(video.currentTime-ms/1000) > 0.5) endSeek('未能定位到指定时间，请重试。','warn');
        else endSeek('已定位到 '+time(ms));
      },{once:true,signal:task.signal});
      video.currentTime = ms/1000;
      if (!draft && video.getBoundingClientRect().top < 0) video.scrollIntoView({block:'nearest'});
    } catch {
      if (!task.signal.aborted) endSeek('定位失败，请检查网络或视频状态。','error');
    }
  }

  on(add,'click',()=>begin());
  on(input,'input',validate);
  on(cancel,'click',finish);
  on(problem.querySelector('button'),'click',()=>{
    problem.hidden = true;
    add.focus({preventScroll:true});
  });
  // Safari 触碰非交互文本时未必派发 click，触点落在菜单外即可收起。
  for (const type of ['pointerdown','click','focusin']) {
    document.addEventListener(type,event=>{
      if (openTools && !openTools.contains(event.target)) closeOptions();
    },{capture:true,signal});
  }
  on(document,'keydown',event=>{
    if (event.key === 'Escape' && openTools) {
      event.preventDefault();
      closeOptions(true);
    }
  });
  on(errorBox.querySelector('button'),'click',()=>refresh(true));
  on(form,'submit',event=>{
    event.preventDefault();
    if (!draft || save.disabled) return;
    const text = input.value.trim();
    if (draft.id) write('PATCH',{text,revision:draft.revision},draft.id);
    else write('POST',{text,timeMs:draft.timeMs,requestId:draft.requestId});
  });
  if (window.visualViewport) on(visualViewport,'resize',()=>{
    if (document.activeElement === input) requestAnimationFrame(reveal);
    else $('#notes').style.removeProperty('--keyboard-space');
  });
  for (const event of ['loadedmetadata','durationchange','emptied','error']) on(video,event,controls);
  on(video,'error',()=>endSeek('视频加载出错，无法定位。','error'));
  // 按下时立即反馈，滚动取消时不触发点击。
  on($('#notes'),'pointerdown',event=>{
    if (event.isPrimary && event.button === 0) event.target.closest('button')?.classList.add('is-pressed');
  });
  for (const type of ['pointerup','pointercancel','pointerout','lostpointercapture']) {
    on($('#notes'),type,event=>event.target.closest('button')?.classList.remove('is-pressed'));
  }
  signal.addEventListener('abort',()=>{
    closeOptions();
    problem.hidden = true;
    reading?.abort();
    writing?.abort();
    seeking?.abort();
    clearTimeout(seekTimer);
    draft = null;
    input.value = '';
    $('#notes').style.removeProperty('--keyboard-space');
    form.hidden = errorBox.hidden = $('#note-empty').hidden = true;
    $('#note-count').textContent = '';
    list.replaceChildren();
    announce('');
  },{once:true});
  controls();
  announce('正在读取备注…');
  refresh();
  return {refresh,dirty,draftText:()=>input.value};
}
