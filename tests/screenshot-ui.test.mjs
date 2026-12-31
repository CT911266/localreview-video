import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {existsSync,readFileSync,readdirSync,utimesSync,writeFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {project} from './helpers.mjs';

test('E01–03、E06–07、E10 电脑双端和触屏视口，时间、画面、同步与故障',async t=>{
  const {cwd,video,start}=project(t);
  const root='http://127.0.0.1:18829';
  const folder=join(cwd,'frames');
  for (const size of ['1920x1080','540x960','512x512','320x180']) {
    const file=join(video,size+'.mp4');
    execFileSync('ffmpeg',['-loglevel','error','-f','lavfi','-i',
      'color=red:s='+size+':r=10:d=3[a];color=blue:s='+size+':r=10:d=4[b];[a][b]concat=n=2:v=1:a=0',
      '-c:v','libx264','-preset','ultrafast','-movflags','+faststart',file],{windowsHide:true});
    utimesSync(file,1,1);
  }
  await start(18829);
  const errors=[];
  async function client(channel,viewport) {
    const browser=await chromium.launch({channel});
    t.after(()=>browser.close());
    const page=await browser.newPage({viewport,isMobile:!!viewport,hasTouch:!!viewport});
    page.setDefaultTimeout(8000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(root);
    return page;
  }
  const desktop=await client('chrome'), phone=await client('msedge',{width:440,height:956});
  const choose=async(p,size)=>{
    await p.getByText(size+'.mp4',{exact:true}).click();
    await p.waitForFunction(()=>document.querySelector('video')?.readyState>=2);
    await seek(p,1);
  };
  async function seek(p,time) {
    await p.evaluate(t=>{
      const v=document.querySelector('video');
      v.pause();
      v.currentTime=t;
    },time);
    await p.waitForFunction(()=>!document.querySelector('video').seeking);
  }
  async function attach(p) {
    await p.click('#note-add');
    assert.equal(await p.isChecked('#attach-frame'),false);
    await p.check('#attach-frame');
    await p.waitForFunction(()=>document.querySelector('#frame-draft').naturalWidth>0);
  }
  async function save(p,text) {
    await p.fill('#note-text',text);
    await p.click('#note-save');
    await p.locator('#note-form').waitFor({state:'hidden'});
  }
  async function check(p,w,h,touch) {
    const before=await p.locator('video').evaluate(v=>[v.currentTime,v.paused,v.currentSrc]);
    const thumb=p.locator('.frame-thumb');
    await thumb.waitFor();
    if (touch) await thumb.tap();
    else await thumb.press('Enter');
    await p.waitForFunction(()=>document.querySelector('#frame-dialog img').naturalWidth>0);
    assert.deepEqual(await p.evaluate(mobile=>{
      const img=document.querySelector('#frame-dialog img');
      const c=document.createElement('canvas').getContext('2d');
      c.drawImage(img,0,0,1,1);
      const [red,,blue]=c.getImageData(0,0,1,1).data;
      const rect=img.getBoundingClientRect(), close=document.querySelector('#frame-close').getBoundingClientRect();
      const panel=img.closest('.info-panel').getBoundingClientRect();
      return [img.naturalWidth,img.naturalHeight,red>200 && blue<30,getComputedStyle(img).objectFit,
        rect.height>0 && Math.abs(rect.width-rect.height*img.naturalWidth/img.naturalHeight)<1,
        close.width>=44 && close.height>=44 && close.bottom<=innerHeight && rect.right<=innerWidth+1,
        panel.width<=Math.max(230,rect.width+3) && panel.height<=rect.height+113,
        mobile ? rect.bottom<=close.top+1 : close.bottom<=rect.top && panel.width<=innerWidth*.6+1 && panel.height<=innerHeight*.6+1];
    },touch),[w,h,true,'contain',true,true,true,true]);
    if (touch) await p.tap('#frame-close');
    else if (w===320) await p.click('#frame-close');
    else await p.keyboard.press('Escape');
    await p.waitForFunction(()=>document.activeElement?.classList.contains('frame-thumb'));
    assert.deepEqual(await p.locator('video').evaluate(v=>[v.currentTime,v.paused,v.currentSrc]),before);
  }
  await choose(desktop,'1920x1080');
  await choose(phone,'1920x1080');
  await attach(desktop);
  await desktop.click('#note-cancel');
  assert.equal(existsSync(folder),false);
  // 合法 DRI 段，间隔大于样片 MCU 总数。浏览器可解码，严格单扫描接收器拒收。
  const uploads=[];
  desktop.on('response',r=>{
    if (r.url().includes('/api/frames/') && r.request().method()==='POST') uploads.push(r.status());
  });
  await desktop.evaluate(()=>{
    const original=HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob=function(done,...args) {
      HTMLCanvasElement.prototype.toBlob=original;
      original.call(this,async blob=>{
        const bytes=new Uint8Array(await blob.arrayBuffer());
        const i=bytes.findIndex((v,i)=>v===255 && bytes[i+1]===218);
        done(new Blob([bytes.slice(0,i),new Uint8Array([255,221,0,4,255,255]),bytes.slice(i)],{type:'image/jpeg'}));
      },...args);
    };
  });
  await attach(desktop);
  await seek(desktop,5);
  await save(desktop,'红色');
  assert.deepEqual(uploads,[400,204]);
  const db=JSON.parse(readFileSync(join(cwd,'review.notes.local.json')));
  const [note]=Object.values(db.videos)[0].notes;
  assert.equal(note.frame,note.id);
  assert.equal(note.timeMs,1000);
  await check(desktop,1600,900,false);
  await check(phone,1600,900,true);
  assert.equal(await desktop.locator('video').evaluate(v=>v.currentTime),5);
  await phone.click('#theme');
  for (const [size,w,h] of [['540x960',540,960],['512x512',512,512]]) {
    await phone.goto(root);
    await choose(phone,size);
    await attach(phone);
    await save(phone,size);
    await check(phone,w,h,true);
    await phone.setViewportSize({width:844,height:390});
    await check(phone,w,h,true);
    await phone.setViewportSize({width:360,height:800});
  }
  await desktop.click('.note-more');
  await desktop.click('.note-edit');
  assert.ok(await desktop.isHidden('#frame-choice'));
  await save(desktop,'编辑后');
  await check(desktop,1600,900,false);
  await desktop.evaluate(()=>{document.querySelector('video').currentTime=4;document.querySelector('#note-add').click();});
  assert.ok(await desktop.isDisabled('#attach-frame'));
  await desktop.click('#note-cancel');
  await seek(desktop,4);
  await attach(desktop);
  await desktop.fill('#note-text','写入重试');
  await desktop.route('**/api/notes/**',r=>r.request().method()==='POST'
    ?r.fulfill({status:503,body:'模拟写盘失败'}):r.continue());
  await desktop.click('#note-save');
  await desktop.getByText(/保存未确认/).waitFor();
  assert.ok(await desktop.isChecked('#attach-frame'));
  assert.equal(await desktop.inputValue('#note-text'),'写入重试');
  await desktop.unroute('**/api/notes/**');
  await save(desktop,'写入重试');
  assert.equal(await desktop.locator('.frame-thumb').count(),2);
  await desktop.route('**/api/frames/**',r=>r.request().method()==='POST'?r.abort():r.continue());
  await attach(desktop);
  await save(desktop,'仅文字');
  assert.match(await desktop.textContent('#note-problem'),/文字备注已保存，截图未保存/);
  assert.equal(readdirSync(folder).length,4);
  await desktop.unroute('**/api/frames/**');
  await desktop.route('**/api/frames/**',r=>r.abort());
  await desktop.reload();
  await choose(desktop,'1920x1080');
  await desktop.locator('.frame-error').first().waitFor();
  await desktop.waitForFunction(()=>document.querySelectorAll('.frame-error').length===2);
  assert.equal(await desktop.locator('.frame-thumb').count(),0);
  await desktop.evaluate(()=>{HTMLCanvasElement.prototype.toBlob=()=>{};});
  await desktop.click('#note-add');
  await desktop.getByText('截图准备超时，可保存文字。').waitFor();
  assert.ok(await desktop.isDisabled('#attach-frame'));
  await desktop.fill('#note-text','重试');
  await desktop.context().setOffline(true);
  await desktop.click('#note-save');
  await desktop.getByText(/保存未确认/).waitFor();
  assert.equal(await desktop.inputValue('#note-text'),'重试');
  await desktop.context().setOffline(false);
  await save(desktop,'重试');
  await desktop.unroute('**/api/frames/**');
  await desktop.goto(root);
  await desktop.click('#theme');
  await choose(desktop,'320x180');
  await attach(desktop);
  await save(desktop,'小图');
  await check(desktop,320,180,false);
  assert.deepEqual(errors,[]);
});
