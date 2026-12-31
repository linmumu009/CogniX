'use strict';

// node scripts/verify-mac-project-threads.cjs [--tools-only | --desktop] [--agent=codex]
// Install each verified CLI version once in an isolated temporary library.
// The downloads below are publisher binaries. Model calls are loopback-only.
const {execFileSync} = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const {bridgePaths} = require('../desktop/bridge.cjs');
const {pinnedAsset,assetUrl} = require('../desktop/harness-publishers.cjs');
const {provisionRuntime} = require('../desktop/harness-macos.cjs');
const {guidanceReleases} = require('./verify-mac-guidance.cjs');

const nativeTools=['codex','claude','zcode'];
const all=[...nativeTools,'deepseek','gemini','qwen','stepcode','antigravity'];

function releases(toolsOnly) {
  const arch=process.arch;
  const rows=(toolsOnly?nativeTools:all).map(id=>[id,pinnedAsset(id)]);
  function extra(id,version,algorithm,digests) {
    const claudeArchive=id==='claude';
    const url=claudeArchive ?
      'https://registry.npmjs.org/@anthropic-ai/claude-code-darwin-'+arch+'/-/claude-code-darwin-'+arch+'-'+version+'.tgz' :
      assetUrl(id,version);
    rows.push([id,{version,url,algorithm,digest:digests[arch],claudeArchive,
      ...(id==='qwen' && {channel:'preview',releaseVersion:version,expectedActive:''})}]);
  }
  // npm dist.integrity for each exact platform-specific package. No npm
  // scripts are run. ZCode 4.0.0 embeds CLI 0.18.0 with no separate preview.
  extra('codex','0.180.0-alpha.5','SHA512',{
    arm64:'887edd8184866332ad01773da39732183828b55e4c8571ef2aa00b7234071c58c0d04d150152be335b868572d6bb42561e3005703209c8d8db293d0fceff5298',
    x64:'33b73030ac3574ab92d974d4d9aa730d6d74b298c9964831baaf74977eb6243cd508e18427c7cc5b0c5d0a1b3d0855a054a4fb2cc97cf3315168e8d3706554e2',
  });
  extra('claude','2.1.354','SHA512',{
    arm64:'b2c24aab916e14c121b33901b15eb5605713d2c940aace9ca6893da730150c8c96e15d65105cbe9e73df2318571130f60f030f1f0ed27b198021128dae8fbec9',
    x64:'4d301672cf5a1a8fef2fb9a333be442dcbd438b993c8a13229b8d09a3b6be78255f968ca3c6c8973b3aa037efd2f7c625265d524845acf8fbf9f8b137de4eac9',
  });
  if (!toolsOnly) {
    // Reuse the guidance pins for additional CLI builds. Qwen digests are
    // from GitHub Releases, Step digests from its per-version manifest.
    rows.push(...guidanceReleases().filter(([id,asset])=>id!=='gemini' || asset.version.includes('preview')));
    extra('qwen','1.0.0-preview.2','SHA256',{
      arm64:'bd2e199602731a47eee0065ddb05443b8fa79634c702468b9aed5822e6407128',
      x64:'966ba5897c9778b0cbcad592b023f51522ec92bea503ce70c0bc6214e0e838cb',
    });
    extra('stepcode','0.2.0','SHA256',{
      arm64:'3d95435d38ba7a0651ddfdd3165025992430fcd8cc4add07ca537e2472d470e9',
      x64:'dd0bfbe6f8c6b00819073c48c75946b9f11a6843cc2f533aef1cdb44b9c51af6',
    });
  }
  return [...new Map(rows.map(([id,asset])=>[id+'@'+asset.version,[id,asset]])).values()];
}

async function main() {
  if (process.platform!=='darwin' || !['x64','arm64'].includes(process.arch)) throw new Error('Requires macOS on Intel or Apple silicon');
  const toolsOnly=process.argv.includes('--tools-only');
  const agent=process.argv.find(item=>item.startsWith('--agent='))?.slice('--agent='.length);
  const selected=releases(toolsOnly).filter(([id])=>agent===undefined || agent===id);
  if (!selected.length) throw new Error('No macOS releases for '+agent);
  for (const [id,asset] of selected) {
    const home=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'cx-qa-'));
    try {
      console.log('Testing',process.arch,id,asset.version);
      const paths=bridgePaths(path.resolve(__dirname,'..'),false,'',home);
      paths.env.COGNIX_HARNESS_DIR=path.dirname(process.execPath);
      paths.env.COGNIX_MANAGED_ONLY='1';
      await provisionRuntime(paths,id,'install',asset,null,()=>{});
      const verify=file=>execFileSync(process.execPath,[path.join(__dirname,file),paths.env.COGNIX_USER_HARNESS_DIR],
        {stdio:'inherit',timeout:240000,killSignal:'SIGKILL',env:{...process.env,COGNIX_QA_AGENT:id}});
      if (nativeTools.includes(id)) verify('verify-cli-project-threads.cjs');
      if (!toolsOnly) verify('verify-cli-thread-results.cjs');
      if (!toolsOnly && process.argv.includes('--desktop')) {
        if (id==='codex' && asset.version===pinnedAsset(id).version)
          await provisionRuntime(paths,'qwen','install',pinnedAsset('qwen'),null,()=>{});
        verify('verify-project-thread-desktop.cjs');
        console.log('Desktop verified',process.arch,id,asset.version);
      }
    } catch (error) {
      console.error(id,asset.version,error);
      process.exitCode=1;
    } finally {await fs.rm(home,{recursive:true,force:true,maxRetries:4});}
  }
}

if (require.main===module) main().catch(error=>{console.error(error);process.exitCode=1;});
module.exports={releases};
