'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {transferFile,verifyFile,failure} = require('./client-transfer.cjs');
const {reconstruct,maxBytes,headerSize} = require('./client-delta.cjs');
const {randomUUID} = require('node:crypto');
const {repository,releaseAPI,retrieve,compare,version} = require('./maintenance.cjs');

const {suffixes,macZipSuffixes} = require('./client-manifest.cjs');
const {discover} = require('./client-discovery.cjs');

function baseNames(kind,current) {
  if (!Object.hasOwn(suffixes,kind)) return [];
  const formats=[suffixes[kind]];
  if (Object.hasOwn(macZipSuffixes,kind)) formats.push(macZipSuffixes[kind]);
  return formats.map(suffix=>'CogniX-'+current+'-'+suffix);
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
  if (Object.hasOwn(macZipSuffixes,kind)) {
    // A partial rollout or malformed optional ZIP cannot break legacy DMG
    // releases. Each candidate must independently pass the same checks.
    try {return selectPackage(data,current,latest,macZipSuffixes[kind],english);}
    catch (error) {
      if (!['invalid','missing-asset'].includes(error.code)) throw error;
    }
  }
  return selectPackage(data,current,latest,suffixes[kind],english);
}

function selectPackage(data,current,latest,suffix,english) {
  const name = 'CogniX-'+latest+'-'+suffix;
  const url = repository+'/releases/download/'+data.tag_name+'/'+name;
  const candidates = data.assets.filter(a => a?.name === name && a.state === 'uploaded');
  if (!candidates.length) throw failure('missing-asset');
  const [asset] = candidates;
  if (candidates.length !== 1 || asset.browser_download_url !== url ||
      !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > maxBytes ||
      typeof asset.digest!=='string' || !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) throw failure('invalid');
  const target={name,url,version:latest,sha256:asset.digest.slice(7),size:asset.size,notes:releaseNotes(data.body,english)};
  // Missing, ambiguous, larger or off-origin patches never block a full update.
  const patchName=name+'.from-'+current+'.delta';
  const matches=data.assets.filter(a=>a?.name===patchName && a.state==='uploaded');
  const [patch]=matches;
  if (matches.length===1 && patch.browser_download_url===url+'.from-'+current+'.delta' &&
      Number.isSafeInteger(patch.size) && patch.size>=headerSize+8 && patch.size<target.size &&
      typeof patch.digest==='string' && /^sha256:[a-f0-9]{64}$/.test(patch.digest) && patch.digest!==asset.digest) {
    target.delta={name,url:patch.browser_download_url,sha256:patch.digest.slice(7),size:patch.size,
      baseName:'CogniX-'+current+'-'+suffix};
  }
  return target;
}

// The old updater records the SHA-256 of its last successful download. For
// caches without that receipt, use only the official tag's DMG metadata.
// Never fetch an old package just to build a differential update.
async function imageDigest(fetchImpl,current,kind,signal) {
  try {
    const url=releaseAPI.replace(/latest$/,'tags/v'+current);
    const result=await retrieve((address,init)=>fetchImpl(address,{...init,
      signal:AbortSignal.any([signal,init.signal])}),url);
    if (result.state==='ok') {
      const data=JSON.parse(result.text);
      if (data.tag_name==='v'+current && data.draft===false && data.prerelease===false && Array.isArray(data.assets))
        return selectPackage(data,current,current,suffixes[kind],false).sha256;
    }
  } catch {signal.throwIfAborted();}
  throw failure('integrity');
}

function legacyMacBase({kind,current,directory,target,receipt,fetchImpl,migrate,preparing}) {
  if (!Object.hasOwn(macZipSuffixes,kind) || !target.delta || version(current)!==current) return;
  const [image,zip]=baseNames(kind,current);
  if (target.delta.baseName!==zip) return;
  const dmg=path.join(directory,image);
  return {dmg,async prepare({base,old,signal,validateCache}) {
    signal.throwIfAborted();
    preparing();
    const dmgSha256=target.delta.imageSha256 || receipt || await imageDigest(fetchImpl,current,kind,signal);
    const output=base+'.'+randomUUID()+'.part';
    const convert=migrate || require('./client-mac-archive.cjs').migrateMacBase;
    await convert({dmg,dmgSha256,arch:kind,version:current,output,signal,validateCache});
    try {
      await validateCache();
      await verifyFile(output,old,signal);
      const existing=await fs.lstat(base).catch(error=>{
        if (error.code!=='ENOENT') throw error;
      });
      if (existing && (!existing.isFile() || existing.nlink!==1)) throw failure('manual');
      await validateCache();
      signal.throwIfAborted();
      await fs.rename(output,base);
    } catch (error) {
      await validateCache();
      await fs.unlink(output).catch(()=>{});
      throw error;
    }
  }};
}

