'use strict';

const repository = 'https://github.com/linmumu009/CogniX';
const releaseAPI = 'https://api.github.com/repos/linmumu009/CogniX/releases/latest';
const sourceManifest = 'https://raw.githubusercontent.com/linmumu009/CogniX/main/package.json';
const harnessIds = ['codex','gemini','qwen','stepcode'];
const protocols = ['openai-chat','openai-responses','anthropic-messages','gemini'];
const stages = ['catalog','model','account','turn'];

function version(value) {
  if (typeof value!=='string') return '';
  const match = /^v?((?:0|[1-9]\d{0,6})\.(?:0|[1-9]\d{0,6})\.(?:0|[1-9]\d{0,6}))$/.exec(value);
  return match ? match[1] : '';
}

function compare(remote, local) {
  const a = remote.split('.').map(Number), b = local.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 'newer' : 'older';
  }
  return 'current';
}

async function retrieve(fetchImpl, url) {
  const response = await fetchImpl(url,{signal:AbortSignal.timeout(10000),redirect:'error',credentials:'omit',
    headers:{accept:url === releaseAPI ? 'application/vnd.github+json' : '*/*','User-Agent':'CogniX-Desktop'}});
  if (!response.ok) {
    await response.body?.cancel();
    const limited = response.status === 429 || (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0');
    return {state:response.status === 404 ? 'not-found' : limited ? 'limited' : 'unavailable',status:response.status};
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > 1024 * 1024) throw new Error('Oversized release metadata');
    chunks.push(chunk);
  }
  return {state:'ok',text:Buffer.concat(chunks).toString('utf8')};
}

// GitHub's public Atom feed can establish an empty release channel even if
// the anonymous REST API is rate-limited. A populated feed lacks asset metadata.
function emptyReleaseFeed(xml) {
  const {SaxesParser} = require('saxes');
  const parser = new SaxesParser({xmlns:true});
  let feed = false, entries = 0, matchingLink = false;
  parser.on('doctype',() => {throw new Error('Unexpected document type');});
  parser.on('opentag',tag => {
    if (tag.uri !== 'http://www.w3.org/2005/Atom') return;
    if (tag.local === 'feed') feed = true;
    if (tag.local === 'entry') entries++;
    if (tag.local === 'link' && tag.attributes.href?.value === repository+'/releases') matchingLink = true;
  });
  parser.write(xml).close();
  return feed && matchingLink && entries === 0;
}

async function releaseStatus(fetchImpl, current, platform, arch) {
  let response;
  try { response = await retrieve(fetchImpl,releaseAPI); }
  catch {return {state:'offline'};}
  if (['not-found','limited'].includes(response.state)) {
    try {
      const feed = await retrieve(fetchImpl,repository+'/releases.atom');
      if (feed.state === 'ok' && emptyReleaseFeed(feed.text)) return {state:'empty'};
    } catch { /* Keep the REST status if the fallback is inconclusive. */ }
  }
  if (response.state !== 'ok') return response;
  try {
    const data = JSON.parse(response.text);
    const latest = version(data.tag_name);
    if (!latest || data.draft !== false || data.prerelease !== false || !Array.isArray(data.assets)) return {state:'invalid'};
    // Accept only release assets for the current platform, hosted with this tag.
    const available = data.assets.some(asset => {
      const name = asset?.name;
      const match = platform === 'darwin' ? /^CogniX-(\d+\.\d+\.\d+)-macos-(arm64|x64)\.dmg$/.exec(name) :
        /^CogniX-(\d+\.\d+\.\d+)-win-x64(?:-partial|-local)?(?:-\d+)?(?:\.zip|-setup\.exe)$/.exec(name);
      return match && match[1] === latest && (platform !== 'darwin' || match[2] === arch) &&
        asset.state === 'uploaded' && asset.size > 0 &&
        asset.browser_download_url === repository+'/releases/download/'+data.tag_name+'/'+name;
    });
    return {state:available ? compare(latest,current) : 'source-only',version:latest};
  } catch {return {state:'invalid'};}
}

async function sourceStatus(fetchImpl, current) {
  let response;
  try {response = await retrieve(fetchImpl,sourceManifest);}
  catch {return {state:'offline'};}
  if (response.state !== 'ok') return response;
  try {
    const manifest = JSON.parse(response.text);
    const latest = version(manifest.version);
    return manifest.name === 'cognix' && latest ? {state:compare(latest,current),version:latest} : {state:'invalid'};
  } catch {return {state:'invalid'};}
}

