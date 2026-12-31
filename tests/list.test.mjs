import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFileSync,utimesSync} from 'node:fs';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {project} from './helpers.mjs';

test('列表按浏览器时间和文件大小显示，轮询更新元信息并保留焦点',async t=>{
  const {video,start}=project(t);
  const name='LongName'.repeat(12)+'.mp4';
  const path=join(video,name);
  writeFileSync(path,Buffer.alloc(1536));
  const date=new Date('2026-12-05T17:18:00Z');
  utimesSync(path,date,date);
  await start(18774);
  const browser=await chromium.launch({channel:'chrome'});
  try {
    const page=await browser.newPage({timezoneId:'Asia/Shanghai',isMobile:true,hasTouch:true,
      viewport:{width:320,height:640}});
    await page.clock.setFixedTime(new Date('2026-12-31T15:59:00Z'));
    const root='http://127.0.0.1:18774/';
    await page.goto(root);
    const button=page.locator('main > ul button');
    const meta=button.locator('.video-meta');
    const initial='12-06 01:18 · 1.5 KB';
    await page.getByRole('button',{name:name+' '+initial,exact:true}).waitFor();
    assert.equal(await button.count(),1);
    assert.ok(await button.evaluate(b=>{
      const title=b.querySelector('.video-name'), info=b.querySelector('.video-meta');
      return title.offsetHeight>parseFloat(getComputedStyle(title).lineHeight) &&
        title.getBoundingClientRect().bottom<=info.getBoundingClientRect().top &&
        getComputedStyle(info).fontVariantNumeric==='tabular-nums' &&
        b.scrollWidth<=b.clientWidth && document.documentElement.scrollWidth<=innerWidth;
    }));
    assert.deepEqual(await page.evaluate(()=>[
      [0,1023,1024,1536,1048524,1048575,1048576,119852237,2**30,2**40,
        undefined,null,NaN,Infinity,-1].map(formatFileSize),
      [undefined,null,NaN,Infinity,9e15].map(v=>formatModified(v,2026))
    ]),[['0 B','1023 B','1.0 KB','1.5 KB','1023.9 KB','1.0 MB','1.0 MB','114.3 MB',
      '1.0 GB','1.0 TB','','','','',''],['','','','','']]);

    // 固定 id 和版本，单独改变每个字段，避免版本变化掩盖签名遗漏。
    const [item]=await (await fetch(root+'api/videos')).json();
    await page.route('**/api/videos',route=>route.fulfill({json:[item]}));
    await button.focus();
    const original=await button.elementHandle();
    const refresh=async()=>{
      const response=page.waitForResponse(root+'api/videos',{timeout:8000});
      await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
      await (await response).finished();
    };
    await refresh();
    await refresh();
    assert.ok(await original.evaluate(b=>b.isConnected));
    const expectMeta=text=>page.waitForFunction(value=>
      document.querySelector('.video-meta').textContent===value,text,{timeout:8500});
    await page.clock.setFixedTime(new Date('2026-12-31T16:00:00Z'));
    await refresh();
    await expectMeta('2026-12-06 01:18 · 1.5 KB');
    item.mtime=Date.parse('2025-12-05T17:18:00Z');
    await expectMeta('2025-12-06 01:18 · 1.5 KB');
    item.size=1048575;
    await expectMeta('2025-12-06 01:18 · 1.0 MB');
    assert.ok(await button.evaluate(b=>document.activeElement===b));
    delete item.size;
    await refresh();
    await expectMeta('2025-12-06 01:18');
    delete item.mtime;
    item.size=0;
    await refresh();
    await expectMeta('0 B');
    delete item.size;
    await refresh();
    await expectMeta('');
    assert.ok(await meta.isHidden());
    assert.equal(await page.getByRole('button',{name,exact:true}).count(),1);
  } finally {
    await browser.close();
  }
});
