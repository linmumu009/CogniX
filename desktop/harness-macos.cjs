'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {claudeNpmAsset} = require('./harness-publishers.cjs');
const {ReleaseUnavailable,fetchRelease,transportFailure} = require('./harness-network.cjs');
const {createReadStream,createWriteStream} = require('node:fs');
const {pipeline} = require('node:stream/promises');
const {execFile,spawn} = require('node:child_process');
const {promisify} = require('node:util');
const {once} = require('node:events');
const {compareVersion,sameExternal,releases} = require('./harness-updates.cjs');
const exec = promisify(execFile);

async function download(asset,file,report) {
  const limit = 512*1024*1024;
  report({phase:'download',received:0,total:0});
  const response = await fetchRelease(asset.url,{signal:AbortSignal.timeout(480000),headers:{'User-Agent':'CogniX-Desktop'}});
  const total = Number(response.headers.get('content-length') || 0);
  if (!response.ok || !Number.isSafeInteger(total) || total<0 || total>limit) {
    await response.body?.cancel();
    if (!response.ok) throw new ReleaseUnavailable('无法下载 '+new URL(asset.url).hostname+' 的官方 CLI（HTTP '+response.status+'）。');
    throw new Error('官方 CLI 文件大小超出范围。');
  }
  const hash = createHash(asset.algorithm.toLowerCase());
  let received=0, last=0;
  await pipeline(response.body,async function* (input) {
    for await (const chunk of input) {
      received+=chunk.length;
      if (received>limit || (total && received>total)) throw new Error('CLI 下载大小超出范围。');
      if (Date.now()-last>200 || received===total) {
        last=Date.now();
        report({phase:'download',received,total});
      }
      hash.update(chunk);
      yield chunk;
    }
  },createWriteStream(file,{flags:'wx'})).catch(error=>{
    if (error instanceof TypeError || ['TimeoutError','AbortError'].includes(error.name)) throw transportFailure(asset.url,error);
    throw error;
  });
  report({phase:'verifying'});
  if (!received || (total && received!==total) || hash.digest('hex')!==asset.digest)
    throw new Error('官方 CLI 校验失败，已丢弃本次下载。');
}

async function fetchRuntime(id,asset,file,report) {
  try {
    await download(asset,file,report);
    return {file,asset};
  } catch (error) {
    if (id!=='claude' || asset.claudeArchive || !(error instanceof ReleaseUnavailable)) throw error;
    const alternate=await claudeNpmAsset(asset.version);
    alternate.binarySha256=asset.digest;
    const archive=file+'.tgz';
    await download(alternate,archive,report);
    return {file:archive,asset:alternate};
  }
}

function runtimeEntry(id,arch=process.arch) {
  const suffix=process.platform==='win32'?'.exe':'';
  if (id!=='deepseek') return id+suffix;
  const target=suffix?'win-x64':'macos-'+arch;
  return 'deepseek_harness_runtime/runtime/deepseek-harness-sdk-runtime-'+target+suffix;
}

