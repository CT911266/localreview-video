import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync,linkSync,symlinkSync,renameSync,utimesSync,copyFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright-core';
import {project} from './helpers.mjs';

test('B01–B04、B06–B07 递归目录、链接替换与触屏区分同名片',async t=>{
  const {video,cwd,start}=project(t);
  const folder='样片 # &/'+ '长路径'.repeat(20), name='同名.MP4', rel=folder+'/'+name;
  const other=join(cwd,'video2');
  mkdirSync(other);
  mkdirSync(join(video,folder),{recursive:true});
  const top=join(video,name), nested=join(video,rel);
  execFileSync('ffmpeg',['-loglevel','error','-f','lavfi','-i','testsrc2=s=320x180','-t','4','-c:v','libx264',top],{windowsHide:true});
  copyFileSync(top,nested);
  utimesSync(nested,1,1);
  writeFileSync(join(other,name),'private');
  symlinkSync(other,join(video,'越界'),'junction');
  linkSync(join(other,name),join(video,'硬链接.mp4'));
  renameSync(video,join(cwd,'VIDEO')); // Windows 普通目录大小写兼容
  await start(18823);
  const root='http://127.0.0.1:18823';
  const list=async()=> (await fetch(root+'/api/videos')).json();
  const rows=await list();
  assert.deepEqual(rows.map(i=>i.name),[name,rel]);
  for (const row of rows) assert.equal(row.id,createHash('sha256').update(row.name).digest('hex'));
  const {id,version}=rows[1], url=root+'/media/'+id+'/'+version;
  for(const method of ['GET','HEAD']) assert.equal((await fetch(url,{method,headers:{range:'bytes=4-8'}})).status,206);
  const browser=await chromium.launch({channel:'msedge'});
  try {
    const page=await browser.newPage({isMobile:true,hasTouch:true});
    page.setDefaultTimeout(9000);
    await page.goto(root);
    const button=page.locator('button[data-id="'+id+'"]');
    assert.equal(await button.locator('.video-folder').textContent(),folder);
    assert.match(await button.locator('.video-meta').innerText(),/ · /);
    for (const width of [1280,320]) {
      await page.setViewportSize({width,height:700});
      assert.ok(await button.evaluate(b=>b.scrollWidth<=b.clientWidth && document.documentElement.scrollWidth<=innerWidth));
    }
    const oldKey=rows[0].id+':'+rows[0].version;
    await page.evaluate(key=>localStorage.setItem('review-progress-v1',
      JSON.stringify({[key]:{seconds:2,updated:Date.now()}})),oldKey);
    await page.locator('button[data-id="'+rows[0].id+'"]').tap();
    await page.getByText(/已恢复至 00:02/).waitFor();
    await page.locator('#back').tap();
    await button.tap();
    await page.waitForFunction(()=>document.querySelector('video')?.currentTime>0.2);
    assert.equal(await page.locator('h1').innerText(),name);
    await page.locator('summary').tap();
    await page.locator('#info').tap();
    await page.locator('#params').filter({hasText:'分辨率'}).waitFor();
    assert.equal(await page.locator('.source-path').textContent(),'相对路径  '+rel);
    assert.ok(await page.locator('#params').evaluate(p=>p.scrollWidth<=p.clientWidth));
  } finally { await browser.close(); }
  writeFileSync(nested,'changed');
  assert.equal((await fetch(url)).status,409);
  renameSync(join(video,folder),join(video,'移动'));
  symlinkSync(other,join(video,folder),'junction');
  assert.equal((await fetch(url)).status,404);
  assert.ok((await list()).every(i=>i.name!==rel));
});
