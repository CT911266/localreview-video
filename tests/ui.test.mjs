import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {writeFileSync,copyFileSync,utimesSync,unlinkSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {project} from './helpers.mjs';

async function checkTheme(page, theme) {
  const light=theme==='light';
  assert.equal(await page.locator('html').getAttribute('data-theme'),theme);
  assert.equal(await page.locator('meta[name="theme-color"]').getAttribute('content'),light?'#f5f5f7':'#101116');
  assert.equal(await page.locator('#theme').getAttribute('aria-label'),light?'切换到夜间模式':'切换到日间模式');
  assert.equal(await page.locator('#theme svg:visible').getAttribute('class'),light?'moon':'sun');
}

async function checkLayout(page) {
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
    [...document.querySelectorAll('main > ul button')].every(b=>
      b.offsetHeight>=52 && b.scrollWidth<=b.clientWidth && b.getBoundingClientRect().right<=innerWidth)));
}

async function checkInfo(page,{bottom=0,top=0,left=0,right=0}={}) {
  await page.locator('#info').tap();
  const dialog=page.locator('#info-dialog[open] .info-panel');
  await dialog.waitFor();
  assert.ok(await page.locator('.menu').isHidden());
  const params=dialog.locator('#params');
  await params.filter({hasText:'文件预判'}).waitFor();
  const note=params.locator('.source-note');
  const text='源文件能力检测仅供参考，以实际画面和声音为准。';
  assert.equal(await note.innerText(),text);
  assert.ok((await params.innerText()).endsWith('\n'+text));
  const light=await page.locator('html').getAttribute('data-theme')==='light';
  assert.deepEqual(await note.evaluate(el=>{
    const style=getComputedStyle(el), body=getComputedStyle(el.parentElement);
    return [style.color,body.color,style.fontSize,style.lineHeight===body.lineHeight];
  }),[light?'rgb(96, 97, 107)':'rgb(161, 161, 173)',light?'rgb(32, 33, 42)':'rgb(240, 240, 244)','14px',true]);
  await params.evaluate(el=>{el.scrollTop=el.scrollHeight;});
  assert.ok(await dialog.evaluate((el,bottom)=>{
    const box=el.getBoundingClientRect();
    const note=el.querySelector('.source-note').getBoundingClientRect();
    const close=el.querySelector('#close').getBoundingClientRect();
    return el.scrollWidth<=el.clientWidth && box.top>=0 && box.bottom<=innerHeight-bottom &&
      note.top>=box.top && note.bottom<=close.top && close.height>=44 && close.bottom<=box.bottom;
  },bottom));
  // 即使浏览器的原生 dialog 默认自动高度会拉伸，也必须让短信息按内容收缩，
  // 保留左右及上下可见空间，长信息仅正文滚动，关闭区仍然可点。
  const geometry=await dialog.evaluate(el=>{
    const params=el.querySelector('#params');
    const close=el.querySelector('#close');
    const original=[...params.childNodes];
    const measure=()=>{
      const b=el.getBoundingClientRect();
      const c=close.getBoundingClientRect();
      const p=params.getBoundingClientRect();
      return {width:b.width,height:b.height,top:b.top,bottom:b.bottom,left:b.left,right:b.right,
        closeTop:c.top,closeBottom:c.bottom,contentBottom:p.bottom,scroll:params.scrollHeight>params.clientHeight,
        viewportWidth:innerWidth,viewportHeight:innerHeight};
    };
    try {
      const normal=measure();
      params.textContent='短信息';
      const short=measure();
      params.textContent='超长信息\n'.repeat(100);
      const long=measure();
      params.scrollTop=params.scrollHeight;
      return {normal,short,long,scrolled:params.scrollTop,after:measure()};
    } finally { params.replaceChildren(...original); }
  });
  const {normal,short,long}=geometry;
  assert.ok(short.height<210 && short.height<long.height,JSON.stringify(geometry));
  assert.ok(geometry.scrolled>0 && geometry.after.closeTop===long.closeTop);
  for (const b of [normal,short,long]) {
    assert.ok(Math.abs(b.left+b.right-b.viewportWidth-left+right)<2,JSON.stringify(geometry));
    assert.ok(Math.abs(b.top+b.bottom-b.viewportHeight-top+bottom)<2,JSON.stringify(geometry));
    assert.ok(b.left>=15 && b.right<=b.viewportWidth-15,JSON.stringify(geometry));
    assert.ok(b.top>=11 && b.bottom<=b.viewportHeight-bottom-11,JSON.stringify(geometry));
    assert.ok(b.contentBottom<=b.closeTop && b.closeBottom<=b.bottom,JSON.stringify(geometry));
  }
  assert.ok(long.scroll,JSON.stringify(geometry));
}

