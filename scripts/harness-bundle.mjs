import {existsSync} from 'node:fs';
import {cp, mkdir, readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';

const releases = createRequire(import.meta.url)('../desktop/harness-releases.json');
export const bundledHarnessIds = Object.keys(releases).filter(id => releases[id].openSource && releases[id].bundleByDefault);

export async function preparedHarnesses(root, allowPartial) {
  const items = [];
  for (const id of bundledHarnessIds) {
    const metadata = path.join(root, id, 'distribution.json');
    if (existsSync(metadata)) {
      const item = JSON.parse(await readFile(metadata, 'utf8'));
      if (item.id !== id || !item.version) throw new Error('Invalid distribution metadata for ' + id);
      items.push(item);
    } else if (!allowPartial) {
      throw new Error('Missing bundled CLI: ' + id + '. Run npm run bundle:harnesses or select --available explicitly.');
    }
  }
  if (!items.length) throw new Error('No prepared CLI distributions found.');
  return items;
}

export async function copyPreparedHarnesses(source, destination, items) {
  // A reused build directory can contain opt-in runtimes, recovery slots
  // or private profiles. Only copy the distributions in the release manifest.
  await mkdir(destination, {recursive:true});
  for (const {id} of items) {
    if (!bundledHarnessIds.includes(id)) throw new Error('CLI is not eligible for bundling: ' + id);
    await cp(path.join(source,id), path.join(destination,id), {recursive:true});
    const launcher = path.join('launchers',id+'.cjs');
    if (existsSync(path.join(source,launcher))) {
      await mkdir(path.join(destination,'launchers'), {recursive:true});
      await cp(path.join(source,launcher), path.join(destination,launcher));
    }
  }
  if (existsSync(path.join(source,'node.exe'))) {
    for (const file of ['node.exe','NODE-LICENSE.txt']) await cp(path.join(source,file),path.join(destination,file));
  }
}
