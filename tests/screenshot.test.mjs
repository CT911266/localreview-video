import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {mkdirSync,existsSync,writeFileSync,readFileSync,utimesSync,renameSync,linkSync,symlinkSync,unlinkSync,rmdirSync} from 'node:fs';
import {project} from './helpers.mjs';
import {frameName} from '../frames.mjs';

const sample=color=>execFileSync('ffmpeg',['-loglevel','error','-f','lavfi','-i','color='+color+':s=320x240',
  '-frames:v','1','-c:v','mjpeg','-f','image2pipe','-'],{windowsHide:true});
const id='1'.repeat(32);
test('A05 E04–06 并发暂存、结构、版本、删除与查询参数',async t=>{
  const {video,start,cwd}=project(t);
  for (const name of ['a','b']) {
    const path=join(video,name+'.mp4');
    writeFileSync(path,'media');
    utimesSync(path,1,1);
  }
  const root='http://127.0.0.1:18830';
  await start(18830);
  const [a,b]=await (await fetch(root+'/api/videos')).json();
  const route=(item,type)=>root+'/api/'+type+'/'+item.id+'/'+item.version;
  const image=item=>route(item,'frames')+'/'+id+'?v=2&x=3';
  const headers={Origin:root,'X-Review':'notes','Content-Type':'image/jpeg'};
  const upload=(bytes,item=a,extra={})=>fetch(image(item),{method:'POST',body:bytes,headers:{...headers,...extra}});
  const body={timeMs:22,text:'测试',requestId:id,frame:id};
  const note=(item=a,data=body,method='POST')=>fetch(route(item,'notes')+(method==='POST'?'':'/'+id)+'?a=b',{
    method,body:JSON.stringify(data),headers:{...headers,'Content-Type':'application/json'}});
  const status=async (r,s)=>{
    const response=await r;
    assert.equal(response.status,s,response.ok?'':await response.text());
  };
  const red=sample('red'),blue=sample('blue');
  await status(upload(red,a,{Origin:''}),403);
  await status(upload(red,a,{'X-Review':''}),403);
  await status(upload(red,a,{'Content-Type':'text/plain'}),415);
  await status(upload(Buffer.alloc(1048577)),413);
  const bad=Buffer.from(red);
  bad.writeUInt16BE(1601,bad.indexOf(Buffer.from([255,192]))+5);
  for (const invalid of [bad,red.subarray(0,-2),Buffer.concat([red.subarray(0,-20),red.subarray(-2)]),
    Buffer.from([255,216,255,217]),Buffer.concat([red,red])]) await status(upload(invalid),400);
  await status(fetch(image(a).replace(id+'?',id+'%2f?')),404);
  await status(fetch(image(a),{method:'DELETE'}),405);
  await status(note(a,{...body,frame:'0'.repeat(32)}),400);
  await status(note(),422);
  const startTime=performance.now();
  await Promise.all([status(upload(red),204),status(upload(red),204)]);
  await status(fetch(image(a)),404);
  await status(note(b),422);
  await status(upload(blue,b),204);
  await Promise.all([status(note(),200),status(note(),200),status(note(b),200)]);
  const get=async(item,expected)=>{
    const r=await fetch(image(item));
    assert.equal(r.headers.get('content-type'),'image/jpeg');
    assert.match(r.headers.get('content-security-policy'),/img-src 'self' data:/);
    assert.deepEqual(Buffer.from(await r.arrayBuffer()),expected);
  };
  await get(a,red);
  await get(b,blue);
  console.log('两组并发暂存、关联与读取 ms',Math.round(performance.now()-startTime));
  await status(upload(blue),409);
  await status(upload(red),204);
  await status(note(a,{revision:1,frame:id},'PATCH'),400);
  await status(note(a,{revision:1,text:'编辑'},'PATCH'),200);
  await status(note(a,{revision:1},'DELETE'),409);
  await get(a,red);
  await status(note(a,{revision:2},'DELETE'),200);
  await status(fetch(image(a)),404);
  assert.ok(!existsSync(join(cwd,'frames',frameName(a.id+':'+a.version,id))));
  await status(upload(red),409);
  await get(b,blue);
  writeFileSync(join(video,b.name),'changed');
  await status(fetch(image(b)),409);
  await status(upload(blue,b),409);
});

test('C07 E08 提交顺序、过期回收、链接及目录替换保护',async t=>{
  const {cwd}=project(t);
  const {startupGC}=await import(pathToFileURL(join(cwd,'notes.mjs')));
  const dir=join(cwd,'frames'), db=join(cwd,'review.notes.local.json');
  mkdirSync(dir);
  const key='a'.repeat(64)+':'+'b'.repeat(64);
  const note={id,frame:id,text:'测试',timeMs:1,done:true,createdAt:1,updatedAt:1,revision:1};
  const save=done=>{
    writeFileSync(db,JSON.stringify({schemaVersion:1,videos:{[key]:{notes:[{...note,done}],deleted:[],missingAt:1}}}));
    utimesSync(db,1,1);
  };
  const create=name=>{
    const path=join(dir,name);
    writeFileSync(path,'fixture');
    utimesSync(path,1,1);
    return path;
  };
  const path=create(frameName(key,id)), temp=create('c'.repeat(64)+'.tmp');
  const fresh=create('d'.repeat(64)+'.jpg');
  utimesSync(fresh,new Date(),new Date());
  const linked=create('e'.repeat(64)+'.jpg');
  const outside=join(cwd,'outside');
  linkSync(linked,outside);
  const other=create('other.jpg');
  save(true);
  mkdirSync(db+'.bak');
  assert.match(await startupGC(),/跳过/);
  assert.ok(existsSync(path) && existsSync(temp));
  rmdirSync(db+'.bak');
  save(false);
  await startupGC();
  assert.ok(existsSync(path) && !existsSync(temp) && existsSync(linked) && existsSync(fresh) && existsSync(other));
  save(true);
  await startupGC();
  assert.ok(!existsSync(path) && existsSync(db+'.bak'));
  assert.deepEqual(JSON.parse(readFileSync(db)).videos,{});
  unlinkSync(outside);
  await startupGC();
  assert.ok(!existsSync(linked));
  const away=dir+'-away';
  renameSync(dir,away);
  symlinkSync(away,dir,'junction');
  utimesSync(fresh,1,1);
  await startupGC();
  assert.ok(existsSync(fresh));
  unlinkSync(dir);
  mkdirSync(dir);
  const replaced=create('a'.repeat(64)+'.jpg');
  await startupGC();
  assert.ok(existsSync(replaced));
});
