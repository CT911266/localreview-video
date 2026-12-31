import test from 'node:test';
import assert from 'node:assert/strict';
import {project} from './helpers.mjs';
import {execFileSync} from 'node:child_process';
import {readdirSync,writeFileSync,statSync,readFileSync,linkSync,symlinkSync,unlinkSync,copyFileSync} from 'node:fs';
import {join} from 'node:path';
import {get as request} from 'node:http';
import {chromium} from 'playwright-core';
import {createHash} from 'node:crypto';

async function openInfo(page) {
  await page.locator('summary').click();
  await page.locator('#info').click();
  await page.locator('dialog[open]').waitFor();
}

test('原画、探测、访问控制与 Chrome 播放',async t=>{
  const {video,start,cwd} = project(t);
  const root = 'http://127.0.0.1:18764';
  const file = name=>join(video,name);
  const ff = (...args)=>execFileSync('ffmpeg',['-loglevel','error',...args],{windowsHide:true});
  const name = '中文 & #.MP4';
  const make = (out,size,extra=[],audio='aac')=>ff('-f','lavfi','-i','testsrc2=s='+size+':r=24','-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','10','-c:a',audio,...extra,file(out));
  const avc = ['-c:v','libx264','-preset','ultrafast'];
  // 部分导出器把 ftyp 品牌也写入元数据，FFprobe 会将两个来源合并为 isom;isom。
  make(name,'640x360',[...avc,'-movflags','use_metadata_tags','-metadata','major_brand=isom',
    '-metadata','compatible_brands=isomiso2avc1mp41']);
  make('竖.MOV','360x640',avc);
  make('43.m4v','320x240',avc);
  make('34.MKV','240x320',avc);
  make('vp9.WebM','320x180',['-c:v','libvpx-vp9','-speed','8','-deadline','realtime'],'libopus');
  make('vfr.mp4','320x180',[...avc,'-vf','select=if(lt(t\\,2)\\,1\\,not(mod(n\\,2)))','-fps_mode','vfr']);
  for (const tag of ['hvc1','hev1']) make(tag+'.mp4','320x180',['-c:v','libx265','-x265-params','log-level=error:pools=2','-preset','ultrafast','-tag:v',tag,'-pix_fmt',tag==='hvc1'?'yuv420p':'yuv420p10le']);
  ff('-display_rotation','90','-i',file(name),'-c','copy',file('rotate.mp4'));
  ff('-i',file(name),'-vn','-c','copy',file('audio.mp4'));
  writeFileSync(file('bad.mp4'),'broken');
  writeFileSync(file('text.txt'),'private');
  linkSync(join(cwd,'server.mjs'),file('hard.mp4'));
  symlinkSync(join(cwd,'network.mjs'),file('outside.mp4'));
  const before = readFileSync(file(name)), stat = statSync(file(name));
  const log = await start(18764);
  const lan = log.match(/http:\/\/(?!127\.)[\d.]+:18764\//)?.[0];
  const get = (path,options)=>fetch(root+path,options);
  const list = async()=> (await get('/api/videos')).json();
  const items = await list();
  assert.equal(items.length,11);
  let previousFile;
  for (const item of items) {
    const s=statSync(file(item.name),{bigint:true});
    assert.equal(item.mtime,Number(s.mtimeMs));
    assert.equal(item.size,Number(s.size));
    assert.equal(item.version,createHash('sha256').update(
      [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join('-')).digest('hex'));
    if (previousFile) assert.ok(previousFile.time>s.mtimeNs ||
      (previousFile.time===s.mtimeNs && previousFile.name<item.name));
    previousFile={time:s.mtimeNs,name:item.name};
  }
  const url = n=>{ const m = items.find(i=>i.name===n); return '/media/'+m.id+'/'+m.version; };
  const info = async n=>{
    const res = await get(url(n).replace('/media/','/api/info/'),{headers:{'X-Review':'info'}});
    assert.equal(res.status,200,n);
    return res.json();
  };
  for (const [n,mime] of [[name,'mp4'],['竖.MOV','quicktime'],['43.m4v','x-m4v'],['34.MKV','x-matroska'],['vp9.WebM','webm']]) {
    const res = await get(url(n),{method:'HEAD'});
    assert.equal(res.headers.get('content-type'),'video/'+mime);
    assert.equal((await res.arrayBuffer()).byteLength,0);
  }
  const path = url(name);
  // 使用旧版合法请求形状，确认没有保留任务或派生媒体路由。
  const previous = path.replace('/media/','/api/preview/');
  const token = 'a'.repeat(48);
  const headers = {Origin:root,'X-Review':'preview'};
  for (const mode of ['compat','remux','encode',4,8,12,20]) {
    assert.equal((await get(previous+'/'+mode,{method:'POST',headers})).status,405);
  }
  assert.equal((await get('/api/preview/'+token,{headers})).status,404);
  assert.equal((await get('/api/preview/'+token,{method:'DELETE',headers})).status,405);
  for (const method of ['GET','HEAD']) assert.equal((await get('/preview/'+token,{method})).status,404);
  const files = readdirSync(cwd).sort();
  assert.deepEqual(Buffer.from(await (await get(path)).arrayBuffer()),before);
  for (const [range,start,end] of [['0-0',0,1],['44-98',44,99],['-120',before.length-120,before.length],[(before.length-3)+'-',before.length-3,before.length]]) {
    const res = await get(path,{headers:{range:'bytes='+range}});
    assert.equal(res.status,206);
    assert.equal(res.headers.get('content-range'),'bytes '+start+'-'+(end-1)+'/'+before.length);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()),before.subarray(start,end));
  }
  assert.equal((await get(path,{headers:{range:'bytes=99-1'}})).status,416);
  for(const p of ['/server.mjs','/review.local.json','/media/..%2fserver.mjs','/api/info/C:/','/api/info/../../server.mjs']) assert.equal((await get(p)).status,404);
  assert.deepEqual(Buffer.from(await (await get(path+'?cmd=bad')).arrayBuffer()),before);
  const probePath = path.replace('/media/','/api/info/');
  assert.equal((await get(probePath)).status,403);
  assert.equal((await get(probePath,{headers:{'X-Review':'info',Origin:'https://example.org'}})).status,403);
  assert.equal((await get(path,{method:'POST'})).status,405);
  const denied = await new Promise((resolve,reject)=>{
    request(root+probePath,{headers:{Host:'wrong.invalid:18764','X-Review':'info'}},res=>{
      res.resume();
      resolve(res.statusCode);
    }).on('error',reject);
  });
  assert.equal(denied,403);
  assert.equal((await get(probePath+'?path=bad',{headers:{'X-Review':'info'}})).status,200);
  const [source,mkv,duplicate] = await Promise.all([info(name),info('34.MKV'),info(name)]);
  assert.deepEqual(duplicate,source);
  console.log(source);
  const ref = JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-show_format','-of','json',file(name)]));
  assert.match(ref.format.tags.major_brand,/^isom(;isom)?$/);
  assert.equal(source.container,'MP4 (isom)');
  assert.equal(source.mime,'video/mp4');
  assert.equal(source.bitrate,+ref.streams[0].bit_rate);
  assert.equal(source.total,+ref.format.bit_rate);
  assert.equal(source.audio.samplerate,48000);
  assert.equal(source.audio.bitrate,+ref.streams[1].bit_rate);
  assert.equal(mkv.bitrate,null);
  for (const [n,container,mime] of [
    ['竖.MOV','MOV','video/quicktime'],['43.m4v','MP4 (M4V)','video/mp4'],
    ['34.MKV','Matroska','video/x-matroska'],['vp9.WebM','WebM','video/webm']
  ]) {
    const m=await info(n);
    assert.deepEqual([m.container,m.mime],[container,mime],n);
  }
  const badInfo = url('bad.mp4').replace('/media/','/api/info/');
  const [broken,vfr] = await Promise.all([get(badInfo,{headers:{'X-Review':'info'}}),info('vfr.mp4')]);
  assert.equal(broken.status,503);
  assert.ok(vfr.variable,'一项探测失败不影响后续视频');
  assert.equal((await info('rotate.mp4')).rotation,90);
  for(const tag of ['hvc1','hev1']) {
    const m = await info(tag+'.mp4');
    console.log(m.codec,m.profile,m.depth);
    assert.ok(m.codec.startsWith(tag+'.'));
    assert.equal(m.depth,tag==='hvc1'?8:10);
  }

  const browser = await chromium.launch({channel:'chrome'});
  try {
    const errors = [];
    const p = await browser.newPage({isMobile:true,hasTouch:true,viewport:{width:390,height:844}});
    const requests = [];
    p.on('request',r=>{ if (r.url().includes('/api/info/')) requests.push(r.url()); });
    p.setDefaultTimeout(6500);
    p.on('pageerror',e=>errors.push(e.message));
    await p.route('**/*',route=>{
      if (route.request().url().startsWith(lan)) return route.continue();
      errors.push('外部请求');
      return route.abort();
    });
    p.on('request',r=>{if (r.url().includes('/preview/') || !['GET','HEAD'].includes(r.method())) errors.push(r.url());});
    // 记录真实能力 API 的入参，仍由浏览器执行检测。
    await p.addInitScript(()=>{
      window.hints=[];
      window.configs=[];
      const canPlay=HTMLMediaElement.prototype.canPlayType;
      HTMLMediaElement.prototype.canPlayType=function(type){
        hints.push(type);
        return canPlay.call(this,type);
      };
      const capabilities=navigator.mediaCapabilities;
      if (capabilities?.decodingInfo) {
        const decode=capabilities.decodingInfo.bind(capabilities);
        capabilities.decodingInfo=config=>{ configs.push(config); return decode(config); };
      }
    });
    await p.goto(lan);
    const choose = async n=>{
      if (await p.locator('#back').isVisible()) await p.locator('#back').tap();
      await p.locator('main > ul').getByText(n,{exact:true}).tap();
      assert.equal(await p.locator('h1').textContent(),n);
      assert.ok(await p.locator('main > ul').isHidden());
    };
    const state = ()=>p.evaluate(()=>{
      const v = document.querySelector('video');
      return [v.videoWidth,v.videoHeight,v.currentTime,v.webkitAudioDecodedByteCount,v.getVideoPlaybackQuality().totalVideoFrames,v.controls,v.paused,getComputedStyle(v).objectFit,document.querySelector('#notice').textContent];
    });
    const playing = ()=>p.waitForFunction(()=>document.querySelector('video')?.currentTime>0.4);
    for (const [n,w,h] of [[name,640,360],['竖.MOV',360,640],['43.m4v',320,240],['34.MKV',240,320],['rotate.mp4',360,640],['vp9.WebM',320,180]]) {
      const count = requests.length;
      await choose(n);
      await playing();
      const s = await state();
      console.log(n,s);
      assert.deepEqual(s.slice(0,2),[w,h]);
      // 播放器使用旋转后的显示方向，只有详情展示源宽高和旋转标记。
      const pixels=n==='rotate.mp4'?'640 × 360':w+' × '+h;
      await p.locator('summary').tap();
      assert.equal(requests.length,count,'选片、播放和展开设置均不探测');
      await p.locator('#info').tap();
      await p.waitForFunction(size=>document.querySelector('#params').textContent.includes('分辨率  '+size),pixels);
      assert.equal(requests.length,count+1);
      const details=await p.locator('#params').textContent();
      assert.doesNotMatch(details,/mov,mp4|matroska,webm|isom;isom/);
      if (n===name) {
        assert.match(details,/封装  MP4 \(isom\)/);
        const type='video/mp4; codecs="'+source.codec+'"';
        const [hint,config,available]=await p.evaluate(()=>[hints.at(-1),configs.at(-1),!!navigator.mediaCapabilities?.decodingInfo]);
        assert.equal(hint,type);
        if (available) {
          assert.equal(config.type,'file');
          assert.deepEqual(config.video,{contentType:type,width:w,height:h,bitrate:source.bitrate,framerate:source.fps});
          assert.deepEqual(config.audio,{contentType:'audio/mp4; codecs="mp4a.40.2"',channels:String(source.audio.channels),
            samplerate:source.audio.samplerate,bitrate:source.audio.bitrate});
        }
      }
      await p.locator('#close').tap();
      await openInfo(p);
      assert.equal(requests.length,count+1,'重开弹窗复用本次选片结果');
      await p.locator('#close').click();
      assert.equal(details.includes('旋转 90°'),n==='rotate.mp4');
      assert.equal(await p.locator('#source-quality').textContent(),'清晰度 原画');
      const box=await p.locator('video').boundingBox();
      assert.ok(Math.abs(box.height-box.width*h/w)<1);
      assert.ok(s[3]>0 && s[4]>0 && s[5] && s[7]==='contain');
      assert.equal(await p.locator('video').count(),1);
      assert.ok(await p.evaluate(()=>{
        const v = document.querySelector('video');
        return v.volume===document.createElement('video').volume && !v.muted && v.playsInline;
      }));
      assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
    await choose(name);
    await playing();
    await p.locator('video').evaluate(v=>{ v.pause(); v.currentTime=5.5; v.playbackRate=1.5; });
    assert.ok((await state())[6]);
    await p.locator('video').evaluate(v=>v.play());
    await p.locator('video').evaluate(v=>v.requestFullscreen());
    await p.evaluate(()=>document.exitFullscreen());
    await p.setViewportSize({width:844,height:390});
    await p.setViewportSize({width:390,height:844});
    console.log('跳转/全屏/旋转',await state());
    assert.ok((await state())[2]>4);
    await p.waitForFunction(()=>!document.querySelector('#notice').textContent);
    await p.locator('summary').tap();
    await p.locator('#info').tap();
    await p.getByText(/视频平均码率/).waitFor();
    const panel = await p.locator('#params').innerText();
    for (const rate of [source.bitrate,source.total]) assert.ok(panel.includes((rate/1e6).toFixed(3)+' Mbps'));
    assert.equal(await p.locator('#params input,#params select,#params button').count(),0);
    assert.deepEqual(await p.locator('details button').allTextContents(),['视频信息']);
    assert.equal(await p.locator('video').getAttribute('src'),path);
    await p.locator('#close').tap();
    assert.equal(await p.getByText('使用原生控件').count(),0);
    await playing();
    assert.ok((await state())[5]);
    await p.locator('#back').tap();
    assert.equal(await p.locator('video').count(),0);
    // 模拟队列暂满及读取失败。关闭重开应复用在途请求，失败后可在原片上重试。
    await choose(name);
    await playing();
    let attempts=0;
    const infoPattern='**/api/info/**';
    await p.route(infoPattern,route=>{
      attempts++;
      if (attempts===1) return route.fulfill({status:503,body:'暂时无法读取'});
      if (attempts<=4) return route.fulfill({status:429,body:'读取中'});
      return route.continue();
    });
    await openInfo(p);
    await p.locator('#params').filter({hasText:'源参数未知'}).waitFor();
    await p.locator('#close').click();
    await openInfo(p);
    await p.locator('#close').click();
    await openInfo(p);
    await p.locator('#params').filter({hasText:'视频平均码率'}).waitFor();
    assert.equal(attempts,5);
    assert.ok((await state())[2]>3);
    await p.locator('#close').click();
    await p.unroute(infoPattern);
    for (const n of ['hvc1.mp4','hev1.mp4','bad.mp4']) {
      await choose(n);
      await p.waitForFunction(()=>{
        const v = document.querySelector('video');
        return (v?.currentTime>0.8 && v.videoWidth) || /解码|封装|未检测到/.test(document.querySelector('#notice').textContent);
      },null,{timeout:11000});
      await openInfo(p);
      await p.locator('#params').filter({hasText:n==='bad.mp4'?'源参数未知':'文件预判'}).waitFor();
      console.log(n,await state(),(await p.locator('#params').textContent()).split('\n').slice(-3));
      await p.locator('#close').click();
      if(n!=='bad.mp4') assert.ok((await state())[4]>0 && (await state())[3]>0);
      if(n==='bad.mp4') assert.match((await state())[8],/封装|解码/);
    }
    await p.evaluate(()=>{ navigator.mediaCapabilities.decodingInfo=async config=>({supported:config.type!=='file'}); });
    await choose('hvc1.mp4');
    await playing();
    await openInfo(p);
    await p.waitForFunction(()=>document.querySelector('#params').textContent.includes('支持 否'));
    await p.locator('#close').click();
    assert.ok((await state())[4]>0);
    await p.evaluate(()=>{
      Object.defineProperty(navigator,'mediaCapabilities',{value:undefined});
      window.MediaSource=undefined;
    });
    await choose('hev1.mp4');
    await playing();
    await openInfo(p);
    await p.waitForFunction(()=>document.querySelector('#params').textContent.includes('支持 未知'));
    await p.locator('#close').click();
    assert.ok((await state())[4]>0);
    console.log('预判否、能力 API 缺失后原画出帧');
    await p.evaluate(()=>{
      const v=document.querySelector('video');
      v.pause();
      Object.defineProperty(v,'error',{value:{code:3}});
      v.dispatchEvent(new Event('error'));
    });
    await p.getByText(/浏览器解码失败/).waitFor();
    assert.doesNotMatch(await p.locator('#screen').textContent(),/预览|兼容播放|选择视频码率|自定义码率|转码/);
    assert.equal(await p.locator('#quality,#compatible,#rates,#task,#options,#action').count(),0);
    assert.deepEqual(readdirSync(cwd).sort(),files);
    assert.ok(!files.some(n=>n.startsWith('lan-review-')));
    assert.deepEqual(errors,[]);
    await p.close();
    const desktop = await browser.newPage();
    desktop.setDefaultTimeout(6500);
    await desktop.goto(root);
    const listTitle=await desktop.locator('h1').textContent();
    assert.ok(listTitle.trim());
    await desktop.getByText(name,{exact:true}).click();
    await desktop.waitForFunction(()=>document.querySelector('video[controls]')?.currentTime>0.5);
    await desktop.evaluate(()=>{
      window.playingVideo=document.querySelector('video');
      window.interruptions=[];
      for (const type of ['pause','loadstart','emptied','seeking'])
        playingVideo.addEventListener(type,()=>interruptions.push(type));
    });
    const added = file('新增.mp4');
    copyFileSync(file(name),added);
    await desktop.getByText('新增.mp4').waitFor({state:'attached'});
    assert.ok(await desktop.locator('main > ul').isHidden());
    assert.equal(await desktop.locator('h1').textContent(),name);
    // 列表刷新和媒体时钟各自运行，先等播放越过 3 秒，再核对整个期间无中断。
    await desktop.waitForFunction(()=>playingVideo.currentTime>3);
    assert.ok(await desktop.evaluate(()=>playingVideo===document.querySelector('video') && !playingVideo.paused));
    assert.deepEqual(await desktop.evaluate(()=>interruptions),[]);
    assert.deepEqual(readFileSync(file(name)),before);
    assert.equal(statSync(file(name)).mtimeMs,stat.mtimeMs);
    copyFileSync(file('竖.MOV'),file(name));
    assert.equal((await get(path)).status,409);
    assert.equal((await get(probePath,{headers:{'X-Review':'info'}})).status,409);
    await desktop.getByText(/当前视频已更新/).waitFor();
    assert.equal(await desktop.locator('video').count(),0);
    assert.equal(await desktop.locator('h1').textContent(),listTitle);
    assert.ok(await desktop.getByText('新增.mp4').isVisible());
    await desktop.getByText(name,{exact:true}).click();
    await desktop.waitForFunction(()=>document.querySelector('video')?.videoHeight===640);
    await openInfo(desktop);
    await desktop.waitForFunction(()=>document.querySelector('#params').textContent.includes('分辨率  360 × 640'));
    const replaced=await desktop.locator('#params').textContent();
    assert.match(replaced,/封装  MOV/);
    assert.doesNotMatch(replaced,/MP4 \(isom\)|640 × 360/);
    unlinkSync(file(name));
    assert.equal((await get(path)).status,404);
    await desktop.getByText(/当前视频已移除/).waitFor();
    assert.equal(await desktop.locator('video').count(),0);
    assert.equal(await desktop.locator('h1').textContent(),listTitle);
    assert.ok(await desktop.locator('main > ul').isVisible());
  } finally { await browser.close(); }
});
