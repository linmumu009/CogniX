'use strict';

const {repository,releaseAPI,retrieve,version,compare}=require('./maintenance.cjs');
const {openAsset,failure}=require('./client-transfer.cjs');
const {maxBytes}=require('./client-delta.cjs');
const {staticManifest,filename,digest,verifyManifest,parseKeys,publicKeys,
  suffixes,macZipSuffixes,assetURL}=require('./client-manifest.cjs');

const temporary=error=>['limited','offline','download','unavailable'].includes(error.code);
const deadline=()=>AbortSignal.timeout(6000);

async function read(fetchImpl,url) {
  let response;
  try {
    response=await retrieve((address,init)=>fetchImpl(address,{...init,cache:'no-store',
      signal:AbortSignal.any([init.signal,deadline()])}),url);
  } catch (error) {
    return {error:failure(error.message==='Oversized release metadata' ? 'invalid' : 'offline')};
  }
  if (response.state!=='ok') return {error:failure(response.state==='limited' ? 'limited' : 'unavailable')};
  return response;
}

async function latestTag(fetchImpl) {
  let response;
  try {
    response=await fetchImpl(repository+'/releases/latest',{signal:deadline(),redirect:'manual',
      credentials:'omit',cache:'no-store',headers:{'User-Agent':'CogniX-Desktop'}});
    await response.body?.cancel();
  } catch {throw failure('offline');}
  if (![301,302,303,307,308].includes(response.status)) throw failure('unavailable');
  const location=response.headers.get('location');
  const prefix=repository+'/releases/tag/v';
  const v=version(location?.slice(prefix.length));
  if (!v || location!==prefix+v) throw failure('invalid');
  return v;
}

// Only GitHub's own expanded asset rows qualify. Never parse release notes,
// accept a download URL from HTML, or infer byte counts from rounded labels.
function officialDigest(html,v,name) {
  const url=new URL(assetURL(v,name)).pathname;
  const rows=html.split('<li ').slice(1).map(r=>r.split('</li>')[0]).filter(r=>r.includes('<a href="'+url+'"'));
  if (!rows.length) return;
  const copies=rows[0].match(/<clipboard-copy [^>]+>/g) || [];
  const value=copies[0]?.match(/ value="(sha256:[a-f0-9]{64})"/);
  if (rows.length!==1 || copies.length!==1 || !value ||
      !copies[0].includes('aria-label="Copy to clipboard digest for '+name+'"')) throw failure('invalid');
  return value[1];
}

async function measure(fetchImpl,html,v,name) {
  const hash=officialDigest(html,v,name);
  if (!hash) return;
  const url=assetURL(v,name);
  for (const mirror of [false,true]) {
    try {
      const response=await openAsset(fetchImpl,{url},deadline(),0,{method:'HEAD',mirror});
      await response.body?.cancel();
      const size=Number(response.headers.get('content-length'));
      if (response.status!==200 || !Number.isSafeInteger(size) || size<=0 || size>maxBytes) throw failure('invalid');
      return {name,digest:hash,size,state:'uploaded',browser_download_url:url,mirror};
    } catch (error) {
      if (!temporary(error)) throw error;
    }
  }
}

// Transition path for releases that predate signed manifests. A REST quota
// failure need not take github.com itself or its download CDN out of service.
async function webRelease(fetchImpl,current,kind) {
  const v=await latestTag(fetchImpl);
  const data={tag_name:'v'+v,draft:false,prerelease:false,assets:[]};
  if (compare(v,current)!=='newer') return data;
  const result=await read(fetchImpl,repository+'/releases/expanded_assets/v'+v);
  if (result.error) throw result.error;
  // A successful HEAD for a Mac ZIP doesn't guarantee its GET will work.
  // Keep the DMG from this same tag, with its own digest and byte count.
  const formats=[macZipSuffixes[kind],suffixes[kind]].filter(Boolean);
  const packages=await Promise.all(formats.map(async suffix=>{
    const name='CogniX-'+v+'-'+suffix;
    const [full,patch]=await Promise.all([name,name+'.from-'+current+'.delta'].map(file=>measure(fetchImpl,result.text,v,file)));
    return full ? [full,...(patch ? [patch] : [])] : [];
  }));
  data.assets=packages.flat();
  if (!data.assets.length) throw failure('missing-asset');
  return data;
}

function githubRelease(text) {
  let data;
  try { data=JSON.parse(text); } catch { throw failure('invalid'); }
  const v=version(data?.tag_name);
  if (!v || data.tag_name!=='v'+v || data.draft!==false || data.prerelease!==false || !Array.isArray(data.assets))
    throw failure('invalid');
  return data;
}

async function githubManifest(fetchImpl,v) {
  const response=await openAsset(fetchImpl,{url:assetURL(v,filename)},deadline(),0);
  if (response.status!==200) throw failure('invalid');
  const bytes=[];
  let size=0;
  for await (const chunk of response.body) {
    if ((size+=chunk.byteLength)>1024*1024) throw failure('invalid');
    bytes.push(chunk);
  }
  return Buffer.concat(bytes).toString('utf8');
}

// The GitHub copy must be byte-identical to the one served by the site.
// Verify the complete publication, including the other OS and any sidecars.
function comparePublication(github,text,release) {
  const assets=[...release.data.assets,{name:filename,digest:'sha256:'+digest(text),
    size:Buffer.byteLength(text),browser_download_url:assetURL(release.record.version,filename)}];
  const uploaded=github.assets.filter(a=>a?.name===filename || a?.name?.startsWith?.('CogniX-'+release.record.version+'-'));
  if (github.tag_name!==release.data.tag_name || assets.length!==uploaded.length) throw failure('conflict');
  for (const asset of assets) {
    const match=uploaded.filter(a=>a.name===asset.name);
    if (match.length!==1 || match[0].state!=='uploaded' || match[0].digest!==asset.digest ||
        match[0].size!==asset.size || match[0].browser_download_url!==asset.browser_download_url) throw failure('conflict');
  }
}

async function discover(fetchImpl,current,kind,keys=publicKeys) {
  if (!version(current) || version(current)!==current) throw failure('invalid');
  if (!Object.hasOwn(suffixes,kind)) throw failure('unsupported');
  const signed=parseKeys(keys).length>0;
  const [api,mirror]=await Promise.all([read(fetchImpl,releaseAPI),signed && read(fetchImpl,staticManifest)]);
  for (const result of [api,mirror]) if (result.error && !temporary(result.error)) throw result.error;
  const github=api.error ? null : githubRelease(api.text);
  if (!signed) {
    if (github) return {data:github,source:'github'};
    try {return {data:await webRelease(fetchImpl,current,kind),source:'github-web'};}
    catch (error) {throw temporary(error) ? api.error : error;}
  }

  // Once keys are bundled there is no downgrade to an unsigned channel,
  // even if both signed endpoints are temporarily offline.
  const viaSite=Boolean(!mirror.error);
  const githubVersion=github ? version(github.tag_name) : !viaSite ? await latestTag(fetchImpl) : undefined;
  const text=viaSite ? mirror.text : await githubManifest(fetchImpl,githubVersion);
  const release=verifyManifest(text,keys);
  if (githubVersion && githubVersion!==release.record.version) throw failure('conflict');
  if (github) comparePublication(github,text,release);
  return {...release,source:viaSite ? (github ? 'both' : 'site') : (github ? 'github' : 'github-web')};
}

module.exports={discover};
