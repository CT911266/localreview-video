import { randomUUID } from 'node:crypto';
import { lstat, open, rename, unlink } from 'node:fs/promises';
import { withVideo } from './media.mjs';

const file = new URL('./review.notes.local.json', import.meta.url);
const maxBytes = 16 * 1024;
const validId = id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);
const validTime = t => Number.isSafeInteger(t) && t >= 0 && t <= 604800000;
const validRevision = r => Number.isSafeInteger(r) && r > 0;
const validText = s => typeof s === 'string' && s.isWellFormed() && s.trim() && [...s.trim()].length <= 500;
const fail = (status, message) => Object.assign(new Error(message), {status});
const object = value => !!value && typeof value === 'object' && !Array.isArray(value);
const fields = (value, ...keys) => object(value) && Object.keys(value).length === keys.length &&
  keys.every(k => Object.hasOwn(value, k));

function validGroup(group) {
  if (!fields(group,'notes','deleted') || !Array.isArray(group.notes) || !Array.isArray(group.deleted)) return false;
  const ids = new Set(group.deleted);
  if (ids.size !== group.deleted.length || !group.deleted.every(validId)) return false;
  for (const n of group.notes) {
    if (!fields(n,'id','text','timeMs','done','createdAt','updatedAt','revision') ||
        !validId(n.id) || ids.has(n.id) || !validText(n.text) || n.text !== n.text.trim() ||
        !validTime(n.timeMs) || typeof n.done !== 'boolean' || !validRevision(n.revision) ||
        !validRevision(n.createdAt) || !validRevision(n.updatedAt) || n.updatedAt < n.createdAt) return false;
    ids.add(n.id);
  }
  return true;
}

async function fingerprint() {
  let stat;
  try { stat = await lstat(file, {bigint:true}); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  if (!stat.isFile() || stat.nlink !== 1n) throw fail(503,'备注文件必须是普通文件，不能使用链接。');
  return stamp(stat);
}

function stamp(stat) {
  return [stat.dev,stat.ino,stat.size,stat.ctimeNs,stat.mtimeNs].join(':');
}

async function readStore() {
  try {
    const before = await fingerprint();
    if (before === null) return {before, data:{schemaVersion:1, videos:{}}};
    const handle = await open(file, 'r');
    let bytes;
    try {
      if (stamp(await handle.stat({bigint:true})) !== before) throw fail(503,'备注文件已变化，请重试。');
      bytes = await handle.readFile();
    } finally { await handle.close(); }
    const data = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    if (!fields(data,'schemaVersion','videos') || data.schemaVersion !== 1 || !object(data.videos) ||
        !Object.entries(data.videos).every(([key,g])=>/^[a-f0-9]{64}:[a-f0-9]{64}$/.test(key) && validGroup(g))) {
      throw new SyntaxError();
    }
    return {before,data};
  } catch (error) {
    if (error.status) throw error;
    if (error instanceof SyntaxError || error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA')
      throw fail(503,'备注文件损坏或格式不支持，已停止写入。请检查本地文件。');
    throw fail(503,'无法读取备注文件，请检查电脑上的文件权限。');
  }
}

async function commit({before,data}, id, version) {
  const temp = new URL(file.href + '.' + randomUUID() + '.tmp');
  let created = false;
  try {
    const handle = await open(temp,'wx',0o600);
    created = true;
    try {
      await handle.writeFile(JSON.stringify(data));
      await handle.sync();
    } finally { await handle.close(); }
    // 排队与落盘都可能遇到重新导出，在原子替换前核对当前源和原数据文件。
    await withVideo(id,version,async ()=>{
      if (await fingerprint() !== before) throw fail(409,'备注文件已变化，请刷新后重试。');
      await rename(temp,file).catch(()=>{ throw fail(503,'备注保存失败，请检查磁盘空间和文件权限。'); });
    });
  } catch (error) {
    if (created) await unlink(temp).catch(()=>{});
    if (error.status) throw error;
    throw fail(503,'备注保存失败，请检查磁盘空间和文件权限。');
  }
}

async function input(req) {
  if (req.headers['x-review'] !== 'notes' || req.headers.origin !== 'http://' + req.headers.host)
    throw fail(403,'仅允许同源页面修改备注。');
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] || ''))
    throw fail(400,'请使用 JSON 格式。');
  const tooLarge = fail(413,'备注请求不能超过 16 KiB。');
  if (Number(req.headers['content-length']) > maxBytes) throw tooLarge;
  let size = 0;
  const chunks = [];
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    size += chunk.length;
    if (size > maxBytes) {
      req.resume();
      throw tooLarge;
    }
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))); }
  catch { throw fail(400,'无法解析备注 JSON。'); }
  if (req.method === 'POST') {
    if (fields(body,'requestId','timeMs','text') && validId(body.requestId) && validTime(body.timeMs) && validText(body.text))
      return {id:body.requestId,timeMs:body.timeMs,text:body.text.trim()};
  } else if (validRevision(body?.revision)) {
    if (req.method === 'DELETE' && fields(body,'revision')) return body;
    if (req.method === 'PATCH') {
      if (fields(body,'revision','text') && validText(body.text)) return {...body,text:body.text.trim()};
      if (fields(body,'revision','done') && typeof body.done === 'boolean') return body;
    }
  }
  throw fail(400,'备注字段无效，请检查时间、版本和正文（1–500 字）。');
}

