import {frameName, jpeg, stage, readFrame, removeFrame, sweep} from './frames.mjs';
import { randomUUID } from 'node:crypto';
import { lstat, open, rename, unlink } from 'node:fs/promises';
import { withVideo, scanVideos } from './media.mjs';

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

const deletedId = value => typeof value==='string' ? value : value?.id;

function validGroup(group) {
  if (!(fields(group,'notes','deleted') ||
        (fields(group,'notes','deleted','missingAt') && validRevision(group.missingAt))) ||
      !Array.isArray(group.notes) || !Array.isArray(group.deleted)) return false;
  const ids = new Set();
  for (const value of group.deleted) {
    const id = deletedId(value);
    if (!validId(id) || ids.has(id) || (typeof value!=='string' &&
        (!fields(value,'id','deletedAt') || !validRevision(value.deletedAt)))) return false;
    ids.add(id);
  }
  for (const n of group.notes) {
    if (!fields(n,'id','text','timeMs','done','createdAt','updatedAt','revision',...(n?.frame===n?.id ? ['frame'] : [])) ||
        !validId(n.id) || ids.has(n.id) || !validText(n.text) || n.text !== n.text.trim() ||
        !validTime(n.timeMs) || typeof n.done !== 'boolean' || !validRevision(n.revision) ||
        !validRevision(n.createdAt) || !validRevision(n.updatedAt) || n.updatedAt < n.createdAt) return false;
    ids.add(n.id);
  }
  return true;
}

