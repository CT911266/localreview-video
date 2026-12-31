import { createHash } from 'node:crypto';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = join(await realpath(fileURLToPath(new URL('.', import.meta.url))), 'video');
const digest = text => createHash('sha256').update(text).digest('hex');
const samePath = (a, b) => a.toLowerCase() === b.toLowerCase();
const fail = (status, message) => Object.assign(new Error(message), { status });

async function checkRoot() {
  try {
    const stat = await lstat(root);
    if (stat.isDirectory() && !stat.isSymbolicLink() && samePath(await realpath(root), root)) return;
  } catch (error) {
    if (error.code === 'ENOENT') throw fail(503, '找不到 video 文件夹，请在电脑上检查。');
  }
  throw fail(503, '无法读取 video 文件夹，请检查目录和权限。');
}

async function names() {
  await checkRoot();
  const entries = await readdir(root, { withFileTypes: true }).catch(() => {
    throw fail(503, '无法读取 video 文件夹，请检查访问权限。');
  });
  return entries.filter(e => e.isFile() && /\.(mp4|mov|m4v|mkv|webm)$/i.test(e.name) && !/[\\/:]/.test(e.name))
    .map(e => e.name);
}

function version(stat) {
  return digest([stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('-'));
}

async function inspect(path) {
  const stat = await lstat(path, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || !samePath(await realpath(path), path)) {
    throw fail(404, '视频不存在或不是普通文件。');
  }
  return stat;
}

export async function listVideos() {
  const rows = [];
  for (const name of await names()) {
    try {
      const stat = await inspect(join(root, name));
      rows.push({ name, id: digest(name), version: version(stat), time: stat.mtimeNs,
        mtime: Number(stat.mtimeMs), size: Number(stat.size) });
    } catch (error) {
      if (error.status === 404 || error.code === 'ENOENT') continue;
      throw fail(503, '部分视频无法读取，请检查权限或等待导出完成。');
    }
  }
  rows.sort((a, b) => a.time === b.time ? (a.name < b.name ? -1 : 1) : (a.time > b.time ? -1 : 1));
  return rows.map(({ time, ...item }) => item);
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

export async function withVideo(id, expected, callback) {
  // 仅从目录枚举结果取文件名，URL 不参与路径拼接。
  const name = (await names()).find(n => digest(n) === id);
  if (!name) throw fail(404, '视频已移除，请重新选择。');
  const path = join(root, name);
  const changed = fail(409, '视频已更新或正在导出，请稍后重新选择。');
  let file;
  try {
    const first = await inspect(path);
    if (version(first) !== expected || !first.size) throw changed;
    if (Date.now() - Number(first.mtimeMs) < 2000) await delay(350);
    await checkRoot();
    file = await open(path, 'r');
    const stat = await file.stat({ bigint: true });
    if (!stat.isFile() || version(stat) !== expected || version(await inspect(path)) !== expected) {
      throw changed;
    }
    return await callback({file,stat,path,type:types[name.split('.').pop().toLowerCase()]});
  } catch (error) {
    if (error.status || error.code === 'ERR_STREAM_PREMATURE_CLOSE') throw error;
    if (error.code === 'ENOENT') throw fail(404, '视频已移除，请重新选择。');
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
