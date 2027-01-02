'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {generateKeyPairSync,sign}=require('node:crypto');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {parse}=require('yaml');
const {ClientUpdates}=require('./client-updates.cjs');
const {latestRelease,suffixes,macZipSuffixes}=require('./client-release.cjs');
const {repository,releaseAPI}=require('./maintenance.cjs');
const {site,siteAsset}=require('./client-transfer.cjs');
const {filename,staticManifest,assetURL,digest,verifyManifest}=require('./client-manifest.cjs');
const {buildManifest,signManifest}=require('../scripts/sign-client-release.cjs');
const {makeDelta}=require('../scripts/update-delta.cjs');

const current='0.56.0',v='0.57.0';
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const keys=[publicKey.export({format:'der',type:'spki'}).toString('base64')];
const formats=[...Object.values(suffixes),...Object.values(macZipSuffixes)];
const base=Buffer.from('Sample file for CogniX. '.repeat(1024));
const full=Buffer.concat([base,Buffer.from('new version')]),patch=makeDelta(base,full);
const row=(name,bytes)=>({name,size:bytes.length,sha256:digest(bytes)});
const file=(suffix,release=v)=>'CogniX-'+release+'-'+suffix;
const delta=name=>name+'.from-'+current+'.delta';
const ready=doc=>verifyManifest(signManifest(doc,privateKey,keys),keys);
const temporaryCode=code=>new Response(null,{status:code,headers:{'x-ratelimit-remaining':'0'}});
const assetTable=assets=>assets.map(({name,browser_download_url:url,digest})=>'<li class="Box-row"><a href="'+new URL(url).pathname+
  '">download</a><clipboard-copy aria-label="Copy to clipboard digest for '+name+'" value="'+digest+'"></clipboard-copy></li>').join('');
function manifest(release=v) {
  const issuedAt=Date.now();
  return {schema:1,product:'CogniX',channel:'stable',version:release,issuedAt,expiresAt:issuedAt+86400000,
    body:'## 更新内容\n本次更新\n## Changes\nRelease',assets:formats.flatMap(s=>[
      row(file(s,release),full),{...row(delta(file(s,release)),patch),from:current,baseSha256:digest(base),baseSize:base.length},
    ])};
}
function published(doc) {
  const {data}=ready(doc);
  const text=signManifest(doc,privateKey,keys);
  data.assets.push({name:filename,size:Buffer.byteLength(text),digest:'sha256:'+digest(text),
    state:'uploaded',browser_download_url:assetURL(doc.version,filename)});
  return {api:data,text};
}
async function profile(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'CogniX release feed '));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  return dir;
}
async function fixture(t,kind='portable',withBase=true) {
  const userData=await profile(t);
  const requests=[],events=[];
  const suffix=macZipSuffixes[kind] || suffixes[kind];
  const f={requests,events,userData,suffix,prepares:0,publication:published(manifest()),clients:[]};
  const fetchImpl=async (url,init)=>{
    requests.push({url,init});
    if (url===releaseAPI) return f.api ? f.api() : Response.json(f.publication.api);
    if (url===staticManifest) return f.site ? f.site() : new Response(f.publication.text);
    if (url===assetURL(v,filename)) return new Response(f.publication.text);
    return f.respond ? f.respond(url,init) : new Response(url.endsWith('.delta') ? patch : full);
  };
  f.make=(options={})=>{
    f.client=new ClientUpdates({currentVersion:current,userData,packaged:true,updateKeys:keys,detect:async()=>kind,
      notify:e=>events.push(e),fetchImpl,prepare:async options=>{f.prepares++;f.install=options;return {};},restart:async()=>true,...options});
    f.clients.push(f.client);
    return f.client;
  };
  f.make();
  t.after(async()=>{for (const client of f.clients) await client.close();});
  await f.client.initial;
  if (withBase) await fs.writeFile(path.join(f.client.directory,file(suffix,current)),base);
  f.download=async()=>{
    await f.client.command('check');
    await f.client.command('download',v);
    await f.client.pendingDownload;
    return f.client.snapshot();
  };
  return f;
}

