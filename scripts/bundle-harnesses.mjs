// Prepare self-contained Windows CLI distributions for the Electron packager.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {bundledHarnessIds,preparedHarnessFolder} from './harness-bundle.mjs';

const { values } = parseArgs({ options: { only: { type: 'string' }, input: { type: 'string' }, help: { type: 'boolean' } } });
if (values.help) {
  console.log('node scripts/bundle-harnesses.mjs [--only ' + bundledHarnessIds.join(',') + '] [--input local-build.json]');
  process.exit(0);
}
const mac = process.platform === 'darwin';
const packages = {
  codex: { name: '@openai/codex', version: mac ? '0.117.0' : '0.173.0', repo: 'openai/codex', tag: v => 'rust-v' + v },
  gemini: { name: '@google/gemini-cli', version: '0.71.1', repo: 'google-gemini/gemini-cli', tag: v => 'v' + v },
  qwen: { name: '@qwen-code/qwen-code', version: '0.28.6', repo: 'QwenLM/qwen-code', tag: v => 'v' + v },
};
const stepVersion = '0.1.8';
const stepAsset = mac ? 'darwin-'+process.arch+'.tar.gz' : 'windows-x64.zip';
const stepUrl = 'https://static-openapi.stepfun.com/stepcode/0.1.8/step-0.1.8-'+stepAsset;
const stepHash = {
  'darwin-arm64.tar.gz':'695e0edd9d955e0aa4ee96ec8de4378dfac419f5b650caa8394ca9b587a2aaf0',
  'darwin-x64.tar.gz':'7e2e3dbad9bf2dd5673d0f2258b0c427a084ec22cbbabc39b2dec4e2cc438270',
  'windows-x64.zip':'f739aad2bf69d183348c8a3696872437e3b4003ffdcbdc5bec34bb09798b512b',
}[stepAsset];
const ids = values.only === undefined ? bundledHarnessIds : values.only.split(',');
if (!stepHash || (!mac && (process.platform !== 'win32' || process.arch !== 'x64')))
  throw new Error('Build the CLI pack on Windows x64 or macOS arm64/x64.');
if (ids.some(id => !bundledHarnessIds.includes(id))) throw new Error('CLI is not eligible for bundling.');
const local = values.input ? JSON.parse(await readFile(values.input, 'utf8')) : {};
const build = fileURLToPath(new URL('../build/', import.meta.url));
const output = path.join(build,preparedHarnessFolder(process.platform));
await mkdir(output, { recursive: true });

async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error('Download failed: ' + response.status + ' ' + url);
  return Buffer.from(await response.arrayBuffer());
}

function run(file, args, options = {}) {
  return execFileSync(file, args, { encoding: 'utf8', windowsHide: true, timeout: 900000, ...options });
}

async function nodeRuntime() {
  const target = path.join(output,mac ? 'node' : 'node.exe');
  const source = local.node ?? process.execPath;
  const version = run(source, ['--version']).trim();
  if (Number(version.match(/^v(\d+)/)?.[1] ?? 0) < 22) throw new Error('Use Node.js 22 or later.');
  if (existsSync(target) && run(target, ['--version']).trim() !== version) {
    throw new Error('Start with a fresh build/harnesses directory when changing the bundled Node version.');
  }
  const license = local.nodeLicense ?? path.join(path.dirname(source),mac ? '../LICENSE' : 'LICENSE');
  if (!existsSync(path.join(output, 'NODE-LICENSE.txt'))) {
    const data = existsSync(license) ? await readFile(license) : await download('https://raw.githubusercontent.com/nodejs/node/' + version + '/LICENSE');
    await writeFile(path.join(output, 'NODE-LICENSE.txt'), data);
  }
  if (!existsSync(target)) await cp(source, target);
  return target;
}

// Start the official entry as the main module, including CLIs that check argv[1].
function launcher(id, entry) {
  return [
    "const path = require('node:path');",
    "const { spawn } = require('node:child_process');",
    "const root = path.resolve(__dirname, '..');",
    'const file = path.join(root, ' + JSON.stringify(id) + ', ' + JSON.stringify(entry) + ');',
    "const child = spawn(process.execPath, [file, ...process.argv.slice(2)], { stdio: 'inherit', windowsHide: true });",
    "child.once('error', e => { console.error(e.message); process.exitCode = 1; });",
    "child.once('exit', code => { process.exitCode = code ?? 1; });",
    '',
  ].join('\n');
}

