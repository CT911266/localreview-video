import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { readFileSync,writeFileSync,unlinkSync,symlinkSync,linkSync,existsSync,readdirSync,chmodSync } from 'node:fs';
import { request } from 'node:http';
import { project } from './helpers.mjs';

test('N07–N12、N15 备注事务、版本边界、存储故障与访问限制', async t=>{
  const {start,stop,video,cwd} = project(t);
  const source = join(video,'测试.mp4');
  const db = join(cwd,'review.notes.local.json');
  writeFileSync(source,'自制文件，仅用于版本校验');
  await start(18767);
  const root = 'http://127.0.0.1:18767';
  const list = async ()=>(await fetch(root+'/api/videos')).json();
  const path = ({id,version})=>root+'/api/notes/'+id+'/'+version;
  const [item] = await list();
  const url = path(item);
  const headers = {Origin:root,'X-Review':'notes','Content-Type':'application/json'};
  const send = (method,body,to=url,extra={})=>fetch(to,{method,headers:{...headers,...extra},body:JSON.stringify(body)});
  const check = async (pending,status=200)=>{
    const res = await pending;
    assert.equal(res.status,status);
    assert.equal(res.headers.get('access-control-allow-origin'),null);
    if (status===200) return res.json();
    assert.ok(!(await res.text()).includes(cwd));
  };
  const create = (text,timeMs=8101)=>({requestId:randomBytes(16).toString('hex'),text,timeMs});
  assert.deepEqual(await check(fetch(url)),[]);
  const first = create('  首条\n🙂  ',101);
  for (const bad of [{Origin:'null'},{Origin:'http://example.invalid'},{Referer:root+'.invalid/'},
    {'Sec-Fetch-Site':'cross-site'},{'X-Review':'info'}]) await check(send('POST',first,url,bad),403);
  await check(fetch(url,{method:'POST',headers:{Origin:root}}),403);
  await check(send('POST',first,url,{'Content-Type':'text/plain'}),400);
  await check(fetch(url,{method:'POST',headers,body:'{'}),400);
  for (const bad of [null,[],{...first,path:'..'},create(' '),create('🙂'.repeat(501)),{...first,requestId:42},
      ...[-1,1.3,'1',604800001,null].map(v=>create('正文',v))]) await check(send('POST',bad),400);
  await check(send('POST',create('中'.repeat(6000))),413);
  await check(new Promise((resolve,reject)=>{
    const req=request(url,{method:'POST',headers},res=>{
      res.resume();
      resolve({status:res.statusCode,headers:new Headers(res.headers),text:async()=>''});
    }).on('error',reject);
    req.write(' '.repeat(16384));
    req.end(' ');
  }),413);
  for (const suffix of ['/../bad','/%2e%2e%2fx','/abc']) await check(send('POST',first,url+suffix),400);
  for (const method of ['PATCH','DELETE','PUT','HEAD','OPTIONS']) await check(send(method,undefined),405);
  for (const route of ['/api/videos','/','/notes.js','/api/info/','/media/'+item.id+'/'+item.version])
    await check(send('POST',first,root+route),405);
  await check(fetch(root+'/review.notes.local.json'),404);
  assert.ok(!existsSync(db));
  const [saved] = await check(send('POST',first,url+'?path=video'));
  assert.equal(saved.text,'首条\n🙂');
  assert.equal(saved.revision,1);
  const same = create('相同请求');
  const batch = [same,same,...Array.from({length:8},(_,i)=>create('并发'+i))];
  await Promise.all(batch.map(b=>check(send('POST',b))));
  const rows = await check(fetch(url));
  assert.equal(rows.length,10);
  assert.equal(rows.filter(r=>r.id===same.requestId).length,1);
  assert.deepEqual((await check(fetch(url))).map(n=>n.id),rows.map(n=>n.id));
  const target = url+'/'+saved.id;
  for (const bad of [{text:'改'},{revision:1,done:1},{revision:1,text:'改',timeMs:55},{revision:-1,done:true}])
    await check(send('PATCH',bad,target),400);
  const results = await Promise.all(['甲','乙'].map(text=>send('PATCH',{revision:1,text},target)));
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  await check(send('DELETE',{revision:1},target),409);
  await check(send('PATCH',{revision:1,done:true},target),409);
  const [edited] = await check(send('PATCH',{revision:2,done:true},target));
  assert.equal(edited.timeMs,101);
  assert.equal(edited.done,true);
  await check(send('DELETE',{revision:3},target));
  await check(send('POST',first),409);
  const prior = readFileSync(db);
  assert.ok(!prior.includes('首条') && !prior.includes(cwd) && !prior.includes('测试.mp4'));
  await stop();
  await start();
  assert.deepEqual(await check(fetch(url)),rows.slice(1));
  const more = create('🙂'.repeat(500));
  chmodSync(db,0o444);
  try {
    await check(send('POST',more),503);
    assert.deepEqual(readFileSync(db),prior);
    assert.ok(!readdirSync(cwd).some(n=>n.endsWith('.tmp')));
  } finally { chmodSync(db,0o666); }
  for (const broken of ['{','{}','{"schemaVersion":1,"videos":{"bad":[]}}',Buffer.from([255])]) {
    writeFileSync(db,broken);
    await check(fetch(url),503);
    await check(send('POST',more),503);
    assert.deepEqual(readFileSync(db),Buffer.from(broken));
  }
  const other = join(cwd,'other.json');
  writeFileSync(other,prior);
  for (const link of [symlinkSync,linkSync]) {
    unlinkSync(db);
    link(other,db);
    await check(fetch(url),503);
    await check(send('POST',more),503);
    assert.deepEqual(readFileSync(other),prior);
  }
  unlinkSync(db);
  writeFileSync(db,prior);
  await check(send('POST',more));
  const valid = readFileSync(db);
  writeFileSync(source,'同名新版本');
  await check(fetch(url),409);
  await check(send('POST',first),409);
  const latest = path((await list())[0]);
  assert.deepEqual(await check(fetch(latest)),[]);
  unlinkSync(source);
  await check(send('POST',first,latest),404);
  assert.deepEqual(readFileSync(db),valid);
});