// Also used on Windows for digest-verified native releases. Never run a
// system package manager or an upstream self-updater.
async function unpack(id,archive,dir,arch=process.arch,tar=process.platform==='win32'?
  path.join(process.env.SystemRoot,'System32','tar.exe'):'/usr/bin/tar',asset={}) {
  if (id==='claude' && !asset.claudeArchive) {
    const file=path.join(dir,runtimeEntry(id));
    await fs.rename(archive,file);
    if (process.platform!=='win32') await fs.chmod(file,0o755);
    return;
  }
  const zfiles=['glm/zcode.cjs','config/provider/zcode-builtin.json','THIRD-PARTY-NOTICES.md'];
  const prefix='ZCode.app/Contents/Resources/';
  const files=id==='zcode' ? zfiles.map(name=>prefix+name) : id==='claude' ? ['package/'+runtimeEntry(id)] : [];
  // Skip example symlinks pointing at the publisher's build machine.
  const filters=id==='stepcode' ? ['--exclude','step/examples/extensions/*/node_modules'] : [];
  const options={cwd:dir,env:{PATH:'/usr/bin:/bin',LC_ALL:'C',COPYFILE_DISABLE:'1'},timeout:120000,maxBuffer:16*1024*1024,windowsHide:true};
  if (process.platform==='win32') options.env={SystemRoot:process.env.SystemRoot,LC_ALL:'C'};
  const run=(mode,...args)=>exec(tar,[mode,archive,...filters,...args,...files],options);
  const {stdout}=await run('-tf');
  const names=stdout.trimEnd().split(/\r?\n/);
  if (names.some(name=>!name || name.includes(':') || name.startsWith('/') || name.includes('\\') || name.split('/').includes('..')))
    throw new Error('官方 CLI 压缩包包含无效的路径。');
  const listing=(await run('-tvf')).stdout.trimEnd().split(/\r?\n/);
  let size=0;
  for (const row of listing) {
    const match=/^[-d]\S+\s+\d+\s+\S+\s+\S+\s+(\d+)\s/.exec(row);
    if (!match || (size+=Number(match[1]))>3*1024**3) throw new Error('不支持此 CLI 压缩包的文件类型或大小。');
  }
  if (id==='claude' && (names.length!==1 || names[0]!==files[0] || listing.length!==1 || !listing[0].startsWith('-')))
    throw new Error('Claude Code 安装包缺少当前平台的程序。');
  await run('-xf','-C',dir);
  if (id==='claude') {
    const binary=path.join(dir,files[0]);
    if (asset.binarySha256) {
      const hash=createHash('sha256');
      for await (const data of createReadStream(binary)) hash.update(data);
      if (hash.digest('hex')!==asset.binarySha256) throw new Error('Claude Code 程序校验失败，已丢弃本次下载。');
    }
    if (process.platform!=='win32') await fs.chmod(binary,0o755);
    await fs.rename(binary,path.join(dir,runtimeEntry(id)));
    await fs.rmdir(path.join(dir,'package'));
    return;
  }
  if (id==='deepseek') {
    const main=runtimeEntry(id,arch), win=process.platform==='win32';
    const files=[main,win?main.replace('.exe','-rg.exe'):main+'-rg'];
    if (!win) files.push(main+'-spawn-helper');
    for (const name of files) {
      if (!names.includes(name)) throw new Error('DeepSeek Harness 缺少当前平台的运行组件。');
      if (!win) await fs.chmod(path.join(dir,name),0o755);
    }
    return;
  }
  if (id==='zcode') {
    await fs.rename(path.join(dir,prefix),path.join(dir,'resources'));
    await fs.rmdir(path.join(dir,'ZCode.app','Contents'));
    await fs.rmdir(path.join(dir,'ZCode.app'));
    return;
  }
  if (id==='gemini') {
    if (!names.includes('gemini.js')) throw new Error('缺少 Gemini CLI 入口。');
    await fs.writeFile(path.join(dir,'launch.cjs'),[
      "const file = require('node:path').join(__dirname,'gemini.js');",
      "process.argv[1] = file;",
      "import(require('node:url').pathToFileURL(file).href);",
    ].join('\n'),{flag:'wx'});
    return;
  }
  const vendor='package/vendor/'+(arch==='arm64'?'aarch64':'x86_64')+'-apple-darwin/';
  const entry={codex:[vendor+'bin/codex',vendor+'codex/codex'],qwen:['qwen','qwen-code/bin/qwen'],
    stepcode:['step/step'],antigravity:['antigravity']}[id].find(name=>names.includes(name) || names.includes('./'+name));
  if (!entry) throw new Error('未找到 '+id+' 的 macOS 入口。');
  await fs.chmod(path.join(dir,entry),0o755);
  if (entry!==id) {
    // These are fixed paths, never commands taken from the downloaded manifest.
    await fs.writeFile(path.join(dir,id),'#!/bin/sh\nexec "$(dirname "$0")/'+entry+'" "$@"\n',{mode:0o755,flag:'wx'});
  }
}

