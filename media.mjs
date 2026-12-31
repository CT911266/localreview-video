import { createHash } from 'node:crypto';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const base = await realpath(fileURLToPath(new URL('.', import.meta.url)));
const requestedRoot = join(base,'video');
// 仅接受文件系统实际解析出的根目录大小写。子目录和文件始终逐字比对，防止旧索引命中改名后的文件。
const resolvedRoot = await realpath(requestedRoot).catch(()=>requestedRoot);
const root = resolvedRoot.toLowerCase()===requestedRoot.toLowerCase() ? resolvedRoot : requestedRoot;
const digest = text => createHash('sha256').update(text).digest('hex');
const fail = (status, message) => Object.assign(new Error(message), { status });
const unavailable = () => fail(503,'目录或视频读取不完整，请检查权限或等待导出完成。');
const removed = () => fail(404,'视频已移除，请重新选择。');
const stamp = stat => [stat.dev,stat.ino,stat.mtimeNs,stat.ctimeNs].join(':');
const version = stat => digest([stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('-'));

async function directory(path) {
  const stat = await lstat(path,{bigint:true});
  if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(path) !== path) throw removed();
  return stamp(stat);
}

export async function checkRoot() {
  try {
    if (requestedRoot!==root && ((await lstat(requestedRoot)).isSymbolicLink() ||
        await realpath(requestedRoot)!==root)) throw removed();
    return await directory(root);
  }
  catch (error) {
    if (error.code === 'ENOENT') throw fail(503,'找不到 video 文件夹，请在电脑上检查。');
    throw fail(503,'无法读取 video 文件夹，请检查目录和权限。');
  }
}

async function inspect(path) {
  const stat = await lstat(path, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || await realpath(path) !== path) throw removed();
  return stat;
}

async function inspectTarget(name) {
  await checkRoot();
  let parent = root;
  const parts = name.split('/');
  const leaf = parts.pop();
  for (const part of parts) {
    parent = join(parent,part);
    await directory(parent);
  }
  return inspect(join(parent,leaf));
}

let index = new Map(), pending, lastAttempt = -Infinity;

// 每次只打开有限层数的目录。链接和不稳定文件均不能作为清理依据。
async function scan() {
  const rows = [], paths = new Map();
  let complete = true, count = 0;
  async function walk(parent,prefix,depth) {
    if (depth > 48) throw unavailable();
    const before = depth ? await directory(parent) : await checkRoot();
    for await (const entry of await opendir(parent)) {
      if (++count > 50000) throw unavailable();
      const part = entry.name;
      if (!part.isWellFormed() || /[\\/:]|[. ]$/.test(part) || entry.isSymbolicLink()) {
        complete = false;
        continue;
      }
      const name = prefix + part, path = join(parent,part);
      if (entry.isDirectory()) {
        await walk(path,name+'/',depth+1);
      } else if (/\.(mp4|mov|m4v|mkv|webm)$/i.test(part)) {
        if (!entry.isFile()) { complete = false; continue; }
        let stat;
        try { stat = await inspect(path); }
        catch (error) {
          if (error.status !== 404) throw error;
          complete = false;
          continue;
        }
        const id = digest(name);
        if (!stat.size || Date.now()-Number(stat.mtimeMs)<2000) complete = false;
        paths.set(id,name);
        rows.push({ name, id, version: version(stat), time: stat.mtimeNs,
          mtime: Number(stat.mtimeMs), size: Number(stat.size) });
      }
    }
    if (await directory(parent) !== before) throw unavailable();
  }
  try { await walk(root,'',0); }
  catch (error) { throw error.status===503 ? error : unavailable(); }
  rows.sort((a,b)=>a.time===b.time ? (a.name<b.name ? -1 : 1) : (a.time>b.time ? -1 : 1));
  index = paths;
  return {items:rows.map(({time,...item})=>item),complete};
}

export function scanVideos() {
  if (!pending) {
    lastAttempt = performance.now();
    pending = scan().finally(()=>{ pending = null; });
  }
  return pending;
}

export async function listVideos() {
  return (await scanVideos()).items;
}

async function lookup(id) {
  if (!index.has(id) && (pending || performance.now()-lastAttempt>=1000)) await scanVideos();
  const name = index.get(id);
  if (!name) throw removed();
  return name;
}

// 每个媒体请求只处理一个字节区间，包括开放末尾和后缀范围。
function parseRange(value, size) {
  const parts = /^bytes=(\d*)-(\d*)$/i.exec(value);
  if (!parts || (!parts[1] && !parts[2])) return null;
  const start = parts[1] ? Number(parts[1]) : Math.max(0, size - Number(parts[2]));
  const end = parts[1] && parts[2] ? Math.min(size - 1, Number(parts[2])) : size - 1;
  return start <= end ? { start, end } : null;
}

const types = {mp4:'video/mp4',m4v:'video/x-m4v',mov:'video/quicktime',webm:'video/webm',mkv:'video/x-matroska'};

let observe;
export function onVideoSeen(callback) { observe = callback; }

export async function withVideo(id, expected, callback) {
  // 仅从目录枚举结果取文件名，URL 不参与路径拼接。
  const name = await lookup(id);
  const path = join(root, name);
  const changed = fail(409, '视频已更新或正在导出，请稍后重新选择。');
  let file;
  try {
    const first = await inspectTarget(name);
    if (version(first) !== expected || !first.size) throw changed;
    if (Date.now() - Number(first.mtimeMs) < 2000) await delay(350);
    if (version(await inspectTarget(name))!==expected) throw changed;
    file = await open(path, 'r');
    const stat = await file.stat({ bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || version(stat) !== expected || version(await inspectTarget(name)) !== expected) {
      throw changed;
    }
    observe?.([{id,version:expected}]);
    return await callback({file,stat,path,type:types[name.split('.').pop().toLowerCase()]});
  } catch (error) {
    if (error.status===404 || ['ENOENT','ENOTDIR'].includes(error.code)) {
      if (index.get(id)===name) index.delete(id);
      throw removed();
    }
    if (error.status || error.code === 'ERR_STREAM_PREMATURE_CLOSE') throw error;
    throw fail(503, '视频无法读取，请检查权限或等待导出完成。');
  } finally {
    await file?.close();
  }
}

export async function sendVideo(req, res, id, expected) {
  return withVideo(id,expected,data => sendRange(req,res,data));
}

async function sendRange(req,res,{file,stat,type}) {
  if (res.destroyed) return;
  const size = Number(stat.size);
  const partial = req.headers.range !== undefined;
  const range = partial ? parseRange(req.headers.range, size) : { start: 0, end: size - 1 };
  res.setHeader('Accept-Ranges', 'bytes');
  if (!range) {
    res.writeHead(416, { 'Content-Range': 'bytes */' + size, 'Content-Length': 0 });
    return res.end();
  }
  const { start, end } = range;
  if (partial) res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + size);
  res.writeHead(partial ? 206 : 200, {
    'Content-Type': type, 'Content-Length': end - start + 1,
  });
  if (req.method === 'HEAD') return res.end();
  await pipeline(file.createReadStream({ start, end }), res);
}
