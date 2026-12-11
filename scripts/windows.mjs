import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import {bundledHarnessIds, preparedHarnesses, copyPreparedHarnesses} from './harness-bundle.mjs';
import {copyElectronRuntime,copyHarnessNode} from './windows-runtime.mjs';

// Digest shown alongside the official v45.6.0 release asset on GitHub.
const electronVersion = '45.6.0';
const expected = 'db3d574a51ccedc5b113002b364a9f5d89def2764dc42f9c3bbcf4fb49759ce9';
const archiveName = `electron-v${electronVersion}-win32-x64.zip`;
const root = fileURLToPath(new URL('../', import.meta.url));
const build = path.join(root, 'build');
const dist = path.join(root, 'dist');
const {brandIcon} = createRequire(import.meta.url)('../desktop/brand.cjs');
const developmentPrefix = 'CogniX-dev-';

function run(file, args, options = {}) {
  const result = spawnSync(file, args, { stdio: 'inherit', cwd: root, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${path.basename(file)} exited with ${result.status ?? result.signal}`);
}

async function writeCogniXExecutable(source,destination,iconData) {
  const {Data, NtExecutable, NtExecutableResource, Resource} = await import('resedit');
  const exe = NtExecutable.from(await readFile(source));
  const resources = NtExecutableResource.from(exe);
  const [group,...otherGroups] = Resource.IconGroupEntry.fromEntries(resources.entries);
  if (!group || otherGroups.length) throw new Error('Unexpected icon groups in the Electron runtime.');
  const icon = Data.IconFile.from(iconData);
  Resource.IconGroupEntry.replaceIconsForResource(resources.entries,group.id,group.lang,icon.icons.map(item => item.data));
  for (const version of Resource.VersionInfo.fromEntries(resources.entries)) {
    for (const language of version.getAllLanguagesForStringValues()) version.setStringValues(language,{
      FileDescription:'CogniX',ProductName:'CogniX',InternalName:'CogniX',OriginalFilename:'CogniX.exe',
    });
    version.outputToResourceEntries(resources.entries);
  }
  resources.outputResource(exe);
  await writeFile(destination,Buffer.from(exe.generate()));
}

async function developmentExecutable(runtime) {
  const icon = await readFile(brandIcon());
  const key = createHash('sha256').update(icon).digest('hex').slice(0,12);
  const exe = path.join(runtime,developmentPrefix+key+'.exe');
  if (existsSync(exe)) return exe;
  const temp = exe+'.'+process.pid+'.tmp';
  try {
    await writeCogniXExecutable(path.join(runtime,'electron.exe'),temp,icon);
    try {await rename(temp,exe);}
    catch (error) {if (!existsSync(exe)) throw error;}
  } finally {await rm(temp,{force:true});}
  return exe;
}

async function acquireRuntime() {
  const runtime = path.join(build, `electron-${electronVersion}`);
  if (existsSync(path.join(runtime, 'electron.exe')) &&
      (await readFile(path.join(runtime, 'version'), 'utf8')).trim().replace(/^v/, '') === electronVersion) return runtime;
  await mkdir(build, { recursive: true });
  const temp = await mkdtemp(path.join(build, 'electron-download-'));
  const archive = process.env.COGNIX_ELECTRON_ZIP || path.join(temp, archiveName);
  if (!process.env.COGNIX_ELECTRON_ZIP) {
    const url = `https://github.com/electron/electron/releases/download/v${electronVersion}/${archiveName}`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Electron download failed: HTTP ${response.status}`);
    await pipeline(response.body, createWriteStream(archive, { flags: 'wx' }));
  }
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(archive)) hash.update(chunk);
  if (hash.digest('hex') !== expected) throw new Error('Electron archive SHA-256 does not match the official release.');
  const extracted = path.join(temp, 'runtime');
  await mkdir(extracted);
  run('tar.exe', ['-xf', archive, '-C', extracted]);
  await rename(extracted, runtime);
  return runtime;
}

