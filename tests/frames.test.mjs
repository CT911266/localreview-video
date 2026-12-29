import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {project} from './helpers.mjs';

test('P19 原生视频层不回报帧、尺寸或计数时播放不中断',async t=>{
  const {start,video}=project(t);
  execFileSync('ffmpeg',['-loglevel','error','-f','lavfi','-i','testsrc2=s=320x180:r=24','-f','lavfi','-i','sine','-t','16','-c:v','libx264','-c:a','aac',join(video,'测试.mp4')],{windowsHide:true});
  await start(18766);
  const browser=await chromium.launch({channel:'chrome'});
  try {
    for(const absent of [true,false]){
      const p=await browser.newPage({hasTouch:true,isMobile:true});
      const requests=[];
      p.on('request',r=>{if(r.url().includes('preview')) requests.push(r.url());});
      await p.addInitScript(absent=>{
        const proto=HTMLVideoElement.prototype;
        proto.requestVideoFrameCallback=absent?undefined:()=>1;
        proto.getVideoPlaybackQuality=absent?undefined:()=>({totalVideoFrames:0});
        for(const k of ['videoWidth','videoHeight','webkitDecodedFrameCount'])
          Object.defineProperty(proto,k,{value:absent?undefined:0});
        HTMLMediaElement.prototype.canPlayType=()=>'';
      },absent);
      await p.goto('http://127.0.0.1:18766/');
      await p.getByText('测试.mp4').tap();
      await p.waitForFunction(()=>document.querySelector('video')?.currentTime>0.3);
      await p.evaluate(()=>{
        window.v=document.querySelector('video');
        window.interruptions=[];
        for(const k of ['pause','emptied','loadstart']) v.addEventListener(k,()=>interruptions.push(k));
        v.currentTime=2;
        for(const k of ['waiting','stalled','playing','webkitbeginfullscreen','webkitendfullscreen']) v.dispatchEvent(new Event(k));
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await p.waitForFunction(()=>v.currentTime>6.5,null,{timeout:8000});
      assert.ok(await p.evaluate(()=>v===document.querySelector('video[controls]') && !v.paused && !interruptions.length && !document.querySelector('#notice').textContent));
      assert.deepEqual(requests,[]);
      for(const [code,pattern] of [[1,/取消/],[2,/连接中断/],[3,/解码失败/],[4,/封装/]]){
        await p.evaluate(code=>{
          Object.defineProperty(v,'error',{value:{code},configurable:true});
          v.dispatchEvent(new Event('error'));
        },code);
        await p.locator('#notice').filter({hasText:pattern}).waitFor({timeout:3000});
      }
      await p.close();
    }
  } finally {await browser.close();}
});
