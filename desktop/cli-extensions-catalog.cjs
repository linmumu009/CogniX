'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {parse} = require('jsonc-parser');
const YAML = require('yaml');

const safeName = name => typeof name === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(name) &&
  !['constructor','prototype','__proto__'].includes(name);
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const list = value => Array.isArray(value) ? value : [];
const present = async file => fs.stat(file).then(() => true,error => {
  if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
  throw error;
});

async function readText(file, limit=2*1024*1024) {
  try {
    const info = await fs.stat(file);
    if (!info.isFile() || info.size > limit) throw new Error('配置格式或大小不受支持：'+path.basename(file));
    return await fs.readFile(file,'utf8');
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return '';
    throw error;
  }
}
function parseConfig(text,file) {
  if (!text.trim()) return {};
  const errors = [];
  const data = parse(text.replace(/^\uFEFF/,''),errors,{allowTrailingComma:true});
  if (errors.length || !data || typeof data !== 'object' || Array.isArray(data))
    throw new Error('无法解析 '+path.basename(file)+'，请在官方 CLI 配置中修复后刷新。');
  return data;
}
async function readConfig(file) {return parseConfig(await readText(file),file);}
async function files(dir) {
  try {return (await fs.readdir(dir,{withFileTypes:true})).slice(0,512);}
  catch (error) {if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];throw error;}
}
function locations(h,env,cwd) {
  const home = env.USERPROFILE || env.HOME || os.homedir();
  const user = h === 'codex' ? env.CODEX_HOME || path.join(home,'.codex') :
    h === 'stepcode' ? env.STEP_CODING_AGENT_DIR || path.join(home,'.stepcode','agent') :
    h === 'gemini' ? path.join(env.GEMINI_CLI_HOME || home,'.gemini') : env.QWEN_HOME || path.join(home,'.qwen');
  return {home,user,workspace:path.join(cwd,'.'+h),cwd};
}
function id(kind,source,name) {
  return kind+'-'+createHash('sha256').update(source+'\0'+name).digest('hex').slice(0,32);
}
function makeRow(kind,name,source,fields) {
  return {id:id(kind,source,name),kind,name,source,description:'',enabled:true,status:'已配置，运行时由 CLI 加载',
    registration:'configured',discovery:'local',permissions:[],actions:[],...fields};
}
function transportInfo(v) {
  if (typeof v.command === 'string') return 'stdio · 本地子进程';
  if (v.httpUrl || v.type === 'http') return 'HTTP · 远程服务';
  return v.type === 'sse' ? 'SSE · 远程服务' : '网络 MCP 服务';
}
function mcpRow(name,info,file,{h,user,blocked,disabled,reason,scope,scopeLabel}) {
  const permissions = [transportInfo(info),info.trust === true ?
    '配置授予工具调用免确认权限' : '工具调用遵循 CLI 审批策略'];
  const includes = list(info.includeTools || info.enabled_tools).filter(safeName);
  const excludes = list(info.excludeTools || info.disabled_tools).filter(safeName);
  if (includes.length) permissions.push('工具白名单：'+includes.slice(0,20).join('、'));
  if (excludes.length) permissions.push('工具排除：'+excludes.slice(0,20).join('、'));
  if (info.env || info.headers || info.oauth || info.bearer_token_env_var) permissions.push('附带环境变量或认证配置，登录状态由 CLI 确认');
  if (h === 'gemini' && name.includes('_')) permissions.push('Gemini 0.71.1 的策略按首个下划线拆分服务名。需要按服务授权时，建议为该连接使用短横线名称。');
  const enabled = !blocked && !disabled;
  return makeRow('mcp',name,file,{enabled,scope,description:scopeLabel+' · MCP 服务器',permissions,
    actions:user ? [...(h === 'stepcode' || blocked ? [] : [enabled ? 'disable':'enable']),'remove'] : [],
    status:reason || (enabled ? '已配置，连接与工具授权待运行时确认' : '配置已停用'),
    ...(enabled ? {insertText:'请使用 MCP 服务 '+name+' 提供的工具'} : {})});
}
function hasName(names,name,h) {
  return list(names).some(entry => typeof entry === 'string' &&
    (h === 'gemini' ? entry.toLowerCase() === name.toLowerCase() : entry === name));
}
function extensionEnabled(rules,name,cwd) {
  let enabled = true;
  const current = '/'+cwd.replace(/\\/g,'/').replace(/^\/|\/$/g,'')+'/';
  for (const rule of list(rules[name]?.overrides)) {
    if (typeof rule !== 'string') continue;
    const value = rule.replace(/^!/,'');
    const star = value.endsWith('*');
    if (star ? current.startsWith(value.slice(0,-1)) : current === value) enabled = !rule.startsWith('!');
  }
  return enabled;
}
function extensionPermissions(manifest) {
  const names = Object.keys(object(manifest.mcpServers)).filter(safeName);
  const out = ['扩展可读取工作区，并通过 CLI 执行代码'];
  if (names.length) out.push('清单声明的 MCP：'+names.slice(0,20).join('、'));
  if (manifest.hooks) out.push('清单声明了事件钩子');
  return out;
}
async function scanExtensions(h,dir,cwd,user,rows,disabledSkills) {
  const scope=user ? 'user' : 'workspace';
  const rules = await readConfig(path.join(dir,'extension-enablement.json'));
  for (const child of await files(dir)) {
    if (!child.isDirectory() || child.name.startsWith('.')) continue;
    const base = path.join(dir,child.name);
    const manifestFile = path.join(base,h+'-extension.json');
    const manifest = await readConfig(manifestFile);
    if (!safeName(manifest.name)) continue;
    const metadata = await readConfig(path.join(base,'.'+h+'-extension-install.json'));
    const enabled = extensionEnabled(rules,manifest.name,cwd);
    const local = typeof metadata.source === 'string' && path.isAbsolute(metadata.source);
    const updatable = ['git','github-release','npm'].includes(metadata.type) || local && metadata.type !== 'link';
    rows.push(makeRow('extension',manifest.name,manifestFile,{enabled,scope,registration:'installed',
      description:[typeof manifest.version === 'string' ? manifest.version.slice(0,48):'',local ? '本机来源':'已安装清单'].filter(Boolean).join(' · '),
      status:enabled ? '当前工作目录配置已启用，信任由 CLI 判定' : '当前工作目录的扩展已停用',
      permissions:extensionPermissions(manifest),actions:user ? [enabled ? 'disable':'enable',...(updatable ? ['update'] : []),'remove'] : []}));
    const mcpFile = manifestFile;
    for (const [name,config] of Object.entries(object(manifest.mcpServers))) if (safeName(name)) {
      rows.push(mcpRow(name,object(config),mcpFile,{h,blocked:!enabled,scope,scopeLabel:'扩展 '+manifest.name,
        reason:enabled ? '随扩展加载，工具由 CLI 在运行时发现' : '所属扩展已停用'}));
    }
    await scanSkills(h,path.join(base,'skills'),{managed:false,scope,disabled:disabledSkills,active:enabled},rows);
  }
}
async function scanSkills(h,dir,{managed,scope,disabled,active=true,builtin=false},rows) {
  for (const entry of await files(dir)) {
    if (!(entry.isDirectory() || entry.isSymbolicLink()) || entry.name.startsWith('.')) continue;
    const file = path.join(dir,entry.name,'SKILL.md');
    const text = await readText(file,1024*1024);
    const header = /^\uFEFF?---\s*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
    if (!header) continue;
    let metadata;
    try {metadata = YAML.parse(header[1],{schema:'core',maxAliasCount:0,logLevel:'silent'});} catch {continue;}
    const name = metadata?.name || entry.name;
    if (!safeName(name) || typeof metadata?.description !== 'string' || !metadata.description.trim()) continue;
    const summary = metadata.description.trim().replace(/\s+/g,' ').slice(0,360);
    const enabled = active && !hasName(disabled,name,h);
    rows.push(makeRow('skill',name,file,{scope,registration:builtin ? 'bundled' : 'installed',
      enabled:enabled && builtin ? null:enabled,description:summary,permissions:['技能激活后，CLI 可读取技能说明和随附的资源'],
      actions:managed && ['gemini','qwen'].includes(h) ? [enabled ? 'disable':'enable',...(h === 'gemini' && name === entry.name ? ['remove']:[])] : [],
      status:enabled ? (builtin ? '发行包内置，CLI 按会话条件加载' : '技能清单已发现，激活受 CLI 策略约束'):'技能已停用',
      ...(enabled ? {insertText:'请使用 '+name+' 技能处理以下任务'} : {})}));
  }
}
function hooks(config,file,scope,rows) {
  for (const [event,groups] of Object.entries(object(config.hooks))) {
    if (!safeName(event) || !Array.isArray(groups)) continue;
    const count = groups.reduce((n,item) => n+list(item?.hooks).length,0);
    if (!count) continue;
    const enabled = config.hooksConfig?.enabled !== false && config.hooks?.enabled !== false;
    rows.push(makeRow('hook',event,file,{enabled,scope,description:count+' 个已声明的事件处理程序',
      status:enabled ? '已配置，实际触发取决于 CLI 事件和审批':'全局钩子设置已停用',permissions:['事件发生时可执行配置中的处理程序']}));
  }
}
async function jsonCatalog(h,loc,env) {
  const rows = [];
  const settingsPath = path.join(loc.user,'settings.json'), workspacePath = path.join(loc.workspace,'settings.json');
  const [user,project,standalone,states] = await Promise.all([readConfig(settingsPath),readConfig(workspacePath),
    h === 'qwen' ? readConfig(path.join(loc.cwd,'.mcp.json')) : {},
    h === 'gemini' ? readConfig(path.join(loc.user,'mcp-server-enablement.json')) : {}]);
  const entries = [[settingsPath,user,true],[workspacePath,project,false]];
  if (h === 'qwen') entries.push([path.join(loc.cwd,'.mcp.json'),standalone,false]);
  for (const [file,config,owned] of entries) {
    for (const [name,raw] of Object.entries(object(config.mcpServers))) {
      if (!safeName(name)) continue;
      const other = owned && (Object.hasOwn(object(project.mcpServers),name) || Object.hasOwn(object(standalone.mcpServers),name));
      const policy = [user,project].find(settings => Array.isArray(settings.mcp?.allowed) && !hasName(settings.mcp.allowed,name,h));
      const externalBlock = hasName(project.mcp?.excluded,name,h);
      const disabled = hasName(user.mcp?.excluded,name,h) || states[name.toLowerCase()]?.enabled === false;
      rows.push(mcpRow(name,object(raw),file,{h,user:owned,disabled,blocked:other || policy || externalBlock,
        scope:owned ? 'user':'workspace',scopeLabel:owned ? '当前用户配置':'工作区配置',reason:other ? '工作区另有同名配置，优先级取决于 CLI 信任状态' :
          policy || externalBlock ? '受工作区或工具白名单限制' : !owned && !disabled ? '工作区声明，信任或批准状态由 CLI 决定' : ''}));
    }
    hooks(config,file,owned ? 'user' : 'workspace',rows);
  }
  const disabled = [...list(user.skills?.disabled),...list(project.skills?.disabled)];
  for (const dir of [env.COGNIX_USER_HARNESS_DIR,env.COGNIX_HARNESS_DIR].filter(Boolean)) {
    const distribution = path.join(dir,h);
    if (!await present(path.join(distribution,'distribution.json'))) continue;
    const builtin = h === 'gemini' ? 'builtin' : 'qwen-code/lib/bundled';
    await scanSkills(h,path.join(distribution,builtin),{managed:false,scope:'bundled',disabled,builtin:true},rows);
    break;
  }
  const aliasHome = h === 'gemini' ? path.dirname(loc.user) : loc.home;
  await scanSkills(h,path.join(aliasHome,'.agents','skills'),{managed:false,scope:'user',disabled},rows);
  await scanSkills(h,path.join(loc.user,'skills'),{managed:true,scope:'user',disabled},rows);
  await scanSkills(h,path.join(loc.cwd,'.agents','skills'),{managed:false,scope:'workspace',disabled},rows);
  await scanSkills(h,path.join(loc.workspace,'skills'),{managed:false,scope:'workspace',disabled},rows);
  await scanExtensions(h,path.join(loc.user,'extensions'),loc.cwd,true,rows,disabled);
  if (h === 'qwen') await scanExtensions(h,path.join(loc.workspace,'extensions'),loc.cwd,false,rows,disabled);
  return rows;
}
module.exports = {locations,safeName,object,list,present,readText,parseConfig,readConfig,files,makeRow,
  extensionPermissions,mcpRow,scanSkills,hooks,jsonCatalog};