function installerCompiler() {
  const configured = process.env.COGNIX_ISCC;
  if (configured) {
    const compiler = path.resolve(configured);
    if (!existsSync(compiler)) throw new Error('COGNIX_ISCC must point to Inno Setup’s ISCC.exe.');
    return compiler;
  }
  const programs = [...new Set([process.env['ProgramFiles(x86)'],process.env.ProgramFiles].filter(Boolean))];
  const directories = [...(process.env.PATH || '').split(path.delimiter).map(dir => dir.replace(/^"|"$/g,'')),
    ...programs.flatMap(dir => ['Inno Setup 6','Inno Setup 7'].map(name => path.join(dir,name)))];
  const compiler = directories.filter(Boolean).map(dir => path.join(dir,'ISCC.exe')).find(existsSync);
  if (!compiler) throw new Error('Install Inno Setup 6 or later, or set COGNIX_ISCC to ISCC.exe. npm run package:win builds only the ZIP.');
  return compiler;
}

async function installerTranslation() {
  const directory = path.join(build,'tools','inno-6.7.4');
  const filename = path.join(directory,'ChineseSimplified.isl');
  if (!existsSync(filename)) {
    const url = 'https://raw.githubusercontent.com/jrsoftware/issrc/is-6_7_4/Files/Languages/Unofficial/ChineseSimplified.isl';
    const response = await fetch(url);
    if (!response.ok) throw new Error('Inno Setup translation download failed: HTTP ' + response.status);
    const bytes = Buffer.from(await response.arrayBuffer());
    verify(bytes);
    await mkdir(directory,{recursive:true});
    await writeFile(filename,bytes);
  }
  verify(await readFile(filename));
  return filename;

  function verify(bytes) {
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (digest !== '7d544b9bb1d142cfa11f2e5d3cc8abe2e55f8e066c5124e3772675aa236e1278')
      throw new Error('Inno Setup translation SHA-256 does not match the pinned file.');
  }
}

