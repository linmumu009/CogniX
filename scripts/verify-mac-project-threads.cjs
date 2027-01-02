'use strict';

// node scripts/verify-mac-project-threads.cjs [--tools-only | --desktop | --pairs | --managed-batch | --assignments] [--agent=codex]
// Install each verified CLI version once in an isolated temporary library.
// The downloads below are publisher binaries. Model calls are loopback-only.
const {execFileSync} = require('node:child_process');
const {setTimeout:delay} = require('node:timers/promises');
const {ReleaseUnavailable} = require('../desktop/harness-network.cjs');
const path = require('node:path');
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
  function extra(id,version,algorithm,digests,channel) {
    if (toolsOnly && !nativeTools.includes(id)) return;
    const claudeArchive=id==='claude' && algorithm==='SHA512';
    const url=claudeArchive ?
      'https://registry.npmjs.org/@anthropic-ai/claude-code-darwin-'+arch+'/-/claude-code-darwin-'+arch+'-'+version+'.tgz' :
      assetUrl(id,version);
    rows.push([id,{version,url,algorithm,digest:digests[arch],claudeArchive,
      ...(channel && {channel,releaseVersion:version,expectedActive:''})}]);
  }
  // Freeze the stable and preview assets found by officialRelease on both
  // Mac architectures. QA must never change the installed compatibility pins.
  extra('codex','0.180.0','SHA512',{
    arm64:'d7d206f1f3469b034fa9d90ff44bac7c324a08fd627b1afe5aaa6050c4810f97d2b2d2b6e69e06fa0e30e371b5325bb6f3a3c8fa71440d6c80d5b8d5493c4024',
    x64:'01cb5ac96899d6c395402664644305cd1079784622f016a27ac6aff902d94a4c231fc6533cc45554cffd991907457bf42d876c8d8ac4afca242923cd8aa98708',
  },'stable');
  extra('codex','0.181.0-alpha.34','SHA512',{
    arm64:'70283bcefdec58ec4ea7a85e40351381758f6ee4bfa4b98650078b19607db9615eb6e5542d7390af363630ab06101b4fc0dba7909d5a4efeb9ca07a4bd63889a',
    x64:'9f422be710fdcf5d23a9d2a1ba6d77d92272f0b19ae50c32703a9f8e7e434cd93e2eb4df714b7b99a6ef18fe3f12cbbc25af029ae7e985075fce3e1afe5c2f4e',
  },'preview');
  extra('claude','2.1.352','SHA256',{
    arm64:'366bea1a9845844a54b928f99fb746a1c1924c3eaceac684b9f601e7a65d5148',
    x64:'172c1ec0299008064dc4247800cdfa93099a24d820832b159ca30295f8e4bdc0',
  },'stable');
  extra('claude','2.1.358','SHA256',{
    arm64:'82c0947e258f28cc8531d6d37fb367f06f2731c9bc06368a54038250c34b8d89',
    x64:'eecc86ad5372e942031159798bd6a37d2652a57fc750fabde95469ee72310870',
  },'preview');
  extra('qwen','0.36.0','SHA256',{
    arm64:'807f85be1fde8b1a97790449507e12dfd76faa1d0cb5d158719cbef3eb47a3fa',
    x64:'2165d90f3514465855f975048b41550ca017d50d2e3a6d49c3632c266c8a00ee',
  },'stable');
  extra('stepcode','0.3.1','SHA256',{
    arm64:'92f80e64b2bfec356290d6bad012f47cf0d91b8b1978bc11c7443a418946a42a',
    x64:'7745c84fa0409ec2f8a0d3a21f9a8dc597a01d22dd5e519d9aa434cb3e7a47a3',
  },'stable');
  extra('antigravity','1.6.7','SHA256',{
    arm64:'b73ec87ea168deea833c903494dfb0db6b5cbf8c0611f9525ccaabd604d801b8',
    x64:'b3849ce9db530a0191da8c5ff6c4a4c58e2a31bb1fe3631dba3af107ac4c8dd5',
  },'stable');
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
    rows.push(...guidanceReleases());
    extra('qwen','1.0.0-preview.2','SHA256',{
      arm64:'bd2e199602731a47eee0065ddb05443b8fa79634c702468b9aed5822e6407128',
      x64:'966ba5897c9778b0cbcad592b023f51522ec92bea503ce70c0bc6214e0e838cb',
    },'preview');
    extra('stepcode','0.2.0','SHA256',{
      arm64:'3d95435d38ba7a0651ddfdd3165025992430fcd8cc4add07ca537e2472d470e9',
      x64:'dd0bfbe6f8c6b00819073c48c75946b9f11a6843cc2f533aef1cdb44b9c51af6',
    });
  }
  return [...new Map(rows.map(([id,asset])=>[id+'@'+asset.version,[id,asset]])).values()];
}

function setup(home) {
  const paths=bridgePaths(path.resolve(__dirname,'..'),false,'',home);
  paths.env.COGNIX_HARNESS_DIR=path.dirname(process.execPath);
  paths.env.COGNIX_MANAGED_ONLY='1';
  return paths;
}

