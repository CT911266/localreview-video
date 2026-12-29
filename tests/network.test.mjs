import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {candidates,preferred,changed} from '../network.mjs';
import {project} from './helpers.mjs';

test('候选、失联、偏好和地址变化',()=>{
  const names = ['tun0','WLAN','VPN','Ethernet','虚拟网卡','VMware','link','公网','本机'];
  const adapters = names.map(Name=>({Name,InterfaceGuid:Name}));
  const interfaces = Object.fromEntries(names.map((name,i)=>{
    const address = ['169.254.1.1','8.8.8.8','127.0.0.1'][i-6] || '192.168.1.'+(i+1);
    return [name,[{address,cidr:address+'/24',family:'IPv4'}]];
  }));
  const items = candidates(adapters,interfaces);
  assert.deepEqual(items.map(i=>i.name),['WLAN','Ethernet']);
  assert.equal(preferred(items,{}),null);
  assert.equal(preferred(items,{guid:'Ethernet'}),items[1]);
  assert.equal(preferred([items[0]],{guid:'Ethernet'}),null);
  assert.deepEqual(candidates([],interfaces),[]);
  const config = {port:8080,address:'192.168.1.2'};
  assert.equal(changed(config,config.address,8080),false);
  assert.equal(changed(config,'192.168.1.3',8080),true);
  assert.equal(changed(config,null,8080),false);
});

test('双脚本五轮启停、重复运行、冲突和主动换端口',async t=>{
  const {start,run,stop,cwd} = project(t);
  const file = join(cwd,'review.local.json');
  writeFileSync(file,'{"port":18762}');
  let url;
  for(let i=0;i<5;i++) {
    const log = await start(null,true);
    const lan = log.match(/http:\/\/(?!127\.)[\d.]+:18762\//)?.[0];
    assert.ok(lan,log);
    url ??= lan;
    assert.equal(lan,url);
    assert.doesNotMatch(log,/需要更新/);
    assert.equal((await fetch(url)).status,200);
    const again = run();
    assert.equal(again.status,2);
    assert.ok(again.stdout.includes(url));
    await stop(true);
    await assert.rejects(fetch(url));
    console.log(i+1,url,'已释放');
  }
  const other = createServer((req,res)=>res.end('other')).listen(18762,'127.0.0.1');
  await once(other,'listening');
  t.after(()=>other.close());
  const before = readFileSync(file,'utf8');
  const fail = run();
  assert.equal(fail.status,1);
  assert.match(fail.stderr,/18762 已被占用/);
  assert.equal(readFileSync(file,'utf8'),before);
  assert.match(run('--stop').stdout,/未运行/);
  assert.equal(await (await fetch('http://127.0.0.1:18762')).text(),'other');
  other.close();
  assert.ok((await start()).includes(url));
  await stop();
  assert.match(await start(18763),/需要更新/);
  await stop();
  assert.equal(JSON.parse(readFileSync(file)).port,18763);
  const log = await start();
  assert.match(log,/:18763\//);
  assert.doesNotMatch(log,/需要更新/);
  await stop();
  assert.equal(run('--port','0').status,1);
});
