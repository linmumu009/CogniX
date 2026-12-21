'use strict';

const fs = require('node:fs/promises');
const {createReadStream} = require('node:fs');
const path = require('node:path');
const {createHash,randomUUID} = require('node:crypto');
const {repository,releaseAPI,retrieve,compare,version} = require('./maintenance.cjs');

const suffixes = Object.freeze({
  installer:'win-x64-setup.exe',portable:'win-x64.zip',
  arm64:'macos-arm64.dmg',x64:'macos-x64.dmg',
});
const downloadHosts = new Set(['release-assets.githubusercontent.com','objects.githubusercontent.com','github-releases.githubusercontent.com']);
const maxBytes = 1024 * 1024 * 1024;
const headers = {'User-Agent':'CogniX-Desktop'};

function failure(code) {
  return Object.assign(new Error('Client update: '+code),{code});
}

// Release bodies also contain download tables and checksums. Only expose plain
// text, with no links, HTML or attachment URLs crossing the renderer boundary.
function releaseNotes(body,english) {
  const sections = String(body || '').slice(0,64000).replace(/\r/g,'').split(/^##\s+/m);
  const zh = sections.find(row => /^(更新内容|更新说明|版本亮点|更新日志)\s*$/m.test(row.split('\n')[0]));
  const en = sections.find(row => /^(what['’]s new|changes|highlights|release notes)\s*$/i.test(row.split('\n')[0]));
  const content = (english ? en || zh : zh || en);
  return (content ? content.slice(content.indexOf('\n')+1) : sections.join('\n'))
    .replace(/!\[[^\]]*\]\([^)]+\)/g,'').replace(/\[([^\]]+)\]\([^)]+\)/g,'$1')
    .replace(/<[^>]*>|https?:\/\/\S+|[*]+|[\x00-\x09\x0b-\x1f\u202a-\u202e\u2066-\u2069]/gi,'')
    .split('\n').map(line=>line.trim()).filter(line=>line && !/^(\||#|SHA-?256|[a-f0-9]{64})/i.test(line))
    .slice(0,18).join('\n').slice(0,3600);
}

function selectRelease(data,current,kind,english=false) {
  const latest = version(data?.tag_name);
  if (!latest || data.tag_name !== 'v'+latest || !version(current) || data.draft !== false ||
      data.prerelease !== false || !Array.isArray(data.assets)) throw failure('invalid');
  if (compare(latest,current) !== 'newer') return null;
  if (!Object.hasOwn(suffixes,kind)) throw failure('unsupported');
  const name = 'CogniX-'+latest+'-'+suffixes[kind];
  const url = repository+'/releases/download/'+data.tag_name+'/'+name;
  const candidates = data.assets.filter(a => a?.name === name && a.state === 'uploaded');
  if (!candidates.length) throw failure('missing-asset');
  const [asset] = candidates;
  if (candidates.length !== 1 || asset.browser_download_url !== url ||
      !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > maxBytes ||
      !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) throw failure('invalid');
  return {name,url,version:latest,sha256:asset.digest.slice(7),size:asset.size,notes:releaseNotes(data.body,english)};
}

async function latestRelease(fetchImpl,current,kind,english) {
  let response;
  try { response = await retrieve(fetchImpl,releaseAPI); }
  catch { throw failure('offline'); }
  if (response.state !== 'ok') throw failure(response.state === 'limited' ? 'limited' : 'unavailable');
  let data;
  try { data = JSON.parse(response.text); } catch { throw failure('invalid'); }
  return selectRelease(data,current,kind,english);
}

async function verifyFile(file,target,signal) {
  const info = await fs.lstat(file);
  if (!info.isFile() || info.size !== target.size) throw failure('integrity');
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(file,{signal})) hash.update(bytes);
  if (hash.digest('hex') !== target.sha256) throw failure('integrity');
}

async function openAsset(fetchImpl,target,signal) {
  let url = target.url;
  for (let i=0;i<4;i++) {
    const res = await fetchImpl(url,{redirect:'manual',credentials:'omit',headers,signal});
    if (res.status === 200 && res.body) return res;
    await res.body?.cancel();
    if (![301,302,303,307,308].includes(res.status)) throw failure('download');
    let next;
    try { next = new URL(res.headers.get('location')); } catch { throw failure('invalid'); }
    if (next.protocol !== 'https:' || next.username || next.password || next.port || !downloadHosts.has(next.hostname))
      throw failure('invalid');
    url = next.href;
  }
  throw failure('download');
}

async function downloadAsset({fetchImpl,target,directory,signal,progress,verifying}) {
  await fs.mkdir(directory,{recursive:true,mode:0o700});
  const file = path.join(directory,target.name);
  const temp = file+'.'+randomUUID()+'.part';
  const timeout = AbortSignal.timeout(45*60*1000);
  const idle = new AbortController();
  const transfer = AbortSignal.any([signal,timeout,idle.signal]);
  let received = 0;
  const watchdog = setTimeout(()=>idle.abort(),60000).unref();
  try {
    const response = await openAsset(fetchImpl,target,transfer);
    const length = response.headers.get('content-length');
    if (length != null && Number(length) !== target.size) {
      await response.body.cancel();
      throw failure('integrity');
    }
    // Open before reading and explicitly close before unlink on Windows. A
    // streaming failure can otherwise race with the creation of a .part file.
    const output = await fs.open(temp,'wx',0o600);
    try {
      for await (const chunk of response.body) {
        transfer.throwIfAborted();
        watchdog.refresh();
        received += chunk.byteLength;
        if (received > target.size) throw failure('integrity');
        await output.writeFile(chunk);
        progress(received);
      }
    } finally { await output.close(); }
    clearTimeout(watchdog);
    if (received !== target.size) throw failure('integrity');
    verifying();
    await verifyFile(temp,target,signal);
    signal.throwIfAborted();
    await fs.rename(temp,file);
    return file;
  } finally {
    clearTimeout(watchdog);
    await fs.unlink(temp).catch(()=>{});
  }
}

module.exports = {selectRelease,latestRelease,downloadAsset,verifyFile,failure,suffixes};
