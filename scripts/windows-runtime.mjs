import {copyFile,lstat,mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';

// Files in the verified Windows x64 Electron 45.6.0 archive. The same
// extracted runtime also runs development builds and can contain local data.
const runtimeFiles = [
  'chrome_100_percent.pak','chrome_200_percent.pak','d3dcompiler_47.dll','dxcompiler.dll','electron_wer.dll',
  'electron.exe','ffmpeg.dll','icudtl.dat','LICENSE','LICENSES.chromium.html','resources.pak',
  'snapshot_blob.bin','v8_context_snapshot.bin','version','vk_swiftshader_icd.json','vk_swiftshader.dll','vulkan-1.dll',
];
const locales = ('af am ar bg bn ca cs da de el en-GB en-US es-419 es et fa fi fil fr gu he hi hr hu id it ja '+
  'kn ko lt lv ml mr ms nb nl pl pt-BR pt-PT ro ru sk sl sr sv sw ta te th tr uk ur vi zh-CN zh-TW').split(' ');
export const electronFiles = [...runtimeFiles,...locales.map(code=>path.join('locales',code+'.pak'))];

async function copyRegular(source,destination) {
  if (!(await lstat(source)).isFile()) throw new Error('Expected a distribution file: '+source);
  await copyFile(source,destination);
}

export async function copyElectronRuntime(source,destination) {
  const fromLocales = path.join(source,'locales');
  if (!(await lstat(fromLocales)).isDirectory()) throw new Error('Expected Electron locales in the extracted runtime.');
  await mkdir(path.join(destination,'locales'),{recursive:true});
  for (const name of electronFiles)
    await copyRegular(path.join(source,name),path.join(destination,name));
}

// The bridge launches managed JS CLIs with this Node even in editions that
// contain zero CLI distributions. Never depend on the user's global Node.
export async function copyHarnessNode(prepared,destination,{builder=process.execPath,version=process.version,fetchImpl=fetch}={}) {
  await mkdir(destination,{recursive:true});
  const preparedNode = path.join(prepared,'node.exe');
  const exists = await lstat(preparedNode).catch(error=>{if (error.code!=='ENOENT') throw error;});
  if (exists) {
    for (const name of ['node.exe','NODE-LICENSE.txt'])
      await copyRegular(path.join(prepared,name),path.join(destination,name));
    return;
  }
  const licenseFile = path.join(destination,'NODE-LICENSE.txt');
  try {await copyRegular(path.join(path.dirname(builder),'LICENSE'),licenseFile);}
  catch (error) {
    if (error.code!=='ENOENT') throw error;
    const response = await fetchImpl('https://raw.githubusercontent.com/nodejs/node/'+version+'/LICENSE',
      {signal:AbortSignal.timeout(30000),redirect:'error'});
    if (!response.ok) throw new Error('Missing Node license for '+version+' (HTTP '+response.status+').');
    const license = await response.text();
    if (!license.startsWith('Node.js is licensed for use as follows:')) throw new Error('Invalid Node license for '+version);
    await writeFile(licenseFile,license);
  }
  await copyRegular(builder,path.join(destination,'node.exe'));
}
