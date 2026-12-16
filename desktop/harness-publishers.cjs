'use strict';

const {createHash} = require('node:crypto');
const pins = require('./harness-releases.json');
const {ReleaseUnavailable,fetchRelease,transportFailure} = require('./harness-network.cjs');
const {compareVersion,target:host} = require('./harness-updates.cjs');

// A maintainer can certify another release for this exact adapter contract by
// updating this file on main, independently of the desktop release cycle.
const catalogUrl = 'https://raw.githubusercontent.com/linmumu009/CogniX/main/desktop/harness-releases.json';
const contract = 'windows-x64-v1';
const stable = value => typeof value === 'string' && /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(value);
const packages = {codex:'@openai/codex',gemini:'@google/gemini-cli',qwen:'@qwen-code/qwen-code'};
const repos = {stepcode:'stepfun-ai/Step-Code',codex:'openai/codex',gemini:'google-gemini/gemini-cli',qwen:'QwenLM/qwen-code',
  antigravity:'google-antigravity/antigravity-cli',zcode:'zai-org/ZCode'};
const anthropic = 'https://downloads.claude.ai/claude-code-releases/';
const runtimeIndex = 'https://pypi.org/pypi/deepseek-harness-runtime-bin/json';
const step = 'https://static-openapi.stepfun.com/stepcode/';
const npm = (id,version) => 'https://registry.npmjs.org/'+packages[id]+'/'+version;
const github = (id,route) => 'https://api.github.com/repos/'+repos[id]+'/releases/'+route;
const sourcePage = id => id === 'stepcode' ? step+'latest.json' : Object.hasOwn(packages,id)
  ? 'https://www.npmjs.com/package/'+packages[id] : 'https://github.com/'+repos[id]+'/releases';
const invalid = () => new Error('官方发行记录缺少可核对的版本、当前平台文件或校验值。');

async function readJson(url) {
  const response = await fetchRelease(url,{redirect:'error',signal:AbortSignal.timeout(15000),
    headers:{Accept:'application/json','User-Agent':'CogniX-CLI-updater'}});
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0')
      throw new ReleaseUnavailable('官方发行查询已达到频率限制，请稍后重试。');
    throw new ReleaseUnavailable('发行服务返回 HTTP '+response.status+'（'+new URL(url).hostname+'）。');
  }
  const reader = response.body.getReader(), chunks = [];
  let size = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read().catch(error=>{throw transportFailure(url,error);});
      if (done) break;
      size += value.length;
      if (size > 4*1024*1024) {await reader.cancel(); throw new Error('发行记录过大。');}
      chunks.push(value);
    }
    const text=Buffer.concat(chunks).toString('utf8');
    if (url===anthropic+'stable' || url===anthropic+'latest') return text.trim();
    return JSON.parse(text);
  } finally {reader.releaseLock();}
}

const preview = v => typeof v==='string' && v.length<=96 && stable(v.split('-')[0]) &&
  /^[0-9.]+-(?:alpha|beta|preview|rc|canary)(?:[.-][a-zA-Z0-9]+)*$/.test(v);
const valid = v => stable(v) || preview(v);
const tagFor = (id,v) => (id==='antigravity'?'':'v')+v;
const isNativeQwen = v => v.startsWith('1.');
const releasesPage = id => 'https://github.com/'+repos[id]+'/releases';

// The standalone dsh runtime includes its own Node and native helpers.
// PyPI names prereleases differently from the version printed by dsh.
function wheelName(version,target) {
  const platform={'windows-x64':'win_amd64','darwin-arm64':'macosx_14_0_arm64','darwin-x64':'macosx_14_0_x86_64'}[target];
  if (!platform || !valid(version)) throw invalid();
  const pep=version.replace(/-(alpha|beta|rc)\.(\d+)$/,(_,type,num)=>({alpha:'a',beta:'b',rc:'rc'}[type])+num);
  return 'deepseek_harness_runtime_bin-'+pep+'-py3-none-'+platform+'.whl';
}

function wheelUrl(version,target,url) {
  if (typeof url!=='string' || !/^https:\/\/files\.pythonhosted\.org\/packages\/[a-f0-9]{2}\/[a-f0-9]{2}\/[a-f0-9]{60}\//.test(url) ||
      url.split('/').slice(7).join('/')!==wheelName(version,target)) throw invalid();
  return url;
}