async function probe(id,dir,version,home,bundled,official) {
  const node=path.join(bundled,'node');
  const script={gemini:'launch.cjs',zcode:'resources/glm/zcode.cjs'}[id];
  const env={PATH:[bundled,'/usr/bin','/bin','/usr/sbin','/sbin'].join(':'),HOME:home,USERPROFILE:home,TMPDIR:home,
    LANG:'en_US.UTF-8',XDG_CONFIG_HOME:home,XDG_DATA_HOME:home,XDG_CACHE_HOME:home,XDG_STATE_HOME:home,
    CODEX_HOME:home,GEMINI_CLI_HOME:home,QWEN_HOME:home,STEP_CODING_AGENT_DIR:path.join(home,'agent'),
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE:'1',AGY_CLI_DISABLE_AUTO_UPDATE:'true',ZCODE_DATA_BASE_DIR:home,
    ZCODE_BUILTIN_PROVIDER_CONFIG_FILE:path.join(dir,'resources/config/provider/zcode-builtin.json')};
  if (process.platform==='win32') Object.assign(env,{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,
    APPDATA:home,LOCALAPPDATA:home,TEMP:home,TMP:home});
  Object.assign(env,{DSH_HOME:home,DSH_TELEMETRY_MODE:'DISABLED',CLAUDE_CONFIG_DIR:home,DISABLE_AUTOUPDATER:'1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1'});
  const run=async args=>{
    const {stdout,stderr}=await exec(script ? node : path.join(dir,runtimeEntry(id)),script ? [path.join(dir,script),...args] : args,
      {env,cwd:home,windowsHide:true,timeout:30000,maxBuffer:2*1024*1024});
    return stdout+'\n'+stderr;
  };
  if (!version || !(await run(['--version'])).split(/\s+/).some(word=>word===version || word==='v'+version))
    throw new Error(id+' 未通过版本检查。');
  // Channel installs require a real launch and matching version. Protocol support is advisory.
  if (official) return;
  const flags={claude:['stream-json','--resume','--permission-prompts'],deepseek:['--profile','--patch'],codex:['--json','--skip-git-repo-check','resume'],gemini:['stream-json','--resume'],
    qwen:version.startsWith('1.') ? ['--output-format','--resume','--config-dir','--print'] :
      ['--output-format','--resume','--auth-type'],stepcode:['--mode','--session','--provider'],
    antigravity:['acp','login'],zcode:['app-server','login']};
  const help=await run(id==='codex'?['exec','--help']:['--help']);
  if (!flags[id].every(flag=>help.includes(flag)) ||
      (id==='codex' && !(await run(['app-server','--help'])).includes('--listen')))
    throw new Error(id+' 未通过命令兼容性检查。');
}

async function directory(file) {
  try {
    if (!(await fs.lstat(file)).isDirectory()) throw new Error('不能替换链接或非目录的 CLI 安装位置。');
    return true;
  } catch (e) {if (e.code==='ENOENT') return false; throw e;}
}

async function metadata(dir,id) {
  try {
    const data=JSON.parse(await fs.readFile(path.join(dir,'distribution.json'),'utf8'));
    if (data.id===id && typeof data.version==='string') return data;
  } catch { /* A damaged active slot can still be repaired. */ }
}

// Windows may keep a just-probed .exe mapped briefly after process exit.
async function swap(from,to) {
  for (let attempt=0;;attempt++) {
    try { return await fs.rename(from,to); }
    catch (error) {
      if (process.platform!=='win32' || !['EBUSY','EPERM','EACCES'].includes(error.code) || attempt>=12) throw error;
      await new Promise(resolve=>setTimeout(resolve,100+attempt*60));
    }
  }
}

