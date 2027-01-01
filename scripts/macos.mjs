import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createReadStream,createWriteStream,existsSync} from 'node:fs';
import {chmod,cp,mkdir,mkdtemp,readFile,readdir,realpath,rename,rm,symlink,writeFile,open} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {pipeline} from 'node:stream/promises';
import {copyAppPayload} from './app-payload.mjs';
import {distributionHarnesses,copyPreparedHarnesses,preparedHarnessFolder} from './harness-bundle.mjs';
import macArchive from '../desktop/client-mac-archive.cjs';

const root = fileURLToPath(new URL('../',import.meta.url));
const build = path.join(root,'build');
const dist = path.join(root,'dist');
const arch = process.arch;
const electron = '45.6.0';
const electronDigest = {
  arm64:'991f1fd0f39a7583f5699db441b706972b9dc8a7bfebf729f0ce1de8e4f49a41',
  x64:'46449a1acf41cb4e42a6439007051af20217df58c71db7edd502f2f749ddffa4',
};

function run(file,args,options={}) {
  const result = spawnSync(file,args,{cwd:root,stdio:'inherit',...options});
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(path.basename(file)+' exited with '+(result.status ?? result.signal));
}

async function electronApp() {
  const cache = path.join(build,'electron-'+electron+'-darwin-'+arch);
  const app = path.join(cache,'Electron.app');
  if (existsSync(path.join(app,'Contents','MacOS','Electron'))) return app;
  await mkdir(build,{recursive:true});
  const stage = await mkdtemp(path.join(build,'electron-macos-'));
  try {
    const name = 'electron-v'+electron+'-darwin-'+arch+'.zip';
    const archive = process.env.COGNIX_ELECTRON_ZIP || path.join(stage,name);
    if (!process.env.COGNIX_ELECTRON_ZIP) {
      const response = await fetch('https://github.com/electron/electron/releases/download/v'+electron+'/'+name,
        {signal:AbortSignal.timeout(180000)});
      if (!response.ok) throw new Error('Electron download failed: HTTP '+response.status);
      await pipeline(response.body,createWriteStream(archive,{flags:'wx'}));
    }
    const sha = createHash('sha256');
    for await (const chunk of createReadStream(archive)) sha.update(chunk);
    if (sha.digest('hex') !== electronDigest[arch]) throw new Error('macOS Electron archive SHA-256 mismatch.');
    const extracted = path.join(stage,'runtime');
    run('/usr/bin/ditto',['-x','-k',archive,extracted]);
    await rename(extracted,cache);
    return app;
  } finally { await rm(stage,{recursive:true,force:true}); }
}

function plist(filename,values) {
  for (const [key,value] of Object.entries(values)) {
    const tool = '/usr/libexec/PlistBuddy';
    const exists = spawnSync(tool,['-c','Print :'+key,filename],{stdio:'ignore'}).status === 0;
    run('/usr/bin/plutil',[exists ? '-replace' : '-insert',key,'-string',value,filename]);
  }
}

async function rebrand(app,version) {
  const contents = path.join(app,'Contents');
  const helpers = path.join(contents,'Frameworks');
  await rename(path.join(contents,'MacOS','Electron'),path.join(contents,'MacOS','CogniX'));
  plist(path.join(contents,'Info.plist'),{CFBundleIdentifier:'com.cognix.workspace',
    NSMicrophoneUsageDescription:'CogniX uses your microphone for dictation and voice conversations you start.',
    CFBundleExecutable:'CogniX',CFBundleDisplayName:'CogniX',CFBundleName:'CogniX',
    CFBundleVersion:version,CFBundleShortVersionString:version});
  for (const helper of await readdir(helpers)) {
    if (!/^Electron Helper(?: \(.+\))?\.app$/.test(helper)) continue;
    const name = helper.match(/\(([^)]+)\)/)?.[1];
    const original = path.basename(helper,'.app');
    const executable = original.replace(/^Electron/,'CogniX');
    const bundle = path.join(helpers,helper);
    const programs = path.join(bundle,'Contents','MacOS');
    await rename(path.join(programs,original),path.join(programs,executable));
    plist(path.join(bundle,'Contents','Info.plist'),{
      CFBundleExecutable:executable,CFBundleName:executable,CFBundleDisplayName:executable,
      CFBundleIdentifier:'com.cognix.workspace.helper'+(name ? '.'+name.toLowerCase() : ''),
    });
    await rename(bundle,path.join(helpers,executable+'.app'));
  }
  const icon = path.join(root,'renderer','brand','01','app-icon.icns');
  await cp(icon,path.join(contents,'Resources','electron.icns'));
}

async function signResources(resources) {
  // Electron helpers are signed with the app below. Verify separately that
  // the bundled CLI executables and native Node modules also carry a signature.
  for (const item of await readdir(resources,{recursive:true,withFileTypes:true})) {
    if (!item.isFile()) continue;
    const filename = path.join(item.parentPath,item.name);
    const handle = await open(filename,'r');
    const bytes = Buffer.alloc(4);
    let count;
    try {({bytesRead:count} = await handle.read(bytes));} finally {await handle.close();}
    if (count !== 4) continue;
    const magic = bytes.readUInt32BE();
    // Mach-O and fat Mach-O headers. CAFEBABE also marks Java class files.
    if (![0xfeedface,0xcefaedfe,0xfeedfacf,0xcffaedfe,0xcafebabe,0xbebafeca,0xcafebabf,0xbfbafeca].includes(magic) ||
        filename.endsWith('.class')) continue;
    // node-pty 1.1.0 publishes its macOS spawn-helper without execute permission.
    if (item.name === 'spawn-helper') await chmod(filename,0o755);
    run('/usr/bin/codesign',['--force','--sign','-',filename]);
  }
}