async function stageNpm(id, directory, source) {
  const spec = packages[id];
  const packageDir = path.join(directory, 'node_modules', spec.name);
  if (source.package) {
    await mkdir(path.dirname(packageDir), { recursive: true });
    await cp(source.package, packageDir, { recursive: true, dereference: true });
  } else {
    await writeFile(path.join(directory, 'package.json'), JSON.stringify({ name: 'cognix-bundle-' + id, private: true, dependencies: { [spec.name]: spec.version } }));
    const npm = process.env.npm_execpath || path.join(path.dirname(process.execPath),mac ? '../lib' : '', 'node_modules', 'npm', 'bin', 'npm-cli.js');
    run(process.execPath, [npm, 'install', '--omit=dev', '--include=optional', '--no-audit', '--no-fund'], { cwd: directory, stdio: 'inherit' });
  }
  const info = JSON.parse(await readFile(path.join(packageDir, 'package.json'), 'utf8'));
  if (info.name !== spec.name || !info.version) throw new Error('Unexpected package: ' + info.name);
  const bin = typeof info.bin === 'string' ? info.bin : info.bin?.[id];
  if (!bin) throw new Error('Missing official bin entry for ' + id);
  const entry = path.resolve(packageDir, bin);
  if (!entry.startsWith(packageDir + path.sep) || !(await stat(entry)).isFile()) throw new Error('Invalid package bin');
  const upstream = 'https://raw.githubusercontent.com/' + spec.repo + '/' + spec.tag(info.version) + '/';
  if (!existsSync(path.join(packageDir, 'LICENSE')) && !source.license) {
    await writeFile(path.join(directory, 'LICENSE'), await download(upstream + 'LICENSE'));
  }
  if (id === 'codex' && !existsSync(path.join(packageDir, 'NOTICE')) && !source.notices?.some(file => path.basename(file) === 'NOTICE')) {
    await writeFile(path.join(directory, 'NOTICE'), await download(upstream + 'NOTICE'));
  }
  return { entry, version: info.version, source: spec.name + '@' + info.version };
}

async function findFile(directory, filename) {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const current = path.join(directory, item.name);
    if (item.isFile() && item.name.toLowerCase() === filename) return current;
    if (item.isDirectory()) {
      const match = await findFile(current, filename);
      if (match) return match;
    }
  }
}