// The same on-disk slots are recognized by Rust discovery on both systems.
// A pending installation is invisible to every new launch until it passes
// the probe again in its final location.
async function transact(root,id,action,asset,fallback,report,prepare,check) {
  if (!Object.hasOwn(releases,id) || !path.isAbsolute(root) || !await directory(root)) throw new Error('无效的安装目录。');
  const active=path.join(root,id), previous=path.join(root,'.previous-'+id), repair=path.join(root,'.repair-'+id);
  const pending='.cognix-pending';
  const stage=await fs.mkdtemp(path.join(root,'.download-'+id+'-'));
  const next=path.join(stage,'app'), home=path.join(stage,'probe');
  let keep=false;
  try {
    await fs.mkdir(home);
    for (const dir of [active,previous,repair]) await directory(dir);
    const interrupted=await fs.lstat(path.join(active,pending)).then(()=>true,e=>{
      if (e.code!=='ENOENT') throw e;
      return false;
    });
    if (interrupted) await swap(active,path.join(stage,'unverified'));
    if (await directory(repair)) {
      if (await directory(active)) await swap(repair,path.join(stage,'stale'));
      else await swap(repair,active);
    }
    if (!await directory(active) && await directory(previous)) {
      await swap(previous,active);
      if (action==='rollback') return;
    }
    const current=await metadata(active,id);
    const rollingBack=action==='rollback';
    const hadActive=await directory(active);
    if (rollingBack && !await directory(previous)) {
      if (!current || !sameExternal(current.externalFallback,fallback))
        throw new Error('未找到可验证的原 CLI，已保留现用版本。');
      await swap(active,path.join(stage,'removed'));
      return;
    }
    let version;
    if (rollingBack) {
      version=(await metadata(previous,id))?.version;
      if (!version) throw new Error('原 CLI 版本记录不可用。');
      await check(previous,version,home);
    } else {
      version=asset.version;
      const cmp=compareVersion(current?.version,version);
      if (asset.channel ? (current?.version || '')!==asset.expectedActive : cmp>0 || (action==='official-update' && cmp===0)) throw new Error('当前版本已变化，请重新检查。');
      await fs.mkdir(next);
      await prepare(next,stage);
      await check(next,version,home);
      const externalFallback=current?.externalFallback || fallback || undefined;
      await fs.writeFile(path.join(next,'distribution.json'),JSON.stringify({id,version,source:asset.url,
        ...(asset.channel && {channel:asset.channel,releaseVersion:asset.releaseVersion}),
        [asset.algorithm.toLowerCase()]:asset.digest,externalFallback}),{flag:'wx'});
      await fs.writeFile(path.join(next,pending),'pending',{flag:'wx'});
    }
    let preserve=rollingBack || (current?.version===version && (!asset.channel ||
      (current.channel===asset.channel && current.releaseVersion===asset.releaseVersion)));
    if (!preserve && hadActive && await directory(previous)) {
      try {await check(active,current?.version,home);} catch {preserve=true;}
    }
    const saved=path.join(stage,'saved'), before=preserve ? repair : previous;
    const from=rollingBack ? previous : next;
    let savedOld=false, moved=false, promoted=false;
    try {
      if (!preserve && await directory(previous)) {await swap(previous,saved);savedOld=true;}
      if (hadActive) {await swap(active,before);moved=true;}
      await swap(from,active);
      promoted=true;
      report({phase:'starting'});
      await check(active,version,home);
      if (!rollingBack) await fs.unlink(path.join(active,pending));
    } catch (error) {
      try {
        if (promoted) await swap(active,from);
        if (moved) await swap(before,active);
        if (savedOld) await swap(saved,previous);
      } catch {
        keep=true;
        throw new Error('未能完成恢复，原 CLI 已保留在 '+root+'。');
      }
      throw error;
    }
    if (preserve && moved) await swap(repair,path.join(stage,'replaced')).catch(()=>{});
  } finally {
    if (!keep) await fs.rm(stage,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
  }
}

async function provisionRuntime(paths,id,action,asset,fallback,report) {
  const root=paths.env.COGNIX_USER_HARNESS_DIR;
  await fs.mkdir(root,{recursive:true,mode:0o700});
  if (!await directory(root)) throw new Error('未找到 CLI 目录。');
  return withRuntimeLock(paths,id,async child=>{
    await transact(root,id,action,asset,fallback,report,async (dir,stage)=>{
      const file=path.join(stage,'archive');
      const actual=await fetchRuntime(id,asset,file,report);
      report({phase:'installing'});
      await unpack(id,actual.file,dir,process.arch,undefined,actual.asset);
      if (id==='qwen' && asset.version.startsWith('1.')) await fs.writeFile(path.join(dir,'.cognix-native-qwen'),'',{flag:'wx'});
    },async (dir,version,home)=>{
      if (child.exitCode!==null || child.signalCode) throw new Error('CLI 维护锁已释放，请重试。');
      const official=(await metadata(dir,id))?.channel || (action==='official-update' && version===asset.version);
      await probe(id,dir,version,home,paths.env.COGNIX_HARNESS_DIR,official);
    });
  });
}

async function withRuntimeLock(paths,id,work) {
  const flags=id ? ['--harness',id] : ['--all'];
  const child=spawn(paths.executable,['maintenance-lock',...flags],{env:paths.env,windowsHide:true,stdio:['pipe','pipe','ignore']});
  const closed=once(child,'close');
  child.stdin.on('error',()=>{});
  try {
    const ready=await Promise.race([once(child.stdout,'data').then(([data])=>data.toString().trim()),closed.then(()=>'')]);
    if (ready!=='ready') throw new Error('此 CLI 正在使用中。请关闭它的官方登录窗口，或等其他维护操作结束后重试。');
    return await work(child);
  } finally {
    child.stdin.end();
    await closed;
  }
}

module.exports={withRuntimeLock,provisionRuntime,transact,download,unpack,fetchRuntime};