async function checkMenu(page) {
  const summary=page.locator('summary');
  const menu=page.locator('.menu');
  const video=page.locator('video');
  const before=await video.boundingBox();
  await summary.tap();
  assert.equal(await menu.evaluate(el=>getComputedStyle(el).position),'absolute');
  assert.ok((await menu.boundingBox()).width>=120);
  assert.deepEqual(await video.boundingBox(),before);
  await page.locator('#source-quality').tap();
  assert.ok(await menu.isHidden());
  await summary.tap();
  await page.keyboard.press('Tab');
  assert.ok(await page.locator('#info').evaluate(el=>el===document.activeElement));
  await page.keyboard.press('Escape');
  assert.ok(await menu.isHidden());
  assert.ok(await summary.evaluate(el=>el===document.activeElement));
  await summary.tap();
  await checkInfo(page);
  await page.keyboard.press('Escape');
  await page.locator('#info-dialog').waitFor({state:'hidden'});
}

async function checkBar(page) {
  const quality=page.locator('#source-quality');
  assert.equal(await quality.textContent(),'清晰度 原画');
  assert.doesNotMatch(await page.locator('#bar').textContent(),/分辨率|码率|编码|×/);
  assert.ok(await quality.evaluate(el=>el.tabIndex<0 && !el.querySelector('a,button,select,input,[tabindex]') &&
    !el.closest('a,button,[role="button"]') && getComputedStyle(el).cursor!=='pointer' &&
    el.scrollWidth<=el.clientWidth));
  const [back,center,settings]=await Promise.all(['#back','#source-quality','summary'].map(s=>page.locator(s).boundingBox()));
  const video=await page.locator('video').boundingBox();
  assert.ok(back.y>=video.y+video.height && back.x+back.width<=center.x && center.x+center.width<=settings.x);
  assert.ok(Math.abs(center.x+center.width/2-video.x-video.width/2)<1);
  for (const box of [back,center,settings]) {
    assert.ok(Math.abs(box.width-center.width)<1);
    assert.equal(box.y,center.y);
    assert.equal(box.height,44);
  }
}

async function checkBarPress(page,input) {
  const cdp=input==='touch'?await page.context().newCDPSession(page):null;
  const video=await page.locator('video').boundingBox();
  const style=el=>{
    const s=getComputedStyle(el.querySelector('.bar-action'));
    return [s.backgroundColor,s.border,s.borderRadius,s.transform,s.transitionDuration];
  };
  const settled=el=>Promise.all(el.getAnimations({subtree:true}).map(a=>a.finished));
  try {
    const normal=await page.locator('#back').evaluate(style);
    assert.notEqual(normal[0],'rgba(0, 0, 0, 0)');
    assert.match(normal[1],/^1px solid/);
    assert.equal(normal[2],'8px');
    for (const selector of ['#back','summary']) {
      const button=page.locator(selector);
      const box=await button.boundingBox();
      assert.ok(box.width>=44 && box.height>=44);
      assert.deepEqual(await button.evaluate(style),normal);
      const point={x:box.x+box.width/2,y:box.y+box.height/2};
      if(cdp){
        await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]});
      } else {
        await button.hover();
        await button.evaluate(settled);
        const hover=await button.evaluate(style);
        assert.notEqual(hover[1],normal[1]);
        assert.equal(hover[3],'none');
        await page.mouse.down();
      }
      await button.evaluate(settled);
      const pressed=await button.evaluate(style);
      assert.notEqual(pressed[0],normal[0]);
      assert.equal(pressed[3],'matrix(0.98, 0, 0, 0.98, 0, 0)');
      assert.match(pressed[4],/^0\.12s/);
      assert.deepEqual(await button.boundingBox(),box);
      assert.deepEqual(await page.locator('video').boundingBox(),video);
      assert.ok(await page.locator('.menu').isHidden());
      // 取消触摸或拖出返回按钮时留在播放页，设置仅在松开时展开。
      if(cdp){
        await cdp.send('Input.dispatchTouchEvent',{type:selector==='#back'?'touchCancel':'touchEnd',touchPoints:[]});
      } else {
        if(selector==='#back') await page.mouse.move(0,0);
        await page.mouse.up();
        await page.mouse.move(0,0);
      }
      if(selector==='summary'){
        await page.locator('.menu').waitFor();
        await page.keyboard.press('Escape');
      }
      await button.evaluate(settled);
      assert.deepEqual(await button.evaluate(style),normal);
    }
  } finally {await cdp?.detach();}
}

