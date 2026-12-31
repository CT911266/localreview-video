// 定位和备注共用一个提示区。定位重试不能清除未解决的备注写入错误。
function reviewFeedback(signal) {
  const status = document.querySelector('#note-status');
  const problem = document.querySelector('#note-problem');
  let timer;
  function announce(text,tone='info',source='notes') {
    clearTimeout(timer);
    if (tone !== 'info') {
      status.textContent = '';
      problem.dataset.source = source;
      problem.querySelector('span').textContent = text;
      problem.hidden = false;
      problem.scrollIntoView({block:'nearest'});
      return;
    }
    if (source === 'seek' && problem.dataset.source === source) problem.hidden = true;
    status.textContent = text;
    if (text && !text.endsWith('…')) timer = setTimeout(()=>{ status.textContent = ''; },1800);
  }
  signal.addEventListener('abort',()=>{
    clearTimeout(timer);
    status.textContent = '';
    problem.hidden = true;
  },{once:true});
  return announce;
}

// 每次选片独立持有请求和草稿。切换时由播放器的同一信号释放。
function reviewNotes(video, item, signal, timeline, announce, confirmAction, syncViewport) {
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
  const dirty = () => !!draft && (attach.checked || input.value !== (draft.original ?? ''));
  let draft, rows, reading, writing;
  let conflict = false;
  let openTools;

  const time = reviewTime;
  const frames = '/api/frames/'+item.id+'/'+item.version+'/';
  const source = location.origin+'/media/'+item.id+'/'+item.version;
  const attach = $('#attach-frame');
  const candidate = $('#frame-draft');
  const frameHint = $('#frame-hint');
  const viewer = $('#frame-dialog');
  const large = viewer.querySelector('img');
  let previewId, capture;

  function release() {
    capture?.abort();
    capture = null;
    candidate.hidden = true;
    candidate.removeAttribute('src');
    attach.checked = false;
    if (draft) draft.image = null;
  }

  // drawImage 必须与暂停在同一任务。异步压缩只读这张画布，绝不回读已拖动的视频。
  async function snapshot(target) {
    const task = capture = new AbortController();
    const canvas = document.createElement('canvas');
    const matches = ()=>video.paused && !video.seeking && !video.error && video.readyState>=2 &&
      video.src===source && video.currentSrc===source && Math.round(video.currentTime*1000)===target.timeMs;
    const timer = setTimeout(()=>task.abort(),3000);
    frameHint.textContent = '正在准备截图…';
    let stage='画面未就绪或时间点已变化';
    try {
      const w=video.videoWidth, h=video.videoHeight;
      if (!matches() || !w || !h) throw Error();
      const scale=Math.min(1,1600/Math.max(w,h));
      canvas.width=Math.max(1,Math.round(w*scale));
      canvas.height=Math.max(1,Math.round(h*scale));
      stage='抓取画面失败';
      canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);
      if (!matches()) throw Error();
      stage='JPEG 编码失败';
      for (const quality of [.8,.65,.48]) {
        const blob=await new Promise((resolve,reject)=>{
          task.signal.addEventListener('abort',()=>reject(Error()),{once:true});
          canvas.toBlob(resolve,'image/jpeg',quality);
        });
        if (task.signal.aborted || !blob || blob.type!=='image/jpeg' || !blob.size) throw Error();
        if (blob.size>1048576) continue;
        const reader=new FileReader();
        const preview=await new Promise((resolve,reject)=>{
          reader.onload=()=>resolve(reader.result);
          reader.onerror=reader.onabort=reject;
          task.signal.addEventListener('abort',()=>reader.abort(),{once:true});
          reader.readAsDataURL(blob);
        });
        if (task.signal.aborted || draft!==target) return;
        target.image=blob;
        candidate.src=preview;
        frameHint.textContent='HDR 颜色仅供参考';
        attach.disabled=!!writing;
        return;
      }
      stage='截图超过 1 MiB';
      throw Error();
    } catch {
      if (draft===target && !signal.aborted)
        frameHint.textContent=(task.signal.aborted?'截图准备超时':stage)+'，可保存文字。';
    } finally {
      clearTimeout(timer);
      canvas.width=canvas.height=0;
      if (capture===task) capture=null;
    }
  }

  on(attach,'change',()=>{ candidate.hidden=!attach.checked; });
  on(candidate,'error',()=>{
    if (!draft?.image || !candidate.hasAttribute('src')) return;
    release();
    attach.disabled=true;
    frameHint.textContent='截图预览失败，可保存文字。';
  });
  dialogAction($('#frame-close'),()=>viewer.close());
  on(viewer,'close',()=>{
    if (viewer.open) return;
    large.removeAttribute('src');
    const trigger=list.querySelector('[data-note="'+previewId+'"] .frame-thumb');
    (trigger || add).focus({preventScroll:true});
  });
  on(large,'error',()=>{
    if (!viewer.open) return;
    large.hidden=true;
    viewer.querySelector('span').textContent='截图加载失败，请稍后重试。';
  });

  function thumbnail(row,n) {
    const button=document.createElement('button');
    button.type='button';
    button.className='frame-thumb';
    const image=new Image();
    image.alt='放大 '+time(n.timeMs)+' 的截图';
    image.loading='lazy';
    image.onerror=()=>{
      const message=document.createElement('span');
      message.className='frame-error';
      message.textContent='截图加载失败';
      button.replaceWith(message);
    };
    image.src=frames+n.frame;
    button.append(image);
    button.onclick=()=>{
      previewId=n.id;
      viewer.querySelector('span').textContent='';
      $('#frame-title').textContent=time(n.timeMs)+' · 备注截图';
      large.hidden=false;
      large.src=image.src;
      syncViewport(viewer);
      viewer.showModal();
    };
    row.append(button);
  }

  // 只解码已显示的候选 JPEG。即使用户拖动了进度，也不再读取 video。
  async function baseline(abort) {
    await candidate.decode();
    abort.throwIfAborted();
    const canvas=document.createElement('canvas');
    canvas.width=candidate.naturalWidth;
    canvas.height=candidate.naturalHeight;
    let worker;
    try {
      const ctx=canvas.getContext('2d');
      ctx.drawImage(candidate,0,0);
      const pixels=ctx.getImageData(0,0,canvas.width,canvas.height);
      worker=new Worker('/frame-worker.js');
      return await new Promise((resolve,reject)=>{
        abort.addEventListener('abort',()=>reject(Error()),{once:true});
        worker.onerror=()=>reject(Error());
        worker.onmessage=({data})=>data ? resolve(data) : reject(Error());
        worker.postMessage(pixels,[pixels.data.buffer]);
      });
    } finally {
      worker?.terminate();
      canvas.width=canvas.height=0;
    }
  }

  async function upload(controller,body) {
    const transfer=new AbortController();
    const cancel=()=>transfer.abort();
    controller.signal.addEventListener('abort',cancel,{once:true});
    const timeout=setTimeout(cancel,8000);
    let stage='读取截图失败';
    const send=bytes=>fetch(frames+body.requestId,{
        method:'POST',body:bytes,signal:transfer.signal,
        headers:{'Content-Type':'image/jpeg','X-Review':'notes'}
      });
    try {
      const image=draft.image;
      const bytes=await image.arrayBuffer();
      stage='截图上传连接失败';
      let response=await send(bytes);
      if (response.status===400 && !transfer.signal.aborted) {
        stage='截图重新编码失败';
        announce('正在重新编码截图…');
        const encoded=await baseline(transfer.signal);
        transfer.signal.throwIfAborted();
        // 文字保存失败再次提交时，沿用已暂存的相同字节。
        draft.image=new Blob([encoded],{type:'image/jpeg'});
        stage='截图重传连接失败';
        response=await send(encoded);
      }
      if (response.status===204) body.frame=body.requestId;
      else {
        const reason=({400:'截图格式校验失败',403:'上传来源校验失败',409:'截图或视频版本冲突',
          413:'截图超过 1 MiB',415:'截图类型不支持',503:'截图存储不可用'})[response.status];
        return (reason || '截图上传失败')+'（'+response.status+'）';
      }
    } catch { return transfer.signal.aborted?'截图上传超时':stage; }
    finally {
      clearTimeout(timeout);
      controller.signal.removeEventListener('abort',cancel);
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
    updateCopy();
    add.disabled = !ready() || !!draft || !!writing;
    for (const button of list.querySelectorAll('button')) {
      button.disabled = button.classList.contains('note-time') ? !ready() : !!writing || !!draft;
    }
    attach.disabled = !draft?.image || !!writing;
    input.readOnly = cancel.disabled = !!writing;
    save.textContent = writing && draft ? '保存中…' : '保存';
    form.setAttribute('aria-busy',String(!!writing));
    validate();
  }

  function closeOptions(restore=false) {
    if (!openTools) return;
    const trigger = openTools.querySelector('[aria-expanded]');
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
    tools.querySelector('[aria-expanded]').setAttribute('aria-expanded','true');
    panel.hidden = false;
    const rect = tools.getBoundingClientRect();
    const view = window.visualViewport;
    const top = view?.offsetTop ?? 0;
    const playerBottom = video.getBoundingClientRect().bottom;
    const above = rect.top - Math.max(top,playerBottom);
    const below = (view?.height ?? innerHeight) + top - rect.bottom;
    panel.classList.toggle('above',below < panel.offsetHeight + 24 && above >= panel.offsetHeight + 8);
    panel.scrollIntoView({block:'nearest'});
    if (keyboard) panel.querySelector('button:enabled')?.focus({preventScroll:true});
  }

  const tools = $('#notes-tools');
  const more = $('#notes-more');
  const copy = $('#copy-pending');
  const dialog = $('#copy-dialog');
  const text = $('#copy-text');
  const help = $('#copy-help');
  const instructions = '未能自动复制。点「复制」即可复制全部内容。';
  let stale = false, copying = false;

  function updateCopy() {
    const available = rows?.some(n=>!n.done);
    copy.disabled = !available || !!writing || copying;
    $('#copy-hint').textContent = !rows ? (stale ? '备注读取失败，请刷新备注。' : '正在读取备注…')
      : writing ? '请等待备注保存完成。'
      : stale ? '同步失败，当前已加载的备注可能不是最新。'+(available ? '' : '暂无待处理备注。')
      : available ? '' : '暂无待处理备注';
  }

  function copyAll() {
    const content = text.value;
    let accepted = false;
    try {
      text.focus({preventScroll:true});
      text.select();
      text.setSelectionRange(0,content.length);
      // 只在确认选区覆盖全文后交给浏览器，避免复制原来的局部选区。
      if (document.activeElement===text && text.selectionStart===0 && text.selectionEnd===content.length) {
        accepted = document.execCommand('copy');
      }
    } catch { /* 保留只读正文，允许系统菜单复制。 */ }
    help.dataset.failed = String(!accepted);
    help.textContent = accepted ? '已请求复制全文，请粘贴核对。'
      : '复制失败。请长按文本全选后用系统菜单复制，电脑可按 Ctrl+A、Ctrl+C。';
  }

  function dialogAction(button,action) {
    on(button,'pointerdown',()=>button.classList.add('is-pressed'));
    for (const type of ['pointerup','pointercancel','pointerleave','lostpointercapture']) {
      on(button,type,()=>button.classList.remove('is-pressed'));
    }
    // Safari 收起文本选区时可能不产生 click。在按钮内抬手才执行，并阻止合成点击穿透。
    button.addEventListener('touchend',event=>{
      if (event.touches.length || event.changedTouches.length!==1) return;
      const {clientX,clientY} = event.changedTouches[0];
      if (document.elementFromPoint(clientX,clientY)!==button) return;
      event.preventDefault();
      action();
    },{passive:false,signal});
    on(button,'click',action);
  }

  on(more,'click',event=>toggleOptions(tools,event.detail===0));
  on(copy,'click',async ()=>{
    if (copy.disabled || !rows) return;
    // 服务端已按时间稳定排序。只在正文已确认后取快照，保留点击时的剪贴板授权。
    const pending = rows.filter(n=>!n.done);
    if (!pending.length) return;
    const content = ['视频：'+item.name,'待处理备注（'+pending.length+'）',
      ...pending.map(n=>time(n.timeMs)+' '+n.text)].join('\n');
    closeOptions(true);
    copying = true;
    updateCopy();
    try {
      await navigator.clipboard.writeText(content);
      if (!signal.aborted) announce('已复制 '+pending.length+' 条待处理备注');
    } catch {
      if (signal.aborted) return;
      text.value = content;
      if (document.fullscreenElement || video.webkitDisplayingFullscreen) return;
      delete help.dataset.failed;
      help.textContent = instructions;
      dialog.showModal();
      text.setSelectionRange(0,0);
      text.scrollTop = 0;
    } finally {
      copying = false;
      if (!signal.aborted) updateCopy();
    }
  });
  dialogAction($('#copy-manual'),copyAll);
  dialogAction($('#copy-close'),()=>dialog.close());
  on(dialog,'close',()=>{
    // close 异步派发。若已重开或用户已选定其他输入框，不清空新内容或抢回焦点。
    if (dialog.open) return;
    text.value = '';
    if (document.activeElement === document.body || dialog.contains(document.activeElement)) {
      more.focus({preventScroll:true});
    }
  });

  function showRows(next) {
    if (rows && rows.length === next.length &&
        next.every((n,i)=>n.id === rows[i].id && n.revision === rows[i].revision)) return;
    rows = next;
    $('#note-count').textContent = '（' + rows.length + '）';
    $('#note-empty').hidden = !!rows.length;
    const active = document.activeElement;
    const focusId = active.closest('#note-list li')?.dataset.note;
    const focusClass = active.closest('.note-tools') ? 'note-more' : active.classList[0];
    if (openTools !== tools) closeOptions();
    const fragment = document.createDocumentFragment();
    const thumbnails=new Map([...list.querySelectorAll('.frame-thumb')].map(b=>[b.closest('li').dataset.note,b]));
    const template = $('#note-row').content.firstElementChild;
    list.classList.toggle('has-hours',rows.some(n=>n.timeMs >= 3600000));
    for (const [index,n] of rows.entries()) {
      const row = template.cloneNode(true);
      row.dataset.note = n.id;
      const jump = row.querySelector('.note-time');
      jump.textContent = time(n.timeMs);
      jump.onclick = ()=>timeline.seek(n.timeMs/1000,'note',!draft);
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
        confirmAction('删除这条备注？',time(n.timeMs)+' · '+n.text,'删除',more,
          ()=>write('DELETE',{revision:n.revision},n.id));
      };
      if (n.frame) {
        if (thumbnails.has(n.id)) row.append(thumbnails.get(n.id));
        else thumbnail(row,n);
      }
      fragment.append(row);
    }
    list.replaceChildren(fragment);
    controls();
    if (focusId && !document.querySelector('dialog[open]')) (list.querySelector('[data-note="'+focusId+'"] .'+focusClass) || add).focus({preventScroll:true});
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
      stale = false;
      showRows(data);
      updateCopy();
      errorBox.hidden = true;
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
      stale = true;
      updateCopy();
      if (manual || status.textContent === '正在读取备注…') announce('');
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
      const wanted=method==='POST' && attach.checked;
      let frameError;
      if (wanted) {
        announce('正在上传截图…');
        frameError=await upload(writing,body);
        if (signal.aborted) return;
        announce('正在保存…');
      }
      let next;
      try { next=await request(writing,method,body,id); }
      catch (error) {
        if (error.status!==422 || !body.frame || signal.aborted) throw error;
        delete body.frame;
        frameError='截图关联失败（422）';
        next=await request(writing,method,body,id);
      }
      if (signal.aborted) return;
      writing = null;
      stale = false;
      showRows(next);
      errorBox.hidden = problem.hidden = true;
      if (draft) finish();
      else if (previous && document.activeElement === document.body)
        (list.querySelector('[data-note="'+previous+'"] .note-state') || add).focus({preventScroll:true});
      if (wanted && !body.frame) announce('文字备注已保存，截图未保存。'+frameError+'。','warn');
      else announce(method === 'DELETE' ? '备注已删除' : '备注已保存');
    } catch (error) {
      if (signal.aborted) return;
      stale = true;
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
      video.pause();
      const timeMs = Math.round(video.currentTime*1000);
      if (timeMs > 604800000) return announce('仅支持 7 天以内的时间点。','warn');
      // 普通局域网 HTTP 也可用，不依赖安全上下文的 randomUUID。
      const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
      draft = {requestId,timeMs};
      snapshot(draft);
    }
    $('#frame-choice').hidden=!!note;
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
    release();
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
  // 按下时立即反馈，滚动取消时不触发点击。
  on($('#notes'),'pointerdown',event=>{
    if (event.isPrimary && event.button === 0) event.target.closest('button')?.classList.add('is-pressed');
  });
  for (const type of ['pointerup','pointercancel','pointerout','lostpointercapture']) {
    on($('#notes'),type,event=>event.target.closest('button')?.classList.remove('is-pressed'));
  }
  signal.addEventListener('abort',()=>{
    closeOptions();
    reading?.abort();
    writing?.abort();
    viewer.close();
    large.removeAttribute('src');
    dialog.close();
    text.value = '';
    release();
    draft = null;
    input.value = '';
    $('#notes').style.removeProperty('--keyboard-space');
    form.hidden = errorBox.hidden = $('#note-empty').hidden = true;
    $('#note-count').textContent = '';
    list.replaceChildren();
  },{once:true});
  controls();
  announce('正在读取备注…');
  refresh();
  return {refresh,dirty,draftText:()=>input.value};
}
