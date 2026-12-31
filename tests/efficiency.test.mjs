import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFileSync,readFileSync,unlinkSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {project} from './helpers.mjs';

const root = 'http://127.0.0.1:18773';
const key = 'review-progress-v1';
const first = '审片 甲.mp4', second = '乙.mp4';
const count = (page,n)=>page.locator('#note-count').filter({hasText:'（'+n+'）'}).waitFor();
const status = (page,text)=>page.locator('#note-status').filter({hasText:text}).waitFor();
const near = (actual,expected,limit=0.5)=>assert.ok(Math.abs(actual-expected)<=limit,actual+' / '+expected);
const back = page=>page.click('#back');
const time = page=>page.evaluate(()=>v.currentTime);
const focus = page=>page.evaluate(()=>window.dispatchEvent(new Event('focus')));
const stored = (page,id)=>page.evaluate(([key,id])=>JSON.parse(localStorage.getItem(key))?.[id]?.seconds,[key,id]);

async function open(page,name=first) {
  await page.getByRole('button',{name,exact:true}).click();
  await page.waitForFunction(()=>{
    const el = document.querySelector('video');
    return el?.readyState >= 2 && el.currentTime > 0 && !el.seeking;
  });
  return page.evaluate(()=>{
    window.v = document.querySelector('video');
    v.pause();
    window.src = v.src;
    window.loads = 0;
    v.onloadstart = ()=>loads++;
    return v.currentTime;
  });
}

async function setTime(page,seconds) {
  await page.evaluate(s=>{ v.pause(); v.currentTime = s; },seconds);
  await page.waitForFunction(s=>!v.seeking && Math.abs(v.currentTime-s)<0.1,seconds);
}
async function position(page,seconds,paused=true) {
  await page.waitForFunction(s=>!v.seeking && Math.abs(v.currentTime-s)<=0.5,seconds).catch(async error=>{
    console.log('目标与实测',seconds,await time(page),await page.textContent('#note-problem'));
    throw error;
  });
  assert.deepEqual(await page.evaluate(()=>[v===document.querySelector('video'),src===v.src,loads,v.paused]),
    [true,true,0,paused]);
  return Math.abs(await time(page)-seconds);
}