async function checkPlaybackPage(page,name,expectedWidth=page.viewportSize().width,workspace=expectedWidth) {
  const heading=page.getByRole('heading',{level:1,name,exact:true});
  assert.equal(await heading.textContent(),name);
  assert.ok(await heading.evaluate(h=>h.childElementCount===0 && h.tabIndex<0 &&
    !h.closest('button,a,[role="button"]') && getComputedStyle(h).cursor!=='pointer' &&
    h.scrollWidth<=h.clientWidth && h.getBoundingClientRect().bottom<=document.querySelector('video').getBoundingClientRect().top));
  assert.ok(await page.locator('main > ul').isHidden());
  assert.equal(await page.getByRole('button',{name}).count(),0);
  assert.ok(await page.locator('#empty').isHidden());
  assert.ok(await page.getByRole('button',{name:'返回列表'}).isVisible());
  const title=await heading.boundingBox();
  const theme=await page.locator('#theme').boundingBox();
  const video=await page.locator('video').boundingBox();
  assert.equal(video.width,expectedWidth);
  assert.ok(Math.abs(title.x+title.width/2-video.x-workspace/2)<1);
  assert.equal(await heading.evaluate(h=>getComputedStyle(h).textAlign),'center');
  assert.ok(title.x+title.width<=theme.x && theme.width===44 && theme.height===44);
  await checkBar(page);
  const bar=await page.locator('#bar').boundingBox();
  assert.ok(bar.y+bar.height<=page.viewportSize().height+0.1);
}

async function checkDesktopLayout(page,name) {
  const video=page.locator('video');
  const start=await video.evaluate(v=>{window.desktopVideo=v; return v.currentTime;});
  for(const [width,height] of [[1920,1080],[1440,900],[1366,768],[1280,720],[1024,768],[960,540],[800,600],[1280,800]]){
    await page.setViewportSize({width,height});
    const wide=width>=1280 && height>=640;
    const workspace=Math.min(wide?1400:1100,width-48);
    const column=wide?workspace-364:workspace;
    await checkPlaybackPage(page,name,column,workspace);
    for(const selector of ['main','header','video','#bar']){
      const box=await page.locator(selector).boundingBox();
      assert.equal(box.width,selector==="main" || selector==="header"?workspace:column);
      assert.equal(box.x,(width-workspace)/2);
      assert.ok(box.y>=0 && box.y+box.height<=height);
    }
    const theme=await page.locator('#theme').boundingBox();
    assert.equal(theme.x+theme.width,(width+workspace)/2);
    const box=await video.boundingBox();
    assert.ok(box.height>0 && box.height<=Math.min(height*0.75,720));
    assert.ok(await video.evaluate(v=>v===desktopVideo && v.controls && getComputedStyle(v).objectFit==='contain'));
    await page.locator('summary').click();
    const menu=await page.locator('.menu').boundingBox();
    assert.ok(menu.y+menu.height<=height);
    const notes=await page.locator('#notes').boundingBox();
    const skip=await page.locator('#skip').boundingBox();
    assert.equal(await page.evaluate(()=>scrollY),0);
    if(wide) {
      assert.equal(notes.y,box.y);
      assert.ok(notes.x>=box.x+box.width+24 && notes.width>=300 && notes.width<=340);
    } else assert.ok(notes.y>=skip.y+skip.height);
    await page.keyboard.press('Escape');
  }
  assert.ok(await video.evaluate((v,t)=>v.currentTime>t && !v.paused,start));
}

