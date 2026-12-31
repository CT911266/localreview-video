import { execFile } from 'node:child_process';
import { withVideo } from './media.mjs';

const cache = new Map();
const pending = new Map();
let tail = Promise.resolve();
let child;
let closing = false;
const failure = (message,status=503) => Object.assign(new Error(message),{status});
const positive = n => Number.isFinite(+n) && +n > 0 ? +n : null;

function codec(v) {
  const tag = v.codec_tag_string;
  // FFprobe -show_data 每行左侧 16 字节，忽略右侧 ASCII。
  const hex = (v.extradata || '').split('\n').filter(line=>line.includes(': '))
    .map(line=>line.slice(10,49).replaceAll(' ','')).join('');
  const data = Buffer.from(hex,'hex');
  if (data[0] !== 1) return null;
  if (v.codec_name === 'h264' && ['avc1','avc3'].includes(tag) && data.length >= 7)
    return tag+'.'+hex.slice(2,8).toUpperCase();
  if (v.codec_name !== 'hevc' || !['hvc1','hev1'].includes(tag) || data.length < 23) return null;
  // hvcC general_profile_compatibility_flags 的位序与 RFC 6381 扩展字符串相反。
  const space = ['','A','B','C'][data[1] >> 6];
  const bits = data.readUInt32BE(2).toString(2).padStart(32,'0').split('').reverse().join('');
  const flags = parseInt(bits,2).toString(16).toUpperCase();
  const constraints = [...data.subarray(6,12)];
  while (constraints.at(-1) === 0) constraints.pop();
  return [tag,space+(data[1]&31),flags,((data[1]&32)?'H':'L')+data[12],
    ...constraints.map(n=>n.toString(16).padStart(2,'0').toUpperCase())].join('.');
}

// format_name 可能列出解复用器支持的整个格式族，不能直接作为封装名称。
function fileBrands(header,tags) {
  // 只遍历已读取的顶层盒，不扫描媒体内容或在任意位置搜索品牌字符串。
  for (let offset=0; offset+8<=header.length;) {
    const size = header.readUInt32BE(offset);
    if (size<8 || offset+size>header.length) break;
    if (header.toString('latin1',offset+4,offset+8)==='ftyp' && size>=16 && size%4===0) {
      return {
        major:header.toString('latin1',offset+8,offset+12).trim(),
        compatible:header.toString('latin1',offset+16,offset+size)
      };
    }
    offset+=size;
  }

  // ftyp 不在头部窗口内时使用本次 FFprobe 标签。重复值可合并，冲突时不猜测。
  const unique = value=>{
    const parts = new Set((value || '').split(';').filter(Boolean));
    return parts.size===1 ? [...parts][0] : '';
  };
  return {major:unique(tags?.major_brand).trim(),compatible:unique(tags?.compatible_brands)};
}

function identifyContainer(format,header) {
  const names = new Set(format.format_name?.split(','));
  const unknown = {container:null,mime:null};
  if (names.has('matroska') || names.has('webm')) {
    // 只认 EBML DocType 元素，避免把其他字段中的文本当作格式。
    const docType = name=>header.includes(Buffer.from([0x42,0x82,0x80+name.length,...Buffer.from(name)]));
    if (docType('webm')) return {container:'WebM',mime:'video/webm'};
    if (docType('matroska')) return {container:'Matroska',mime:'video/x-matroska'};
    return unknown;
  }
  if (!names.has('mov') && !names.has('mp4')) return unknown;
  const {major,compatible} = fileBrands(header,format.tags);
  if (major==='qt') return {container:'MOV',mime:'video/quicktime'};
  if (/^(isom|iso[0-9]|mp4[12]|M4V|avc1|dash|MSNV)$/i.test(major))
    return {container:'MP4 ('+major+')',mime:'video/mp4'};
  // 未知主品牌只有明确声明 MP4 兼容时才使用 MP4 预判，不伪造主品牌。
  if (/^[a-z0-9]{4}$/i.test(major) && !/^(3gp|3g2|mjp2|mj2)/i.test(major) &&
      compatible.length%4===0 && compatible.match(/.{4}/g)?.some(b=>b==='mp41' || b==='mp42'))
    return {container:'MP4 兼容（'+major+'）',mime:'video/mp4'};
  return unknown;
}

