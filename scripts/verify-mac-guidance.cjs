'use strict';

// Exercise the same verified downloads and native binaries used on each Mac.
// Keep the managed library outside the user's installation and use no accounts.
const {bridgePaths}=require('../desktop/bridge.cjs');
const {pinnedAsset}=require('../desktop/harness-publishers.cjs');
const {provisionRuntime}=require('../desktop/harness-macos.cjs');
const {execFileSync}=require('node:child_process');
const path=require('node:path');
const fs=require('node:fs/promises');
const os=require('node:os');

async function main() {
  if (process.platform!=='darwin') throw new Error('This test needs a Mac.');
  const home=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'cognix-cli-qa-'));
  try {
    const paths=bridgePaths(path.resolve(__dirname,'..'),false,'',home);
    paths.env.COGNIX_HARNESS_DIR=path.dirname(process.execPath);
    paths.env.COGNIX_MANAGED_ONLY='1';
    for (const id of ['claude','qwen','zcode']) {
      try {
        const asset=pinnedAsset(id);
        console.log('Testing',process.arch,id,asset.version);
        await provisionRuntime(paths,id,'install',asset,null,()=>{});
        execFileSync(process.execPath,[path.join(__dirname,'verify-'+id+'-guidance.cjs'),
          paths.env.COGNIX_USER_HARNESS_DIR],{stdio:'inherit',timeout:210000});
      } catch (error) {
        console.error(id,error);
        process.exitCode=1;
      }
    }
  } finally {
    await fs.rm(home,{recursive:true,force:true,maxRetries:4});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
