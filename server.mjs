import { createServer, get } from 'node:http';
import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import net from 'node:net';
import { createInterface } from 'node:readline/promises';
import { writeFile, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { discover, preferred, privateIP, changed } from './network.mjs';
import { probe, stopProbes } from './probe.mjs';
import { fileURLToPath } from 'node:url';
import { checkRoot, listVideos, sendVideo, onVideoSeen } from './media.mjs';
import { handleFrames, handleNotes, drainNotes, startupGC, observed } from './notes.mjs';

let port, ready = false;
const health = randomUUID();
const configFile = new URL('./review.local.json', import.meta.url);
const root = await realpath(fileURLToPath(new URL('.', import.meta.url)));
const key = createHash('sha256').update(root.toLowerCase()).digest('hex');
const pipe = '\\\\.\\pipe\\lan-video-review-' + key;
const identity = 'video-review-p1/' + key;
const servers = [];
const assets = new Map([
  ['/icon-48.png', ['icon-48.png', 'image/png']],
  ['/icon-180.png', ['icon-180.png', 'image/png']],
  ['/icon-192.png', ['icon-192.png', 'image/png']],
  ['/icon-512.png', ['icon-512.png', 'image/png']],
  ['/manifest.webmanifest', ['manifest.webmanifest', 'application/manifest+json']],
  ['/playback.js', ['playback.js','text/javascript']],
  ['/notes.js', ['notes.js','text/javascript']],
  ['/frame-worker.js', ['frame-worker.js','text/javascript']],
  ['/', ['index.html', 'text/html']],
  ['/style.css', ['style.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']],
]);

// 白名单路由均为 ASCII 明文。先检查原始目标，绝不折叠点段或解码路径。
function routePath(target) {
  const [path] = target.split('?',1);
  if (!/^\/[a-zA-Z0-9_./-]*$/.test(path) || path.includes('//') ||
      path.split('/').some(part=>part==='.' || part==='..') || /[#\\]/.test(target)) return null;
  try { decodeURIComponent(target.slice(path.length)); }
  catch { return null; }
  return path;
}

function allowed(req, { address, subnet }) {
  const ip = req.socket.remoteAddress;
  if (subnet ? !(ip && privateIP(ip) && subnet.check(ip)) : ip !== '127.0.0.1') return false;
  const host = req.headers.host;
  if (host !== address + ':' + port && !(address === '127.0.0.1' && host === 'localhost:' + port)) return false;
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'none' && site !== 'same-origin') return false;
  const origin = 'http://' + host;
  if (req.headers.origin && req.headers.origin !== origin) return false;
  return !req.headers.referer || req.headers.referer.startsWith(origin + '/');
}

function reply(res, status, body, type = 'text/plain') {
  res.writeHead(status, {
    'Content-Type': type + '; charset=utf-8', 'Content-Length': Buffer.byteLength(body),
  });
  res.end(body); // Node 对 HEAD 自动省略正文
}

async function handle(req, res, iface) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'");
  try {
    if (!allowed(req, iface)) return reply(res, 403, '仅允许本机与同一局域网的同源访问。');
    const path = routePath(req.url);
    if (!path && req.url.startsWith('/api/notes/')) return reply(res,400,'备注地址或版本无效。');
    if (!path) return reply(res,404,'没有找到该资源。');
    if (path === '/health' && iface.address === '127.0.0.1' && ['GET','HEAD'].includes(req.method))
      return reply(res, 200, health);
    if (!ready) return reply(res,503,'服务正在启动或停止。');
    if (path.startsWith('/api/frames/')) {
      const image = await handleFrames(req,res,path);
      if (!image) return reply(res,204,'');
      res.writeHead(200,{'Content-Type':'image/jpeg','Content-Length':image.length});
      return res.end(image);
    }
    if (path.startsWith('/api/notes/')) {
      return reply(res, 200, JSON.stringify(await handleNotes(req,res,path)), 'application/json');
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      return reply(res, 405, '只允许读取。');
    }
    const info = /^\/api\/info\/([a-f0-9]{64})\/([a-f0-9]{64})$/.exec(path);
    if (info) {
      if (req.method !== 'GET' || req.headers['x-review'] !== 'info') return reply(res, 403, '仅限页面内查询。');
      return reply(res, 200, JSON.stringify(await probe(info[1],info[2])), 'application/json');
    }
    const asset = assets.get(path);
    if (asset) {
      const body = await readFile(new URL('./public/' + asset[0], import.meta.url));
      return reply(res, 200, body, asset[1]);
    }
    if (path === '/api/videos') {
      const items = await listVideos();
      await observed(items);
      return reply(res, 200, JSON.stringify(items), 'application/json');
    }
    const media = /^\/media\/([a-f0-9]{64})\/([a-f0-9]{64})$/.exec(path);
    if (media) return await sendVideo(req, res, media[1], media[2]);
    reply(res, 404, '没有找到该资源。');
  } catch (error) {
    if (res.headersSent || res.destroyed) return res.destroy();
    reply(res, error.status || 500, error.status ? error.message : '读取失败，请稍后重试。');
  }
}

function listen(server, options) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options, () => {
      server.off('error', reject);
      resolve();
    });
  });
}