async function stageStep(directory, source) {
  const zip = source.zip ? await readFile(source.zip) : await download(stepUrl);
  if (createHash('sha256').update(zip).digest('hex') !== stepHash) throw new Error('Step Code archive SHA-256 mismatch.');
  const archive = path.join(directory, 'step-'+stepAsset);
  await writeFile(archive, zip);
  run(mac ? '/usr/bin/tar' : path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', archive, '-C', directory]);
  await rm(archive);
  const official = await findFile(directory,mac ? 'step' : 'step.exe');
  if (!official) throw new Error('Missing official Step Code executable.');
  const entry = path.join(directory,mac ? 'stepcode' : 'stepcode.exe');
  if (mac) {
    const relative = path.relative(directory,official);
    if (!/^[\w./-]+$/.test(relative)) throw new Error('Unexpected Step Code archive layout.');
    // These examples' installed dependencies link to the upstream build machine.
    // Keep the example source and the CLI's own dependency tree.
    for (const example of ['with-deps','sandbox','gondolin']) {
      await rm(path.join(path.dirname(official),'examples','extensions',example,'node_modules'),{recursive:true,force:true});
    }
    await writeFile(entry,'#!/bin/sh\nexec "$(dirname "$0")/'+relative+'" "$@"\n',{mode:0o755});
  } else await rename(official,entry);
  for (const name of ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md']) {
    if (await findFile(directory, name.toLowerCase())) continue;
    if (source.notices?.some(p => path.basename(p).toLowerCase() === name.toLowerCase())) continue;
    await writeFile(path.join(directory, name), await download('https://raw.githubusercontent.com/stepfun-ai/Step-Code/main/' + name));
  }
  return { entry, version: stepVersion, source: stepUrl, sha256: stepHash, native: true };
}

async function stageStandalone(id, directory, source) {
  // Imported assets are an explicit upstream CLI program or bundled JS file.
  // A chat history, global npm prefix, or user profile is never copied here.
  if (!source.version || !source.url || !source.license) throw new Error('Supply version, upstream url and license for a standalone asset.');
  const native = mac ? !/\.[cm]?js$/i.test(source.file) : path.extname(source.file).toLowerCase() === '.exe';
  const entry = path.join(directory, native ? id + (mac ? '' : '.exe') : 'cli.' + (path.extname(source.file).slice(1) || 'js'));
  await cp(source.file, entry);
  for (const companion of source.companions ?? []) await cp(companion, path.join(directory, path.basename(companion)), { recursive: true });
  return { entry, version: source.version, source: source.url, native };
}

async function buildOne(id) {
  const src = local[id] ?? {};
  const tmp = await mkdtemp(path.join(build, '.stage-' + id + '-'));
  const target = path.join(output, id);
  try {
    const bundle = src.file ? await stageStandalone(id, tmp, src) : id === 'stepcode' ? await stageStep(tmp, src) : await stageNpm(id, tmp, src);
    if (src.license) await cp(src.license, path.join(tmp, 'LICENSE'));
    for (const notice of src.notices ?? []) await cp(notice, path.join(tmp, path.basename(notice)));
    const node = bundle.native ? undefined : await nodeRuntime();
    const exe = node ?? bundle.entry;
    const args = node ? [bundle.entry] : [];
    const isolatedEnv = {...process.env,PATH:[output,...(mac ? ['/usr/bin','/bin','/usr/sbin','/sbin'] :
      [path.join(process.env.SystemRoot,'System32')])].join(path.delimiter)};
    const version = run(exe, [...args, '--version'], { env: isolatedEnv, cwd: tmp, timeout: 45000 }).trim();
    if (!version.includes(bundle.version)) throw new Error('Unexpected version: ' + version);
    if (id === 'gemini') {
      const help = run(exe, [...args, '--help'], { env: isolatedEnv, cwd: tmp, timeout: 45000 });
      if (!help.includes('stream-json') || !help.includes('--resume')) throw new Error('Gemini CLI must support stream-json and --resume.');
    }
    const relativeEntry = path.relative(tmp, bundle.entry);
    const metadata = { id, version: bundle.version, source: bundle.source, binary: relativeEntry, sha256: bundle.sha256 ?? createHash('sha256').update(await readFile(bundle.entry)).digest('hex') };
    await writeFile(path.join(tmp, 'distribution.json'), JSON.stringify(metadata, null, 2) + '\n');
    // Publish the verified folder as a unit. An interrupted preparation leaves
    // the previous version available in the uniquely named backup.
    const backup = tmp + '.previous';
    if (existsSync(target)) await rename(target, backup);
    try {
      try { await rename(tmp, target); }
      catch (e) {
        // Some managed Windows filesystems permit creating files but deny a
        // directory rename. Copy only into a fresh target in that case.
        if (e.code !== 'EPERM' || existsSync(target)) throw e;
        try { await cp(tmp, target, { recursive: true, force: false, errorOnExist: true }); }
        catch (copyError) { await rm(target, { recursive: true, force: true }); throw copyError; }
      }
    } catch (e) { if (existsSync(backup)) await rename(backup, target); throw e; }
    const launchDir = path.join(output, 'launchers');
    await mkdir(launchDir, { recursive: true });
    const script = path.join(launchDir, id + '.cjs');
    if (node) await writeFile(script, launcher(id, relativeEntry));
    else await rm(script, { force: true });
    if (existsSync(backup)) await rm(backup, { recursive: true });
    console.log('Prepared ' + id + ' ' + bundle.version);
  } finally { await rm(tmp, { recursive: true, force: true }); }
}

for (const id of ids) await buildOne(id);
if (!mac) {
  await cp(fileURLToPath(new URL('./harness-login.ps1', import.meta.url)), path.join(output, 'login.ps1'));
  await cp(fileURLToPath(new URL('./provision-harness.ps1', import.meta.url)), path.join(output, 'provision-harness.ps1'));
}