async function backToList(page,name,listTitle) {
  await page.locator('#back').tap();
  assert.equal(await page.locator('video').count(),0);
  assert.equal(await page.locator('h1').textContent(),listTitle);
  assert.ok(await page.locator('main > ul').isVisible());
  assert.equal(await page.evaluate(()=>document.activeElement.querySelector('.video-name').textContent),name);
}

async function checkSafeArea(page,width,height) {
  // 人工设置非零安全区，检查长片画面、操作条及浮层末端的可用空间。
  const cdp=await page.context().newCDPSession(page);
  for(const landscape of [false,true]){
    const insets=landscape?{left:50,right:50,bottom:20}:{top:60,bottom:34};
    await page.setViewportSize(landscape?{width:height,height:width}:{width,height});
    await cdp.send('Emulation.setSafeAreaInsetsOverride',{insets});
    await page.evaluate(()=>window.scrollTo(0,0));
    const video=await page.locator('video').boundingBox();
    const bar=await page.locator('#bar').boundingBox();
    assert.equal(video.x,insets.left??0);
    assert.equal(video.width,landscape?height-100:width);
    assert.ok(video.y+video.height<=bar.y);
    if (landscape) assert.equal(video.height,width-insets.bottom);
    else assert.ok(bar.y+bar.height<=height-insets.bottom);
    await page.locator('summary').tap();
    await page.waitForFunction(bottom=>{
      const box=document.querySelector('.menu').getBoundingClientRect();
      return box.height>=44 && box.top>=0 && box.bottom<=innerHeight-bottom;
    },insets.bottom);
    await checkInfo(page,insets);
    // 模拟工具栏变化和视觉视口平移，保持布局视口不变。
    const centered=await page.evaluate(({top=0,bottom})=>{
      const view=visualViewport;
      const bounds=()=>document.querySelector('.info-panel').getBoundingClientRect();
      try {
        Object.defineProperty(view,'height',{value:innerHeight-90,configurable:true});
        view.dispatchEvent(new Event('resize'));
        const first=bounds();
        Object.defineProperty(view,'offsetTop',{value:35,configurable:true});
        view.dispatchEvent(new Event('scroll'));
        const next=bounds();
        return Math.abs(first.top+first.bottom-view.height-top+bottom)<2 &&
          Math.abs(next.top-first.top-35)<1 && next.bottom<=35+view.height-bottom-11;
      } finally {
        delete view.height;
        delete view.offsetTop;
        view.dispatchEvent(new Event('resize'));
      }
    },insets);
    assert.ok(centered);
    await page.locator('#close').tap();
    await page.locator('#info-dialog').waitFor({state:'hidden'});
  }
  await cdp.send('Emulation.setSafeAreaInsetsOverride',{insets:{}});
  await cdp.detach();
  await page.setViewportSize({width,height});
}