async function closeWeb() {
  await Promise.all(servers.splice(0).map(server => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  })));
}

// 控制通信只经过项目专属 Windows 命名管道，不开放 HTTP 停止接口，也不按 PID 终止进程。
function askService(stop) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(pipe);
    let verified = false;
    let response = '';
    socket.setEncoding('utf8');
    socket.setTimeout(3000, () => socket.destroy(new Error('审片服务没有响应。')));
    socket.on('data', chunk => {
      response += chunk;
      if (verified || !response.includes('\n')) return;
      if (response !== identity + '\n') return socket.destroy(new Error('服务身份不匹配。'));
      response = '';
      verified = true;
      socket.write(stop ? 'stop\n' : 'status\n');
    });
    socket.on('end', () => verified && response ? resolve(response) : reject(new Error('无法确认服务状态。')));
    socket.on('error', error => error.code === 'ENOENT' ? resolve(null) : reject(error));
  });
}


function validPort(value) {
  if (!/^\d+$/.test(String(value)) || value < 1024 || value > 65535) throw new Error('审片端口应为 1024–65535 的整数。');
  return Number(value);
}

async function ask(prompt) {
  const input = createInterface({input:process.stdin,output:process.stdout});
  try { return (await input.question(prompt)).trim(); }
  finally { input.close(); }
}

async function verify() {
  await new Promise((resolve,reject) => {
    const req = get({hostname:'127.0.0.1',port,path:'/health',agent:false}, res => {
      let body = '';
      res.on('data',chunk => body += chunk);
      res.on('end',()=> body === health ? resolve() : reject(new Error('本机健康检查身份不匹配。')));
      res.on('error',reject);
    });
    req.on('error',reject);
    req.setTimeout(2500,()=>req.destroy(new Error('本机直连检查超时。')));
  });
}