async function installBuild(paths,id,asset) {
  const install=async()=>{
    // A hosted runner can lose the publisher connection mid-transfer.
    // Retry only transport errors, using the same URL and pinned digest.
    for (let attempt=1;;attempt++) {
      try {return await provisionRuntime(paths,id,asset.channel?'official-update':'install',asset,null,()=>{});}
      catch (error) {
        if (!(error instanceof ReleaseUnavailable) || attempt>=3 ||
            /HTTP 4(?!08|29)/.test(error.message)) throw error;
        console.warn('Retrying official CLI download',id,asset.version,attempt,error.message);
        await delay(attempt*3000);
      }
    }
  };
  try {await install();}
  catch (error) {
    // A cold Step Code --help sometimes hits the 30 s process timeout
    // on hosted macOS. Repeat that clean installation once only. Never
    // retry a failed integrity check, a turn, or a desktop interaction.
    if (id!=='stepcode' || !error.killed || error.signal!=='SIGTERM' ||
        !error.cmd?.endsWith('/stepcode/stepcode --help') || error.stdout || error.stderr) throw error;
    console.warn('Step Code --help timed out before any model test. Repeating the install check.',asset.version);
    await install();
  }
}

// Keep the two channel builds of each CLI in different libraries. Only
// install the published channel samples, never modify the user's CLI paths.
async function verifyPairs(managedBatch=false,assignmentsOnly=false) {
  const {samples,verifyPairs:run}=require('./verify-project-thread-pairs.cjs');
  const temp=await fs.realpath('/tmp');
  const home=await fs.mkdtemp(path.join(temp,'cx-matrix-'));
  try {
    const slots=[setup(path.join(home,'a')),setup(path.join(home,'b'))];
    for (const [id,asset] of releases(false)) {
      if (managedBatch && !['codex','claude','qwen','antigravity'].includes(id)) continue;
      const index=samples[id].indexOf(asset.version);
      if (index<0) continue;
      console.log('Preparing',process.arch,id,asset.version);
      await installBuild(slots[index],id,asset);
    }
    const libraries=slots.map(paths=>paths.env.COGNIX_USER_HARNESS_DIR);
    if (managedBatch) {
      // Antigravity has a single sample. Reuse that same verified install
      // for the exclusion check when testing the preview agents.
      const {verify}=require('./verify-managed-thread-batch.cjs');
      await verify([libraries[0]]);
      await fs.cp(path.join(libraries[0],'antigravity'),path.join(libraries[1],'antigravity'),
        {recursive:true,verbatimSymlinks:true,errorOnExist:true,force:false});
      await verify([libraries[1]]);
    } else {
      if (!assignmentsOnly) await run(libraries,true);
      await require('./verify-managed-thread-assignments.cjs').verify(libraries);
    }
  } finally {
    if (path.dirname(home)===temp && path.basename(home).startsWith('cx-matrix-') && await fs.realpath(home)===home)
      await fs.rm(home,{recursive:true,force:true,maxRetries:4});
  }
}

async function main() {
  if (process.platform!=='darwin' || !['x64','arm64'].includes(process.arch)) throw new Error('Requires macOS on Intel or Apple silicon');
  if (process.argv.includes('--pairs')) return verifyPairs();
  if (process.argv.includes('--assignments')) return verifyPairs(false,true);
  if (process.argv.includes('--managed-batch')) return verifyPairs(true);
  const toolsOnly=process.argv.includes('--tools-only');
  const agent=process.argv.find(item=>item.startsWith('--agent='))?.slice('--agent='.length);
  const selected=releases(toolsOnly).filter(([id])=>agent===undefined || agent===id);
  if (!selected.length) throw new Error('No macOS releases for '+agent);
  for (const [id,asset] of selected) {
    const home=await fs.mkdtemp(path.join(await fs.realpath('/tmp'),'cx-qa-'));
    try {
      console.log('Testing',process.arch,id,asset.version);
      const paths=setup(home);
      await installBuild(paths,id,asset);
      const verify=(file,...extra)=>execFileSync(process.execPath,[path.join(__dirname,file),paths.env.COGNIX_USER_HARNESS_DIR,...extra],
        {stdio:'inherit',timeout:240000,killSignal:'SIGKILL',env:{...process.env,COGNIX_QA_AGENT:id}});
      if (nativeTools.includes(id)) verify('verify-cli-project-threads.cjs');
      if (!toolsOnly) verify('verify-cli-thread-results.cjs');
      if (!toolsOnly && process.argv.includes('--desktop')) {
        if (id==='zcode' && asset.version==='0.18.0') verify('verify-zcode-guidance.cjs','--rewind');
        if (id!=='zcode') verify('verify-cli-file-evidence.cjs');
        if (id==='codex' && (asset.version===pinnedAsset(id).version || asset.channel==='stable')) {
          const qwen=asset.channel==='stable' ? releases(false).find(([agent,a])=>agent==='qwen' && a.channel==='stable')[1] :
            pinnedAsset('qwen');
          await provisionRuntime(paths,'qwen',qwen.channel?'official-update':'install',qwen,null,()=>{});
        }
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
