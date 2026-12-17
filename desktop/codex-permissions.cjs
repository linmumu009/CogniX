'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {parse} = require('smol-toml');

const template = `# CogniX Codex permissions
# Used only when Custom (config.toml) is selected.
sandbox_mode = "workspace-write"
approval_policy = "on-request"
approvals_reviewer = "user"

[sandbox_workspace_write]
network_access = false
writable_roots = []
exclude_tmpdir_env_var = true
exclude_slash_tmp = true
`;

const sandboxTypes = {'read-only':'readOnly','workspace-write':'workspaceWrite','danger-full-access':'dangerFullAccess'};
const workspaceDefaults = {network_access:false,writable_roots:[],exclude_tmpdir_env_var:true,exclude_slash_tmp:true};

async function codexConfigFile(filename) {
  const directory = path.dirname(filename);
  await fs.mkdir(directory,{recursive:true,mode:0o700});
  if ((await fs.lstat(directory)).isSymbolicLink()) throw new Error('CogniX 的 Codex 权限目录不能使用符号链接。');
  try { await fs.writeFile(filename,template,{flag:'wx',mode:0o600}); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const stat = await fs.lstat(filename);
  if (!stat.isFile() || stat.size > 64*1024) throw new Error('CogniX 的 Codex 权限配置须为 64 KiB 以内的普通文件。');
  return filename;
}

// Codex compares its legacy and native Windows sandbox roots by spelling.
// An 8.3 alias such as PROGRA~1 can therefore fail before any approval event.
// Bind only the per-turn paths to their real directories. Never add aliases as
// extra grants or persist a replacement path in the user's workspace/config.
async function windowsCodexDirectory(input, label = '工作目录') {
  try {
    const original = await fs.stat(input,{bigint:true});
    if (!original.isDirectory()) throw new Error();
    const real = await fs.realpath(input);
    if (real !== input) {
      const target = await fs.stat(real,{bigint:true});
      if (original.dev !== target.dev || original.ino !== target.ino) throw new Error();
      // Only expand aliases and casing, never follow a redirected workspace.
      for (let current = path.resolve(input); path.dirname(current) !== current; current = path.dirname(current)) {
        if ((await fs.lstat(current)).isSymbolicLink()) throw new Error();
      }
    }
    return real;
  } catch {
    throw new Error('无法确认 Codex '+label+'的真实路径。请检查目录是否存在或被重定向。消息尚未发出。');
  }
}

async function customSettings(filename) {
  const filespec = await codexConfigFile(filename);
  let settings;
  try { settings = parse((await fs.readFile(filespec,'utf8')).replace(/^\uFEFF/,'')); }
  catch { throw new Error('CogniX 的 Codex 权限配置不是有效的 TOML。请在智能体管理中检查 config.toml。'); }
  const {sandbox_mode:sandbox = 'workspace-write',approval_policy:approvalPolicy = 'on-request',
    approvals_reviewer:reviewer = 'user',sandbox_workspace_write:workspace = {},...unsupported} = settings;
  if (Object.keys(unsupported).length || typeof sandbox !== 'string' || !Object.hasOwn(sandboxTypes,sandbox) ||
      !['on-request','never'].includes(approvalPolicy) || !['user','auto_review','guardian_subagent'].includes(reviewer) ||
      !workspace || Object.getPrototypeOf(workspace) !== Object.prototype ||
      Object.keys(workspace).some(key => !Object.hasOwn(workspaceDefaults,key) ||
        (key === 'writable_roots' ? !Array.isArray(workspace[key]) ||
          !workspace[key].every(root => typeof root === 'string' && path.isAbsolute(root) && !root.includes('\0')) :
          typeof workspace[key] !== 'boolean'))) {
    throw new Error('CogniX 的 Codex 权限配置包含不支持的设置。请检查沙箱、批准策略和工作区权限。');
  }
  const resolved = {...workspaceDefaults,...workspace};
  if (process.platform === 'win32' && sandbox === 'workspace-write') {
    const roots = new Set();
    for (const root of resolved.writable_roots) roots.add(await windowsCodexDirectory(root,'自定义可写目录'));
    resolved.writable_roots = [...roots];
  }
  return {sandbox,approvalPolicy,reviewer,workspace:resolved};
}

function permissionPreset(mode) {
  if (mode === 'never') return {approvalPolicy:'never',reviewer:'user'};
  if (mode === 'codex-full-access') return {sandbox:'danger-full-access',approvalPolicy:'never',reviewer:'user'};
  return {sandbox:'workspace-write',approvalPolicy:'on-request',reviewer:mode === 'guardian' ? 'auto_review' : 'user',
    workspace:workspaceDefaults};
}

function codexPermissions(paths,mode) {
  const {sandbox,approvalPolicy,reviewer,workspace} = paths.customCodexPermissions || permissionPreset(mode);
  const approvalsReviewer = reviewer === 'user' ? 'user' :
    paths.codexVersion && paths.codexVersion !== '0.117.0' ? 'auto_review' : 'guardian_subagent';
  const config = {'features.default_mode_request_user_input':true};
  if (sandbox === 'workspace-write') {
    Object.assign(config,{sandbox_workspace_write:workspace});
    if (process.platform === 'win32') config['windows.sandbox'] = 'unelevated';
  }
  return {params:{approvalPolicy,approvalsReviewer,config,...(sandbox && {sandbox})},confirmed(result) {
    if (result?.approvalPolicy !== approvalPolicy || result?.approvalsReviewer !== approvalsReviewer ||
        (sandbox && result?.sandbox?.type !== sandboxTypes[sandbox])) return false;
    if (sandbox !== 'workspace-write') return true;
    if (result.sandbox.networkAccess !== workspace.network_access) return false;
    // Older versions do not report runtimeWorkspaceRoots. Where present,
    // check the actual grants before allowing turn/start on a resumed thread.
    if (paths.codexSandboxCwd) {
      if (result.cwd !== paths.codexSandboxCwd) return false;
      if (result.runtimeWorkspaceRoots !== undefined) {
        const expected = new Set([paths.codexSandboxCwd,...workspace.writable_roots]);
        const roots = result.runtimeWorkspaceRoots;
        if (!Array.isArray(roots) || roots.some(root=>!expected.has(root)) || new Set(roots).size !== expected.size)
          return false;
      }
    }
    return true;
  }};
}

module.exports = {codexConfigFile,customSettings,codexPermissions,windowsCodexDirectory};