test('the isolated signer reads all twelve verified files and fails on missing, stale, mismatched or extra files',async t=>{
  const directory=await profile(t);
  for(const s of formats) {
    await fs.writeFile(path.join(directory,file(s)),full);
    await fs.writeFile(path.join(directory,delta(file(s))),patch);
  }
  const build=()=>buildManifest({directory,current:v});
  const doc=await build();
  assert.equal(ready(doc).data.assets.length,12);
  assert.throws(()=>signManifest(doc,privateKey,[]),{code:'signature'});
  const {verifySet}=require('../scripts/verify-signed-channel.cjs');
  await fs.writeFile(path.join(directory,filename),signManifest(doc,privateKey,keys));
  assert.equal((await verifySet(directory,v,keys)).count,12);
  await assert.rejects(verifySet(directory,v,[]),{code:'signature'});
  const changed=path.join(directory,file(formats[0]));
  await fs.writeFile(changed,base);
  await assert.rejects(verifySet(directory,v,keys),{code:'integrity'});
  await fs.writeFile(changed,full);
  await fs.unlink(path.join(directory,filename));
  await fs.writeFile(path.join(directory,'unrelated'),full);
  await assert.rejects(build,/Unexpected/);
  await fs.unlink(path.join(directory,'unrelated'));
  await fs.writeFile(path.join(directory,file(formats[0])),base);
  await assert.rejects(build,/Delta/);
  await fs.unlink(path.join(directory,file(formats[0])));
  await assert.rejects(build,/Missing/);
  const workflow=parse(await fs.readFile(path.join(__dirname,'../.github/workflows/desktop-release.yml'),'utf8'));
  const signer=workflow.jobs['sign-manifest'];
  assert.deepEqual(signer.needs,['verify','upgrade']);
  assert.equal(signer.environment,'desktop-release-signing');
  assert.equal(signer.steps.at(-1).with.path,'build/verified/'+filename);
});