async function deepseekAsset(read,target,channel) {
  const doc=await read(runtimeIndex);
  if (doc?.info?.name!=='deepseek-harness-runtime-bin' || !doc.releases) throw invalid();
  const matches=[];
  for (const [key,files] of Object.entries(doc.releases)) {
    const version=key.replace(/(a|b|rc)(\d+)$/,(_,type,n)=>'-'+({a:'alpha',b:'beta',rc:'rc'}[type])+'.'+n);
    if (!(channel==='stable'?stable:preview)(version) || !Array.isArray(files)) continue;
    const candidates=files.filter(file=>file.filename===wheelName(version,target) && file.yanked===false);
    if (!candidates.length) continue;
    if (candidates.length!==1) throw invalid();
    const [file]=candidates;
    if (!/^[0-9a-f]{64}$/.test(file.digests?.sha256) || file.packagetype!=='bdist_wheel') throw invalid();
    matches.push({version,releaseVersion:version,url:wheelUrl(version,target,file.url),algorithm:'SHA256',digest:file.digests.sha256,channel});
  }
  return matches.sort((a,b)=>compareVersion(a.version,b.version)).at(-1);
}

async function inspectLatest(id,get,target,channel) {
  const testing=channel==='preview';
  if (id==='claude') {
    const version=await get(anthropic+(testing?'latest':'stable'));
    if (!stable(version)) throw invalid();
    return version;
  }
  if (testing && id==='qwen') {
    // The native 1.x builds are tagged separately and can be buried under
    // hundreds of desktop, SDK and nightly releases. npm preview is still 0.x.
    const refs=await get('https://api.github.com/repos/QwenLM/qwen-code/git/matching-refs/tags/v1.');
    if (!Array.isArray(refs)) throw invalid();
    const versions=refs.map(row=>/^refs\/tags\/v(1\..+)$/.exec(row?.ref)?.[1]).filter(preview);
    if (versions.length) return versions.sort(compareVersion).at(-1);
  }
  if (Object.hasOwn(packages,id)) {
    const tag = testing ? (id==='codex'?'alpha':'preview') : 'latest';
    const doc = await get(npm(id,tag));
    if (doc?.name !== packages[id] || !(testing ? preview : stable)(doc.version)) throw invalid();
    return doc.version;
  }
  if (testing) {
    const rows=await get('https://api.github.com/repos/'+repos[id]+'/releases?per_page=30');
    if (!Array.isArray(rows)) throw invalid();
    for (const row of rows) {
      if (row?.draft!==false || row.prerelease!==true || typeof row.tag_name!=='string') continue;
      const v=id==='antigravity'?row.tag_name:row.tag_name.replace(/^v/,'');
      if (!valid(v) || tagFor(id,v)!==row.tag_name) continue;
      if (id==='stepcode' || row.assets?.some(a=>a.browser_download_url===assetUrl(id,v,target))) return v;
    }
    return '';
  }
  if (id==='stepcode') {
    const doc = await get(step+'latest.json');
    if (!stable(doc?.version) || doc.packages?.[target] !== assetUrl(id,doc.version,target)) throw invalid();
    return doc.version;
  }
  const doc=await get(github(id,'latest'));
  const v=id==='antigravity'?doc?.tag_name:doc?.tag_name?.replace(/^v/,'');
  if (doc?.draft!==false || doc.prerelease!==false || !stable(v) || tagFor(id,v)!==doc.tag_name) throw invalid();
  return v;
}

function assetUrl(id,v,target=host) {
  if (!['windows-x64','darwin-arm64','darwin-x64'].includes(target)) throw invalid();
  const mac=target.startsWith('darwin-'), arch=target.split('-')[1];
  if (id==='claude') return anthropic+v+'/'+(mac?target+'/claude':'win32-x64/claude.exe');
  if (id==='deepseek') return wheelUrl(v,target,mac?pins.deepseek.macos.urls[arch]:pins.deepseek.url);
  if (id === 'codex') return 'https://registry.npmjs.org/@openai/codex/-/codex-'+v+'-'+(mac ? target : 'win32-x64')+'.tgz';
  if (id === 'stepcode') return step+v+'/step-'+v+'-'+target+(mac ? '.tar.gz' : '.zip');
  const name = {gemini:'gemini-cli-bundle.zip',qwen:isNativeQwen(v) ? 'qwen-'+target+(mac?'.tar.gz':'.zip') : mac ? 'qwen-code-'+target+'.tar.gz' : 'qwen-code-win-x64.zip',
    antigravity:mac ? 'agy_cli_mac_'+arch+'.tar.gz' : 'agy_cli_windows_x64.zip',
    zcode:'ZCode-'+v+(mac ? '-mac-'+arch+'.zip' : '-win-x64.exe')}[id];
  return 'https://github.com/'+repos[id]+'/releases/download/'+(id==='antigravity'?'':'v')+v+'/'+name;
}

