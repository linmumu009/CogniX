'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {once} = require('node:events');
const {createHash} = require('node:crypto');
const {transferFile,verifyFile} = require('./client-transfer.cjs');

const payload=Buffer.from('CogniX transfer test');
const size=payload.length;
const sha256=createHash('sha256').update(payload).digest('hex');
const offset=7;
const prefix=payload.subarray(0,offset);
const rest=payload.subarray(offset);
const range='bytes '+offset+'-'+(size-1)+'/'+size;
const cdn='https://release-assets.githubusercontent.com/fixture';

async function fixture(t,suffix='macos-x64.dmg') {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'cognix-transfer-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const name='CogniX-0.50.0-'+suffix;
  const url='https://github.com/linmumu009/CogniX/releases/download/v0.50.0/'+name;
  const target={size,sha256,name,url};
  const file=path.join(directory,name+'.'+sha256+'.part');
  const updates=[];
  const run=options=>transferFile({directory,target,progress:s=>updates.push(s),...options});
  return {run,directory,file,target,updates};
}

function partial(headers={}) {
  return new Response(rest,{status:206,headers:{'Content-Range':range,...headers}});
}

test('online release check compares bounded suffixes and never reads a full response',async t=>{
  const {resumeSample}=require('../scripts/verify-update-sources.cjs');
  const {target}=await fixture(t);
  const asset={size:4096,name:target.name,browser_download_url:target.url};
  const suffix=Buffer.alloc(1024,7);
  const headers={'content-range':'bytes 3072-4095/4096','content-length':'1024'};
  for (const mirror of [false,true]) {
    const sample=await resumeSample(async (url,init)=>{
      assert.equal(init.headers.Range,'bytes=3072-');
      assert.equal(url,mirror ? 'https://cognixdesk.com/downloads/0.50.0/'+asset.name : target.url);
      return new Response(suffix,{status:206,headers});
    },asset,mirror);
    assert.deepEqual(sample,suffix);
  }
  let cancelled=false,pulled=false;
  const full=new ReadableStream({pull(controller){pulled=true;controller.close();},cancel(){cancelled=true;}},{highWaterMark:0});
  await assert.rejects(resumeSample(async()=>new Response(full),asset,true),/Range not honored/);
  assert.equal(cancelled,true);
  assert.equal(pulled,false);
  for (const [body,overrides] of [[Buffer.alloc(1023),{}],[Buffer.alloc(1025),{}],
    [suffix,{'content-range':'bytes 0-1023/4096'}],[suffix,{'content-encoding':'gzip'}]])
    await assert.rejects(resumeSample(async()=>new Response(body,{status:206,headers:{...headers,...overrides}}),asset,false));
});

