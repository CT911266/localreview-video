import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {syncBuiltinESMExports} from 'node:module';
import {promises,renameSync,writeFileSync,readFileSync,utimesSync,mkdirSync,rmdirSync,existsSync,unlinkSync} from 'node:fs';
import {project} from './helpers.mjs';

const day=86400000;
const key=n=>n.repeat(64)+':'+n.repeat(64);
const note={id:'9'.repeat(32),text:'测试',timeMs:1,revision:1,done:true,createdAt:1,updatedAt:1};
const group=(missingAt,notes=[])=>({missingAt,notes,deleted:['b'.repeat(32)]});
async function fixture(t) {
  const app=project(t);
  const load=f=>import(pathToFileURL(join(app.cwd,f)));
  const db=join(app.cwd,'review.notes.local.json');
  const save=videos=>{
    writeFileSync(db,JSON.stringify({schemaVersion:1,videos},null,2));
    // 文件系统与 JS 时钟精度不同，历史样本使用固定旧时间，未来时间由故障用例显式设置。
    utimesSync(db,1,1);
  };
  return {...app,db,save,read:()=>JSON.parse(readFileSync(db)).videos,
    ...await load('media.mjs'),...await load('notes.mjs')};
}

test('C01–C03 首次缺失、30 天边界、重新导出、恢复、活动墓碑与待处理保护',async t=>{
  const {db,video,start,stop,read,save,listVideos,startupGC}=await fixture(t);
  const path=join(video,'片.mp4');
  writeFileSync(path,'测试');
  utimesSync(path,1,1);
  const [{id,version}]=await listVideos();
  const active=id+':'+version, old=id+':'+'0'.repeat(64);
  const deleted=['b'.repeat(32),{id:'c'.repeat(32),deletedAt:1}];
  save({[active]:{notes:[note],deleted,missingAt:1},[old]:group(undefined,[note]),
    [key('1')]:group(),[key('2')]:group(1,[{...note,done:false}])});
  const now=Date.now();
  const clock=t.mock.method(Date,'now',()=>now);
  assert.match(await startupGC(),/清理 0/);
  assert.deepEqual(read()[active],{notes:[note],deleted});
  assert.equal(read()[old].missingAt,now);
  assert.equal(read()[key('1')].missingAt,now);
  clock.mock.mockImplementation(()=>now+30*day-1);
  const before=readFileSync(db);
  await startupGC();
  assert.deepEqual(readFileSync(db),before);
  assert.ok(!existsSync(db+'.bak'));
  clock.mock.mockImplementation(()=>now+30*day);
  assert.match(await startupGC(),/清理 2/);
  assert.deepEqual(readFileSync(db+'.bak'),before);
  assert.deepEqual(Object.keys(read()),[active,key('2')]);
  clock.mock.restore();
  await start(18825);
  const root='http://127.0.0.1:18825', url=root+'/api/notes/'+id+'/'+version;
  assert.deepEqual(await (await fetch(url)).json(),[note]);
  for(const requestId of ['b'.repeat(32),'c'.repeat(32)]) {
    assert.equal((await fetch(url,{method:'POST',headers:{Origin:root,'X-Review':'notes','Content-Type':'application/json'},
      body:JSON.stringify({requestId,text:'迟到',timeMs:0})})).status,409);
  }
  await stop();
});

test('C04、C06 不完整扫描、时间异常、备份、指纹及原子替换失败',async t=>{
  const {video,db,save,startupGC}=await fixture(t);
  const original={[key('1')]:group(1)};
  save(original);
  const bytes=readFileSync(db);
  const keep=async()=>{
    assert.match(await startupGC(),/跳过/);
    assert.deepEqual(readFileSync(db),bytes);
  };
  const clip=join(video,'导出.mp4');
  writeFileSync(clip,'');
  await keep();
  unlinkSync(clip);
  save({...original,[key('3')]:group(Date.now()+day)});
  assert.match(await startupGC(),/时间异常/);
  assert.ok(!existsSync(db+'.bak'));
  save(original);
  const future = new Date(Date.now()+day);
  utimesSync(db,future,future);
  await keep();
  utimesSync(db,1,1);
  mkdirSync(db+'.bak');
  await keep();
  rmdirSync(db+'.bak');
  const deep=join(video,'子目录');
  mkdirSync(deep);
  async function fault(method,fn) {
    const mock=t.mock.method(promises,method,fn(promises[method]));
    syncBuiltinESMExports();
    try { await keep(); }
    finally { mock.mock.restore(); syncBuiltinESMExports(); }
  }
  await fault('opendir',real=>async path=>{
    if(path.endsWith('子目录')) throw Object.assign(Error(),{code:'EACCES'});
    return real(path);
  });
  await fault('rename',real=>async (from,to)=>{
    if(to.href.endsWith('/review.notes.local.json')) throw Error();
    return real(from,to);
  });
  await fault('rename',real=>async (from,to)=>{
    await real(from,to);
    if(to.href.endsWith('/review.notes.local.json.bak')) utimesSync(db,1,1);
  });
  assert.deepEqual(readFileSync(db+'.previous.bak'),bytes);
  writeFileSync(db,'{');
  assert.match(await startupGC(),/跳过/);
  assert.equal(readFileSync(db,'utf8'),'{');
});

test('C05 两个不同端口并行争用同一项目，只有一个启动维护者',async t=>{
  const {cwd,run,save,read,reserve}=await fixture(t);
  await reserve();
  save({[key('1')]:group()});
  const children=[18826,18827].map(port=>{
    const child=spawn(process.execPath,['server.mjs','--port',String(port)],{cwd,windowsHide:true,stdio:['ignore','pipe','pipe']});
    const exit=once(child,'exit');
    let log='';
    const done=new Promise(resolve=>{
      for(const stream of [child.stdout,child.stderr]) stream.setEncoding('utf8').on('data',chunk=>{
        log+=chunk;
        if(log.includes('审片服务已启动。')) resolve();
      });
      exit.then(resolve);
    });
    return {exit,done,log:()=>log};
  });
  try {
    await Promise.all(children.map(c=>c.done));
    assert.equal(children.filter(c=>c.log().includes('备注维护')).length,1);
    assert.ok(read()[key('1')].missingAt);
  } finally {
    for (const c of children) if(c.log().includes('审片服务已启动。')) run('--stop');
    await Promise.all(children.map(c=>c.exit));
  }
});

test('运行中原目录恢复时撤销准确版本的缺失标记',async t=>{
  const {video,cwd,start,read,save,listVideos}=await fixture(t);
  const dir=join(video,'归档'), away=join(cwd,'移出');
  mkdirSync(dir);
  const clip=join(dir,'片.mp4');
  writeFileSync(clip,'test');
  utimesSync(clip,1,1);
  const [{id,version}]=await listVideos();
  const key=id+':'+version;
  renameSync(dir,away);
  save({[key]:group()});
  await start(18828);
  assert.ok(read()[key].missingAt);
  renameSync(away,dir);
  const [row]=await (await fetch('http://127.0.0.1:18828/api/videos')).json();
  assert.equal(row.version,version);
  assert.equal(read()[key].missingAt,undefined);
});
