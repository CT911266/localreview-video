async function prediction(video,info,signal) {
  const lines = [];
  const yn = n => n === true ? '是' : n === false ? '否' : '未知';
  const {mime,codec,width,height,bitrate,fps,audio} = info;
  const contentType = mime && codec && mime+'; codecs="'+codec+'"';
  let hint;
  try { if (contentType) hint = video.canPlayType(contentType); } catch {}
  lines.push('浏览器视频预判 '+({maybe:'可能',probably:'很可能','':'未声明支持'}[hint] || '未知'));
  const config = {type:'file',video:{contentType,width,height,bitrate,framerate:fps}};
  if (audio) config.audio = {contentType:audio.codec && mime?.replace('video/','audio/')+'; codecs="'+audio.codec+'"',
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