test('双主题、双视口、根地址资源、引导、提示和桌面布局',async t=>{
  const {video,start,stop}=project(t);
  const root='http://127.0.0.1:18765/';
  await start(18765);
  const manifest=await (await fetch(root+'manifest.webmanifest?v=8b97e813')).json();
  assert.equal(manifest.start_url,'/');
  assert.equal(manifest.name,'审片助手');
  assert.equal(manifest.short_name,'审片助手');
  assert.equal(manifest.display,'browser');
  assert.equal(manifest.theme_color,'#101116');
  for(const n of [48,180,192,512]){
    const src='/icon-'+n+'.png?v=8b97e813';
    if(n>=192) assert.ok(manifest.icons.some(i=>i.src===src && i.sizes===n+'x'+n));
    const response=await fetch(new URL(src,root));
    assert.equal(response.status,200);
    const png=Buffer.from(await response.arrayBuffer());
    assert.equal(png.readUInt32BE(16),n);
    assert.equal(png.readUInt32BE(20),n);
  }
  const browser=await chromium.launch({channel:'chrome'});
  const errors=[];
  try {
    const desktop=await browser.newPage({viewport:{width:1280,height:800},colorScheme:'light'});
    desktop.on('pageerror',e=>errors.push(e.message));
    await desktop.addInitScript(()=>{
      document.addEventListener('securitypolicyviolation',()=>window.cspViolation=true);
      new MutationObserver((_,observer)=>{
        if (!document.querySelector('link[rel="stylesheet"]')) return;
        window.initialTheme=document.documentElement.dataset.theme;
        observer.disconnect();
      }).observe(document,{subtree:true,childList:true});
    });
    const home=await desktop.goto(root);
    assert.equal(await desktop.title(),'审片助手');
    assert.equal(await desktop.locator('meta[name="apple-mobile-web-app-title"]').getAttribute('content'),'审片助手');
    for(const [rel,path] of [['icon','icon-48.png'],['apple-touch-icon','icon-180.png'],['manifest','manifest.webmanifest']]){
      assert.equal(await desktop.locator('link[rel="'+rel+'"]').getAttribute('href'),'/'+path+'?v=8b97e813');
    }
    assert.match(home.headers()['content-security-policy'],/^default-src 'self';/);
    assert.equal(await desktop.locator('script:not([src])').count(),0);
    await checkTheme(desktop,'light');
    assert.equal(await desktop.evaluate(()=>window.initialTheme),'light');
    await desktop.emulateMedia({colorScheme:'dark'});
    await desktop.locator('html[data-theme="dark"]').waitFor();
    await checkTheme(desktop,'dark');
    await desktop.locator('#theme').click();
    await checkTheme(desktop,'light');
    await desktop.reload();
    assert.equal(await desktop.evaluate(()=>window.initialTheme),'light');
    await checkTheme(desktop,'light');
    assert.equal(await desktop.evaluate(()=>localStorage.getItem('review-theme')),'light');
    assert.ok(!await desktop.evaluate(()=>window.cspViolation));
    await desktop.locator('#empty strong').waitFor();
    assert.match(await desktop.locator('#empty span').innerText(),/video/);
    assert.equal(await desktop.locator('#empty span').evaluate(el=>getComputedStyle(el).color),'rgb(96, 97, 107)');
    assert.equal(await desktop.locator('#guide').isVisible(),false);
    assert.equal((await desktop.locator('main').boundingBox()).width,760);
    const standalone=await browser.newPage({colorScheme:'light'});
    await standalone.addInitScript(()=>Object.defineProperty(navigator,'standalone',{value:true}));
    await standalone.goto(root);
    await checkTheme(standalone,'dark');
    await standalone.locator('#theme').click();
    await standalone.reload();
    await checkTheme(standalone,'light');
    await standalone.close();
    const restricted=await browser.newPage({colorScheme:'light'});
    await restricted.addInitScript(()=>Object.defineProperty(window,'localStorage',{get(){throw new DOMException('禁止存储','SecurityError');}}));
    await restricted.goto(root);
    await checkTheme(restricted,'light');
    await restricted.locator('#theme').click();
    await checkTheme(restricted,'dark');
    await restricted.reload();
    await checkTheme(restricted,'light');
    await restricted.close();
    const sizes=['320x180','320x240','240x320','240x240','420x180','180x320'];
    for(const size of sizes) execFileSync('ffmpeg',['-loglevel','error','-f','lavfi','-i','testsrc2=s='+size+':r=24','-t','15','-c:v','libx264','-preset','ultrafast',join(video,size+'.mp4')],{windowsHide:true});
    const long='中文 审片样片'.repeat(8)+'.MP4';
    for(let i=0;i<30;i++) writeFileSync(join(video,i+'.mp4'),'');
    copyFileSync(join(video,'320x180.mp4'),join(video,long));
    utimesSync(join(video,long),new Date(),new Date(Date.now()+50));
    await desktop.getByText(long).waitFor();
    assert.equal(await desktop.locator('main > ul button .video-name').first().innerText(),long);
    const entry=(await (await fetch(root+'api/videos')).json())[0];
    const stream=root+'media/'+entry.id+'/'+entry.version;
    const response=await fetch(stream);
    const reader=response.body.getReader();
    await reader.read();
    await reader.cancel();
    assert.equal((await fetch(stream,{method:'HEAD'})).status,200);
    await desktop.keyboard.press('Tab');
    assert.ok(await desktop.locator('#theme').evaluate(el=>el===document.activeElement));
    await desktop.keyboard.press('Tab');
    assert.equal(await desktop.evaluate(()=>document.activeElement.querySelector('.video-name').textContent),long);
    assert.equal(await desktop.evaluate(()=>getComputedStyle(document.activeElement).outlineStyle),'solid');
    await desktop.keyboard.press('Enter');
    await desktop.waitForFunction(()=>document.querySelector('video[controls]')?.currentTime>0);
    await checkBarPress(desktop,'mouse');
    await checkDesktopLayout(desktop,long);
    await desktop.locator('video').evaluate(v=>{ window.original=v; v.pause(); v.currentTime=5; });
    await desktop.waitForFunction(()=>!original.seeking);
    await desktop.locator('h1').dblclick();
    await desktop.locator('[aria-current]').evaluate(b=>b.click());
    const refreshed=desktop.waitForResponse(r=>r.url()===root+'api/videos');
    await desktop.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await refreshed;
    assert.ok(await desktop.evaluate(()=>document.querySelector('video')===original &&
      original.paused && Math.abs(original.currentTime-5)<0.05));
    await desktop.locator('#back').click();
    await desktop.locator('main > ul').getByText('180x320.mp4',{exact:true}).click();
    await desktop.waitForFunction(()=>document.querySelector('video')?.currentTime>0);
    await checkDesktopLayout(desktop,'180x320.mp4');
    await desktop.locator('video').evaluate(v=>v.requestFullscreen());
    assert.deepEqual(await desktop.locator('video').boundingBox(),{x:0,y:0,width:1280,height:800});
    await desktop.evaluate(()=>document.exitFullscreen());
    await desktop.locator('#back').click();
    await desktop.locator('main > ul').getByText(long,{exact:true}).click();
    await desktop.waitForFunction(()=>document.querySelector('video')?.currentTime>0);
    for(const colorScheme of ['light','dark']) for(const [width,height,os] of [[420,933,'Android'],[440,956,'iPhone']]){
      const p=await browser.newPage({colorScheme,viewport:{width,height},deviceScaleFactor:3,isMobile:true,hasTouch:true,userAgent:'Mozilla/5.0 ('+os+') AppleWebKit/537.36 Mobile Safari/537.36'});
      p.setDefaultTimeout(8000);
      p.on('pageerror',e=>errors.push(e.message));
      p.on('request',r=>{if(!r.url().startsWith(root)) errors.push(r.url())});
      await p.goto(root);
      await checkTheme(p,colorScheme);
      assert.match(await p.locator('#guide').innerText(),os==='iPhone'?/Safari/:/添加到手机.*添加到主屏幕.*Edge/);
      const close=p.locator('#guide button');
      assert.ok((await close.boundingBox()).height>=44);
      await close.tap();
      await p.reload();
      assert.equal(await p.evaluate(()=>localStorage.getItem('a2hs-tip')),'1');
      assert.ok(await p.locator('#guide').isHidden());
      await p.getByText(long).waitFor();
      const listTitle=await p.locator('h1').textContent();
      assert.ok(listTitle.trim());
      await checkLayout(p);
      assert.ok((await p.getByText(long).boundingBox()).height>52);
      await p.setViewportSize({width:height,height:width});
      await checkLayout(p);
      await p.setViewportSize({width,height});
      await p.locator('main > ul').getByText(long,{exact:true}).tap();
      await p.waitForFunction(()=>document.querySelector('video')?.currentTime>0);
      await checkPlaybackPage(p,long);
      await checkBarPress(p,'touch');
      await backToList(p,long,listTitle);
      const last=p.locator('main > ul button').last();
      await last.scrollIntoViewIfNeeded();
      const box=await last.boundingBox();
      assert.ok(box.y+box.height<=height);
      await p.evaluate(()=>{
        window.notices=[];
        const node=document.querySelector('#notice');
        new MutationObserver(()=>notices.push(node.textContent)).observe(node,{childList:true});
      });
      for(const size of sizes){
        const name=size+'.mp4';
        await p.locator('main > ul').getByText(name,{exact:true}).tap();
        await p.waitForFunction(()=>document.querySelector('video')?.currentTime>0.2);
        await checkPlaybackPage(p,name);
        const dims=await p.locator('video').boundingBox();
        const [w,h]=size.split('x').map(Number);
        console.log(os,colorScheme,size,dims);
        assert.ok(Math.abs(dims.height-width*h/w)<1 && dims.width===width);
        assert.ok(dims.y>=0 && dims.y+dims.height<=height);
        assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth && getComputedStyle(document.querySelector('video')).objectFit==='contain'));
        assert.equal(await p.locator('video').evaluate(v=>getComputedStyle(v).backgroundColor),'rgb(9, 9, 11)');
        if(size==='320x180') await checkMenu(p);
        await p.setViewportSize({width:height,height:width});
        assert.deepEqual(await p.locator('video').boundingBox(),{x:0,y:0,width:height,height:width});
        assert.ok(await p.locator('main > ul').isHidden());
        assert.ok(await p.locator('#theme').isHidden());
        await checkBar(p);
        assert.ok(await p.locator('video').evaluate(v=>getComputedStyle(v).objectFit==='contain' && getComputedStyle(v).backgroundColor==='rgb(9, 9, 11)'));
        if(size!==sizes.at(-1)) await backToList(p,name,listTitle);
        await p.setViewportSize({width,height});
      }
      assert.ok(await p.evaluate(()=>notices.includes('正在加载…')));
      const before=await p.evaluate(()=>{
        window.sample=document.querySelector('video');
        window.selected=document.querySelector('[aria-current]');
        window.interruptions=[];
        for(const event of ['pause','loadstart','emptied','seeking'])
          sample.addEventListener(event,()=>interruptions.push(event));
        return sample.currentTime;
      });
      await p.locator('h1').tap();
      await p.locator('#source-quality').tap();
      await p.evaluate(()=>selected.click());
      await p.setViewportSize({width:height,height:width});
      await p.locator('h1').waitFor({state:'hidden'});
      assert.ok(await p.locator('main > ul').isHidden());
      assert.equal((await p.locator('video').boundingBox()).height,width);
      await p.evaluate(()=>sample.dispatchEvent(new Event('waiting')));
      assert.equal(await p.locator('#notice').innerText(),'缓冲中…');
      assert.equal(await p.locator('#notice').getAttribute('data-tone'),'info');
      assert.equal(await p.locator('#notice').evaluate(el=>getComputedStyle(el).backgroundColor),
        colorScheme==='light'?'rgb(238, 236, 253)':'rgb(41, 38, 65)');
      assert.ok((await p.locator('#notice').boundingBox()).y<20);
      await p.evaluate(()=>sample.dispatchEvent(new Event('canplay')));
      await p.locator('summary').tap();
      await p.waitForFunction(()=>{
        const box=document.querySelector('.menu').getBoundingClientRect();
        return box.height>=44 && box.bottom<=innerHeight;
      });
      await p.keyboard.press('Escape');
      await p.setViewportSize({width,height});
      await p.locator('#theme').tap();
      await checkTheme(p,colorScheme==='light'?'dark':'light');
      await p.waitForResponse(r=>r.url()===root+'api/videos');
      assert.ok(await p.evaluate(time=>document.querySelector('video')===sample && sample.currentTime>time && selected===document.querySelector('[aria-current]'),before));
      assert.deepEqual(await p.evaluate(()=>interruptions),[]);
      console.log(os,colorScheme,'标题轻触、重复选片与轮询前后进度',before,await p.evaluate(()=>sample.currentTime));
      await checkSafeArea(p,width,height);
      await backToList(p,sizes.at(-1)+'.mp4',listTitle);
      await p.getByText('0.mp4',{exact:true}).tap();
      await p.locator('#notice[data-tone="warn"]').waitFor();
      assert.equal(await p.locator('#source-quality').textContent(),'清晰度 原画');
      await p.context().setOffline(true);
      await p.locator('#status[data-tone="error"]').waitFor();
      await p.close();
    }
    assert.deepEqual(errors,[]);
    // Windows 上最后一次目录枚举或媒体读取可能尚未释放临时目录句柄。
    for (let attempt=0;;attempt++) {
      try { renameSync(video,video+'-hold'); break; }
      catch (error) {
        if (error.code!=='EPERM' || attempt>=10) throw error;
        await new Promise(resolve=>setTimeout(resolve,100));
      }
    }
    try {await desktop.locator('#status').filter({hasText:/找不到 video/}).waitFor({timeout:7000});}
    finally {renameSync(video+'-hold',video);}
    unlinkSync(join(video,long));
    await stop();
    await desktop.getByText(/连接中断，请检查电脑/).first().waitFor({timeout:7000});
    await start();
    await desktop.getByText('320x180.mp4',{exact:true}).waitFor({timeout:7000});
  } finally {await browser.close();}
});

