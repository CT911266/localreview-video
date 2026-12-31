import test from 'node:test';
import assert from 'node:assert/strict';
import {project} from './helpers.mjs';
import {get} from 'node:http';
import {writeFileSync,utimesSync} from 'node:fs';
import {join} from 'node:path';

test('A01–A04 查询参数与原始请求目标', async t=>{
  const {start,video}=project(t);
  const clip=join(video,'a.mp4');
  writeFileSync(clip,'012345');
  utimesSync(clip,1,1);
  await start(18821);
  const root='http://127.0.0.1:18821', q='?v=8b97e813&x=%2F';
  for (const path of ['/','/health','/api/videos','/app.js','/notes.js','/playback.js','/style.css',
    '/manifest.webmanifest',...[48,180,192,512].map(n=>'/icon-'+n+'.png')]) {
    const plain=await fetch(root+path), res=await fetch(root+path+q);
    assert.equal(res.status,200);
    assert.equal(res.headers.get('cross-origin-resource-policy'),'same-origin');
    assert.ok(res.headers.has('content-security-policy'));
    assert.deepEqual(await res.arrayBuffer(),await plain.arrayBuffer());
  }
  for (const path of ['//api/videos',root+'/api/videos','/a/../api/videos','/./api/videos','/%2e/api/videos',
    '/api%2Fvideos','/api\\videos','/api/videos?x=%ff','/api/videos%','/media/abc/def']) {
    const status=await new Promise((resolve,reject)=>get(root,{path},res=>{
      res.resume();resolve(res.statusCode);
    }).on('error',reject));
    assert.ok([400,404].includes(status),path);
  }
  const [row]=await (await fetch(root+'/api/videos')).json();
  const key=row.id+'/'+row.version, media=root+'/media/'+key+q;
  for (const method of ['GET','HEAD']) {
    const res=await fetch(media,{method,headers:{Range:'bytes=1-2'}});
    assert.equal(res.status,206);
    assert.equal(await res.text(),method==='GET'?'12':'');
  }
  assert.equal((await fetch(media,{headers:{Range:'bytes=9-'}})).status,416);
  assert.equal((await fetch(root+'/api/info/'+key+q)).status,403);
  const url=root+'/api/notes/'+key, requestId='a'.repeat(32);
  const post={requestId,text:'测试',timeMs:1};
  const send=async(method,body,origin=root)=>(await fetch(url+(['PATCH','DELETE'].includes(method)?'/'+requestId:'')+q,
    {method,headers:{origin,'X-Review':'notes','Content-Type':'application/json'},body:JSON.stringify(body)})).status;
  assert.equal(await send('POST',post,'null'),403);
  assert.equal(await send('PUT',post),405);
  for(let i=0;i<2;i++) assert.equal(await send('POST',post),200);
  assert.equal((await (await fetch(url+q)).json()).length,1);
  assert.equal(await send('PATCH',{revision:1,done:true}),200);
  assert.equal(await send('DELETE',{revision:1}),409);
  assert.equal(await send('DELETE',{revision:2}),200);
  assert.equal(await send('POST',post),409);
});
