'use strict';

// Read-only public check. No package bodies by default, no installation or
// release writes. --ranges compares a 1 KiB tail from each origin.
// The actual updater below decides what a rate-limited client can discover.
const assert=require('node:assert/strict');
const {latestRelease,selectRelease,suffixes,macZipSuffixes}=require('../desktop/client-release.cjs');
const {releaseAPI,version,compare,retrieve}=require('../desktop/maintenance.cjs');
const {staticManifest,parseKeys}=require('../desktop/client-manifest.cjs');
const {openAsset}=require('../desktop/client-transfer.cjs');

async function resumeSample(fetchImpl,asset,mirror) {
  const {size,browser_download_url:url}=asset;
  const length=1024;
  assert.ok(Number.isSafeInteger(size) && size>length);
  const offset=size-length;
  const response=await openAsset(fetchImpl,{url},AbortSignal.timeout(15000),offset,{mirror});
  try {
    // A server that ignores Range can return a complete package. Never read
    // it or buffer more than the one sample requested by this check.
    assert.equal(response.status,206,'Range not honored for '+asset.name);
    assert.equal(response.headers.get('content-range'),'bytes '+offset+'-'+(size-1)+'/'+size);
    assert.equal(response.headers.get('content-length'),String(length));
    assert.equal((response.headers.get('content-encoding') || 'identity').toLowerCase(),'identity');
    const sample=Buffer.alloc(length);
    let written=0;
    for await (const chunk of response.body) {
      assert.ok(written+chunk.length<=length,'Oversized range');
      sample.set(chunk,written);
      written+=chunk.length;
    }
    assert.equal(written,length,'Truncated range');
    return sample;
  } finally {await response.body.cancel().catch(()=>{});}
}

async function check(previous,current,flag) {
  assert.ok(!flag || flag==='--ranges','Use --ranges to verify resumable downloads');
  assert.ok(previous && current && version(previous)===previous && version(current)===current &&
    compare(previous,current)==='older','Pass the previous and current stable versions');
  const github=await retrieve(fetch,releaseAPI);
  assert.equal(github.state,'ok','The reference release must be available via the GitHub API');
  const data=JSON.parse(github.text);
  assert.equal(data.tag_name,'v'+current);
  const signed=parseKeys().length>0;
  const staticFeed=signed && await retrieve(fetch,staticManifest);
  if (signed) assert.equal(staticFeed.state,'ok','The signed site manifest must be available');
  for (const kind of Object.keys(suffixes)) {
    const reference=selectRelease(data,previous,kind);
    const limited=(url,init)=>{
      if (url===releaseAPI) return new Response(null,{status:403,headers:{'x-ratelimit-remaining':'0'}});
      if (url===staticManifest && staticFeed) return new Response(staticFeed.text);
      return fetch(url,init);
    };
    const alternate=await latestRelease(limited,previous,kind);
    assert.equal(alternate.name,reference.name);
    assert.equal(alternate.size,reference.size);
    assert.equal(alternate.sha256,reference.sha256);
    assert.ok(reference.delta,'Expected a delta for '+kind);
    assert.equal(alternate.delta?.size,reference.delta.size);
    assert.equal(alternate.delta?.sha256,reference.delta.sha256);
    console.log('PASS',kind,alternate.name,alternate.size,'delta',alternate.delta.size);
  }
  if (signed) {
    const githubOnly=(url,init)=>url===releaseAPI ? new Response(github.text) :
      url===staticManifest ? new Response(null,{status:503}) : fetch(url,init);
    await latestRelease(githubOnly,previous,'installer');
    await latestRelease(url=>new Response(url===releaseAPI ? github.text : staticFeed.text),previous,'installer');
  }
  const published=[...Object.values(suffixes),...(signed ? Object.values(macZipSuffixes) : [])];
  for (const suffix of published) {
    const name='CogniX-'+current+'-'+suffix;
    for (const file of [name,...(signed ? [name+'.from-'+previous+'.delta'] : [])]) {
      const asset=data.assets.find(a=>a.name===file);
      const head=await openAsset(fetch,{url:asset.browser_download_url},AbortSignal.timeout(10000),0,{mirror:true,method:'HEAD'});
      assert.equal(head.status,200);
      assert.equal(head.headers.get('content-length'),String(asset.size));
      assert.equal(head.headers.get('accept-ranges'),'bytes');
      console.log('PASS site HEAD',file,asset.size);
      if (flag==='--ranges') {
        const githubTail=await resumeSample(fetch,asset,false);
        const siteTail=await resumeSample(fetch,asset,true);
        assert.ok(githubTail.equals(siteTail),'Different bytes at the two sources for '+file);
        console.log('PASS two-source Range',file,siteTail.length);
      }
    }
  }
}

module.exports={resumeSample};
if (require.main===module)
  check(...process.argv.slice(2)).catch(error=>{console.error(error.message);process.exitCode=1;});