function change(group, method, noteId, body) {
  const {notes,deleted} = group;
  const now = Date.now();
  const conflict = fail(409,'备注已被修改或删除，请刷新后核对。');
  if (method === 'POST') {
    // 客户端随机请求标识同时作为该版本内的备注 ID。删除后只保留标识，防止迟到重试复活正文。
    const old = notes.find(n=>n.id === body.id);
    if (old && old.text === body.text && old.timeMs === body.timeMs) return false;
    if (old || deleted.includes(body.id)) throw conflict;
    notes.push({...body,done:false,createdAt:now,updatedAt:now,revision:1});
  } else {
    const index = notes.findIndex(n=>n.id === noteId);
    if (index < 0 && !deleted.includes(noteId)) throw fail(404,'找不到这条备注。');
    const n = notes[index];
    if (n?.revision !== body.revision) throw conflict;
    if (method === 'DELETE') {
      notes.splice(index,1);
      deleted.push(noteId);
    } else {
      if ('text' in body) n.text = body.text;
      else n.done = body.done;
      n.revision++;
      n.updatedAt = Math.max(now,n.updatedAt);
    }
  }
  return true;
}

// 同一个项目只有一个服务实例，所有版本共用一条队列，失败不影响后续请求。
let tail = Promise.resolve();
export const drainNotes = () => tail;

export async function handleNotes(req,res) {
  const match = /^\/api\/notes\/([a-f0-9]{64})\/([a-f0-9]{64})(?:\/([a-f0-9]{32}))?$/.exec(req.url);
  if (!match) throw fail(400,'备注地址或版本无效。');
  const [,id,version,noteId] = match;
  const methods = noteId ? ['PATCH','DELETE'] : ['GET','POST'];
  if (!methods.includes(req.method)) {
    res.setHeader('Allow',methods.join(', '));
    throw fail(405,'不支持此备注操作。');
  }
  const body = req.method === 'GET' ? null : await input(req);
  const task = tail.then(async ()=>{
    await withVideo(id,version,()=>{});
    const store = await readStore();
    const group = store.data.videos[id+':'+version] ??= {notes:[],deleted:[]};
    if (body && change(group,req.method,noteId,body)) await commit(store,id,version);
    return group.notes.sort((a,b)=>a.timeMs-b.timeMs);
  });
  tail = task.catch(()=>{});
  return task;
}
