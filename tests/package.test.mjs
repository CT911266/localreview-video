import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {project} from './helpers.mjs';

test('D01–D04 无运行依赖的 Windows npm start 与安全停止',async t=>{
  const {cwd,start,stop}=project(t);
  const load=name=>JSON.parse(readFileSync(new URL('../'+name,import.meta.url)));
  const pkg=load('package.json'), lock=load('package-lock.json');
  assert.equal(pkg.version,'1.3.0');
  assert.equal(pkg.version,lock.version);
  for(const k of ['name','version','license','engines','devDependencies']) assert.deepEqual(pkg[k],lock.packages[''][k]);
  assert.ok(pkg.private && !pkg.dependencies && !existsSync(join(cwd,'node_modules')));
  await start(18822,'npm');
  const url='http://127.0.0.1:18822/health';
  assert.equal((await fetch(url)).status,200);
  await stop();
  await assert.rejects(fetch(url));
});
