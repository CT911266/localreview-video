import {mkdtempSync,mkdirSync,cpSync,rmSync} from 'node:fs';
import {spawn,spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {once} from 'node:events';
import assert from 'node:assert/strict';

export function project(t) {
  const cwd = mkdtempSync(join(tmpdir(),'review-p1-'));
  const video = join(cwd,'video');
  mkdirSync(video);
  for (const f of ['public','media.mjs','notes.mjs','probe.mjs','network.mjs','server.mjs','开始审片.cmd','结束审片.cmd'])
    cpSync(new URL('../'+f,import.meta.url),join(cwd,f),{recursive:true});
  const env = {...process.env,TEMP:cwd,TMP:cwd};
  delete env.REVIEW_PORT;
  const opts = {cwd,env,windowsHide:true};
  const run = (...args)=>spawnSync(process.execPath,['server.mjs',...args],{...opts,encoding:'utf8',timeout:20000});
  let service;
  async function stop(script=false) {
    if (!service || service.exitCode != null) return;
    const ended = once(service,'exit');
    const result = script ? spawnSync('cmd.exe',['/d','/c','结束审片.cmd'],{...opts,input:'\n',timeout:15000}) : run('--stop');
    assert.equal(result.status,0);
    await ended;
  }
  t.after(async ()=>{
    await stop();
    assert.equal(dirname(cwd),tmpdir());
    rmSync(cwd,{recursive:true,force:true,maxRetries:4});
  });
  async function start(port,script=false) {
    const cmd = script ? ['cmd.exe','/d','/c','开始审片.cmd'] : [process.execPath,'server.mjs',...(port?['--port',String(port)]:[])];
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
  return {run,start,stop,video,cwd};
}