for (const [index,kind] of Object.keys(suffixes).entries()) {
  test(kind+' uses a signed static feed without GitHub and rechecks the verified delta before launch',async t=>{
    const f=await fixture(t,kind);
    f.api=()=>{
      if (index===3) throw new DOMException('Service unavailable','TimeoutError');
      return temporaryCode([403,429,503][index]);
    };
    const state=await f.download();
    assert.equal(state.phase,'ready');
    assert.equal(state.releaseSource,'site');
    assert.equal(state.downloadSource,'site');
    assert.equal(state.releaseSigned,true);
    assert.equal(state.transferMode,'delta');
    assert.equal(state.downloadedBytes,patch.length);
    assert.equal(state.notes,'本次更新');
    assert.deepEqual(await fs.readFile(path.join(f.client.directory,file(f.suffix))),full);
    await f.client.command('install',v);
    assert.equal(f.prepares,1);
    assert.deepEqual(f.requests.map(r=>r.url),[releaseAPI,staticManifest,site+'/downloads/'+v+'/'+delta(file(f.suffix)),releaseAPI,staticManifest]);
    for (const {init} of f.requests) {
      assert.equal(init.credentials,'omit');
      assert.equal(init.headers.Authorization,undefined);
    }
    assert.doesNotMatch(JSON.stringify(f.events),/https?:|sha256|assetHash|signature":/);
  });

  test(kind+' rejects the wrong baseline, uses the signed full package, and never accepts mismatched bytes',async t=>{
    const f=await fixture(t,kind);
    const doc=manifest();
    doc.assets.find(a=>a.name===delta(file(f.suffix))).baseSha256=digest('wrong baseline');
    f.publication=published(doc);
    const state=await f.download();
    assert.equal(state.phase,'ready');
    assert.equal(state.releaseSource,'both');
    assert.equal(state.transferMode,'fallback');
    assert.equal(state.downloadedBytes,patch.length+full.length);
    await fs.unlink(path.join(f.client.directory,file(f.suffix)));
    f.respond=()=>new Response(Buffer.alloc(full.length));
    assert.equal((await f.download()).reason,'integrity');
    assert.equal(f.prepares,0);
  });

  test(kind+' can discover release assets on github.com with the REST quota exhausted and no site trust keys',async()=>{
    const description=published(manifest()).api;
    const html=assetTable(description.assets);
    const fetchImpl=(url,init)=>{
      if (url===releaseAPI) return temporaryCode(403);
      if (url===repository+'/releases/latest') return Response.redirect(repository+'/releases/tag/v'+v);
      if (url===repository+'/releases/expanded_assets/v'+v) return new Response(html);
      assert.equal(init.method,'HEAD');
      const asset=description.assets.find(a=>a.browser_download_url===url);
      return new Response(null,{headers:{'content-length':String(asset.size)}});
    };
    let source;
    const target=await latestRelease(fetchImpl,current,kind,false,{keys:[],onChecked:s=>{source=s.source;}});
    assert.equal(source,'github-web');
    assert.equal(target.name,file(macZipSuffixes[kind]||suffixes[kind]));
    assert.equal(target.size,full.length);
    assert.equal(target.sha256,digest(full));
    assert.equal(target.delta.sha256,digest(patch));
    assert.equal(target.delta.size,patch.length);
  });
}

test('unsigned fallback cannot trust a site alone, switch repositories or use ambiguous HTML',async()=>{
  for (const mode of ['redirect','no clipboard','wrong asset','ambiguous','all offline']) {
    const requests=[];
    const fetchImpl=url=>{
      requests.push(url);
      if (mode==='all offline') throw Error('Offline');
      if (url===releaseAPI) return temporaryCode(429);
      if (url.endsWith('/latest')) return Response.redirect((mode==='redirect'?'https://unrelated.invalid':repository)+'/releases/tag/v'+v);
      const name=file(suffixes.portable);
      const single='<li class="Box-row"><a href="'+new URL(assetURL(v,name)).pathname+'">file</a>'+
        (mode==='no clipboard'?'':'<clipboard-copy aria-label="Copy to clipboard digest for '+(mode==='wrong asset'?'other':name)+
          '" value="sha256:'+digest(full)+'"></clipboard-copy>')+'</li>';
      return new Response(mode==='ambiguous'?single+single:single);
    };
    await assert.rejects(latestRelease(fetchImpl,current,'portable',false,{keys:[]}),{code:mode==='all offline'?'offline':'invalid'});
    assert.equal(requests.some(url=>url.startsWith(site) || url.startsWith('https://unrelated.invalid')),false);
  }
  for (const url of ['https://unrelated.invalid/CogniX-0.57.0-win-x64.zip',assetURL(v,'../x'),assetURL(v,file(suffixes.portable,current)),
    assetURL(v,file(suffixes.portable))+'?external=true']) assert.throws(()=>siteAsset(url),{code:'invalid'});
});

test('site outage verifies the GitHub manifest, a missing patch can only use a verified full file',async t=>{
  const f=await fixture(t);
  f.site=()=>temporaryCode(503);
  const doc=manifest();
  doc.assets=doc.assets.filter(a=>!a.from);
  f.publication=published(doc);
  const state=await f.download();
  assert.equal(state.phase,'ready');
  assert.equal(state.releaseSource,'github');
  assert.equal(state.transferMode,'full');
  assert.equal(state.releaseSigned,true);
  assert.deepEqual(f.requests.map(x=>x.url),[releaseAPI,staticManifest,assetURL(v,filename),assetURL(v,file(f.suffix))]);
  assert.deepEqual(await fs.readFile(path.join(f.client.directory,file(f.suffix))),full);
});

test('signed Mac DMG migration can use the authenticated old image digest without the GitHub tags API',async t=>{
  for (const kind of ['arm64','x64']) {
    const f=await fixture(t,kind,false);
    f.api=()=>temporaryCode(429);
    const image=path.join(f.client.directory,file(suffixes[kind],current));
    await fs.writeFile(image,base);
    let converted=false;
    f.client.migrateMacBase=async ({dmg,dmgSha256,output,arch})=>{
      assert.equal(dmg,image);
      assert.equal(dmgSha256,digest(base));
      assert.equal(arch,kind);
      await fs.writeFile(output,base,{flag:'wx'});
      converted=true;
    };
    const state=await f.download();
    assert.equal(state.phase,'ready');
    assert.equal(state.transferMode,'delta');
    assert.equal(converted,true);
    assert.equal(f.requests.some(r=>r.url.includes('/tags/')),false);
  }
});

test('an expired offer cannot start a transfer or survive an offline automatic check',async t=>{
  const f=await fixture(t);
  assert.equal((await f.client.command('check')).phase,'available');
  f.client.target.expiresAt=Date.now()-1;
  const blocked=await f.client.command('download',v);
  assert.equal(blocked.reason,'expired');
  assert.equal(blocked.version,undefined);
  assert.equal(f.requests.length,2);
  assert.equal((await f.download()).phase,'ready');
  f.client.target.expiresAt=Date.now()-1;
  f.api=f.site=()=>{throw Error('Offline');};
  const expired=await f.client.check(false);
  assert.equal(expired.reason,'expired');
  assert.equal(expired.version,undefined);
  delete f.site;
  assert.equal((await f.client.command('retry')).phase,'ready');
  assert.equal(f.client.snapshot().releaseSource,'site');
  assert.equal(f.prepares,0);
});

test('bad pinned keys fail before network access, broken preferences cannot disable GitHub discovery',async t=>{
  const f=await fixture(t,'installer',false);
  await f.client.close();
  f.make({updateKeys:['not-a-public-key']});
  const invalid=await f.client.command('check');
  assert.equal(invalid.reason,'signature');
  assert.equal(f.requests.length,0);
  await f.client.close();
  await fs.writeFile(path.join(f.userData,'client-updates','settings.json'),JSON.stringify({
    latestSeen:{version:{toString:null},assetHash:'invalid'},skipped:{toString:null},paused:[],
    updateKeys:['invalid'],latestManifest:f.publication.text
  }));
  f.make({updateKeys:[]});
  const ready=await f.download();
  assert.equal(ready.phase,'ready');
  assert.equal(ready.releaseSigned,false);
  assert.equal(ready.releaseSource,'github');
  assert.equal(ready.downloadSource,'github');
  assert.deepEqual(f.requests.map(r=>r.url),[releaseAPI,assetURL(v,file(f.suffix))]);
});

test('the GitHub web tag can locate a signed release when both REST and the website are unavailable',async t=>{
  const f=await fixture(t);
  f.api=()=>temporaryCode(403);
  f.site=()=>temporaryCode(503);
  f.respond=url=>url===repository+'/releases/latest' ? Response.redirect(repository+'/releases/tag/v'+v) : new Response(patch);
  const state=await f.download();
  assert.equal(state.phase,'ready');
  assert.equal(state.releaseSource,'github-web');
  assert.equal(state.releaseSigned,true);
  assert.equal(state.downloadSource,'github');
  assert.equal(state.transferMode,'delta');
  assert.deepEqual(f.requests.map(r=>r.url),[releaseAPI,staticManifest,repository+'/releases/latest',
    assetURL(v,filename),assetURL(v,delta(file(f.suffix)))]);
});

test('a failed signed site download uses GitHub bytes under the same signature, but never trusts unsigned metadata',async t=>{
  const f=await fixture(t);
  f.api=()=>temporaryCode(429);
  f.respond=url=>url.startsWith(site) ? temporaryCode(503) : new Response(patch);
  const state=await f.download();
  assert.equal(state.phase,'ready');
  assert.equal(state.releaseSource,'site');
  assert.equal(state.downloadSource,'github');
  assert.equal(state.releaseSigned,true);
  assert.equal(state.downloadedBytes,patch.length);
  const origin=assetURL(v,delta(file(f.suffix)));
  assert.deepEqual(f.requests.map(r=>r.url),[releaseAPI,staticManifest,siteAsset(origin),origin]);
  delete f.api;
  f.site=()=>Response.json(f.publication.api);
  assert.equal((await f.client.command('install',v)).reason,'signature');
  assert.equal(f.prepares,0);
});

test('an interrupted GitHub transfer continues on the site without double counting the prefix',async t=>{
  const f=await fixture(t,'portable',false);
  const cut=512;
  f.respond=(url,init)=>{
    if (url.startsWith(repository)) return new Response(new ReadableStream({
      start(c) {c.enqueue(full.subarray(0,cut));},
      pull(c) {setTimeout(()=>c.error(Error('network lost')),30);}
    }));
    assert.equal(url,siteAsset(assetURL(v,file(f.suffix))));
    assert.equal(init.headers.Range,'bytes='+cut+'-');
    return new Response(full.subarray(cut),{status:206,
      headers:{'Content-Range':'bytes '+cut+'-'+(full.length-1)+'/'+full.length}});
  };
  const state=await f.download();
  assert.equal(state.phase,'ready');
  assert.equal(state.downloadSource,'site');
  assert.equal(state.downloadedBytes,full.length);
  assert.equal(state.resumedBytes,0);
});

test('a site redirect cannot substitute another host. A real API digest can back a legacy website transfer',async t=>{
  const f=await fixture(t,'installer',false);
  f.api=()=>temporaryCode(403);
  f.respond=()=>Response.redirect('https://release-assets.githubusercontent.com/other');
  assert.equal((await f.download()).reason,'invalid');
  assert.ok(!f.requests.some(x=>x.url.includes('githubusercontent.com')));
  const legacy=await fixture(t,'portable',false);
  await legacy.client.close();
  legacy.make({updateKeys:[]});
  legacy.respond=url=>url.startsWith(repository) ? temporaryCode(503) : new Response(full);
  const state=await legacy.download();
  assert.equal(state.phase,'ready');
  assert.equal(state.releaseSource,'github');
  assert.equal(state.downloadSource,'site');
  assert.equal(state.releaseSigned,false);
});

test('malformed, expired, wrong-channel and incorrectly signed envelopes fail closed',()=>{
  const now=Date.now();
  for (const [reason,change] of [
    ['expired',d=>{d.issuedAt=now-3000;d.expiresAt=now-1000;}],
    ['invalid',d=>{d.issuedAt=now+3600000;}],
    ['invalid',d=>{d.channel='beta';}],
    ['invalid',d=>{d.version=v+'-preview';}],
    ['invalid',d=>{d.product='Other';}],
    ['invalid',d=>{d.assets[0].url='https://outside.invalid';}],
    ['invalid',d=>{d.assets[1].from=v;}],
    ['invalid',d=>{d.assets[1].baseSha256='xxx';}],
    ['invalid',d=>{d.assets[0].sha256='xxx';}],
    ['invalid',d=>{d.assets[0].size=0;}],
    ['invalid',d=>{d.assets[0].name=file(suffixes.portable);}],
    ['missing-asset',d=>{d.assets.splice(0,2);}],
  ]) {
    const doc=manifest();
    change(doc);
    const payload=Buffer.from(JSON.stringify(doc));
    const text=JSON.stringify({payload:payload.toString('base64'),signature:sign(null,payload,privateKey).toString('base64')});
    assert.throws(()=>verifyManifest(text,keys),{code:reason});
  }
  const good=published(manifest()).text;
  assert.throws(()=>verifyManifest(good,[]),{code:'signature'});
  assert.throws(()=>verifyManifest(good,['invalid']),{code:'signature'});
  for(const text of ['not json',good.replace('"payload":"','"payload":"xxxx'),good.replace('"signature":"','"signature":"!')])
    assert.throws(()=>verifyManifest(text,keys),{code:'signature'});
});

test('conflicting feeds, replay and re-signed replacement files clear the offer even after restart',async t=>{
  const f=await fixture(t);
  assert.equal((await f.download()).phase,'ready');
  const valid=f.publication;
  for (const field of ['digest','size','browser_download_url','tag_name']) {
    f.publication=structuredClone(valid);
    if (field==='tag_name') f.publication.api.tag_name='v0.58.0';
    else f.publication.api.assets[0][field]=field==='size'?100:'other';
    const state=await f.client.check(false);
    assert.equal(state.reason,'conflict');
    assert.equal(state.version,undefined);
    await f.client.command('install',v);
    assert.equal(f.prepares,0);
  }
  await f.client.close();
  f.make();
  const replacement=manifest();
  replacement.assets[0].sha256=digest('replacement');
  f.publication=published(replacement);
  assert.equal((await f.client.command('check')).reason,'conflict');
  const older=manifest(current);
  older.assets=older.assets.filter(a=>!a.from);
  f.publication=published(older);
  assert.equal((await f.client.command('check')).reason,'rollback');
  f.publication=valid;
  assert.equal((await f.client.command('retry')).phase,'ready');
  f.site=()=>new Response('{}');
  const failed=await f.client.command('install',v);
  assert.equal(failed.reason,'signature');
  assert.equal(failed.retry,'check');
  assert.equal(f.prepares,0);
});

// The website's original four installers remain usable when GitHub metadata
// loads but its binary CDN is unreachable. Keep DMG and ZIP bytes distinct.
async function installersOnly(t,kind,{signed=false,withBase=false}={}) {
  const f=await fixture(t,kind,withBase);
  f.name=file(suffixes[kind]);
  f.bytes=macZipSuffixes[kind] ? Buffer.concat([full,Buffer.from('DMG only')]) : full;
  f.siteURL=siteAsset(assetURL(v,f.name));
  const doc=manifest();
  Object.assign(doc.assets.find(a=>a.name===f.name),row(f.name,f.bytes));
  f.publication=published(doc);
  f.reopen=async()=>{
    await f.client.close();
    f.make({updateKeys:signed ? keys : []});
    await f.client.initial;
  };
  if (!signed) await f.reopen();
  f.respond=url=>{
    if (url===f.siteURL) return new Response(f.bytes);
    if (url.startsWith(site)) return temporaryCode(503);
    throw Error('CDN unavailable');
  };
  return f;
}

for (const kind of Object.keys(suffixes)) for (const signed of [false,true]) {
  const label=kind+(signed?' signed':' legacy');
  test(label+' uses the authorized website installer after a zero-byte delta outage, survives a restart and installs that exact format',async t=>{
    const f=await installersOnly(t,kind,{signed,withBase:true});
    const checkpoint=path.join(f.client.directory,file(f.suffix)+'.'+digest(patch)+'.part');
    const previous=patch.subarray(0,33);
    await fs.writeFile(checkpoint,previous);
    const state=await f.download();
    assert.equal(state.phase,'ready');
    assert.equal(state.releaseSigned,signed);
    assert.equal(state.downloadSource,'site');
    assert.equal(state.transferMode,'fallback');
    assert.equal(state.downloadedBytes,f.bytes.length);
    assert.equal(state.resumedBytes,0);
    assert.equal(state.size,f.bytes.length);
    assert.equal(state.received,state.size);
    assert.equal(f.requests.find(r=>r.url.endsWith('.delta')).init.headers.Range,'bytes=33-');
    assert.equal(f.requests.at(-1).url,f.siteURL);
    const installed=path.join(f.client.directory,f.name);
    assert.deepEqual(await fs.readFile(installed),f.bytes);
    assert.deepEqual(await fs.readFile(checkpoint),previous);
    const hits=f.requests.length;
    await f.reopen();
    const ready=await f.client.command('check');
    assert.equal(ready.phase,'ready');
    assert.equal(ready.size,f.bytes.length);
    assert.equal(ready.downloadSource,'site');
    await f.client.command('install',v);
    assert.equal(f.prepares,1);
    assert.equal(f.install.file,installed);
    assert.equal(f.install.sha256,digest(f.bytes));
    assert.equal(f.install.kind,kind);
    assert.equal(f.requests.slice(hits).some(r=>r.url!==releaseAPI && r.url!==staticManifest),false);
  });
}

for (const kind of ['arm64','x64']) for (const signed of [false,true]) {
  test(kind+' ZIP outage without a baseline rechecks the '+(signed?'signed':'legacy')+' DMG before installation',async t=>{
    const f=await installersOnly(t,kind,{signed});
    const state=await f.download();
    assert.equal(state.phase,'ready');
    assert.equal(state.downloadSource,'site');
    assert.equal(state.transferMode,'fallback');
    assert.equal(state.downloadedBytes,f.bytes.length);
    assert.equal(f.requests.some(r=>r.url===assetURL(v,file(f.suffix))),true);
    assert.equal(f.requests.at(-1).url,f.siteURL);
    f.publication.api.assets.find(a=>a.name===f.name).digest='sha256:'+digest('changed after download');
    const rejected=await f.client.command('install',v);
    assert.equal(rejected.reason,signed?'conflict':'unavailable');
    assert.equal(rejected.retry,'check');
    assert.equal(f.prepares,0);
  });
}

test('malformed DMG metadata, a corrupt ZIP or a cache failure cannot initiate an alternate transfer',async t=>{
  for (const problem of ['missing','duplicate','wrong-url','wrong-size','corrupt','cache']) {
    const f=await installersOnly(t,'arm64',{signed:problem==='corrupt'});
    const assets=f.publication.api.assets;
    const image=assets.find(a=>a.name===f.name);
    if (problem==='missing') assets.splice(assets.indexOf(image),1);
    if (problem==='duplicate') assets.push({...image});
    if (problem==='wrong-url') image.browser_download_url=assetURL(v,file(suffixes.x64));
    if (problem==='wrong-size') image.size=-1;
    if (problem==='corrupt') f.respond=()=>new Response(Buffer.alloc(full.length));
    await f.client.command('check');
    let checks=0;
    if (problem==='cache') f.client.validateCache=async()=>{
      if (++checks===2) throw Object.assign(Error('Offline storage'),{code:'offline'});
    };
    await f.client.command('download',v);
    await f.client.pendingDownload;
    const state=f.client.snapshot();
    assert.equal(state.phase,'error',problem);
    assert.equal(state.reason,problem==='corrupt'?'integrity':'offline',problem);
    assert.equal(f.requests.some(r=>r.url.endsWith('.dmg')),false,problem);
    assert.equal(f.prepares,0);
  }
});

test('the unsigned GitHub tag fallback retains the DMG when ZIP HEAD succeeds but ZIP GET fails',async t=>{
  const f=await installersOnly(t,'x64');
  f.api=()=>temporaryCode(403);
  const original=f.respond;
  const {assets}=f.publication.api;
  f.respond=(url,init)=>{
    if (url===repository+'/releases/latest') return Response.redirect(repository+'/releases/tag/v'+v);
    if (url===repository+'/releases/expanded_assets/v'+v) return new Response(assetTable(assets));
    if (init.method==='HEAD') {
      const asset=assets.find(a=>a.browser_download_url===url);
      return new Response(null,{headers:{'content-length':String(asset.size)}});
    }
    return original(url);
  };
  const result=await f.download();
  assert.equal(result.phase,'ready');
  assert.equal(result.releaseSource,'github-web');
  assert.equal(result.downloadSource,'site');
  assert.equal(f.requests.at(-1).url,f.siteURL);
  await f.client.command('install',v);
  assert.equal(f.install.sha256,digest(f.bytes));
});

function interrupted(prefix) {
  return new Response(new ReadableStream({
    pull(controller) {
      if (prefix) {
        controller.enqueue(prefix);
        prefix=undefined;
      } else controller.error(Error('connection lost'));
    },
  },{highWaterMark:0}));
}

test('a server ignoring Range and disconnecting before the first byte leaves the previous delta intact',async t=>{
  const f=await installersOnly(t,'portable',{withBase:true});
  const checkpoint=path.join(f.client.directory,file(f.suffix)+'.'+digest(patch)+'.part');
  const previous=patch.subarray(0,33);
  await fs.writeFile(checkpoint,previous);
  const original=f.respond;
  f.respond=url=>url.endsWith('.delta') ? interrupted() : original(url);
  assert.equal((await f.download()).phase,'ready');
  assert.equal(f.requests.at(-1).url,f.siteURL);
  assert.deepEqual(await fs.readFile(checkpoint),previous);
});

test('network loss after ZIP data arrives cannot cause a second full DMG transfer',async t=>{
  const f=await installersOnly(t,'arm64',{signed:true});
  const prefix=full.subarray(0,256);
  const original=f.respond;
  f.respond=url=>url===assetURL(v,file(f.suffix)) ? interrupted(prefix) : original(url);
  assert.equal((await f.download()).phase,'error');
  assert.equal(f.requests.some(r=>r.url.endsWith('.dmg')),false);
  assert.deepEqual(await fs.readFile(path.join(f.client.directory,file(f.suffix)+'.'+digest(full)+'.part')),prefix);
});

test('an interrupted fallback DMG resumes its own bytes across restart',async t=>{
  const f=await installersOnly(t,'arm64');
  const offset=512;
  const original=f.respond;
  f.respond=url=>url===f.siteURL ? interrupted(f.bytes.subarray(0,offset)) : original(url);
  assert.equal((await f.download()).phase,'error');
  await f.reopen();
  f.respond=url=>url===f.siteURL ? new Response(f.bytes.subarray(offset),{status:206,
    headers:{'content-range':'bytes '+offset+'-'+(f.bytes.length-1)+'/'+f.bytes.length}}) : original(url);
  const result=await f.download();
  assert.equal(result.phase,'ready');
  assert.equal(result.resumedBytes,offset);
  assert.equal(result.downloadedBytes,f.bytes.length-offset);
  assert.equal(f.requests.at(-1).init.headers.Range,'bytes='+offset+'-');
  assert.deepEqual(await fs.readFile(path.join(f.client.directory,f.name)),f.bytes);
});

test('a signed manifest expiring during a network outage must be refreshed before another transfer',async t=>{
  const f=await installersOnly(t,'x64',{signed:true});
  f.respond=()=>{
    f.client.target.expiresAt=Date.now()-1;
    throw Error('network offline');
  };
  const result=await f.download();
  assert.equal(result.reason,'expired');
  assert.equal(result.retry,'check');
  assert.equal(result.version,undefined);
  assert.equal(f.requests.filter(r=>r.url.endsWith('.zip') || r.url.endsWith('.dmg')).length,1);
});
