'use strict';

// Exercise the same verified downloads and native binaries used on each Mac.
// Keep the managed library outside the user's installation and use no accounts.
const {bridgePaths}=require('../desktop/bridge.cjs');
const {pinnedAsset,assetUrl}=require('../desktop/harness-publishers.cjs');
const {provisionRuntime}=require('../desktop/harness-macos.cjs');
const {execFileSync}=require('node:child_process');
const path=require('node:path');
const fs=require('node:fs/promises');
const os=require('node:os');

// Additional releases exercised on Windows. Keep QA pins separate from the
// default installation. SHA-256 values come from PyPI and GitHub Releases.
function guidanceReleases() {
  const arch=process.arch;
  const [url,digest]={
    arm64:['https://files.pythonhosted.org/packages/1d/6e/e0d1f82df04b39c37602639ce1bac535ac50af85ad170ebc958a3a99aaeb/deepseek_harness_runtime_bin-0.3.0rc2-py3-none-macosx_14_0_arm64.whl',
      'cbfe724a8e6a7a1e8b414cd9e92581e6b0810669642677f08cfaf698b8708bbd'],
    x64:['https://files.pythonhosted.org/packages/9d/cb/d216240164ebf6cdfd89f8439c10f8e2520eadd86f947e30baaba08cc347/deepseek_harness_runtime_bin-0.3.0rc2-py3-none-macosx_14_0_x86_64.whl',
      '2f37eb8bbefbf6a79a3ddbe40eb0304b800b4490125d149f96c8952a8d50bd78'],
  }[arch];
  const agy={
    arm64:'9308bbf606a651a87bce3aa554c29aad4f4e3f7cec3af0c1b1099a7446dfccaf',
    x64:'09c458affd73bce52fb1336bd94795401dfafa2c8dbadb176ce48df89072b5a2',
  };
  return [
    ['deepseek',{version:'0.3.0-rc.2',url,digest,algorithm:'SHA256'}],
    ['antigravity',{version:'1.6.1',url:assetUrl('antigravity','1.6.1'),digest:agy[arch],algorithm:'SHA256'}],
    ...Object.entries({
      '0.74.1':'7d3c358a993cb526c96e18d50cbea5428f192f927dd349d5af9fde592ff3771b',
      '0.75.0-preview.1':'5403016249a777ef1d38e2826c71598998d54b689e78e1e77d79e69d9eb8e6af',
    }).map(([version,sha])=>['gemini',{version,url:assetUrl('gemini',version),digest:sha,algorithm:'SHA256'}]),
  ];
}

async function main() {
  if (process.platform!=='darwin') throw new Error('This test needs a Mac.');
  const home=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'cognix-cli-qa-'));
  const reasoning=process.argv.includes('--reasoning');
  try {
    const pinned=['claude','qwen','zcode','deepseek','gemini','antigravity'].map(id=>[id,pinnedAsset(id)]);
    for (const [id,asset] of [...pinned,...guidanceReleases()]) {
      if (reasoning && !['claude','zcode','deepseek','antigravity'].includes(id)) continue;
      try {
        console.log('Testing',process.arch,id,asset.version);
        const paths=bridgePaths(path.resolve(__dirname,'..'),false,'',path.join(home,id+'-'+asset.version));
        paths.env.COGNIX_HARNESS_DIR=path.dirname(process.execPath);
        paths.env.COGNIX_MANAGED_ONLY='1';
        await provisionRuntime(paths,id,'install',asset,null,()=>{});
        if (reasoning) {
          execFileSync(process.execPath,[path.join(__dirname,'verify-reasoning-wire.cjs'),id],{
            stdio:'inherit',timeout:240000,env:{...process.env,COGNIX_MANAGED_ONLY:'1',
              COGNIX_HARNESS_DIR:path.dirname(process.execPath),
              COGNIX_USER_HARNESS_DIR:paths.env.COGNIX_USER_HARNESS_DIR,
              COGNIX_REVIEW_OUTPUT:path.join(home,'results',id+'-'+asset.version)},
          });
          continue;
        }
        execFileSync(process.execPath,[path.join(__dirname,'verify-'+id+'-guidance.cjs'),
          ...(id==='deepseek'?['--all-protocols']:[]),
          paths.env.COGNIX_USER_HARNESS_DIR],{stdio:'inherit',timeout:210000});
        if (['deepseek','zcode','antigravity'].includes(id))
          execFileSync(process.execPath,[path.join(__dirname,'verify-managed-api.cjs'),paths.env.COGNIX_USER_HARNESS_DIR],
            {stdio:'inherit',timeout:240000});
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
