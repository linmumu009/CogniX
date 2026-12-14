import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createReadStream,createWriteStream,existsSync} from 'node:fs';
import {cp,mkdir,mkdtemp,rename,rm,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';

const release = createRequire(import.meta.url)('../desktop/qwen-preview-release.json');
const tag = 'v'+release.version;
const repo = 'QwenLM/qwen-code';

async function acquire(url,file,expected,scratch) {
  const name = path.join(scratch,path.basename(file));
  const cached = existsSync(file);
  if (!cached) {
    const response = await fetch(url,{signal:AbortSignal.timeout(120000)});
    if (!response.ok) throw new Error('Qwen Code preview download failed: HTTP '+response.status);
    await pipeline(response.body,createWriteStream(name,{flags:'wx'}));
  }
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(cached ? file : name)) hash.update(chunk);
  if (hash.digest('hex') !== expected) throw new Error('Qwen Code preview checksum mismatch for '+path.basename(file));
  if (!cached) await rename(name,file);
}

export async function bundleQwenPreview(build,destination) {
  const cache = path.join(build,'qwen-preview-'+release.version);
  await mkdir(cache,{recursive:true});
  const scratch = await mkdtemp(path.join(cache,'stage-'));
  try {
    const archive = path.join(cache,release.archive);
    const source = 'https://github.com/'+repo+'/releases/download/'+tag+'/'+release.archive;
    await acquire(source,archive,release.sha256,scratch);
    const probe = path.join(scratch,'profile');
    await mkdir(probe);
    await mkdir(destination,{recursive:true});
    execFileSync('tar.exe',['-xf',archive,'-C',destination,'qwen.exe']);
    const actual = execFileSync(path.join(destination,'qwen.exe'),['--config-dir',probe,'--version'],{
      encoding:'utf8',windowsHide:true,timeout:20000,
      env:{...process.env,HOME:probe,USERPROFILE:probe,APPDATA:probe,LOCALAPPDATA:probe},
    }).trim();
    if (actual !== release.version) throw new Error('Unexpected Qwen Code preview version: '+actual);
    for (const [name,digest] of Object.entries(release.notices)) {
      const file = path.join(cache,name);
      await acquire('https://raw.githubusercontent.com/'+repo+'/'+tag+'/'+name,file,digest,scratch);
      await cp(file,path.join(destination,name));
    }
    const item = {id:'qwen',version:actual,source,sha256:release.sha256};
    await writeFile(path.join(destination,'distribution.json'),JSON.stringify(item,null,2)+'\n');
    return item;
  } finally { await rm(scratch,{recursive:true,force:true,maxRetries:3}); }
}
