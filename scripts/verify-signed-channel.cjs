'use strict';

// After signing, run the real update selector against the exact release set
// without network access or a signing key. This never starts an installer.
const fs=require('node:fs/promises');
const path=require('node:path');
const assert=require('node:assert/strict');
const {latestRelease,suffixes,macZipSuffixes,verifyFile}=require('../desktop/client-release.cjs');
const {releaseAPI}=require('../desktop/maintenance.cjs');
const {assetURL,staticManifest,filename,digest,verifyManifest}=require('../desktop/client-manifest.cjs');

async function verifySet(directory,current,keys) {
  const text=await fs.readFile(path.join(directory,filename),'utf8');
  const {doc,data}=verifyManifest(text,keys);
  assert.equal(doc.version,current);
  assert.equal(doc.assets.length,12);
  const previous=doc.assets.find(a=>a.from)?.from;
  assert.ok(previous);
  const expected=[...doc.assets.map(row=>row.name),filename].sort();
  assert.deepEqual((await fs.readdir(directory)).sort(),expected);
  for(const asset of doc.assets) await verifyFile(path.join(directory,asset.name),asset);
  const endpoint=assetURL(current,filename);
  data.assets.push({name:filename,digest:'sha256:'+digest(text),size:Buffer.byteLength(text),
    state:'uploaded',browser_download_url:endpoint});
  for(const source of ['both','site','github']) {
    const read=async url=>{
      if(url===releaseAPI) return source==='site' ?
        new Response(null,{status:403,headers:{'x-ratelimit-remaining':'0'}}) : Response.json(data);
      if(url===staticManifest) return source==='github' ? new Response(null,{status:503}) : new Response(text);
      if(url===endpoint && source==='github') return new Response(text);
      throw Error('Unexpected source');
    };
    for(const [kind,manual] of Object.entries(suffixes)) {
      let checked;
      const target=await latestRelease(read,previous,kind,false,{keys,onChecked:info=>{checked=info;}});
      assert.ok(checked.signed);
      assert.equal(checked.source,source);
      assert.equal(target.preferSite,source==='site');
      const suffix=macZipSuffixes[kind] || manual;
      assert.equal(target.name,'CogniX-'+current+'-'+suffix);
      assert.equal(target.delta.baseName,'CogniX-'+previous+'-'+suffix);
      const delta=doc.assets.find(a=>a.name===target.name+'.from-'+previous+'.delta');
      assert.equal(target.delta.sha256,delta.sha256);
      assert.equal(target.delta.baseSha256,delta.baseSha256);
      assert.equal(target.delta.baseSize,delta.baseSize);
      if(macZipSuffixes[kind]) assert.equal(target.fallbackImage.name,'CogniX-'+current+'-'+manual);
    }
  }
  return {version:current,previous,count:doc.assets.length};
}

module.exports={verifySet};
if(require.main===module) {
  verifySet(path.resolve(process.argv[2]),require('../package.json').version)
    .then(info=>console.log('Signed release verified on all four targets and both origins.',info))
    .catch(error=>{console.error(error.message);process.exitCode=1;});
}
