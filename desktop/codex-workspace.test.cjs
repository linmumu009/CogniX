'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {codexPermissions,customSettings,windowsCodexDirectory} = require('./codex-permissions.cjs');
const {adapters} = require('./harness-adapters.cjs');

async function workspace(t) {
  const temp = process.platform === 'win32' ? os.tmpdir() : await fs.realpath(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(temp,'cognix-windows-root-'));
  t.after(async()=>{
    if (path.dirname(path.resolve(dir))===path.resolve(temp) && path.basename(dir).startsWith('cognix-windows-root-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
  });
  return dir;
}

test('Codex workspace scope is confirmed on new and resumed Windows threads without adding grants',()=>{
  const cwd='D:\\Work\\Project';
  for (const mode of ['ask','guardian']) {
    const {params,confirmed}=codexPermissions({codexVersion:'0.178.0',codexSandboxCwd:cwd},mode);
    assert.equal(params.sandbox,'workspace-write');
    assert.equal(params.approvalPolicy,'on-request');
    assert.deepEqual(params.config.sandbox_workspace_write,{
      network_access:false,exclude_tmpdir_env_var:true,exclude_slash_tmp:true,writable_roots:[],
    });
    if (process.platform==='win32') assert.equal(params.config['windows.sandbox'],'unelevated');
    const result={cwd,sandbox:{type:'workspaceWrite',networkAccess:false},approvalPolicy:params.approvalPolicy,
      approvalsReviewer:params.approvalsReviewer,runtimeWorkspaceRoots:[cwd]};
    assert.equal(confirmed(result),true);
    assert.equal(confirmed({...result,cwd:'D:\\Unexpected'}),false);
    for (const runtimeWorkspaceRoots of [[],[cwd,'D:\\Unexpected'],null,'wrong']) {
      assert.equal(confirmed({...result,runtimeWorkspaceRoots}),false);
    }
    // The previous app-server protocol lacks runtimeWorkspaceRoots.
    delete result.runtimeWorkspaceRoots;
    assert.equal(confirmed(result),true);
  }
});

test('Codex checks that Windows grants resolve to accessible directories',async t=>{
  const dir=await workspace(t);
  const regular=path.join(dir,'file');
  await fs.writeFile(regular,'test');
  assert.equal(await windowsCodexDirectory(dir),await fs.realpath(dir));
  await assert.rejects(windowsCodexDirectory(regular),/工作目录/);
  await assert.rejects(windowsCodexDirectory(path.join(dir,'missing')),/工作目录/);
  const link=path.join(dir,'link'),target=path.join(dir,'target');
  await fs.mkdir(target);
  await fs.symlink(target,link,process.platform==='win32'?'junction':'dir');
  await assert.rejects(windowsCodexDirectory(link),/工作目录/);
});

test('Windows aliases and custom roots use one real path per folder without modifying saved config',
  {skip:process.platform!=='win32'},async t=>{
    const dir=await workspace(t),cwd=path.join(dir,'Project'),root=path.join(dir,'Extra');
    await fs.mkdir(cwd);
    await fs.mkdir(root);
    const alternate=async folder=>{
      const alias=path.join(dir,path.basename(folder).toUpperCase());
      return await fs.realpath(alias).catch(()=>null)===await fs.realpath(folder) ? alias : folder;
    };
    const custom=path.join(dir,'config.toml');
    const settings='[sandbox_workspace_write]\nwritable_roots = '+JSON.stringify([root,await alternate(root)]);
    await fs.writeFile(custom,settings);
    const source={cwd:await alternate(cwd),request:{approvalMode:'codex-custom',sessionId:'existing'},
      paths:{interactiveCodex:true,codexPermissionFile:custom}};
    const turn={...source};
    await adapters.codex.prepare(turn,'0.178.0',true);
    assert.equal(turn.cwd,await fs.realpath(cwd));
    assert.equal(source.cwd,await alternate(cwd));
    assert.equal(turn.request.sessionId,'existing');
    assert.deepEqual(turn.paths.customCodexPermissions.workspace.writable_roots,[await fs.realpath(root)]);
    assert.equal(await fs.readFile(custom,'utf8'),settings);
    await fs.rmdir(root);
    await assert.rejects(customSettings(custom),/自定义可写目录/);
  });