// All text crossing the support boundary is constructed from allowlisted
// codes. Raw exception messages can contain command lines, paths and tokens.
function reason(error) {
  const text = String(error?.message || error || '').slice(0,12000);
  if (/401|403|unauthori[sz]ed|forbidden|authentication|invalid.api.key|鉴权|权限不足|重新登录|重新授权|重新连接.*账号/i.test(text)) return 'auth';
  if (/凭据保护|解锁|密钥库|decrypt/i.test(text)) return 'vault';
  if (/429|rate.limit|quota|额度|billing/i.test(text)) return 'quota';
  if (/超时|timed?\s*out|timeout|ETIMEDOUT/i.test(text)) return 'timeout';
  if (/信任|workspace.*trust/i.test(text)) return 'workspace-trust';
  if (/rust.*桥接|Rust bridge/i.test(text)) return 'bridge';
  if (/未找到.*CLI|未找到 (codex|gemini|qwen|step)|未安装|ENOENT|command not found/i.test(text)) return 'missing-cli';
  if (/404|405|501|未提供此模型目录|not found.*model|model.*not found|不在此供应商目录|重定向|协议|端点|stream-json|流式输出/i.test(text)) return 'route';
  if (/无法连接|网络|ECONN|ENOTFOUND|fetch failed|connection refused|network|socket/i.test(text)) return 'network';
  if (/取消|cancel|aborted/i.test(text)) return 'cancelled';
  if (/5\d\d|server error/i.test(text)) return 'upstream';
  return 'failed';
}

class ClientMaintenance {
  constructor({version:current,packaged,bridgePresent,harnesses,providers,accounts,fetchImpl = globalThis.fetch,
    platform=process.platform,arch=process.arch}) {
    this.current = version(current);
    this.packaged = Boolean(packaged);
    Object.assign(this,{bridgePresent,harnesses,providers,accounts,fetchImpl,platform,arch});
    this.events = [];
    this.checking = null;
  }
  info() {
    return {version:this.current,electron:version(process.versions.electron),platform:this.platform,arch:this.arch,
      packaged:this.packaged,bridge:Boolean(this.bridgePresent())};
  }
  check() {
    if (!this.checking) this.checking = Promise.all([
      releaseStatus(this.fetchImpl,this.current,this.platform,this.arch),sourceStatus(this.fetchImpl,this.current),
    ]).then(([release,source]) => ({release,source})).finally(() => {this.checking = null;});
    return this.checking;
  }
  note(stage,scope,error) {
    if (!stages.includes(stage)) return;
    const harness = harnessIds.includes(scope?.harness) ? scope.harness : '';
    const protocol = protocols.includes(scope?.protocol) ? scope.protocol : '';
    const connection = String(scope?.providerId || '');
    const connectionType = connection === 'qwen:subscription' ? 'qwen-subscription' :
      connection.startsWith('chatgpt:') ? 'chatgpt' : connection ? 'provider' : 'cli-default';
    this.events.unshift({stage,harness,protocol,connectionType,result:error ? reason(error) : 'ok'});
    this.events.length = Math.min(this.events.length,12);
  }
  async track(stage,scope,operation) {
    try {const value = await operation();this.note(stage,scope,null);return value;}
    catch (error) {this.note(stage,scope,error);throw error;}
  }
  async report() {
    const [cli,providers,accounts] = await Promise.allSettled([this.harnesses(),this.providers(),this.accounts()]);
    const cliRows = cli.status === 'fulfilled' && Array.isArray(cli.value) ? cli.value : [];
    const rows = providers.status === 'fulfilled' && Array.isArray(providers.value) ? providers.value : null;
    const profiles = accounts.status === 'fulfilled' && Array.isArray(accounts.value?.accounts) ? accounts.value.accounts : null;
    return {desktop:this.info(),harnesses:harnessIds.map(id => {
      const row = cliRows.find(item => item?.id === id);
      return {id,version:version(row?.version),available:row?.available === true,
        result:!row ? 'probe' : row.available ? 'ok' : reason(row.detail)};
    }),connections:rows && protocols.map(protocol => {
      const group = rows.filter(row => row.protocol === protocol);
      return {protocol,count:group.length,models:group.reduce((sum,row) => sum+(row.models?.length || 0),0)};
    }),accounts:profiles && {registered:profiles.length,connected:profiles.filter(row => row.connected).length},
    recent:this.events.map(event => ({...event}))};
  }
}

module.exports = {ClientMaintenance,repository,releaseAPI,retrieve,version,compare};