async function latestRelease(fetchImpl,current,kind,english,{keys,previous,onChecked}={}) {
  const {data,source,record,doc}=await discover(fetchImpl,current,kind,keys);
  const v=version(data.tag_name);
  if (compare(v,current)==='older' || previous && compare(v,previous.version)==='older') throw failure('rollback');
  if (previous?.version===v && previous.assetHash && previous.assetHash!==record?.assetHash) throw failure('conflict');
  const target=selectRelease(data,current,kind,english);
  if (target) {
    // Before signed publishing, the site serves the four manual installers.
    // Never use an unsigned site response to decide which bytes to trust.
    target.mirror=!!doc || target.name.endsWith(suffixes[kind]) ||
      source==='github-web' && data.assets[0].mirror;
    if (doc) target.expiresAt=doc.expiresAt;
    target.preferSite=source==='site' || (source==='github-web' && !!data.assets[0].mirror);
    if (Object.hasOwn(macZipSuffixes,kind) && target.name.endsWith(macZipSuffixes[kind])) {
      // Never derive the fallback hash from the ZIP or from a website URL.
      // Re-run the exact same package checks on the independently listed DMG.
      try {
        const image=selectPackage(data,current,v,suffixes[kind],english);
        delete image.delta;
        target.fallbackImage={...image,mirror:true,preferSite:true,...(doc && {expiresAt:doc.expiresAt})};
      } catch (error) {
        if (!['invalid','missing-asset'].includes(error.code)) throw error;
      }
    }
    if (target.delta && doc) {
      const patch=doc.assets.find(a=>a.name===target.name+'.from-'+current+'.delta');
      const image=doc.assets.find(a=>a.name==='CogniX-'+v+'-'+suffixes[kind]+'.from-'+current+'.delta');
      Object.assign(target.delta,{mirror:true,preferSite:target.preferSite,baseSha256:patch.baseSha256,
        baseSize:patch.baseSize,imageSha256:image?.baseSha256});
    } else if (target.delta && source==='github-web' && data.assets.some(a=>a.browser_download_url===target.delta.url && a.mirror)) {
      target.delta.mirror=target.delta.preferSite=true;
    }
  }
  await onChecked?.({record:record || {version:v},source,signed:!!doc});
  return target;
}

async function downloadAsset({fetchImpl,target,directory,signal,progress=()=>{},verifying=()=>{},validateCache,legacyMac,onImage}) {
  const {delta,name,size}=target;
  const file=path.join(directory,name);
  const options={fetchImpl,directory,signal,validateCache};
  let spent=0;
  const download=async (asset,transferMode)=>{
    const start=spent;
    const total=transferMode==='delta' ? size : asset.size;
    const hasFallback=Boolean(target.fallbackImage || transferMode==='delta' && target.mirror);
    const sources=asset.mirror ? [!!asset.preferSite,!asset.preferSite] : [false];
    for (const [index,mirror] of sources.entries()) {
      signal?.throwIfAborted();
      if (target.expiresAt && target.expiresAt<=Date.now()) throw failure('expired');
      const prior=spent;
      const report=({received,downloadedBytes,resumedBytes})=>{
        spent=prior+downloadedBytes;
        const downloadSize=spent+asset.size-received;
        // A retry on the second origin can reuse bytes transferred just now.
        // Do not count those as pre-existing bytes as well.
        const resumed=Math.max(0,resumedBytes-(prior-start));
        progress(Math.floor(received/asset.size*total),{transferMode,downloadedBytes:spent,downloadSize,
          resumedBytes:resumed,downloadSource:mirror?'site':'github'});
      };
      report({received:0,downloadedBytes:0,resumedBytes:0});
      try {return await transferFile({...options,target:asset,progress:report,verifying,mirror,hasFallback});}
      catch (error) {
        signal?.throwIfAborted();
        if (index+1===sources.length || !error.transferUnavailable) throw error;
      }
    }
  };
  async function commit(temp,destination=file) {
    signal?.throwIfAborted();
    await validateCache?.();
    await fs.rename(temp,destination);
    return destination;
  }

  let fallback=false,transportError;
  if (delta) {
    const base=path.join(directory,delta.baseName);
    const regular=async filename=>{
      const item=await fs.lstat(filename).catch(error=>{if (error.code!=='ENOENT') throw error;});
      if (item && (!item.isFile() || item.nlink!==1)) throw failure('manual');
      return item && item.size>0 && item.size<=maxBytes;
    };
    // Resume an interrupted full fallback in preference to re-fetching a bad delta.
    const canMigrate=legacyMac && await regular(legacyMac.dmg);
    if ((await regular(base) || canMigrate) && !await regular(file+'.'+target.sha256+'.part')) {
      const output=file+'.'+randomUUID()+'.part';
      let patch,applied=false;
      try {
        patch=await download(delta,'delta');
        const prepareBase=canMigrate ? old=>legacyMac.prepare({base,old,signal,validateCache}) : undefined;
        await reconstruct({base,patch,output,target,signal,validateCache,prepareBase});
        const ready=await commit(output);
        applied=true;
        return ready;
      } catch (error) {
        signal?.throwIfAborted();
        // Keep a partial delta on transport loss. Before any new bytes arrive,
        // a site serving only full installers can still complete the update.
        // A cache error must never select a different download or origin.
        if (error.transferUnavailable) {
          if (spent || error.code==='offline' && !target.mirror && !target.fallbackImage) throw error;
          transportError=error.code;
        } else if (error.code!=='integrity' && !(patch && error.code==='ENOENT')) throw error;
        fallback=true;
      } finally {
        // On cancellation or a disk error the verified patch is a complete
        // checkpoint. Retrying reconstruction shouldn't require another fetch.
        for (const entry of [output,applied || fallback ? patch : null]) {
          if (!entry) continue;
          try {await validateCache?.();await fs.unlink(entry);} catch { /* cache sweep handles leftovers */ }
        }
      }
    }
  }
  // A legacy GitHub-only delta may be blocked at the download CDN. Try the
  // website first when the same full file is already trusted there.
  const full=transportError==='offline' && !delta.mirror && target.mirror ? {...target,preferSite:true} : target;
  let temp;
  try {temp=await download(full,fallback ? 'fallback' : 'full');}
  catch (error) {
    const image=target.fallbackImage;
    if (!image || !error.transferUnavailable || spent || fallback && !transportError) throw error;
    signal?.throwIfAborted();
    onImage?.(image);
    return commit(await download(image,'fallback'),path.join(directory,image.name));
  }
  return commit(temp);
}

module.exports = {selectRelease,latestRelease,downloadAsset,verifyFile,failure,suffixes,macZipSuffixes,baseNames,legacyMacBase};
