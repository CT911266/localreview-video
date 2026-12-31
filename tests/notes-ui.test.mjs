import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { chmodSync, copyFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { project } from './helpers.mjs';

function sample(path,size='160x90',seconds=3620) {
  execFileSync('ffmpeg',['-loglevel','error','-f','lavfi','-i','testsrc2=s='+size+':r=2',
    '-t',String(seconds),'-c:v','libx264','-preset','ultrafast','-g','4','-movflags','+faststart',path],{windowsHide:true});
}

async function client(browser,root,viewport,errors) {
  const page = await browser.newPage(viewport ? {isMobile:true,hasTouch:true,viewport,deviceScaleFactor:3} :
    {viewport:{width:1366,height:768}});
  page.setDefaultTimeout(10000);
  page.on('pageerror',err=>errors.push(err.message));
  page.on('request',r=>{
    // WebKit 的原生视频控件会引用同源 blob 图片，不产生外部网络请求。
    if (r.resourceType()==='image' && r.url().startsWith('blob:'+root)) return;
    if (!r.url().startsWith(root) || r.url().includes('/api/info/')) errors.push('非预期请求');
  });
  await page.goto(root);
  assert.ok(await page.locator('#notes').isHidden());
  const click = selector=>viewport ? page.locator(selector).tap() : page.locator(selector).click();
  async function choose(name,discard=false) {
    await page.locator('main > ul').getByText(name,{exact:true})[viewport?'tap':'click']();
    if (discard) await click('#confirm-accept');
    await page.waitForFunction(()=>document.querySelector('video')?.currentTime>0 && !document.querySelector('#note-add').disabled);
    await page.evaluate(()=>{
      window.original = document.querySelector('video');
      window.loads=0;
      original.onloadstart=()=>loads++;
      original.pause();
    });
  }
  const rows = async expected=>page.waitForFunction(a=>{
    const all = [...document.querySelectorAll('#note-list p')].map(n=>n.textContent);
    return JSON.stringify(a)===JSON.stringify(all) && document.querySelector('#note-count').textContent==='（'+a.length+'）';
  },expected);
  const fill = text=>page.fill('#note-text',text);
  async function save(text) {
    await fill(text);
    await click('#note-save');
    await page.locator('#note-form').waitFor({state:'hidden'});
    assert.equal(await page.textContent('#note-status'),'备注已保存');
  }
  async function capture(seconds,play=false) {
    if (play) {
      // 先完成滚动与定位，避免把自动化等待按钮可操作的时间算入播放时间。
      await page.locator('#note-add')[viewport?'tap':'click']({trial:true});
      await page.evaluate(async s=>{
        original.pause();
        original.currentTime=s;
        if (original.seeking) await new Promise(resolve=>original.addEventListener('seeked',resolve,{once:true}));
        await original.play();
      },seconds);
    } else await page.evaluate(s=>{ original.currentTime=s; },seconds);
    await click('#note-add');
    return page.evaluate(()=>{const t=original.currentTime;original.currentTime=3;return [t,original.paused];});
  }
  async function jump(label,target,play=false) {
    await page.evaluate(async play=>{
      original.currentTime=2;
      if (play) await original.play();
      else original.pause();
      original.addEventListener('seeked',()=>window.landed=original.currentTime);
    },play);
    await click('.note-time[aria-label="跳转到 '+label+'"]');
    await page.waitForFunction(s=>document.querySelector('#note-status').textContent==='已定位到 '+s,label);
    const result = await page.evaluate(()=>[landed,original.paused,original===document.querySelector('video'),loads]);
    assert.ok(Math.abs(result[0]-target)<=0.5,JSON.stringify(result));
    assert.deepEqual(result.slice(1),[!play,true,0]);
    await page.evaluate(()=>original.pause());
    return Math.abs(result[0]-target);
  }
  return {page,click,choose,rows,fill,save,capture,jump,viewport};
}

const attack = '<img src=x onerror="window.injected=1">\n字幕🙂';
const long = '🙂'.repeat(500);

async function layout({page,viewport}) {
  const sizes = viewport ? [viewport,{height:viewport.width,width:viewport.height},viewport] :
    [{width:1920,height:1080},{width:800,height:600},{width:1280,height:720}];
  for (let i=0;i<2;i++) {
    await page.locator('#theme').click();
    for (const size of sizes) {
      await page.setViewportSize(size);
      assert.ok(await page.evaluate(()=>{
        const r = s=>document.querySelector(s).getBoundingClientRect();
        return document.documentElement.scrollWidth<=innerWidth && (innerWidth>=1280
          ? r('#notes').left>=r('video').right && r('#notes').top===r('video').top
          : r('#notes').top>=r('#skip').bottom && r('#notes').left===r('#bar > button').left) &&
          r('video').bottom<=r('#bar').top && getComputedStyle(original).objectFit==='contain' &&
          r('#notes').right<=innerWidth &&
          [...document.querySelectorAll('#notes button,#note-list p')].filter(b=>b.offsetHeight).every(b=>
            b.scrollWidth<=b.clientWidth+1 && (b.tagName==='P'||(b.offsetHeight>=44 && b.offsetWidth>=44)));
      }),JSON.stringify(size));
    }
  }
  await page.evaluate(()=>original.requestFullscreen());
  await page.waitForFunction(()=>document.fullscreenElement===original);
  await page.evaluate(()=>document.exitFullscreen());
  assert.ok(await page.evaluate(()=>!loads && original.controls && !original.error));
}

async function operations(c,peer,label) {
  const {page,click,save,rows,capture,fill,jump,viewport} = c;
  await rows([]);
  await peer.rows([]);
  await page.locator('#note-empty').waitFor();
  if (!viewport) {
    await page.focus('#note-add');
    await page.keyboard.press('Enter');
    // 等候异步编码完成，按真实表单顺序验证新增控件和原有取消操作。
    await page.locator('#attach-frame:enabled').waitFor();
    await page.keyboard.press('Tab');
    assert.ok(await page.evaluate(()=>document.activeElement.id==='attach-frame'));
    await page.keyboard.press('Space');
    assert.ok(await page.isVisible('#frame-draft'));
    await page.keyboard.press('Tab');
    assert.ok(await page.evaluate(()=>document.activeElement.id==='note-cancel'));
    await page.keyboard.press('Space');
    assert.ok(await page.evaluate(()=>document.activeElement.id==='note-add'));
  }
  const [locked,paused] = await capture(8.137,true);
  assert.ok(paused && locked>=8 && locked<9);
  assert.match(await page.textContent('.note-caption'),/00:08/);
  for (const bad of ['   ',long+'字']) {
    await fill(bad);
    assert.ok(await page.isDisabled('#note-save'));
    assert.ok(await page.textContent('#note-hint'));
  }
  await page.waitForTimeout(250);
  await save('  '+attack+'  ');
  await rows([attack]);
  assert.ok(await page.evaluate(()=>original.paused && !window.injected && !document.querySelector('#note-list img')));
  await peer.rows([attack]);
  const diff = await jump('00:08',locked);
  const continued = await peer.jump('00:08',locked,true);
  console.log(label,'锁定秒数',locked,'两端定位偏差',diff,continued);
  await peer.capture(6);
  await peer.fill('未提交草稿');
  await click('.note-more');
  await click('.note-edit');
  await save(long);
  await peer.rows([long]);
  assert.equal(await peer.page.inputValue('#note-text'),'未提交草稿');
  await peer.click('#note-cancel');
  await layout(c);
  for (const state of ['已处理','未处理']) {
    await click('.note-state');
    for (const side of [c,peer]) await side.page.waitForFunction(s=>document.querySelector('.note-state')?.textContent===s,state);
  }
  await capture(3602.625);
  await save('小时');
  await rows([long,'小时']);
  const hourDiff = await jump('01:00:02',3602.625,true);
  console.log(label,'小时定位偏差',hourDiff);
  await click('.note-more >> nth=0');
  await click('.note-edit >> nth=0');
  await save('开头');
  await peer.rows(['开头','小时']);
  assert.deepEqual(await page.locator('.note-time').allTextContents(),['00:08','01:00:02']);
  await click('.note-more >> nth=0');
  await click('.note-delete >> nth=0');
  assert.ok(await page.locator('#confirm-cancel').evaluate(b=>b===document.activeElement));
  await page.keyboard.press('Escape');
  await page.locator('#confirm-dialog').waitFor({state:'hidden'});
  assert.ok(await page.locator('.note-more').first().evaluate(b=>b===document.activeElement));
  await rows(['开头','小时']);
  for (const remaining of [['小时'],[]]) {
    await click('.note-more >> nth=0');
    await click('.note-delete >> nth=0');
    await click('#confirm-accept');
    await rows(remaining);
    await peer.rows(remaining);
  }
}

test('N01–N06、N13、N14 Chrome 和 Edge 各自与触屏视口双向同步、原生定位',async t=>{
  const {video,start,cwd} = project(t);
  const a = join(video,'横片.mp4'), b = join(video,'竖片.mp4');
  sample(a);
  sample(b,'90x160');
  const log = await start(18768);
  const root = log.match(/http:\/\/(?!127\.)[\d.]+:18768\//)?.[0] || 'http://127.0.0.1:18768/';
  const errors = [];
  const chrome = await chromium.launch({channel:'chrome'});
  const edge = await chromium.launch({channel:'msedge'});
  console.log('Chrome',chrome.version(),'Edge',edge.version(),root.includes('127.0.0.1')?'回环':'同机局域网地址');
  try {
    const devices = await Promise.all([client(chrome,root,null,errors),client(edge,root,{width:420,height:933},errors),
      client(edge,root,null,errors),client(chrome,root,{width:440,height:956},errors)]);
    await Promise.all(devices.map(async (c,i)=>{
      await c.choose(i<2?'横片.mp4':'竖片.mp4');
      await c.rows([]);
      const before = await c.page.evaluate(()=>[original.offsetWidth,original.offsetHeight]);
      await c.capture(5);
      await c.fill('取消测试');
      if (c.viewport) {
        // 只模拟可视视口缩短，不把浏览器窗口缩小成另一种设备布局。
        await c.page.evaluate(()=>{
          Object.defineProperty(visualViewport,'height',{value:380,configurable:true});
          visualViewport.dispatchEvent(new Event('resize'));
        });
        await c.page.waitForFunction(()=>document.querySelector('#note-text').getBoundingClientRect().top>=0 &&
          document.querySelector('#note-save').getBoundingClientRect().bottom<=380);
        await c.page.evaluate(()=>{
          delete visualViewport.height;
          visualViewport.dispatchEvent(new Event('resize'));
        });
      }
      assert.deepEqual(await c.page.evaluate(()=>[original.offsetWidth,original.offsetHeight]),before);
      await c.click('#note-cancel');
      assert.ok(await c.page.evaluate(()=>original.paused));
    }));
    assert.ok(!existsSync(join(cwd,'review.notes.local.json')));
    await Promise.all([0,2].map(async i=>{
      const pc=devices[i], phone=devices[i+1];
      await operations(pc,phone,i?'Edge':'Chrome');
      await operations(phone,pc,i?'440 触屏':'420 触屏');
      for (const c of [pc,phone]) {
        await c.click('#back');
        await c.choose(i?'横片.mp4':'竖片.mp4');
        await layout(c);
      }
    }));
    assert.deepEqual(errors,[]);
  } finally { await Promise.all([chrome.close(),edge.close()]); }
});

test('N07–N12 双端重启、并发冲突、断线与落盘失败、失效草稿和迟到响应',async t=>{
  const {video,start,stop,cwd} = project(t);
  const a = join(video,'甲.mp4'), b = join(video,'乙.mp4');
  const db = join(cwd,'review.notes.local.json');
  sample(a,'160x90',45);
  const root = 'http://127.0.0.1:18769/';
  await start(18769);
  const browser = await chromium.launch({channel:'msedge'});
  const errors=[];
  try {
    const pc = await client(browser,root,null,errors);
    const phone = await client(browser,root,{width:420,height:933},errors);
    const both = async fn=>Promise.all([pc,phone].map(fn));
    const focus = c=>c.page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await both(async (c,i)=>{
      await c.choose('甲.mp4');
      await c.rows([]);
      await c.capture(i?6:4);
    });
    await both((c,i)=>c.save(i?'手机':'电脑'));
    await both(c=>c.rows(['电脑','手机']));
    await both(async c=>{
      await c.click('.note-more >> nth=0');
      await c.click('.note-edit >> nth=0');
      await c.fill('保留我的输入');
    });
    await pc.save('电脑已改');
    await phone.click('#note-save');
    await phone.page.locator('#note-feedback').filter({hasText:'核对'}).waitFor();
    assert.equal(await phone.page.inputValue('#note-text'),'保留我的输入');
    await phone.rows(['电脑已改','手机']);
    await phone.save('已核对');
    await both(async c=>{
      await c.page.reload();
      await c.choose('甲.mp4');
      await c.rows(['已核对','手机']);
      await c.capture(8.25);
      await c.fill('离线输入');
    });
    const prior = readFileSync(db);
    await stop();
    await both(async c=>{
      await c.click('#note-save');
      await c.page.locator('#note-feedback').filter({hasText:'连接中断'}).waitFor();
      assert.equal(await c.page.inputValue('#note-text'),'离线输入');
      assert.match(await c.page.textContent('.note-caption'),/00:08/);
    });
    await start();
    await both(async c=>{
      const refreshed = c.page.waitForResponse(r=>r.url().includes('/api/notes/') && r.ok());
      await focus(c);
      await refreshed;
    });
    assert.deepEqual(readFileSync(db),prior);
    chmodSync(db,0o444);
    try {
      await both(async c=>{
        await c.click('#note-save');
        await c.page.locator('#note-feedback').filter({hasText:'权限'}).waitFor();
        assert.equal(await c.page.inputValue('#note-text'),'离线输入');
      });
      assert.deepEqual(readFileSync(db),prior);
    } finally {chmodSync(db,0o666);}
    writeFileSync(db,'{');
    await both(async c=>{
      await c.click('#note-save');
      await c.page.locator('#note-feedback').filter({hasText:'损坏'}).waitFor();
      assert.equal(await c.page.inputValue('#note-text'),'离线输入');
      await focus(c);
      await c.page.locator('#note-error').filter({hasText:'损坏'}).waitFor();
      await c.page.evaluate(()=>original.play());
      await c.page.waitForFunction(()=>original.currentTime>3.2 && !original.error && !loads);
      await c.page.evaluate(()=>original.pause());
    });
    assert.equal(readFileSync(db,'utf8'),'{');
    writeFileSync(db,prior);
    await both(async c=>{
      await c.click('#note-error button');
      await c.page.locator('#note-error').waitFor({state:'hidden'});
      await c.rows(['已核对','手机']);
    });
    // 服务端已保存，页面未收到响应，重复点击须复用同一请求标识。
    let dropped = false;
    const loseResponse = async route=>{
      if (route.request().method() !== 'POST' || dropped) return route.continue();
      dropped = true;
      const res = await route.fetch();
      assert.equal(res.status(),200);
      await route.abort();
    };
    await pc.page.route('**/api/notes/**',loseResponse);
    await pc.click('#note-save');
    await pc.page.locator('#note-feedback').filter({hasText:'未确认'}).waitFor();
    await pc.save('离线输入');
    await pc.rows(['已核对','手机','离线输入']);
    await pc.page.unroute('**/api/notes/**',loseResponse);
    await phone.click('#note-cancel');
    await both(async c=>{
      await c.rows(['已核对','手机','离线输入']);
      await c.page.evaluate(()=>{original.currentTime=11;});
    });
    sample(b,'90x160',40);
    await both(async c=>{
      await focus(c);
      await c.page.getByText('乙.mp4',{exact:true}).waitFor({state:'attached'});
      assert.ok(await c.page.evaluate(()=>original.currentTime===11 && original.paused && !loads));
    });
    // 把甲的已读响应扣留到切换为乙后。
    let release,loaded;
    const gate = new Promise(resolve=>{release=resolve;});
    const arrived = new Promise(resolve=>{loaded=resolve;});
    await pc.page.route('**/api/notes/**',async route=>{
      const response = await route.fetch();
      loaded();
      await gate;
      await route.fulfill({response}).catch(()=>{});
    },{times:1});
    await focus(pc);
    await Promise.race([arrived,pc.page.waitForTimeout(9000).then(()=>{ throw Error('未收到待延迟响应'); })]);
    await pc.click('#back');
    await pc.choose('乙.mp4');
    await pc.rows([]);
    release();
    await pc.capture(5);
    await pc.save('乙片独立');
    await pc.rows(['乙片独立']);
    await pc.click('#back');
    await pc.choose('甲.mp4');
    await both(async c=>{
      await c.rows(['已核对','手机','离线输入']);
      await c.capture(7);
      await c.fill('旧片草稿');
      await c.click('#back');
      await c.click('#confirm-cancel');
      assert.equal(await c.page.inputValue('#note-text'),'旧片草稿');
    });
    const valid = readFileSync(db);
    const priorVersion = (await (await fetch(root+'api/videos')).json()).find(v=>v.name==='甲.mp4').version;
    copyFileSync(b,a);
    assert.notEqual((await (await fetch(root+'api/videos')).json()).find(v=>v.name==='甲.mp4').version,priorVersion);
    await both(async c=>{
      await focus(c);
      await c.page.locator('#unsaved').waitFor();
      assert.equal(await c.page.inputValue('#unsaved-text'),'旧片草稿');
      await c.choose('甲.mp4',true);
      await c.rows([]);
      await c.capture(5);
      await c.fill('删除前');
    });
    unlinkSync(a);
    await both(async c=>{
      await focus(c);
      await c.page.locator('#unsaved').waitFor();
      assert.equal(await c.page.inputValue('#unsaved-text'),'删除前');
      assert.ok(await c.page.locator('#notes').isHidden());
    });
    assert.deepEqual(readFileSync(db),valid);
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
});

test('备注紧凑布局、菜单、浮动提示与持续错误反馈',async t=>{
  const {video,start} = project(t);
  const root = 'http://127.0.0.1:18770/';
  sample(join(video,'布局.mp4'),'320x180',30);
  await start(18770);
  const browser = await chromium.launch({channel:'msedge'});
  const errors = [];
  try {
    const c = await client(browser,root,{width:420,height:933},errors);
    const {page,click} = c;
    await c.choose('布局.mp4');
    await c.rows([]);
    for (const [i,text] of ['短备注','字幕出现太早','片尾'].entries()) {
      await c.capture(i*2);
      await c.save(text);
    }
    const first = page.locator('#note-list li').first();
    const status = page.locator('#note-status');
    assert.equal(await status.evaluate(el=>getComputedStyle(el).position),'fixed');
    const before = await first.boundingBox();
    await status.waitFor({state:'hidden',timeout:3500});
    assert.deepEqual(await first.boundingBox(),before);
    const position = ()=>page.evaluate(()=>[loads,original.paused,original.currentTime]);
    const initial = await position();
    assert.ok(initial[0]===0 && initial[1] && Math.abs(initial[2]-3)<0.1);
    for (let i=0;i<2;i++) {
      await page.setViewportSize({width:420,height:933});
      await click('#theme');
      for (const [width,height] of [[320,640],[402,864],[420,933],[440,956],[956,440]]) {
        await page.setViewportSize({width,height});
        const rects = await first.evaluate(row=>{
          const items = ['.note-time','p','.note-state','.note-more'].map(s=>row.querySelector(s));
          return {
            box:items.map(el=>[el.offsetWidth,el.offsetHeight,el.getBoundingClientRect().top]),
            height:row.offsetHeight,
            plain:getComputedStyle(items[0]).backgroundColor==='rgba(0, 0, 0, 0)' && !parseFloat(getComputedStyle(items[0]).borderWidth),
            isolated:items.slice(1).every((el,i)=>el.getBoundingClientRect().left>=items[i].getBoundingClientRect().right),
            solid:getComputedStyle(document.querySelector('#note-add')).backgroundColor.startsWith('rgb(')
          };
        });
        if (width===402) console.log('402px 备注几何',rects);
        assert.ok(rects.plain && rects.solid && rects.isolated && rects.height<=56);
        for (const [w,h,y] of rects.box) assert.ok(w>=44 && h>=44 && y===rects.box[0][2]);
        assert.ok(await first.locator('.note-edit').isHidden());
        await first.locator('.note-more').tap();
        const panel = first.locator('.note-options');
        await panel.waitFor();
        assert.ok(await panel.evaluate(el=>{
          const r=el.getBoundingClientRect();
          return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight &&
            [...el.children].every(b=>b.offsetHeight>=44 && b.offsetWidth>=44);
        }));
        await first.locator('p').tap();
        await panel.waitFor({state:'hidden',timeout:1500});
      }
    }
    await page.setViewportSize({width:420,height:933});
    await page.locator('.note-more').nth(1).tap();
    await first.locator('.note-more').tap();
    await first.locator('.note-options').waitFor();
    assert.equal(await page.locator('.note-options:visible').count(),1);
    await page.keyboard.press('Escape');
    const more = first.locator('.note-more');
    await more.focus();
    await page.keyboard.press('Enter');
    assert.ok(await first.locator('.note-edit').evaluate(b=>b===document.activeElement));
    await page.keyboard.press('Escape');
    assert.ok(await more.evaluate(b=>b===document.activeElement && b.getAttribute('aria-expanded')==='false'));
    await page.keyboard.press('Space');
    await page.keyboard.press('Enter');
    await click('#note-cancel');
    assert.ok(await more.evaluate(b=>b===document.activeElement));
    const state = first.getByRole('checkbox');
    await state.tap();
    await first.locator('[aria-checked="true"]').waitFor();
    await status.waitFor({state:'hidden',timeout:3500});
    const failPatch = route=>route.request().method()==='PATCH'
      ? route.fulfill({status:503,body:'测试写入失败'}) : route.continue();
    await page.route('**/api/notes/**',failPatch);
    await state.tap();
    const problem = page.locator('#note-problem');
    await problem.filter({hasText:'测试写入失败'}).waitFor();
    await page.waitForResponse(r=>r.url().includes('/api/notes/') && r.request().method()==='GET');
    await page.waitForTimeout(2100);
    assert.ok(await problem.isVisible());
    assert.equal(await state.getAttribute('aria-checked'),'true');
    await page.unroute('**/api/notes/**',failPatch);
    await state.tap();
    await first.locator('[aria-checked="false"]').waitFor();
    assert.ok(await problem.isHidden());
    const final = await position();
    console.log('菜单与状态操作前后',initial,final);
    assert.deepEqual(final,initial);
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
});
