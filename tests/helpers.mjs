import {mkdtempSync,mkdirSync,cpSync,rmSync} from 'node:fs';
import {spawn,spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';

// npm test 按 CPU 数并行启动文件。限制同一轮内同时运行的项目副本，避免
// 多组 PowerShell 网卡查询、浏览器和解码进程争抢资源。退出时系统自动释放管道。
async function reserveSlot() {
  const server = createServer(socket=>socket.destroy());
  for (let attempt=0;attempt<1200;attempt++) {
    for (let i=0;i<2;i++) {
      try {
        server.listen(String.raw`\\.\pipe\localreview-tests-`+process.ppid+'-'+i);
        await once(server,'listening');
        return server;
      } catch (error) {
        if (error.code!=='EADDRINUSE') throw error;
      }
    }
    await delay(250);
  }
  throw Error('等待隔离测试资源超时');
}

export function project(t) {
  const cwd = mkdtempSync(join(tmpdir(),'review-p1-'));
  const video = join(cwd,'video');
  mkdirSync(video);
  cpSync(new URL('../package.json',import.meta.url),join(cwd,'package.json'));
  for (const f of ['public','frames.mjs','media.mjs','notes.mjs','probe.mjs','network.mjs','server.mjs','开始审片.cmd','结束审片.cmd'])
    cpSync(new URL('../'+f,import.meta.url),join(cwd,f),{recursive:true});
  const env = {...process.env,TEMP:cwd,TMP:cwd};
  delete env.REVIEW_PORT;
  const opts = {cwd,env,windowsHide:true};
  const run = (...args)=>spawnSync(process.execPath,['server.mjs',...args],{...opts,encoding:'utf8',timeout:20000});
  let service, slot;
  const reserve = ()=>slot ??= reserveSlot();
  async function stop(script=false) {
    if (!service || service.exitCode != null) return;
    const ended = once(service,'exit');
    const result = script ? spawnSync('cmd.exe',['/d','/c','结束审片.cmd'],{...opts,input:'\n',timeout:15000}) : run('--stop');
    assert.equal(result.status,0);
    await ended;
  }
  t.after(async ()=>{
    try { await stop(); }
    finally { if (slot) (await slot).close(); }
    assert.equal(dirname(cwd),tmpdir());
    rmSync(cwd,{recursive:true,force:true,maxRetries:4});
  });
  async function start(port,script=false) {
    await reserve();
    const cmd = script==='npm' ? ['cmd.exe','/d','/c','npm.cmd','start','--','--port',String(port)] :
      script ? ['cmd.exe','/d','/c','开始审片.cmd'] : [process.execPath,'server.mjs',...(port?['--port',String(port)]:[])];
    service = spawn(cmd[0],cmd.slice(1),{...opts,stdio:['ignore','pipe','pipe']});
    let output = '';
    return new Promise((resolve,reject)=>{
      service.once('exit',()=>reject(Error(output)));
      for (const stream of [service.stdout,service.stderr]) stream.setEncoding('utf8').on('data',chunk=>{
        output += chunk;
        if (output.includes('审片服务已启动。')) resolve(output);
      });
    });
  }
  return {run,start,stop,video,cwd,reserve};
}
