import {cp,mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';

export async function copyAppPayload(root,app,appInfo,{platform=process.platform,arch=process.arch}={}) {
  await mkdir(app,{recursive:true});
  // Keep project licensing together under app/ and leave Electron's LICENSE intact.
  for (const file of ['LICENSE','NOTICE','TRADEMARKS.md','THIRD_PARTY_NOTICES.md','licenses']) {
    await cp(path.join(root,file),path.join(app,file),{recursive:true});
  }
  for (const folder of ['renderer','desktop']) {
    await cp(path.join(root,folder),path.join(app,folder),{recursive:true,filter:file=>!file.endsWith('.test.cjs')});
  }
  const shared = path.join('build','shared');
  await mkdir(path.join(app,shared),{recursive:true});
  for (const file of ['model-capabilities.js','desktop-ipc.js'])
    await cp(path.join(root,shared,file),path.join(app,shared,file));
  const lock = JSON.parse(await readFile(path.join(root,'package-lock.json'),'utf8'));
  for (const [location,entry] of Object.entries(lock.packages)) {
    // Text extraction does not use the optional native canvas packages.
    if (!location || entry.dev || entry.optional) continue;
    const source = path.join(root,location);
    const installed = JSON.parse(await readFile(path.join(source,'package.json'),'utf8'));
    if (installed.version !== entry.version) throw new Error('Run npm ci before packaging: '+location);
    await cp(source,path.join(app,location),{recursive:true,verbatimSymlinks:platform === 'darwin',filter:file=>{
      if (file === source) return true;
      if (path.basename(file) === 'node_modules') return false;
      if (location !== 'node_modules/node-pty') return true;
      const [folder,prebuild] = path.relative(source,file).split(path.sep);
      return !file.endsWith('.pdb') && (folder !== 'prebuilds' || !prebuild || prebuild === platform+'-'+arch);
    }});
  }
  // The previewer loads only the browser and worker modules, with CMaps and fonts kept offline.
  for (const asset of ['cmaps','standard_fonts','LICENSE','build/pdf.min.mjs','build/pdf.worker.min.mjs']) {
    await cp(path.join(root,'node_modules','pdfjs-assets',asset),path.join(app,'pdf-assets',asset),{recursive:true});
  }
  await mkdir(path.join(app,'native'));
  for (const file of ['events.cjs','turn-usage.cjs'])
    await cp(path.join(root,'native',file),path.join(app,'native',file));
  await writeFile(path.join(app,'package.json'),JSON.stringify({
    name:appInfo.name,productName:appInfo.productName,version:appInfo.version,license:appInfo.license,
    main:appInfo.main,dependencies:appInfo.dependencies,
  },null,2));
}
