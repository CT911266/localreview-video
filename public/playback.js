function reviewTime(ms) {
  const seconds = Math.floor(ms/1000);
  const parts = [Math.floor(seconds/60)%60,seconds%60];
  if (seconds >= 3600) parts.unshift(Math.floor(seconds/3600));
  return parts.map(n=>String(n).padStart(2,'0')).join(':');
}

// 只读写本功能的一个键。每次补存前重新读取，保留其他页面写入的不同版本。
function reviewProgress(item,seconds) {
  const key = 'review-progress-v1';
  const id = item.id+':'+item.version;
  try {
    const raw = localStorage.getItem(key);
    let data;
    try { data = JSON.parse(raw); } catch { /* 忽略损坏的记录 */ }
    const now = Date.now();
    const valid = Object.entries(data && typeof data==='object' ? data : {}).filter(([name,entry])=>
      /^[a-f0-9]{64}:[a-f0-9]{64}$/.test(name) &&
      Number.isFinite(entry?.seconds) && entry.seconds >= 1 &&
      Number.isSafeInteger(entry.updated) && entry.updated <= now && now-entry.updated < 30*86400000);
    const entries = valid.sort((a,b)=>b[1].updated-a[1].updated);
    if (seconds !== undefined) {
      const index = entries.findIndex(([name])=>name === id);
      if (index >= 0) entries.splice(index,1);
      if (seconds >= 1) entries.unshift([id,{seconds,updated:now}]);
    }
    const records = Object.fromEntries(entries.slice(0,100));
    const next = JSON.stringify(records);
    if (raw !== next && (raw !== null || entries.length)) {
      if (entries.length) localStorage.setItem(key,next);
      else localStorage.removeItem(key);
    }
    return records[id]?.seconds;
  } catch { /* 站点存储不可用时仍允许原生播放和定位。 */ }
}

