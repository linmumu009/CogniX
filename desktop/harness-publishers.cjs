'use strict';

const pins = require('./harness-releases.json');
const {compareVersion,target:host} = require('./harness-updates.cjs');

// A maintainer can certify another release for this exact adapter contract by
// updating this file on main, independently of the desktop release cycle.
const catalogUrl = 'https://raw.githubusercontent.com/linmumu009/CogniX/main/desktop/harness-releases.json';
const contract = 'windows-x64-v1';
const stable = value => typeof value === 'string' && /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(value);
const packages = {codex:'@openai/codex',gemini:'@google/gemini-cli',qwen:'@qwen-code/qwen-code'};
const repos = {codex:'openai/codex',gemini:'google-gemini/gemini-cli',qwen:'QwenLM/qwen-code',
  antigravity:'google-antigravity/antigravity-cli',zcode:'zai-org/ZCode'};
const step = 'https://static-openapi.stepfun.com/stepcode/';
const npm = (id,version) => 'https://registry.npmjs.org/'+packages[id]+'/'+version;
const github = (id,route) => 'https://api.github.com/repos/'+repos[id]+'/releases/'+route;
const sourcePage = id => id === 'stepcode' ? step+'latest.json' : Object.hasOwn(packages,id)
  ? 'https://www.npmjs.com/package/'+packages[id] : 'https://github.com/'+repos[id]+'/releases';
const invalid = () => new Error('官方发行记录缺少可核对的稳定版本、当前平台文件或校验值。');

async function readJson(url) {
  const response = await fetch(url,{redirect:'error',signal:AbortSignal.timeout(15000),
    headers:{Accept:'application/json','User-Agent':'CogniX-CLI-updater'}});
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0')
      throw new Error('官方发行查询已达到频率限制，请稍后重试。');
    throw new Error('发行服务返回 HTTP '+response.status+'（'+new URL(url).hostname+'）。');
  }
  const reader = response.body.getReader(), chunks = [];
  let size = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 1024*1024) {await reader.cancel(); throw new Error('发行记录过大。');}
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally {reader.releaseLock();}
}

function releaseTag(id,doc) {
  if (!doc || doc.draft !== false || doc.prerelease !== false) throw invalid();
  const tag = doc.tag_name;
  if (typeof tag !== 'string') throw invalid();
  const v = id === 'antigravity' ? tag : tag.startsWith('v') ? tag.slice(1) : '';
  if (!stable(v)) throw invalid();
  return v;
}

async function inspectLatest(id,get,target) {
  if (Object.hasOwn(packages,id)) {
    const doc = await get(npm(id,'latest'));
    if (doc?.name !== packages[id] || !stable(doc.version)) throw invalid();
    return {releaseVersion:doc.version,latestVersion:doc.version};
  }
  if (id === 'stepcode') {
    const doc = await get(step+'latest.json');
    if (!stable(doc?.version) || doc.packages?.[target] !== assetUrl(id,doc.version,target)) throw invalid();
    return {releaseVersion:doc.version,latestVersion:doc.version};
  }
  const releaseVersion = releaseTag(id,await get(github(id,'latest')));
  if (id !== 'zcode') return {releaseVersion,latestVersion:releaseVersion};
  const latestVersion = await zcodeVersion(releaseVersion,get);
  return {releaseVersion,latestVersion};
}

async function zcodeVersion(releaseVersion,get) {
  const doc = await get('https://raw.githubusercontent.com/zai-org/ZCode/v'+releaseVersion+'/apps/zcode-cli/package.json');
  return doc?.name === 'zcode-cli' && stable(doc.version) ? doc.version : '';
}

function assetUrl(id,v,target=host) {
  if (!['windows-x64','darwin-arm64','darwin-x64'].includes(target)) throw invalid();
  const mac=target.startsWith('darwin-'), arch=target.split('-')[1];
  if (id === 'codex') return 'https://registry.npmjs.org/@openai/codex/-/codex-'+v+'-'+(mac ? target : 'win32-x64')+'.tgz';
  if (id === 'stepcode') return step+v+'/step-'+v+'-'+target+(mac ? '.tar.gz' : '.zip');
  const name = {gemini:'gemini-cli-bundle.zip',qwen:mac ? 'qwen-code-'+target+'.tar.gz' : 'qwen-code-win-x64.zip',
    antigravity:mac ? 'agy_cli_mac_'+arch+'.tar.gz' : 'agy_cli_windows_x64.zip',
    zcode:'ZCode-'+v+(mac ? '-mac-'+arch+'.zip' : '-win-x64.exe')}[id];
  return 'https://github.com/'+repos[id]+'/releases/download/'+(id==='antigravity'?'':'v')+v+'/'+name;
}