test('all four package formats resume after cancellation and only request the missing bytes from the CDN',async t=>{
  const requests=[];
  const server=http.createServer((request,response)=>{
    requests.push(request.headers.range);
    response.writeHead(206,{'Content-Range':range,'Content-Length':rest.length});
    response.end(rest);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  for (const suffix of ['win-x64-setup.exe','win-x64.zip','macos-arm64.dmg','macos-x64.dmg']) {
    const f=await fixture(t,suffix);
    const controller=new AbortController();
    const interrupted=new ReadableStream({start(stream){stream.enqueue(prefix);}});
    await assert.rejects(f.run({signal:controller.signal,fetchImpl:()=>new Response(interrupted),
      progress:()=>controller.abort()}),{name:'AbortError'});
    assert.deepEqual(await fs.readFile(f.file),prefix);
    const result=await f.run({fetchImpl:(url,init)=>{
      assert.equal(init.credentials,'omit');
      assert.equal(init.redirect,'manual');
      assert.equal(init.headers.Range,'bytes='+offset+'-');
      if (url===f.target.url) return Response.redirect(cdn);
      assert.equal(url,cdn);
      return fetch('http://127.0.0.1:'+server.address().port,init);
    }});
    assert.equal(result,f.file);
    assert.deepEqual(f.updates.at(-1),{received:size,downloadedBytes:rest.length,resumedBytes:offset});
    assert.deepEqual(await fs.readFile(result),payload);
    await fs.rename(result,path.join(f.directory,f.target.name));
  }
  assert.deepEqual(requests,Array(4).fill('bytes='+offset+'-'));
});

test('stream and request failures retain the partial, but a missing asset allows fallback',async t=>{
  const f=await fixture(t);
  let stream;
  const body=new ReadableStream({start(c){stream=c;stream.enqueue(prefix);}});
  await assert.rejects(f.run({fetchImpl:()=>new Response(body),progress:()=>stream.error(Error('offline'))}),{code:'offline'});
  await assert.rejects(f.run({fetchImpl:()=>{throw Error('offline');}}),{code:'offline'});
  await assert.rejects(f.run({fetchImpl:()=>new Response(null,{status:404})}),{code:'download'});
  assert.deepEqual(await fs.readFile(f.file),prefix);
  await f.run({fetchImpl:()=>partial()});
  assert.deepEqual(await fs.readFile(f.file),payload);
});

test('a 200 response to Range replaces the prefix without appending or requesting the bytes again',async t=>{
  const f=await fixture(t);
  await fs.writeFile(f.file,prefix);
  let count=0;
  await f.run({fetchImpl:()=>{count++;return new Response(payload);}});
  assert.equal(count,1);
  assert.deepEqual(f.updates.at(-1),{received:size,downloadedBytes:size,resumedBytes:0});
  assert.deepEqual(await fs.readFile(f.file),payload);
});

test('invalid range, length, encoding or 416 cannot be spliced into a cached package',async t=>{
  const f=await fixture(t);
  for (const response of [new Response(null,{status:416}),new Response(rest,{status:206}),
    partial({'Content-Range':'bytes 0-'+(size-1)+'/'+size}),
    partial({'Content-Range':range+'0'}),partial({'Content-Range':range.replace('-'+(size-1),'-'+size)}),
    partial({'Content-Length':String(size)}),partial({'Content-Encoding':'gzip'})]) {
    await fs.writeFile(f.file,prefix);
    const attempts=[];
    await f.run({fetchImpl:(_,init)=>{
      attempts.push(init.headers.Range);
      return attempts.length===1 ? response : new Response(payload);
    }});
    assert.deepEqual(attempts,['bytes='+offset+'-',undefined]);
    assert.deepEqual(await fs.readFile(f.file),payload);
  }
});

test('a complete checkpoint is verified offline and a corrupt prefix costs at most one additional full request',async t=>{
  const f=await fixture(t);
  await fs.writeFile(f.file,payload);
  let verified=0;
  await f.run({fetchImpl:assert.fail,verifying:()=>verified++});
  assert.equal(verified,1);
  assert.deepEqual(f.updates.at(-1),{received:size,downloadedBytes:0,resumedBytes:size});
  await fs.writeFile(f.file,Buffer.alloc(offset));
  const requests=[];
  await f.run({fetchImpl:(_,init)=>{
    requests.push(init.headers.Range);
    return init.headers.Range ? partial() : new Response(payload);
  }});
  assert.deepEqual(requests,['bytes='+offset+'-',undefined]);
  assert.deepEqual(f.updates.at(-1),{received:size,downloadedBytes:size+rest.length,resumedBytes:0});
  assert.deepEqual(await fs.readFile(f.file),payload);
});

test('reject invalid full responses and digest mismatches without leaving poisoned checkpoints',async t=>{
  const f=await fixture(t);
  for (const response of [partial(),new Response(null),new Response(prefix),new Response(Buffer.alloc(size)),
    new Response(Buffer.alloc(size+1)),new Response(payload,{headers:{'Content-Length':String(offset)}})]) {
    await assert.rejects(f.run({fetchImpl:()=>response}),{code:'integrity'});
    assert.deepEqual(await fs.readdir(f.directory),[]);
  }
});

test('unsafe paths, link aliases, changed cache locations and untrusted redirects are not reused',async t=>{
  const f=await fixture(t);
  for (const target of [{name:'../test'},{name:'path\\escape'},{name:'file:stream'},{sha256:'../evil'},
    {url:'http://github.com/insecure'},{url:'https://example.com/payload'}])
    await assert.rejects(f.run({target:{...f.target,...target},fetchImpl:assert.fail}),{code:'invalid'});
  for (const url of ['http://release-assets.githubusercontent.com/file','https://example.com/file','https://github.com/file'])
    await assert.rejects(f.run({fetchImpl:()=>Response.redirect(url)}),{code:'invalid'});
  const outside=path.join(f.directory,'other');
  await fs.writeFile(outside,payload);
  await fs.link(outside,f.file);
  await assert.rejects(f.run({fetchImpl:assert.fail}),{code:'manual'});
  await assert.rejects(verifyFile(f.file,f.target),{code:'manual'});
  await fs.unlink(f.file);
  const junction=path.join(f.directory,'junction');
  const other=await fixture(t);
  await fs.symlink(other.directory,junction,process.platform==='win32'?'junction':'dir');
  await assert.rejects(f.run({directory:junction,fetchImpl:assert.fail}),{code:'manual'});
  let valid=true;
  await assert.rejects(f.run({fetchImpl:()=>{valid=false;return new Response(payload);},
    validateCache:()=>{if (!valid) throw Error('offline cache');}}),/offline cache/);
  assert.deepEqual(await fs.readFile(outside),payload);
  assert.deepEqual(await fs.readdir(other.directory),[]);
});