async function verifyBundleLinks(app) {
  const bundle = await realpath(app);
  for (const item of await readdir(bundle,{recursive:true,withFileTypes:true})) {
    if (!item.isSymbolicLink()) continue;
    const link = path.join(item.parentPath,item.name);
    const target = await realpath(link);
    if (!target.startsWith(bundle+path.sep)) throw new Error('App bundle links to an external file: '+link);
  }
}

async function packageMac(runtime) {
  const appInfo = JSON.parse(await readFile(path.join(root,'package.json'),'utf8'));
  const harnesses = path.join(build,preparedHarnessFolder('darwin'));
  const bundled = await distributionHarnesses(harnesses,process.argv.includes('--offline') ? ['--offline'] : []);
  await mkdir(dist,{recursive:true});
  const stage = await mkdtemp(path.join(dist,'.mac-staging-'));
  try {
    const app = path.join(stage,'CogniX.app');
    run('/usr/bin/ditto',[runtime,app]);
    await rebrand(app,appInfo.version);
    const resources = path.join(app,'Contents','Resources');
    // The upstream zip places both notices beside Electron.app, outside the ditto copy.
    for (const file of ['LICENSE','LICENSES.chromium.html'])
      await cp(path.join(path.dirname(runtime),file),path.join(resources,file));
    await copyAppPayload(root,path.join(resources,'app'),appInfo);
    await mkdir(path.join(resources,'bin'));
    await cp(path.join(root,'native','target','release','cognix-bridge'),path.join(resources,'bin','cognix-bridge'));
    const destination = path.join(resources,'harnesses');
    await copyPreparedHarnesses(harnesses,destination,bundled);
    if (bundled.length) {
      for (const file of ['node','NODE-LICENSE.txt']) await cp(path.join(harnesses,file),path.join(destination,file));
    } else {
      await writeFile(path.join(destination,'.on-demand'),'');
      await cp(await realpath(process.execPath),path.join(destination,'node'));
      const license = path.resolve(path.dirname(process.execPath),'../LICENSE');
      if (existsSync(license)) await cp(license,path.join(destination,'NODE-LICENSE.txt'));
      else {
        const response = await fetch('https://raw.githubusercontent.com/nodejs/node/'+process.version+'/LICENSE',
          {redirect:'error',signal:AbortSignal.timeout(30000)});
        if (!response.ok) throw new Error('Missing Node license for '+process.version);
        await writeFile(path.join(destination,'NODE-LICENSE.txt'),await response.text());
      }
    }
    await writeFile(path.join(resources,'distribution.json'),JSON.stringify({
      product:'CogniX',version:appInfo.version,electron,platform:'darwin-'+arch,harnesses:bundled,
    },null,2)+'\n');
    await verifyBundleLinks(app);
    await signResources(resources);
    run('/usr/bin/codesign',['--force','--deep','--verbose=3','--sign','-',app]);
    run('/usr/bin/codesign',['--verify','--deep','--strict','--verbose=4',app]);
    await symlink('/Applications',path.join(stage,'Applications'));
    const name = 'CogniX-'+appInfo.version+'-macos-'+arch+(bundled.length ? '-offline' : '')+'.dmg';
    const output = path.join(dist,name);
    run('/usr/bin/hdiutil',['create','-ov','-volname','CogniX','-srcfolder',stage,'-format','UDZO',output]);
    console.log(output);
    if (!bundled.length) {
      // Derive the ZIP from the completed DMG. This matches the exact file
      // metadata seen when a client later converts this cached image.
      const zip=name.replace(/\.dmg$/,'.zip');
      const sha=createHash('sha256');
      for await (const chunk of createReadStream(output)) sha.update(chunk);
      await macArchive.migrateMacBase({dmg:output,dmgSha256:sha.digest('hex'),arch,
        version:appInfo.version,output:path.join(stage,zip)});
      await rename(path.join(stage,zip),path.join(dist,zip));
      console.log(path.join(dist,zip));
    }
  } finally { await rm(stage,{recursive:true,force:true}); }
}

try {
  if (process.platform !== 'darwin' || !Object.hasOwn(electronDigest,arch))
    throw new Error('Build macOS packages on a native macOS arm64 or x64 host.');
  const command = process.argv[2];
  if (!['start','runtime','package'].includes(command)) throw new Error('Usage: node scripts/macos.mjs start | runtime | package');
  const app = await electronApp();
  if (command === 'start') {
    const helper = path.join(root,'node_modules','node-pty','prebuilds','darwin-'+arch,'spawn-helper');
    if (existsSync(helper)) await chmod(helper,0o755);
    run(path.join(app,'Contents','MacOS','Electron'),[root,...process.argv.slice(3)]);
  } else if (command === 'package') await packageMac(app);
  else console.log(app);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