test('审片效率增量，隔离样片与双浏览器',async t=>{
  const {video,cwd,start} = project(t);
  for (const [name,size] of [[first,'320x180'],[second,'180x320']]) {
    execFileSync('ffmpeg',['-loglevel','error','-f','lavfi','-i','testsrc2=s='+size+':r=12',
      '-t','45','-c:v','libx264','-preset','ultrafast','-g','12','-movflags','+faststart',join(video,name)],{windowsHide:true});
  }
  const log = await start(18773);
  const lan = log.match(/http:\/\/(?!127\.)[\d.]+:18773/)?.[0];
  const http = lan || 'http://review.test';
  if (!lan) console.log('未发现局域网地址，仅模拟普通 HTTP 非安全来源');
  const list = async ()=>(await fetch(root+'/api/videos')).json();
  const item = (await list()).find(n=>n.name===first);
  const id = item.id+':'+item.version;
  const url = root+'/api/notes/'+item.id+'/'+item.version;
  const db = join(cwd,'review.notes.local.json');
  const write = async (text,timeMs,done=false)=>{
    const headers = {Origin:root,'X-Review':'notes','Content-Type':'application/json'};
    const requestId = randomBytes(16).toString('hex');
    const res = await fetch(url,{method:'POST',headers,body:JSON.stringify({text,timeMs,requestId})});
    assert.equal(res.status,200);
    if (done) assert.equal((await fetch(url+'/'+requestId,{
      method:'PATCH',headers,body:JSON.stringify({done,revision:1})})).status,200);
  };
  const chrome = await chromium.launch({channel:'chrome'});
  const edge = await chromium.launch({channel:'msedge'});
  t.after(async ()=>{ await Promise.all([chrome.close(),edge.close()]); });
  console.log('Chrome',chrome.version(),'Edge',edge.version());
  const errors = [];
  async function client(browser=chrome,address=root,width) {
    const context = await browser.newContext(width ? {isMobile:true,hasTouch:true,viewport:{width,height:933}} : {});
    const page = await context.newPage();
    if (!lan && address===http) await page.route(http+'/**',async route=>{
      const req = route.request();
      const headers = {};
      if (req.headers().range) headers.Range = req.headers().range;
      const response = await context.request.get(root+new URL(req.url()).pathname,{headers});
      await route.fulfill({response});
    });
    page.setDefaultTimeout(8000);
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{ if (!r.url().startsWith(address+'/')) errors.push('外部请求'); });
    await page.goto(address);
    return page;
  }
  const long = '字'.repeat(498)+'\n🙂';
  const expected = ['视频：'+first,'待处理备注（3）','00:08 字幕\n第二行','00:08 同时间','01:00:02 '+long].join('\n');
  const menu = async p=>{ await p.click('#notes-more'); await p.locator('#notes-options').waitFor(); };
  const copy = async p=>{ await menu(p); await p.click('#copy-pending'); };
  const disabled = async (p,message)=>{
    await menu(p);
    assert.ok(await p.isDisabled('#copy-pending'));
    assert.match(await p.textContent('#copy-hint'),message);
    await p.keyboard.press('Escape');
    assert.ok(await p.evaluate(()=>document.activeElement.id==='notes-more'));
  };

  await t.test('E01–E03 已确认列表、失败缓存、剪贴板回读和手动复制',async ()=>{
    const p = await client();
    await p.context().grantPermissions(['clipboard-write','clipboard-read']);
    const read = ()=>p.evaluate(()=>navigator.clipboard.readText());
    const failed = r=>r.fulfill({status:503,body:'测试读取中断'});
    await p.evaluate(()=>navigator.clipboard.writeText('保持不变'));
    await p.route('**/api/notes/**',failed);
    await open(p);
    await p.locator('#note-error').waitFor();
    await disabled(p,/读取失败/);
    await p.unroute('**/api/notes/**',failed);
    await p.click('#note-error button');
    await count(p,0);
    await disabled(p,/暂无待处理/);
    await write('已处理',2000,true);
    await focus(p);
    await count(p,1);
    await disabled(p,/暂无待处理/);
    assert.equal(await read(),'保持不变');
    await write(long,3602000);
    await write('字幕\n第二行',8000);
    await write('同时间',8000);
    await focus(p);
    await count(p,4);
    const before = readFileSync(db);
    await setTime(p,9);
    await p.click('#note-add');
    await p.fill('#note-text','未保存草稿');
    await copy(p);
    await status(p,'已复制 3 条待处理备注');
    assert.equal((await read()).replaceAll('\r',''),expected);
    await p.route('**/api/notes/**',failed);
    await focus(p);
    await p.locator('#note-error').waitFor();
    await menu(p);
    assert.match(await p.textContent('#copy-hint'),/当前已加载的备注可能不是最新/);
    await p.click('#copy-pending');
    await status(p,'已复制 3 条');
    await position(p,9);
    assert.equal(await p.inputValue('#note-text'),'未保存草稿');
    await p.context().close();
    for (const address of [root,http]) {
      const q = await client(edge,address,420);
      if (address===root) {
        const cdp = await q.context().newCDPSession(q);
        await cdp.send('Browser.setPermission',{permission:{name:'clipboard-write'},setting:'denied',
          origin:root,browserContextId:(await cdp.send('Target.getTargetInfo')).targetInfo.browserContextId});
      } else assert.equal(await q.evaluate(()=>window.isSecureContext),false);
      await open(q);
      await count(q,4);
      await q.click('#note-add');
      await q.fill('#note-text','保留');
      await q.evaluate(()=>v.play());
      const beforeCopy = await time(q);
      await copy(q);
      await q.locator('#copy-dialog[open]').waitFor();
      assert.equal(await q.inputValue('#copy-text'),expected);
      assert.deepEqual(await q.locator('#copy-dialog button').allTextContents(),['复制','关闭']);
      assert.ok(await q.locator('#copy-text').evaluate(el=>el.readOnly && el.selectionStart===el.selectionEnd));
      await q.tap('#copy-close');
      await q.waitForFunction(()=>document.activeElement.id==='notes-more');
      await copy(q);
      await q.locator('#copy-text').evaluate(el=>{ el.focus(); el.setSelectionRange(3,7); });
      await q.tap('#copy-manual');
      assert.doesNotMatch(await q.textContent('#note-status'),/已复制/);
      await q.keyboard.press('Escape');
      await q.waitForFunction(()=>document.activeElement.id==='notes-more');
      assert.equal(await q.inputValue('#note-text'),'保留');
      assert.ok(await q.evaluate(t=>!v.paused && !loads && v.currentTime>t,beforeCopy));
      if (address===http) {
        await q.evaluate(()=>document.body.append(document.createElement('textarea')));
        await q.focus('body > textarea');
        await q.keyboard.press('Control+v');
        assert.ok(await q.inputValue('body > textarea')===expected,'局域网手动复制粘贴不完整');
        await copy(q);
        await q.locator('#copy-text').evaluate(el=>{ el.focus(); el.setSelectionRange(0,0); });
        await q.tap('#copy-close');
        await q.waitForFunction(()=>document.activeElement.id==='notes-more');
        for (const length of [5,expected.length]) {
          await copy(q);
          await q.locator('#copy-text').evaluate((el,n)=>{ el.focus(); el.setSelectionRange(0,n); },length);
          await q.tap('#copy-close');
          await q.waitForFunction(()=>document.activeElement.id==='notes-more');
        }
        await copy(q);
        // 同一事件内转入新输入框，随后派发的 close 不应改变焦点。
        assert.ok(await q.evaluate(async ()=>{
          const dialog=document.querySelector('#copy-dialog');
          const closed=new Promise(resolve=>dialog.addEventListener('close',resolve,{once:true}));
          document.querySelector('#copy-close').click();
          const target=document.querySelector('body > textarea');
          target.focus();
          await closed;
          return document.activeElement===target;
        }));
        await copy(q);
        await q.evaluate(()=>{ document.execCommand=()=>false; });
        await q.tap('#copy-manual');
        assert.match(await q.textContent('#copy-help'),/复制失败/);
        assert.equal(await q.inputValue('#copy-text'),expected);
        await q.tap('#copy-close');
        await q.waitForFunction(()=>document.activeElement.id==='notes-more');
      }
      await q.context().close();
    }
    assert.deepEqual(readFileSync(db),before);
  });

  await t.test('E04–E06 播放及暂停、边界、连按、网络故障、原生拖动优先与草稿',async ()=>{
    const p = await client(edge);
    let probes=0;
    p.on('request',r=>{if (r.url().includes('/api/info/')) probes++;});
    const pattern = '**/media/**';
    let release;
    const hold = new Promise(resolve=>{release=resolve;});
    await p.route(pattern,async route=>{await hold; await route.continue();});
    await p.getByText(first,{exact:true}).click();
    await p.click('#forward');
    await p.locator('#note-problem').filter({hasText:'尚未就绪'}).waitFor();
    release();
    await p.waitForFunction(()=>document.querySelector('video').currentTime>0);
    await p.unroute(pattern);
    await p.click('#note-problem button');
    await back(p);
    await open(p);
    await count(p,4);
    const errors = [];
    for (const playing of [false,true]) {
      for (const delta of [-5,5]) {
        await setTime(p,18);
        const begin = await p.evaluate(async ([playing,delta])=>{
          v.volume=0.35; v.playbackRate=1.25;
          if (playing) await v.play();
          const start = v.currentTime;
          document.querySelector(delta>0?'#forward':'#rewind').click();
          return start;
        },[playing,delta]);
        errors.push(await position(p,begin+delta,!playing));
        assert.deepEqual(await p.evaluate(()=>[v.volume,v.playbackRate]),[0.35,1.25]);
      }
    }
    console.log('±5 秒偏差',errors);
    await setTime(p,2);
    await p.click('#rewind');
    await position(p,0);
    await p.click('#rewind');
    await status(p,'已定位到 00:00');
    await setTime(p,44);
    await p.click('#forward');
    await position(p,45);
    await setTime(p,21);
    await p.click('#note-add');
    await p.fill('#note-text','锁定时间');
    await p.evaluate(()=>{for(let i=0;i<2;i++) document.querySelector('#rewind').click();});
    await position(p,11);
    const slow = async r=>{
      if (r.request().method()!=='HEAD') return r.continue();
      await new Promise(resolve=>setTimeout(resolve,250));
      await r.fulfill({status:200});
    };
    await p.route(pattern,slow);
    await p.click('#forward');
    await p.locator('.note-time').nth(1).click();
    await position(p,8);
    await p.locator('.note-time').first().click();
    await p.click('#forward');
    await position(p,13);
    await p.click('#rewind');
    await setTime(p,19);
    await p.waitForTimeout(400);
    await position(p,19);
    await p.click('#forward');
    await p.locator('video').focus();
    await p.keyboard.press('ArrowLeft');
    // 原生键盘步长由浏览器决定。确认确实向左定位，再验证慢请求不会抢回进度。
    await p.waitForFunction(()=>!v.seeking && v.currentTime<19);
    const nativeTarget = await time(p);
    console.log('原生键盘定位',nativeTarget);
    await p.waitForTimeout(400);
    await position(p,nativeTarget);
    near(await time(p),nativeTarget,0.01);
    await setTime(p,19);
    assert.match(await p.textContent('.note-caption'),/00:21/);
    assert.equal(await p.inputValue('#note-text'),'锁定时间');
    await p.click('#note-cancel');
    await p.unroute(pattern);
    for (const [code,message] of [[409,'视频已更新'],[0,'定位失败']]) {
      await p.route(pattern,r=>r.request().method()!=='HEAD' ? r.continue() : code ? r.fulfill({status:code}) : r.abort());
      await p.click('#forward');
      await p.locator('#note-problem').filter({hasText:message}).waitFor();
      await position(p,19);
      await p.click('#note-problem button');
      await p.unroute(pattern);
    }
    assert.equal(probes,0);
    await p.context().close();
  });

  await t.test('E07–E10 续播、刷新、关闭、独立进度、从头、结束及旧事件',async ()=>{
    const p = await client();
    const q = await client(edge,root,420);
    await open(p);
    await setTime(p,11.35);
    await back(p);
    const reopened = await open(p);
    near(reopened,11.35);
    console.log('返回列表重选',reopened);
    await status(p,'已恢复至 00:11');
    near(await open(q),0);
    await setTime(q,6);
    await p.click('#theme');
    await p.setViewportSize({width:900,height:600});
    await p.click('summary');
    await p.click('#info');
    await p.locator('#params').filter({hasText:'原画直连'}).waitFor();
    await p.click('#close');
    await p.waitForResponse(r=>r.url().includes('/api/notes/'));
    await position(p,reopened);
    near(await stored(q,id),6);
    near(await stored(p,id),reopened);
    await p.evaluate(()=>v.play());
    await p.waitForFunction(()=>v.currentTime>14.6);
    const exit = await time(p);
    const last = await stored(p,id);
    near(last,exit,3.5);
    assert.ok(last>12);
    console.log('播放中实测 / 最近节流保存',exit,last);
    // 用退出前已落盘的状态启动独立上下文，刻意不包含原页面的任何离开事件。
    const abrupt = await chrome.newContext({storageState:await p.context().storageState()});
    const after = await abrupt.newPage();
    await after.goto(root);
    near(await open(after),exit,3.5);
    await abrupt.close();
    const hidden = await p.evaluate(()=>{
      Object.defineProperty(document,'hidden',{value:true,configurable:true});
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.hidden;
      return v.currentTime;
    });
    near(await stored(p,id),hidden,0.1);
    await p.reload();
    near(await open(p),hidden);
    await setTime(p,24);
    const context = p.context();
    await p.close();
    const next = await context.newPage();
    next.setDefaultTimeout(8000);
    await next.goto(root);
    near(await open(next),24);
    await next.click('summary');
    await next.click('#restart');
    await position(next,0);
    assert.equal(await stored(next,id),undefined);
    await setTime(next,8);
    await next.evaluate(()=>v.play());
    await next.click('summary');
    await next.click('#restart');
    await position(next,0,false);
    await setTime(next,13);
    await setTime(next,0);
    await back(next);
    near(await open(next),0);
    await setTime(next,44.5);
    await next.evaluate(()=>v.play());
    await next.waitForFunction(()=>v.ended);
    await back(next);
    near(await open(next),0);
    await setTime(next,17);
    await next.evaluate(()=>{window.old=v;});
    await back(next);
    near(await open(next,second),0);
    await setTime(next,5);
    await next.evaluate(()=>{
      for (const type of ['pause','ended','seeked','loadedmetadata']) old.dispatchEvent(new Event(type));
    });
    await position(next,5);
    await back(next);
    near(await open(next),17);
    near(await stored(q,id),6);
    await context.close();
    await q.context().close();
  });

  await t.test('续播首帧回报旧时间时延迟核对，不重复定位或覆盖原生拖动',async ()=>{
    const p=await client();
    const result=await p.evaluate(async item=>{
      const messages=[];
      const source=new EventTarget();
      const events=new AbortController();
      let position=0, jumps=0;
      Object.assign(source,{duration:45,readyState:4,seekable:{length:1,start:()=>0,end:()=>45}});
      Object.defineProperty(source,'currentTime',{get:()=>position,set:t=>{ jumps++; position=t; source.seeking=true; }});
      const fire=type=>source.dispatchEvent(new Event(type));
      reviewProgress(item,8.2);
      reviewTimeline(source,item,events.signal,msg=>messages.push(msg));
      fire('loadedmetadata');
      source.seeking=false;
      position=0.01;
      fire('seeked');
      position=8.21;
      fire('canplay');
      position=17;
      fire('seeking');
      fire('seeked');
      await new Promise(resolve=>setTimeout(resolve,400));
      events.abort();
      const saved=reviewProgress(item);
      position=0; // 第二次选片从新媒体元素的初始时间开始。
      const second=new AbortController();
      reviewTimeline(source,item,second.signal,msg=>messages.push(msg));
      fire('loadedmetadata');
      source.seeking=false;
      source.paused=true;
      position=0;
      fire('seeked');
      fire('playing'); // WebKit 可在暂停后补发此前排队的事件。
      await new Promise(resolve=>setTimeout(resolve,420));
      const paused=reviewProgress(item);
      source.paused=false;
      fire('playing');
      position=17.2;
      await new Promise(resolve=>setTimeout(resolve,400));
      second.abort();
      return [messages,jumps,saved,paused,reviewProgress(item)];
    },item);
    assert.deepEqual(result,[['已恢复至 00:08','已恢复至 00:17'],2,17,17,17.2]);
    await p.context().close();
  });

  await t.test('E10 存储损坏、过期、禁用、容量限制与自动播放被拒',async ()=>{
    const p = await client();
    for (const value of ['{',...[
      {seconds:12,updated:Date.now()-31*86400000},
      {seconds:45,updated:Date.now()},{seconds:'10',updated:Date.now()}
    ].map(e=>JSON.stringify({[id]:e}))]) {
      await p.evaluate(([k,v])=>{
        localStorage.setItem(k,v);
        localStorage.setItem('review-theme','dark');
        localStorage.setItem('other','保留');
      },[key,value]);
      near(await open(p),0);
      await back(p);
    }
    await p.evaluate(k=>{
      const items = Array.from({length:105},(_,i)=>[String(i).padStart(64,'0')+':'+'a'.repeat(64),
        {seconds:4,updated:Date.now()-i*1000}]);
      localStorage.setItem(k,JSON.stringify(Object.fromEntries(items)));
    },key);
    await open(p);
    await setTime(p,22);
    await back(p);
    assert.deepEqual(await p.evaluate(k=>[Object.keys(JSON.parse(localStorage.getItem(k))).length,
      localStorage.getItem('review-theme'),localStorage.getItem('other')],key),[100,'dark','保留']);
    await p.evaluate(()=>{
      HTMLMediaElement.prototype.play = ()=>Promise.reject(new DOMException('测试拒绝','NotAllowedError'));
    });
    await p.getByText(first,{exact:true}).click();
    await status(p,'已恢复至 00:22');
    assert.match(await p.textContent('#notice'),/请点击播放器/);
    assert.ok(await p.locator('video').evaluate(el=>el.paused && Math.abs(el.currentTime-22)<0.5));
    await p.context().close();
    const q = await client(edge);
    await q.addInitScript(()=>Object.defineProperty(window,'localStorage',{get(){throw new DOMException('禁用','SecurityError');}}));
    await q.reload();
    await open(q);
    await count(q,4);
    await setTime(q,5);
    await q.click('#forward');
    await position(q,10);
    await q.click('#note-add');
    await q.fill('#note-text','存储禁用仍可备注');
    await q.click('#note-save');
    await count(q,5);
    await q.context().close();
  });

  await t.test('E11 日夜主题、窄屏、长文本、菜单、焦点、键盘与全屏',async ()=>{
    for (const [browser,width] of [[chrome,0],[edge,0],[chrome,440],[edge,420]]) {
      const p = await client(browser,root,width);
      await open(p);
      await count(p,5);
      await setTime(p,12);
      await p.locator('summary').focus();
      await p.keyboard.press('Tab');
      assert.equal(await p.evaluate(()=>document.activeElement.id),'rewind');
      await p.keyboard.press('Enter');
      await position(p,7);
      await p.keyboard.press('Tab');
      await p.keyboard.press('Space');
      await position(p,12);
      for (let i=0;i<2;i++) {
        const sizes = width ? [[320,640],[width,933],[933,width],[width,933]] : [[1280,720],[800,600]];
        for (const [w,h] of sizes) {
          await p.setViewportSize({width:w,height:h});
          await p.locator('#notes-more')[width?'tap':'click']();
          assert.ok(await p.evaluate(()=>{
            const rect = s=>document.querySelector(s).getBoundingClientRect();
            const box = rect('#notes-options');
            return box.left>=0 && box.right<=innerWidth && box.top>=0 && box.bottom<=innerHeight &&
              document.documentElement.scrollWidth<=innerWidth && rect('video').bottom<=rect('#bar').top &&
              rect('#bar').bottom<=rect('#skip').top && (innerWidth>=1280
                ? rect('video').right<=rect('#notes').left
                : rect('#skip').bottom<=rect('#notes').top) &&
              rect('#notes-title').right<=rect('#note-add').left && rect('#note-add').right<=rect('#notes-more').left &&
              [...document.querySelectorAll('#skip button,#notes-more,#note-add,#copy-pending')].every(b=>
                b.offsetHeight>=44 && b.offsetWidth>=44 && b.scrollWidth<=b.clientWidth+1);
          }),[w,h].join('×'));
          await p.locator('#notes-title')[width?'tap':'click']();
          await p.locator('#notes-options').waitFor({state:'hidden'});
        }
        await p.click('#theme');
      }
      await p.locator('#notes-more').focus();
      await p.keyboard.press('Enter');
      assert.equal(await p.evaluate(()=>document.activeElement.id),'copy-pending');
      await p.keyboard.press('Escape');
      assert.equal(await p.evaluate(()=>document.activeElement.id),'notes-more');
      await p.click('#note-add');
      await p.fill('#note-text','表单按钮');
      assert.deepEqual(await p.locator('#note-form button').evaluateAll(buttons=>buttons.map(b=>[b.offsetWidth,b.offsetHeight,b.disabled])),
        [[88,44,false],[88,44,false]]);
      await p.click('#note-cancel');
      await p.evaluate(()=>v.requestFullscreen());
      await p.evaluate(()=>document.exitFullscreen());
      await position(p,12);
      await p.context().close();
    }
  });

  await t.test('E08–E10 换版、删除与旧进度隔离',async ()=>{
    const p = await client();
    await open(p);
    await count(p,5);
    await setTime(p,16);
    const before = readFileSync(db);
    copyFileSync(join(video,second),join(video,first));
    await focus(p);
    await p.locator('#status').filter({hasText:'已更新'}).waitFor();
    const updated = (await list()).find(n=>n.name===first);
    assert.notEqual(updated.version,item.version);
    near(await open(p),0);
    await count(p,0);
    await setTime(p,7);
    unlinkSync(join(video,first));
    await focus(p);
    await p.locator('#status').filter({hasText:'已移除'}).waitFor();
    near(await stored(p,id),16);
    near(await stored(p,updated.id+':'+updated.version),7);
    assert.deepEqual(readFileSync(db),before);
    await p.context().close();
  });
  assert.deepEqual(errors,[]);
});