async function fingerprint(target=file) {
  let stat;
  try { stat = await lstat(target, {bigint:true}); }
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

async function readStore(target=file) {
  try {
    const before = await fingerprint(target);
    if (before === null) return {before, data:{schemaVersion:1, videos:{}}};
    const handle = await open(target, 'r');
    let bytes, modified;
    try {
      const stat = await handle.stat({bigint:true});
      modified = Number(stat.mtimeMs);
      if (stamp(stat) !== before) throw fail(503,'备注文件已变化，请重试。');
      bytes = await handle.readFile();
    } finally { await handle.close(); }
    const data = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    if (!fields(data,'schemaVersion','videos') || data.schemaVersion !== 1 || !object(data.videos) ||
        !Object.entries(data.videos).every(([key,g])=>/^[a-f0-9]{64}:[a-f0-9]{64}$/.test(key) && validGroup(g))) {
      throw new SyntaxError();
    }
    return {before,data,bytes,modified};
  } catch (error) {
    if (error.status) throw error;
    if (error instanceof SyntaxError || error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA')
      throw fail(503,'备注文件损坏或格式不支持，已停止写入。请检查本地文件。');
    throw fail(503,'无法读取备注文件，请检查电脑上的文件权限。');
  }
}

async function writeNew(target,bytes) {
  const handle = await open(target,'wx',0o600);
  try {
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally { await handle.close(); }
  } catch (error) {
    await unlink(target).catch(()=>{});
    throw error;
  }
}

async function commit({before,data}, guard) {
  const temp = new URL(file.href+'.'+randomUUID()+'.tmp');
  let created = false;
  try {
    await writeNew(temp,JSON.stringify(data));
    created = true;
    await guard(async()=>{
      if (await fingerprint() !== before) throw fail(409,'备注文件已变化，请刷新后重试。');
      await rename(temp,file);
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
    if (fields(body,'requestId','timeMs','text',...(body?.frame===body?.requestId ? ['frame'] : [])) && validId(body.requestId) && validTime(body.timeMs) && validText(body.text))
      return {id:body.requestId,timeMs:body.timeMs,text:body.text.trim(),...(body.frame ? {frame:body.frame} : {})};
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
    // 客户端随机请求标识同时作为该版本内的备注 ID。删除后只保留标识和时间，防止迟到重试复活正文。
    const old = notes.find(n=>n.id === body.id);
    if (old && old.text === body.text && old.timeMs === body.timeMs && old.frame === body.frame) return false;
    if (old || deleted.some(d=>deletedId(d)===body.id)) throw conflict;
    notes.push({...body,done:false,createdAt:now,updatedAt:now,revision:1});
  } else {
    const index = notes.findIndex(n=>n.id === noteId);
    if (index < 0 && !deleted.some(d=>deletedId(d)===noteId)) throw fail(404,'找不到这条备注。');
    const n = notes[index];
    if (n?.revision !== body.revision) throw conflict;
    if (method === 'DELETE') {
      notes.splice(index,1);
      deleted.push({id:noteId,deletedAt:now});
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

const retention = 30 * 86400000;
const backup = new URL(file.href+'.bak');
const previous = new URL(file.href+'.previous.bak');
const keyOf = item => item.id+':'+item.version;
const activeKeys = items => new Set(items.map(keyOf));
const marked = new Set();

function enqueue(work) {
  const task = tail.then(work);
  tail = task.catch(()=>{});
  return task;
}

async function preserve(bytes) {
  // 先完整落盘，再轮换。保留上一份，轮换中断时也有可恢复的原件。
  const temp = new URL(file.href+'.'+randomUUID()+'.tmp');
  await writeNew(temp,bytes);
  try {
    if ((await readStore(backup)).before) {
      await fingerprint(previous);
      await rename(backup,previous);
    }
    await rename(temp,backup);
  } finally { await unlink(temp).catch(()=>{}); }
}

function clockUnsafe(groups,now) {
  return groups.some(([,g])=>g.missingAt>now || g.notes.some(n=>n.updatedAt>now) ||
    g.deleted.some(d=>d.deletedAt>now));
}

async function collect() {
  const store = await readStore();
  const groups = Object.entries(store.data.videos);
  if (!groups.length) {
    await sweep(store.data.videos,async()=>await fingerprint()===store.before);
    return '清理 0 组';
  }
  const discarded=[];
  for (const [key,g] of groups) if (g.missingAt) marked.add(key);
  const {items,complete} = await scanVideos();
  const active = activeKeys(items);
  const now = Date.now();
  const unsafe = store.modified>now || clockUnsafe(groups,now);
  const skip = !complete ? '扫描不完整或可能正在导出' : unsafe ? '系统时间异常' : '';
  let changed = false, removed = 0;
  for (const [key,g] of groups) {
    if (active.has(key)) {
      if (!g.missingAt) continue;
      delete g.missingAt;
    } else if (skip) continue;
    else if (!g.missingAt) g.missingAt = now;
    else if (now-g.missingAt>=retention && g.notes.every(n=>n.done)) {
      for (const n of g.notes) if (n.frame) discarded.push(frameName(key,n.id));
      delete store.data.videos[key];
      removed++;
    } else continue;
    changed = true;
  }
  if (changed) {
    await commit(store,async replace=>{
      if (removed) {
        if (await fingerprint()!==store.before) throw fail(409,'备注文件已变化');
        try { await preserve(store.bytes); }
        catch { throw fail(503,'备份失败'); }
      }
      const check = await scanVideos();
      const latest = activeKeys(check.items);
      if ((!skip && (!check.complete || Date.now()<now)) ||
          latest.size!==active.size || items.some(item=>!latest.has(keyOf(item))))
        throw fail(409,'目录、版本或时间发生变化');
      await replace();
    });
    marked.clear();
    for (const [key,g] of Object.entries(store.data.videos)) if (g.missingAt) marked.add(key);
  }
  if (!skip) await cleanup(store,discarded,true);
  return skip ? '跳过清理，'+skip : '清理 '+removed+' 组';
}

// 删除前核对实际提交内容和指纹，异常不回滚已成功的文字操作。
async function cleanup(store,names,scan=false) {
  try {
    const current=await readStore();
    if (JSON.stringify(current.data)!==JSON.stringify(store.data)) throw fail(409,'备注已变化');
    const unchanged=async()=>await fingerprint()===current.before;
    for (const name of names) await removeFrame(name,unchanged);
    if (scan) await sweep(current.data.videos,unchanged);
  } catch { console.warn('备注无法复核，已保留截图。'); }
}

export function startupGC() {
  return enqueue(collect).catch(error=>{
    const reason = error.status ? error.message : '无法安全读写本地数据';
    console.warn('备注清理失败，保留原文件。'+reason);
    return '跳过清理';
  });
}

// 播放或列表观察到旧版本回归时只撤销标记，绝不在运行中产生清理候选。
export function observed(items) {
  if (!marked.size) return;
  const restored = items.map(keyOf).filter(key=>marked.has(key));
  if (!restored.length) return;
  return enqueue(async()=>{
    const store = await readStore();
    let changed = false;
    for (const key of restored) {
      const group = store.data.videos[key];
      if (group?.missingAt) {
        delete group.missingAt;
        changed = true;
      }
    }
    if (changed) await commit(store,replace=>replace());
    for (const key of restored) marked.delete(key);
  }).catch(()=>console.warn('备注缺失标记未能更新，请检查本地数据与写权限。'));
}

export async function handleNotes(req,res,path) {
  const match = /^\/api\/notes\/([a-f0-9]{64})\/([a-f0-9]{64})(?:\/([a-f0-9]{32}))?$/.exec(path);
  if (!match) throw fail(400,'备注地址或版本无效。');
  const [,id,version,noteId] = match;
  const methods = noteId ? ['PATCH','DELETE'] : ['GET','POST'];
  if (!methods.includes(req.method)) {
    res.setHeader('Allow',methods.join(', '));
    throw fail(405,'不支持此备注操作。');
  }
  const body = req.method === 'GET' ? null : await input(req);
  return enqueue(async ()=>{
    await withVideo(id,version,()=>{});
    const store = await readStore();
    const group = store.data.videos[id+':'+version] ??= {notes:[],deleted:[]};
    const removed=req.method==='DELETE' && group.notes.find(n=>n.id===noteId)?.frame;
    if (body && change(group,req.method,noteId,body)) {
      await commit(store,replace=>withVideo(id,version,async()=>{
        if (body.frame) {
          try { await readFrame(frameName(id+':'+version,body.frame)); }
          catch { throw fail(422,'截图未就绪，请重新上传或取消附图。'); }
        }
        await replace();
      }));
      if (removed) await cleanup(store,[frameName(id+':'+version,removed)]);
    }
    return group.notes.sort((a,b)=>a.timeMs-b.timeMs);
  });
}

export async function handleFrames(req,res,path) {
  const match=/^\/api\/frames\/([a-f0-9]{64})\/([a-f0-9]{64})\/([a-f0-9]{32})$/.exec(path);
  if (!match) throw fail(400,'截图地址无效。');
  if (!['GET','POST'].includes(req.method)) {
    res.setHeader('Allow','GET, POST');
    throw fail(405,'不支持此截图操作。');
  }
  const [,id,version,noteId]=match;
  const key=id+':'+version, name=frameName(key,noteId);
  const bytes=req.method==='POST' ? await jpeg(req) : null;
  return enqueue(async()=>{
    const {data}=await readStore();
    const group=data.videos[key];
    const note=group?.notes.find(n=>n.id===noteId);
    if (!bytes) {
      if (note?.frame!==noteId) throw fail(404,'截图不存在。');
      const image=await readFrame(name);
      return withVideo(id,version,()=>image);
    }
    if ((note && !note.frame) || group?.deleted.some(d=>deletedId(d)===noteId))
      throw fail(409,'不能为已有或已删除的备注添加截图。');
    await withVideo(id,version,()=>stage(name,bytes,!!note));
  });
}