// Neither the renderer nor the remote catalog supplies executable paths,
// commands, extractors or trusted hosts. Compare both parties' exact digest.
function candidate(id,row,target) {
  if (!row || !(id==='deepseek'?valid:stable)(row.version)) throw invalid();
  const version = row.version, releaseVersion = id === 'zcode' ? row.releaseVersion : version;
  if (!(id==='deepseek'?valid:stable)(releaseVersion)) throw invalid();
  const url = id==='deepseek'?wheelUrl(version,target,row.url):assetUrl(id,releaseVersion,target), algorithm = id === 'codex' ? 'SHA512' : 'SHA256';
  if (row.url !== url || row.algorithm !== algorithm || typeof row.digest !== 'string' ||
    !(algorithm === 'SHA512' ? /^[0-9a-f]{128}$/ : /^[0-9a-f]{64}$/).test(row.digest)) throw invalid();
  return {version,releaseVersion,url,algorithm,digest:row.digest};
}

function platformRow(id,row,target) {
  if (target === 'windows-x64') return row;
  const mac = row?.macos;
  if (mac?.adapterContract !== 'darwin-v1') return;
  return {...mac,url:id==='deepseek'?mac.urls?.[target.split('-')[1]]:assetUrl(id,mac.releaseVersion || mac.version,target),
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

// The official npm distribution contains a native binary. Do not run npm or
// package scripts. Resolve only an exact Anthropic package for this target.
async function claudeNpmAsset(version,target=host,get=readJson,channel) {
  if (!['windows-x64','darwin-arm64','darwin-x64'].includes(target)) throw invalid();
  const platform=target==='windows-x64'?'win32-x64':target;
  const registry='https://registry.npmjs.org/';
  const name='@anthropic-ai/claude-code-'+platform;
  if (!version) {
    const main=await get(registry+'@anthropic-ai/claude-code/'+(channel==='preview'?'latest':'stable'));
    if (main?.name!=='@anthropic-ai/claude-code' || !stable(main.version) ||
        main.optionalDependencies?.[name]!==main.version) throw invalid();
    version=main.version;
  }
  if (!stable(version)) throw invalid();
  const doc=await get(registry+name+'/'+version);
  const url=registry+name+'/-/claude-code-'+platform+'-'+version+'.tgz';
  const [os,cpu]=platform.split('-');
  if (doc?.name!==name || doc.version!==version || doc.os?.[0]!==os || doc.cpu?.[0]!==cpu ||
      doc.dist?.tarball!==url || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(doc.dist.integrity)) throw invalid();
  const bytes=Buffer.from(doc.dist.integrity.slice(7),'base64');
  if ('sha512-'+bytes.toString('base64')!==doc.dist.integrity) throw invalid();
  return {version,releaseVersion:version,url,algorithm:'SHA512',digest:bytes.toString('hex'),channel,claudeArchive:true};
}

async function resolveAsset(id,read,target,channel) {
  if (id==='deepseek') return deepseekAsset(read,target,channel);
  let version;
  try {
    version=await inspectLatest(id,read,target,channel);
    if (version) return await publisherAsset(id,version,read,target,channel);
  } catch (error) {
    if (id!=='claude' || !(error instanceof ReleaseUnavailable)) throw error;
    return claudeNpmAsset(version,target,read,channel);
  }
}

async function publisherAsset(id,releaseVersion,get,target,channel) {
  const url=assetUrl(id,releaseVersion,target);
  let version=releaseVersion, algorithm='SHA256', digest;
  if (id==='claude') {
    const manifest=await get(anthropic+version+'/manifest.json');
    const row=manifest?.platforms?.[target==='windows-x64'?'win32-x64':target];
    if (manifest?.version!==version || row?.binary!==url.split('/').at(-1)) throw invalid();
    digest=row.checksum;
  } else if (id==='codex') {
    const spec=version+'-'+(target==='windows-x64'?'win32-x64':target);
    const doc=await get(npm(id,spec));
    if (doc?.name!==packages.codex || doc.version!==spec || doc.dist?.tarball!==url ||
        !/^sha512-[A-Za-z0-9+/]{86}==$/.test(doc.dist.integrity)) throw invalid();
    algorithm='SHA512';
    digest=Buffer.from(doc.dist.integrity.slice(7),'base64').toString('hex');
    if ('sha512-'+Buffer.from(digest,'hex').toString('base64')!==doc.dist.integrity) throw invalid();
  } else if (id==='stepcode') {
    const doc=await get(step+version+'/manifest.json');
    if (doc?.version!==version || doc.packages?.[target]!==url) throw invalid();
    digest=doc.checksums?.[target];
    if (channel==='stable') {
      const latest=await get(step+'latest.json');
      if (latest.checksums && latest.checksums[target]!==digest) throw invalid();
    }
  } else {
    const tag=tagFor(id,releaseVersion);
    const doc=await get(github(id,'tags/'+tag));
    if (doc?.tag_name!==tag || doc.draft!==false || doc.prerelease!==(channel==='preview') || !Array.isArray(doc.assets)) throw invalid();
    const files=doc.assets.filter(entry=>entry?.browser_download_url===url);
    if (files.length!==1 || files[0].state!=='uploaded') throw invalid();
    digest=/^sha256:([0-9a-f]{64})$/.exec(files[0].digest)?.[1];
    if (id==='zcode') {
      const cli=await get('https://raw.githubusercontent.com/zai-org/ZCode/'+tag+'/apps/zcode-cli/package.json');
      if (cli?.name!=='zcode-cli' || !valid(cli.version)) throw invalid();
      version=cli.version;
    }
  }
  if (algorithm==='SHA256' && (typeof digest!=='string' || !/^[a-f0-9]{64}$/.test(digest))) throw invalid();
  return {version,releaseVersion,url,algorithm,digest,channel};
}

// Compatibility is advisory. URLs and checksums always come from the publisher.
// A known release with a conflicting digest is an integrity failure.
async function officialRelease(id,current,get=readJson,target=host,channel='stable') {
  if (!Object.hasOwn(pins,id)) throw new Error('未知的智能体。');
  if (!['stable','preview'].includes(channel)) throw new Error('未知的发行渠道。');
  const seen=new Map(), read=url=>{
    if (!seen.has(url)) seen.set(url,Promise.resolve().then(()=>get(url)));
    return seen.get(url);
  };
  const source=id==='claude'?'https://code.claude.com/docs/en/setup':
    id==='deepseek'?'https://pypi.org/project/deepseek-harness-runtime-bin/':
    channel==='preview' && id!=='codex'?releasesPage(id):sourcePage(id);
  const asset=await resolveAsset(id,read,target,channel);
  if (!asset) return {info:{id,channel,state:'unavailable',latestVersion:'',releaseVersion:'',targetVersion:'',source}};
  const {releaseVersion}=asset;
  function verifyDigest(expected) {
    if (asset.claudeArchive) asset.binarySha256=expected;
    else if (expected!==asset.digest) throw invalid();
  }
  const latestVersion=asset.version;
  let verified=false;
  const matches=pin=>pin.version===latestVersion && pin.releaseVersion===releaseVersion;
  const local=pinnedAsset(id,false,target);
  if (matches(local)) {
    verifyDigest(local.digest);
    verified=true;
  } else if (channel==='stable') {
    const catalog=await read(catalogUrl).catch(()=>null);
    const row=platformRow(id,catalog?.[id],target);
    if (row?.adapterContract===(target==='windows-x64'?contract:'darwin-v1') && row.version===latestVersion &&
        (row.releaseVersion || row.version)===releaseVersion) {
      verifyDigest(candidate(id,row,target).digest);
      verified=true;
    }
  }
  const same=current?.available && current.version===latestVersion &&
    (!current.update?.channel || current.update.channel===channel) &&
    (!current.update?.releaseVersion || current.update.releaseVersion===releaseVersion);
  const state=same?'current':verified?'available':'unverified';
  // Bind the click to the exact checked platform, channel, payload and installed
  // version. The renderer never supplies a download URL or a trusted digest.
  const token=createHash('sha256').update(JSON.stringify([id,target,asset,verified,current?.source,current?.version,
    current?.update?.channel,current?.update?.releaseVersion])).digest('hex');
  return {asset,info:{id,channel,state,latestVersion,releaseVersion,targetVersion:same?'':latestVersion,source,token}};
}

module.exports = {officialRelease,claudeNpmAsset,catalogUrl,contract,assetUrl,pinnedAsset};