async function packageApp(runtime, systemOnly, allowPartial, compiler) {
  const appInfo = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const sourceHarnesses = path.join(build, 'harnesses');
  if (!systemOnly && !existsSync(sourceHarnesses)) throw new Error('Prepare the CLI distributions with npm run bundle:harnesses first.');
  const bundled = systemOnly ? [] : await preparedHarnesses(sourceHarnesses,allowPartial);
  await mkdir(dist, { recursive: true });
  const staging = await mkdtemp(path.join(dist, '.staging-'));
  const resources = path.join(staging, 'resources');
  const app = path.join(resources, 'app');
  await copyElectronRuntime(runtime,staging);
  await mkdir(app, { recursive: true });
  for (const folder of ['renderer', 'desktop']) {
    await cp(path.join(root, folder), path.join(app, folder), { recursive: true, filter: f => !f.endsWith('.test.cjs') });
  }
  const shared = path.join('build','shared');
  await mkdir(path.join(app,shared),{recursive:true});
  for (const file of ['model-capabilities.js','desktop-ipc.js'])
    await cp(path.join(root,shared,file),path.join(app,shared,file));
  // Copy the locked production dependency tree, including package license files.
  const lock = JSON.parse(await readFile(path.join(root, 'package-lock.json'), 'utf8'));
  for (const [location, entry] of Object.entries(lock.packages)) {
    // Text extraction does not use optional native canvas packages.
    if (!location || entry.dev || entry.optional) continue;
    const source = path.join(root, location);
    const installed = JSON.parse(await readFile(path.join(source, 'package.json'), 'utf8'));
    if (installed.version !== entry.version) throw new Error('Run npm ci before packaging: ' + location);
    await cp(source, path.join(app, location), {
      recursive:true, filter:file => {
        if (file === source) return true;
        if (path.basename(file) === 'node_modules') return false;
        if (location !== 'node_modules/node-pty') return true;
        const rel = path.relative(source,file).split(path.sep);
        return !file.endsWith('.pdb') && (rel[0] !== 'prebuilds' || !rel[1] || rel[1] === 'win32-x64');
      },
    });
  }
  // Embedded and standard CJK fonts can reference Adobe CMaps by name.
  // Keep these lookups offline in the portable app, including the asset licenses.
  for (const asset of ['cmaps', 'standard_fonts', 'LICENSE']) {
    await cp(path.join(root, 'node_modules', 'pdfjs-assets', asset), path.join(app, 'pdf-assets', asset), {recursive:true});
  }
  await mkdir(path.join(app, 'native'));
  for (const file of ['events.cjs','turn-usage.cjs'])
    await cp(path.join(root, 'native', file), path.join(app, 'native', file));
  await writeFile(path.join(app, 'package.json'), JSON.stringify({
    name: appInfo.name, productName: appInfo.productName, version: appInfo.version, main: appInfo.main,
    dependencies: appInfo.dependencies
  }, null, 2));
  await mkdir(path.join(resources, 'bin'));
  await cp(path.join(root, 'native', 'target', 'release', 'cognix-bridge.exe'), path.join(resources, 'bin', 'cognix-bridge.exe'));
  const packagedHarnesses = path.join(resources, 'harnesses');
  if (!systemOnly) await copyPreparedHarnesses(sourceHarnesses,packagedHarnesses,bundled);
  await copyHarnessNode(sourceHarnesses,packagedHarnesses);
  await cp(path.join(root, 'scripts', 'harness-login.ps1'), path.join(packagedHarnesses, 'login.ps1'));
  await cp(path.join(root, 'scripts', 'provision-harness.ps1'), path.join(packagedHarnesses, 'provision-harness.ps1'));
  await mkdir(path.join(staging, 'tools'));
  await cp(path.join(root, 'scripts', 'send-schedule-webhook.cjs'), path.join(staging, 'tools', 'send-schedule-webhook.cjs'));
  await writeFile(path.join(staging, 'distribution.json'), JSON.stringify({
    product: appInfo.productName, version: appInfo.version, electron: electronVersion, platform: 'win32-x64', harnesses: bundled
  }, null, 2) + '\n');
  await rename(path.join(staging, 'electron.exe'), path.join(staging, 'CogniX.exe'));
  const exe = path.join(staging,'CogniX.exe');
  await writeCogniXExecutable(exe,exe,await readFile(brandIcon()));
  if (existsSync(path.join(staging, 'electron_wer.dll'))) await rename(path.join(staging, 'electron_wer.dll'), path.join(staging, 'CogniX_wer.dll'));
  const release = `CogniX-${appInfo.version}-win-x64${systemOnly ? '-local' : bundled.length < bundledHarnessIds.length ? '-partial' : ''}`;
  let destination = path.join(dist, release);
  for (let n = 2; existsSync(destination); n++) destination = path.join(dist, release + '-' + n);
  await rename(staging, destination);
  const archive = destination + '.zip';
  run('tar.exe', ['-a', '-cf', archive, '-C', dist, path.basename(destination)]);
  console.log(path.join(destination, 'CogniX.exe'), '\n' + archive);
  if (compiler) {
    const name = path.basename(destination) + '-setup';
    run(compiler,['/Qp','/O'+dist,'/F'+name,'/DAppVersion='+appInfo.version,'/DPayloadDir='+destination,
      '/DSetupIcon='+brandIcon(),'/DChineseMessages='+await installerTranslation(),path.join(root,'scripts','windows-installer.iss')]);
    console.log(path.join(dist,name+'.exe'));
  }
}

try {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('This distribution targets Windows x64.');
  const command = process.argv[2];
  if (!['start', 'package'].includes(command)) throw new Error('Usage: node scripts/windows.mjs start | package [--system-only] [--installer]');
  const compiler = command === 'package' && process.argv.includes('--installer') ? installerCompiler() : undefined;
  const runtime = await acquireRuntime();
  if (command === 'start') run(await developmentExecutable(runtime),[root,...process.argv.slice(3)]);
  else await packageApp(runtime, process.argv.includes('--system-only'), process.argv.includes('--available'),compiler);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