// Neither the renderer nor the remote catalog supplies executable paths,
// commands, extractors or trusted hosts. Compare both parties' exact digest.
function candidate(id,row,target) {
  if (!row || !stable(row.version)) throw invalid();
  const version = row.version, releaseVersion = id === 'zcode' ? row.releaseVersion : version;
  if (!stable(releaseVersion)) throw invalid();
  const url = assetUrl(id,releaseVersion,target), algorithm = id === 'codex' ? 'SHA512' : 'SHA256';
  if (row.url !== url || row.algorithm !== algorithm || typeof row.digest !== 'string' ||
    !(algorithm === 'SHA512' ? /^[0-9a-f]{128}$/ : /^[0-9a-f]{64}$/).test(row.digest)) throw invalid();
  return {version,releaseVersion,url,algorithm,digest:row.digest};
}

function platformRow(id,row,target) {
  if (target === 'windows-x64') return row;
  const mac = row?.macos;
  if (mac?.adapterContract !== 'darwin-v1') return;
  return {...mac,url:assetUrl(id,mac.releaseVersion || mac.version,target),
    algorithm:id==='codex'?'SHA512':'SHA256',digest:mac[target.split('-')[1]]};
}

function pinnedAsset(id,initial=false,target=host) {
  if (!Object.hasOwn(pins,id)) throw invalid();
  const pin = pins[id];
  if (initial && pin.initial) {
    const version=pin.initial.version;
    return candidate(id,{version,url:assetUrl(id,version,target),digest:pin.initial[target],algorithm:pin.algorithm},target);
  }
  return candidate(id,platformRow(id,pin,target),target);
}

async function verifyAsset(id,asset,get,target) {
  const {version,releaseVersion,url,algorithm,digest} = asset;
  let upstream,checksum;
  if (id === 'codex') {
    const spec=version+'-'+(target==='windows-x64'?'win32-x64':target);
    const doc = await get(npm(id,spec));
    if (doc?.name !== packages.codex || doc.version !== spec) throw invalid();
    upstream = doc.dist?.tarball;
    checksum = 'sha512-'+Buffer.from(digest,'hex').toString('base64');
    if (checksum !== doc.dist?.integrity) throw invalid();
  } else if (id === 'stepcode') {
    const doc = await get(step+version+'/manifest.json');
    if (doc?.version !== version || doc.checksums?.[target] !== digest) throw invalid();
    upstream = doc.packages?.[target];
  } else {
    const tag = (id === 'antigravity' ? '' : 'v')+releaseVersion;
    const doc = await get(github(id,'tags/'+tag));
    if (releaseTag(id,doc) !== releaseVersion || !Array.isArray(doc.assets)) throw invalid();
    const files = doc.assets.filter(entry => entry?.browser_download_url === url);
    if (files.length !== 1 || files[0].state !== 'uploaded' || files[0].digest !== algorithm.toLowerCase()+':'+digest) throw invalid();
    upstream = files[0].browser_download_url;
    if (id === 'zcode' && await zcodeVersion(releaseVersion,get) !== version) throw invalid();
  }
  if (upstream !== url) throw invalid();
}

async function officialRelease(id,current,get = readJson,target=host) {
  if (!Object.hasOwn(pins,id)) throw new Error('未知的智能体。');
  // Keep each explicit check fresh while deduplicating the same tagged
  // document within that check. Installation starts a separate check.
  const seen = new Map(), read = url => {
    if (!seen.has(url)) seen.set(url,Promise.resolve().then(() => get(url)));
    return seen.get(url);
  };
  const [{latestVersion,releaseVersion},catalog] = await Promise.all([inspectLatest(id,read,target),read(catalogUrl)]);
  const local = pinnedAsset(id,false,target);
  const row = platformRow(id,catalog?.[id],target);
  const newer = row?.adapterContract === (target==='windows-x64'?contract:'darwin-v1') ? candidate(id,row,target) : null;
  const asset = newer && compareVersion(newer.version,local.version)>=0 ? newer : local;
  await verifyAsset(id,asset,read,target);
  const currentCmp = compareVersion(current?.version,asset.version), latestCmp = latestVersion && compareVersion(current?.version,latestVersion);
  const canOffer = current && compareVersion(asset.releaseVersion,releaseVersion)<=0 &&
    (currentCmp !== null ? currentCmp < 0 : !current.available && !current.source && !current.version);
  const knownLatest = latestVersion === asset.version && releaseVersion === asset.releaseVersion;
  const state = !latestVersion || (current?.available && currentCmp===null) || (!current?.available && current?.source && !canOffer) ? 'unknown' :
    latestCmp > 0 ? 'newer' : !knownLatest ? 'unverified' : canOffer ? 'available' : latestCmp === 0 ? 'current' : 'unknown';
  return {asset,info:{id,state,latestVersion,releaseVersion,targetVersion:canOffer ? asset.version : '',source:sourcePage(id)}};
}

module.exports = {officialRelease,catalogUrl,contract,assetUrl,pinnedAsset};