function reviewTimeline(video,item,signal,announce) {
  const on = (type,fn)=>video.addEventListener(type,fn,{signal});
  const ready = ()=>!video.error && video.readyState >= 1 && Number.isFinite(video.duration) && video.duration > 0;
  let resume = reviewProgress(item);
  let task, timeout, lastSave = performance.now();

  function save() {
    if (resume || task?.kind === 'resume' || !ready() || video.seeking || !Number.isFinite(video.currentTime)) return;
    lastSave = performance.now();
    reviewProgress(item,video.ended || video.currentTime >= video.duration ? 0 : video.currentTime);
  }

  function reachable(target) {
    const ranges = video.seekable;
    for (let i=0;i<ranges.length;i++) {
      if (ranges.start(i) <= target && ranges.end(i) >= target) return true;
    }
    return false;
  }

  function cancel() {
    clearTimeout(timeout);
    clearTimeout(task?.retryCheck);
    task?.controller.abort();
    task = null;
  }

  function fail(message) {
    cancel();
    announce(message,'warn');
  }

  function complete() {
    if (video.seeking) return;
    if (task?.issued) {
      const {target,kind} = task;
      if (Math.abs(video.currentTime-target) > 0.5) {
        // WebKit 续播时 seeked 可能先报告旧帧，等可播放后再判定结果，不重复跳转。
        if (kind === 'resume' && video.paused) {
          // 暂停可能冻结旧帧。保留待核对的进度，继续播放后检查，用户主动定位仍优先。
          clearTimeout(timeout);
          clearTimeout(task.retryCheck);
          task.awaitPlay = true;
          return;
        }
        if (kind === 'resume' && !task.retryCheck) {
          task.retryCheck = setTimeout(complete,350);
          return;
        }
        return fail('未能定位到指定时间，请重试。');
      }
      cancel();
      announce((kind === 'resume' ? '已恢复至 ' : '已定位到 ')+reviewTime(Math.round(target*1000)));
    }
    save();
  }

  function apply() {
    const {target,reveal} = task;
    if (!ready() || !reachable(target)) return fail('视频暂时无法定位，请等待加载后重试。');
    task.issued = true;
    if (reveal && video.getBoundingClientRect().top < 0) video.scrollIntoView({block:'nearest'});
    if (video.currentTime === target && !video.seeking) return complete();
    try {
      video.currentTime = target;
      if (!video.seeking) complete();
    } catch { fail('定位失败，请检查网络或视频状态。'); }
  }

  async function seek(target,kind,reveal=false) {
    cancel();
    if (!ready() || !Number.isFinite(target) || target < 0 || target > video.duration)
      return fail('视频尚未就绪或时间超出片长，无法定位。');
    if (!reachable(target)) return fail('视频暂时无法定位，请等待加载后重试。');
    resume = undefined;
    const request = task = {target,kind,reveal,controller:new AbortController(),
      previous:video.seeking ? video.currentTime : null};
    timeout = setTimeout(()=>fail('定位超时，请检查网络后重试。'),10000);
    // 续播紧跟本次选片的媒体响应。其余定位沿用备注的版本校验，不重载视频。
    if (kind === 'resume') return apply();
    announce('正在定位…');
    try {
      const res = await fetch(video.src,{method:'HEAD',signal:request.controller.signal,cache:'no-store'});
      if (task !== request) return;
      if (!res.ok) return fail('无法定位。'+([409,404].includes(res.status) ? '视频已更新或移除。' : '视频无法读取。'));
      if (video.seeking && video.currentTime !== request.previous) return nativeSeek();
      apply();
    } catch {
      if (task === request) fail('定位失败，请检查网络或视频状态。');
    }
  }

  // 等待 HEAD 时累计连续按压。直接操作原生进度条时，以更新的原生目标为准。
  function skip(delta) {
    const base = task?.kind === 'skip' ? task.target : video.currentTime;
    seek(Math.min(video.duration,Math.max(0,base+delta)),'skip');
  }
  function nativeSeek() {
    resume = undefined;
    if (!task) return;
    const expected = task.issued ? task.target : task.previous;
    if (video.currentTime === expected || (task.issued && Math.abs(video.currentTime-expected) < 0.05)) return;
    cancel();
    announce('');
  }

  function restore() {
    if (!resume || !ready()) return;
    if (resume >= video.duration) {
      resume = undefined;
      reviewProgress(item,0);
    } else if (video.seeking) nativeSeek();
    else if (reachable(resume)) seek(resume,'resume');
  }

  document.querySelector('#rewind').addEventListener('click',()=>skip(-5),{signal});
  document.querySelector('#forward').addEventListener('click',()=>skip(5),{signal});
  for (const type of ['loadedmetadata','canplay','progress','playing']) on(type,restore);
  on('seeking',nativeSeek);
  on('seeked',complete);
  on('playing',()=>{
    if (!task?.awaitPlay || video.paused) return;
    task.awaitPlay = false;
    task.retryCheck = setTimeout(complete,350);
  });
  for (const type of ['canplay','timeupdate']) on(type,()=>{
    if ((task?.retryCheck || task?.awaitPlay) && Math.abs(video.currentTime-task.target)<=0.5) complete();
  });
  on('error',()=>{ if (task) fail('视频加载出错，无法定位。'); });
  on('timeupdate',()=>{
    if (!video.paused && performance.now()-lastSave >= 2500) save();
  });
  on('pause',save);
  on('ended',()=>{ if (video.ended) reviewProgress(item,0); });
  document.addEventListener('visibilitychange',()=>{ if (document.hidden) save(); },{signal});
  window.addEventListener('pagehide',save,{signal});
  signal.addEventListener('abort',()=>{
    save();
    cancel();
  },{once:true});
  return {seek};
}

