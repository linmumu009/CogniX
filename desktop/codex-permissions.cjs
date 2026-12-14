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
  return {sandbox,approvalPolicy,reviewer,workspace:{...workspaceDefaults,...workspace}};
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
    return sandbox !== 'workspace-write' || result.sandbox.networkAccess === workspace.network_access;
  }};
}

module.exports = {codexConfigFile,customSettings,codexPermissions};
