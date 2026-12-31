import test from 'node:test';
import assert from 'node:assert/strict';
import {channel} from 'node:diagnostics_channel';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,utimesSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {project} from './helpers.mjs';

test('视频信息按文件头和版本识别，C1 合并、排队、缓存及旧版拒绝',async t=>{
  const {cwd,video}=project(t);
  const {probe}=await import(pathToFileURL(join(cwd,'probe.mjs')));
  const {listVideos}=await import(pathToFileURL(join(cwd,'media.mjs')));
  const file=name=>join(video,name);
  const source=file('原片.mp4');
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=320x180:duration=1',
    '-c:v','libx264','-movflags','use_metadata_tags','-metadata','major_brand=qt  ',source],{windowsHide:true});
  const bytes=readFileSync(source);
  assert.equal(bytes.toString('ascii',4,12),'ftypisom');
  // 只修改自制副本的品牌，不改变盒长度及媒体偏移。元数据中的 qt 不得覆盖真实 ftyp。
  const variant=(name,brand,clear=false)=>{
    const data=Buffer.from(bytes);
    data.write(brand,8,4,'ascii');
    if (clear) data.fill('z',16,data.readUInt32BE(0));
    writeFileSync(file(name),data);
    utimesSync(file(name),new Date(0),new Date(0));
  };
  variant('兼容.mov','abcd');
  variant('未知.mp4','abcd',true);
  variant('排队.mp4','mp42');
  const read=({id,version})=>probe(id,version);
  const calls=[];
  let active=0,peak=0;
  const watch=({process:child})=>child.once('spawn',()=>{
    if (child.spawnfile!=='ffprobe.exe') return;
    calls.push(child.spawnargs);
    peak=Math.max(peak,++active);
    child.once('exit',()=>active--);
  });
  const children=channel('child_process');
  children.subscribe(watch);
  t.after(()=>children.unsubscribe(watch));
  const items=await listVideos();
  assert.equal(calls.length,0);
  const item=name=>items.find(v=>v.name===name);
  const a=item('原片.mp4'), b=item('兼容.mov'), c=item('未知.mp4'), stale=item('排队.mp4');
  const requests=[read(a),read(a),read(b),read(c),assert.rejects(read(stale),{status:409})];
  variant(stale.name,'qt  ');
  const [first,again,compatible,unknown]=await Promise.all(requests);
  assert.deepEqual(again,first);
  assert.deepEqual([first.container,first.mime],['MP4 (isom)','video/mp4']);
  assert.deepEqual([compatible.container,compatible.mime],['MP4 兼容（abcd）','video/mp4']);
  assert.deepEqual([unknown.container,unknown.mime],[null,null]);
  assert.equal(unknown.width,320);
  assert.deepEqual(await read(a),first);
  assert.equal(calls.length,6);
  assert.equal(peak,1);
  assert.equal(active,0);
  for (let i=0;i<calls.length;i+=2) {
    assert.ok(calls[i].includes('-show_data'));
    assert.ok(!calls[i+1].includes('-show_data') && calls[i+1].includes('%+#512'));
  }
  variant(a.name,'qt  ');
  await assert.rejects(read(a),{status:409});
  const updated=(await listVideos()).find(v=>v.id===a.id);
  assert.notEqual(updated.version,a.version);
  const next=await read(updated);
  assert.deepEqual([next.container,next.mime],['MOV','video/quicktime']);
  assert.equal(calls.length,8);
});