async function prediction(video,info,signal) {
  const lines = [];
  const yn = n => n === true ? '是' : n === false ? '否' : '未知';
  const {mime,codec,width,height,bitrate,fps,audio} = info;
  const contentType = mime && codec && mime+'; codecs="'+codec+'"';
  let hint;
  try { if (contentType) hint = video.canPlayType(contentType); } catch {}
  lines.push('浏览器视频预判 '+({maybe:'可能',probably:'很可能','':'未声明支持'}[hint] || '未知'));
  const config = {type:'file',video:{contentType,width,height,bitrate,framerate:fps}};
  if (audio) config.audio = {contentType:mime && audio.codec && mime.replace('video/','audio/')+'; codecs="'+audio.codec+'"',
    channels:audio.channels && String(audio.channels),samplerate:audio.samplerate,bitrate:audio.bitrate};
  let result;
  try {
    if (Object.values(config.video).every(Boolean) && (!audio || Object.values(config.audio).every(Boolean)) &&
        navigator.mediaCapabilities?.decodingInfo) {
      let timer;
      const timeout = new Promise(resolve=>{
        timer = setTimeout(resolve,1800);
        signal.addEventListener('abort',()=>resolve(),{once:true});
      });
      try { result = await Promise.race([navigator.mediaCapabilities.decodingInfo(config),timeout]); }
      finally { clearTimeout(timer); }
    }
  } catch {}
  lines.push('文件预判  支持 '+yn(result?.supported)+' · 流畅 '+yn(result?.smooth)+' · 节能 '+yn(result?.powerEfficient));
  return lines.join('\n');
}

async function inspectSource(video,url,signal,panel) {
  try {
    let res;
    // 正常并发由服务端排队。仅在队列已满时退避重试，最后一次约在 5.5 秒后。
    for (const delay of [0,500,1000,2000,2000]) {
      if (delay) await new Promise(resolve=>{
        const timer = setTimeout(done,delay);
        function done() {
          clearTimeout(timer);
          signal.removeEventListener('abort',done);
          resolve();
        }
        signal.addEventListener('abort',done,{once:true});
      });
      if (signal.aborted) return;
      res = await fetch(url.replace('/media/','/api/info/'),{signal,headers:{'X-Review':'info'}});
      if (res.status!==429 || signal.aborted) break;
    }
    if (signal.aborted) return;
    if (!res.ok) throw new Error(await res.text());
    const m = await res.json();
    if (signal.aborted) return;
    const rows = ['当前播放  原画直连',...mediaRows(m)];
    const note = document.createElement('span');
    note.className = 'source-note';
    note.textContent = '源文件能力检测仅供参考，以实际画面和声音为准。';
    panel.replaceChildren(rows.join('\n')+'\n',note);
    const result = await prediction(video,m,signal);
    if (!signal.aborted) note.before(result+'\n');
    return true;
  } catch (e) {
    if (!signal.aborted) panel.textContent = '原画直连 · 源参数未知。'+(e instanceof TypeError ? '请检查网络。' : e.message);
    return false;
  }
}

function mediaRows(m) {
  const a = m.audio;
  const size = [m.width,m.height].every(n=>Number.isInteger(n) && n>0)
    ? m.width+' × '+m.height : null;
  const value = (n,unit='')=>n ? n+unit : '未知';
  const rate = n=>value(n && (n/1e6).toFixed(3),' Mbps');
  return ['封装  '+value(m.container),
    '视频  '+[value(m.video),m.profile,m.codec || m.tag].filter(Boolean).join(' · '),
    '分辨率  '+value(size)+(m.rotation?' · 旋转 '+m.rotation+'°':''),
    '平均帧率  '+value(m.fps?.toFixed(3),' fps')+(m.variable?'（可变帧率）':'（可变性未知）'),
    '时长  '+value(m.duration?.toFixed(2),' 秒'),
    '视频平均码率  '+rate(m.bitrate),'总平均码率  '+rate(m.total),
    '位深 / 色彩  '+value(m.depth,' bit')+' / '+value(m.color),
    a?'音频  '+[a.name,value(a.samplerate,' Hz'),value(a.channels,' 声道'),value(a.bitrate && (a.bitrate/1000).toFixed(1),' kbps')].join(' · '):'无音轨'];
}
