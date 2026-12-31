import {createHash,randomBytes} from 'node:crypto';
import {lstat,mkdir,open,opendir,realpath,rename,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const limit = 1024*1024;
const fail = (status,message)=>Object.assign(new Error(message),{status});
const check = ok=>{ if (!ok) throw fail(400,'截图格式或尺寸无效。'); };

// 只接受 canvas 常用的单扫描、8 位基线 JPEG。按 MCU 核对熵流长度，无需展开像素。
function validate(bytes) {
  let p=2, blocks, count;
  const quant=new Set(), tables=new Map();
  const word=()=>bytes[p++]*256+bytes[p++];
  check(bytes[0]===255 && bytes[1]===216);
  while (p<bytes.length) {
    check(bytes[p++]===255);
    const marker=bytes[p++];
    const length=word(), end=p+length-2;
    check(length>=2 && end<=bytes.length);
    if (marker>=224 && marker<=239 || marker===254) p=end;
    else if (marker===219) {
      while (p<end) {
        const id=bytes[p++];
        check(id<=3 && p+64<=end && !bytes.subarray(p,p+64).includes(0));
        quant.add(id);
        p+=64;
      }
    } else if (marker===196) {
      while (p<end) {
        const id=bytes[p++], table=[];
        check([0,1,16,17].includes(id) && p+16<=end);
        const sizes=bytes.subarray(p,p+16);
        p+=16;
        let code=0;
        for (const size of sizes) {
          code*=2;
          check(p+size<=end);
          table.push({code,values:bytes.subarray(p,p+size)});
          code+=size;
          check(code<2**table.length);
          p+=size;
        }
        tables.set(id,table);
      }
    } else if (marker===192) {
      check(!blocks && bytes[p++]===8);
      const h=word(), w=word(), n=bytes[p++];
      check(w && h && w<=1600 && h<=1600 && (n===1 || n===3));
      blocks=new Map();
      let x=1,y=1,total=0;
      for (let i=0;i<n;i++) {
        const id=bytes[p++], sampling=bytes[p++], q=bytes[p++];
        const a=sampling>>4,b=sampling&15;
        check(!blocks.has(id) && a && b && a<=2 && b<=2 && (n!==1 || sampling===17));
        blocks.set(id,{size:a*b,q});
        total+=a*b;
        x=Math.max(x,a);
        y=Math.max(y,b);
      }
      check(total<=10);
      count=Math.ceil(w/(8*x))*Math.ceil(h/(8*y));
    } else if (marker===218) {
      check(blocks && bytes[p++]===blocks.size);
      const sequence=[];
      while (blocks.size) {
        const id=bytes[p++], selectors=bytes[p++], block=blocks.get(id);
        const dc=tables.get(selectors>>4), ac=tables.get(16+(selectors&15));
        check(block && quant.has(block.q) && dc && ac);
        blocks.delete(id);
        for (let j=0;j<block.size;j++) sequence.push({dc,ac});
      }
      check(bytes[p++]===0 && bytes[p++]===63 && bytes[p++]===0 && p===end);
      let data,left=0;
      function bit() {
        if (!left) {
          data=bytes[p++];
          check(data!==undefined && (data!==255 || bytes[p++]===0));
          left=8;
        }
        return (data>>--left)&1;
      }
      function symbol(table) {
        let value=0;
        for (const {code,values} of table) {
          value=value*2+bit();
          if (value>=code && value-code<values.length) return values[value-code];
        }
        check(false);
      }
      for (let i=0;i<count;i++) for (const {dc,ac} of sequence) {
        const size=symbol(dc);
        check(size<=11);
        for (let j=0;j<size;j++) bit();
        for (let k=1;k<64;k++) {
          const s=symbol(ac);
          if (!s) break;
          const bits=s&15;
          k+=s>>4;
          check(k<64 && bits<=10 && (bits || s===240));
          for (let j=0;j<bits;j++) bit();
        }
      }
      while (left) check(bit()===1);
      check(word()===0xffd9 && p===bytes.length);
      return;
    } else check(false);
    check(p===end);
  }
  check(false);
}

export async function jpeg(req) {
  if (req.headers.origin!=='http://'+req.headers.host || req.headers['x-review']!=='notes')
    throw fail(403,'仅允许同源上传截图。');
  if (req.headers['content-type']?.toLowerCase()!=='image/jpeg' || req.headers['content-encoding'])
    throw fail(415,'请上传 JPEG 截图。');
  const large=fail(413,'截图不能超过 1 MiB。');
  if (+req.headers['content-length']>limit) throw large;
  const chunks=[];
  let size=0;
  const timer=setTimeout(()=>req.destroy(),10000);
  try {
    for await (const chunk of req.iterator({destroyOnReturn:false})) {
      size+=chunk.length;
      if (size>limit) {
        req.resume();
        throw large;
      }
      chunks.push(chunk);
    }
  } finally { clearTimeout(timer); }
  const bytes=Buffer.concat(chunks);
  validate(bytes);
  return bytes;
}

const root=join(await realpath(fileURLToPath(new URL('.',import.meta.url))),'frames');
export const frameName=(key,id)=>createHash('sha256').update(key+':'+id).digest('hex')+'.jpg';
const unsafe=fail(503,'截图存储不可用，请检查目录或文件。');
let identity;
async function stat(path) {
  try { return await lstat(path,{bigint:true}); }
  catch (e) { if (e.code!=='ENOENT') throw e; }
}
async function directory(create=false) {
  let s=await stat(root);
  if (!s && create && !identity) {
    await mkdir(root,{mode:0o700});
    s=await stat(root);
  }
  if (!s && !identity) return false;
  if (!s?.isDirectory() || await realpath(root)!==root) throw unsafe;
  const key=s.dev+':'+s.ino;
  identity ??= key;
  if (key!==identity) throw unsafe;
  return true;
}
async function inspect(name) {
  if (!/^[a-f0-9]{64}\.(jpg|tmp)$/.test(name)) throw unsafe;
  if (!await directory()) return;
  const path=join(root,name), s=await stat(path);
  if (!s) return;
  if (!s.isFile() || s.nlink!==1n || await realpath(path)!==path) throw unsafe;
  return s;
}
const stamp=s=>s && [s.dev,s.ino,s.size,s.ctimeNs,s.mtimeNs,s.nlink].join(':');

export async function readFrame(name) {
  const s=await inspect(name);
  if (!s) throw fail(404,'截图不存在。');
  if (!s.size || s.size>limit) throw unsafe;
  const handle=await open(join(root,name),'r');
  try {
    if (stamp(await handle.stat({bigint:true}))!==stamp(s)) throw unsafe;
    const bytes=Buffer.alloc(Number(s.size));
    const {bytesRead}=await handle.read(bytes);
    if (bytesRead!==bytes.length || stamp(await inspect(name))!==stamp(s)) throw unsafe;
    validate(bytes);
    return bytes;
  } finally { await handle.close(); }
}

export async function stage(name,bytes,confirmed) {
  await directory(true);
  if (await inspect(name)) {
    if (!(await readFrame(name)).equals(bytes)) throw fail(409,'已有其他截图，请重新添加备注。');
    return;
  }
  if (confirmed) throw fail(409,'不能替换已保存的截图。');
  const temp=randomBytes(32).toString('hex')+'.tmp';
  const path=join(root,temp);
  const handle=await open(path,'wx',0o600);
  let written;
  try {
    await handle.writeFile(bytes);
    await handle.sync();
    written=stamp(await handle.stat({bigint:true}));
  } finally { await handle.close(); }
  if (await inspect(name) || stamp(await inspect(temp))!==written) throw unsafe;
  await rename(path,join(root,name));
}

const warn=()=>console.warn('截图清理未完成，已跳过异常文件，下次启动重试。');
export async function removeFrame(name,unchanged,cutoff=Infinity) {
  try {
    const s=await inspect(name);
    if (!s || s.mtimeMs>cutoff) return;
    if (!await unchanged() || stamp(await inspect(name))!==stamp(s)) throw unsafe;
    await unlink(join(root,name));
  } catch { warn(); }
}

export async function sweep(videos,unchanged) {
  try {
    if (!await directory()) return;
    const live=new Set();
    for (const [key,g] of Object.entries(videos))
      for (const n of g.notes) if (n.frame) live.add(frameName(key,n.id));
    const cutoff=Date.now()-86400000;
    let count=0;
    for await (const entry of await opendir(root)) {
      if (++count>50000) return warn();
      if (/^[a-f0-9]{64}\.(jpg|tmp)$/.test(entry.name) && !live.has(entry.name))
        await removeFrame(entry.name,unchanged,cutoff);
    }
  } catch { warn(); }
}