function describe({streams,format,packets=[]},header) {
  const pick = type => streams.filter(s=>s.codec_type === type && !s.disposition?.attached_pic)
    .sort((a,b)=>b.disposition.default-a.disposition.default)[0];
  const v = pick('video') || {};
  const a = pick('audio');
  const [num,den] = (v.avg_frame_rate || '').split('/');
  const pts = packets.filter(p=>p.stream_index === v.index && p.pts_time != null).map(p=>+p.pts_time).sort((a,b)=>a-b);
  const gaps = pts.slice(1,-2).map((t,i)=>t-pts[i]).filter(t=>t>0);
  const variable = gaps.length > 4 && Math.max(...gaps)-Math.min(...gaps) > 0.0011;
  const {container,mime} = identifyContainer(format,header);
  const depth = positive(v.bits_per_raw_sample) || positive(/p(9|10|12|14|16)(le|be)$/.exec(v.pix_fmt)?.[1])
    || (/^(yuvj?\d+p|nv12|rgb24)$/.test(v.pix_fmt) ? 8 : null);
  const transfer = v.color_transfer;
  return {container,mime, duration:positive(format.duration),total:positive(format.bit_rate),
    video:v.codec_name,profile:v.profile,codec:codec(v),
    tag:['hev1','hvc1','avc1','avc3'].includes(v.codec_tag_string)?v.codec_tag_string:null,
    width:v.width,height:v.height,rotation:v.side_data_list?.find(s=>s.rotation != null)?.rotation,
    fps:positive(num/den),variable,bitrate:positive(v.bit_rate),depth,
    color:['smpte2084','arib-std-b67'].includes(transfer)?'HDR ('+transfer+')':transfer==='bt709'?'SDR (BT.709)':null,
    audio:a && {name:a.codec_name,channels:a.channels,samplerate:positive(a.sample_rate),bitrate:positive(a.bit_rate),
      codec:a.codec_name==='aac' && a.profile==='LC' && a.codec_tag_string==='mp4a'?'mp4a.40.2':null}};
}

function runProbe(path,args,deadline) {
  if (closing) throw failure('服务正在关闭。');
  const timeout = Math.floor(deadline-performance.now());
  if (timeout <= 0) throw failure('读取参数超时，请稍后重试。');
  return new Promise((resolve,reject)=>{
    child = execFile('ffprobe.exe',['-v','error','-protocol_whitelist','file','-format_whitelist','mov,matroska,webm,m4v',
      ...args,'-of','json','-i',path],
      {timeout,maxBuffer:2*1024*1024,windowsHide:true},(error,stdout)=>{
        child = null;
        if (error) return reject(failure(error.code==='ENOENT'?'电脑未找到 FFprobe。':'无法读取参数，请检查文件是否完整或稍后重试。'));
        try { resolve(JSON.parse(stdout)); }
        catch { reject(failure('无法解析视频参数。')); }
      });
  });
}

async function readInfo(id,version,key) {
  if (closing) throw failure('服务正在关闭。');
  const deadline = performance.now()+12000;
  const header = Buffer.alloc(256);
  let bytesRead;
  // 只有流的编码配置需要 -show_data，避免对大码率视频的每个采样包做十六进制转换。
  const fields = 'stream=index,codec_type,codec_name,codec_tag_string,profile,width,height,avg_frame_rate,bit_rate,channels,sample_rate,bits_per_raw_sample,pix_fmt,color_transfer,extradata:stream_disposition=default,attached_pic:stream_side_data=rotation:format=format_name,duration,bit_rate:format_tags=major_brand,compatible_brands';
  const metadata = await withVideo(id,version,async ({path,file})=>{
    ({bytesRead} = await file.read(header,0,header.length,0));
    return runProbe(path,['-show_entries',fields,'-show_data'],deadline);
  });
  const timing = await withVideo(id,version,({path})=>runProbe(path,
    ['-read_intervals','%+#512','-show_entries','packet=stream_index,pts_time'],deadline));
  return withVideo(id,version,()=>{
    const info = describe({...metadata,packets:timing.packets},header.subarray(0,bytesRead));
    if (cache.size >= 32) cache.delete(cache.keys().next().value);
    cache.set(key,info);
    return info;
  });
}

export async function probe(id,version) {
  if (closing) throw failure('服务正在关闭。');
  const key = id+version;
  const cached = cache.get(key);
  if (cached) return withVideo(id,version,()=>cached);
  if (pending.has(key)) return pending.get(key);

  // 最多一个执行、三个等候。轮到时才校验和打开文件，前一项失败不影响下一项。
  if (pending.size >= 4) throw failure('正在读取其他视频的参数，请稍后重试。',429);
  const task = tail.then(()=>readInfo(id,version,key)).finally(()=>pending.delete(key));
  pending.set(key,task);
  tail = task.catch(()=>{});
  return task;
}

export function stopProbes() {
  closing = true;
  child?.kill();
}