async function start() {
  let saved = {};
  try { saved = JSON.parse(await readFile(configFile,'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') throw new Error('无法读取 review.local.json，请检查 JSON 及权限。'); }
  const flag = process.argv.indexOf('--port');
  port = validPort(flag >= 2 ? process.argv[flag+1] : process.env.REVIEW_PORT ?? saved.port ?? 8080);
  await checkRoot();
  const items = await discover().catch(() => {
    console.warn('物理网卡查询失败，请检查 Get-NetAdapter。');
    return [];
  });
  const choices = items.map((i,n)=> (n+1)+' · '+i.name+' '+i.address);
  let lan = preferred(items,saved);
  if (items.length && (!lan || process.argv.includes('--network'))) {
    console.log(choices.join('\n'));
    const index = Number(await ask('请选择可信网卡编号，直接回车仅限本机：'));
    if (index && !items[index-1]) throw new Error('网卡编号无效。');
    lan = items[index-1];
  }
  const addresses = [{name:'本机',address:'127.0.0.1'}];
  if (lan) addresses.push(lan);
  for (;;) {
    try {
      for (const iface of addresses) {
        const server = createServer((req,res)=>handle(req,res,iface));
        await listen(server,{host:iface.address,port,exclusive:true});
        servers.push(server);
      }
      break;
    } catch (e) {
      await closeWeb();
      if (!['EADDRINUSE','EACCES'].includes(e.code)) throw e;
      const running = await askService(false);
      if (running) return console.log('已在运行\n'+running);
      console.error('端口 '+port+(e.code === 'EADDRINUSE' ? ' 已被占用。' : ' 绑定被拒绝。')+'未自动换端口或结束其他程序。');
      if (!process.stdin.isTTY) throw new Error('释放后重试或用 node server.mjs --port 数字 确认更换。');
      const answer = await ask('输入 R 重试，输入新端口确认更换并保存，直接回车退出：');
      if (!answer) throw new Error('已取消启动。');
      if (!/^r$/i.test(answer)) port = validPort(answer);
    }
  }
  await verify();
  const lines = ['本机 HTTP 身份检查通过（手机连通性需另测）。','候选物理网卡 '+(choices.join(' / ') || '无'),
    ...addresses.map(i=>i.name+'  http://'+i.address+':'+port+'/')];
  if (!lan) lines.push('未选定有效可信局域网 IPv4，仅可本机使用。请检查 Wi-Fi 或以太网。');
  lines.push('仅在可信网络使用，同网段设备可访问视频、查看和修改备注。手机请收藏根地址。',
    '连接异常请核对同网、地址和端口，检查 AP 隔离、代理/VPN/TUN 局域网绕过及专用网络防火墙许可。',
    '双击「结束审片」或在启动窗口按 Ctrl+C 停止。');
  const info = lines.join('\n');
  const control = net.createServer(socket => {
    socket.on('error', () => socket.destroy());
    socket.setTimeout(3000, () => socket.destroy());
    socket.write(identity + '\n');
    socket.once('data', async command => {
      if (command.toString() === 'status\n') return socket.end(info);
      if (command.toString() !== 'stop\n') return socket.destroy();
      await shutdown();
      socket.end('审片服务已停止。');
    });
  });
  let stopping;
  function shutdown() {
    return stopping ??= finish();
  }
  async function finish() {
    if (!control.listening) return;
    ready = false;
    stopProbes();
    await closeWeb();
    await drainNotes();
    control.close();
    console.log('审片服务已停止。');
  }
  await listen(control, pipe);
  for (const signal of ['SIGINT', 'SIGBREAK', 'SIGHUP']) process.once(signal, shutdown);
  console.log('备注维护：'+await startupGC());
  if (stopping) return;
  onVideoSeen(observed);
  ready = true;
  const next = { ...saved, port };
  if (lan) Object.assign(next,{guid:lan.guid,address:lan.address});
  if (changed(saved,lan?.address,port))
    console.warn('地址或端口已变化，旧快捷入口可能需要更新。');
  if (JSON.stringify(next) !== JSON.stringify(saved)) {
    const temp = new URL('./review.'+health+'.tmp',import.meta.url);
    try {
      await writeFile(temp,JSON.stringify(next,null,2),{flag:'wx'});
      await rename(temp,configFile);
    } catch {
      await unlink(temp).catch(()=>{});
      console.warn('本次监听成功，但配置未保存，请检查项目目录写权限。');
    }
  }
  console.log('审片服务已启动。\n' + info);
}

try {

  const stop = process.argv[2] === '--stop';
  const response = await askService(stop);
  if (stop) console.log(response || '本项目的审片服务未运行。');
  else if (response) {
    console.log('审片服务已在运行，无需重复启动。\n' + response);
    process.exitCode = 2;
  } else await start();
} catch (error) {
  await closeWeb();
  console.error(['EADDRINUSE', 'EACCES'].includes(error.code)
    ? '端口 ' + port + ' 已被占用或不可用，未更换端口或结束其他进程。'
    : '审片服务操作失败：' + error.message);
  process.exitCode = 1;
}
