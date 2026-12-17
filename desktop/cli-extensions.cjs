'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const {modify,applyEdits} = require('jsonc-parser');
const {parse:parseToml} = require('smol-toml');
const {locations,safeName,list,object,present,readText,parseConfig,readConfig,files,makeRow,
  extensionPermissions,mcpRow,scanSkills,hooks,jsonCatalog} = require('./cli-extensions-catalog.cjs');

const execute = promisify(execFile);
const operations = new Map();
const addKinds = {gemini:['mcp','skill','extension'],qwen:['mcp','extension'],stepcode:['mcp','extension']};

async function official(h,paths,cwd,args) {
  if (!paths.executable) throw new Error('官方 CLI 桥接缺失，请在智能体管理中检查安装。');
  try {
    const result = await execute(paths.executable,['extension-cli','--harness',h,...args],
      {env:paths.env,cwd,timeout:45000,maxBuffer:4*1024*1024,windowsHide:true});
    // Some native commands report a failure on stderr and still exit zero.
    // Diagnostics may contain URLs, credentials or command-line arguments.
    if (/^\s*(?:\x1b\[[\d;]*m)*Error:/im.test(result.stderr)) throw Object.assign(new Error(),{stderr:result.stderr});
    return result.stdout;
  } catch (error) {
    const operation = ['skills','extensions','mcp'].includes(args[0]) ? args.slice(0,2).join(' ') : args[0];
    if (/not trusted|信任/.test(error.stderr || '')) throw new Error('来源目录尚未获得信任，请在官方 CLI 中核对该目录后重试。');
    if (h === 'gemini' && /Installation cancelled|Do you want to continue/i.test((error.stderr || '')+' '+(error.stdout || '')))
      throw new Error('Gemini 要求就扩展权限交互确认，请在官方 CLI 中完成更新后刷新。');
    throw new Error(error.killed ? '官方 CLI 操作超时，请检查安装或连接后重试。' :
      h+' '+operation+' 未完成，请检查 CLI 版本、来源、权限和工作区信任后重试。');
  }
}

// Edit only the selected native setting. Keep unrelated secrets and JSONC
// comments in place, including provider routing set by a concurrent launch.
async function changeFile(file,key,compute) {
  await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});
  for (let attempt=0;attempt<3;attempt++) {
    const original = await readText(file);
    const data = parseConfig(original,file);
    const value = compute(data);
    const bom = original.startsWith('\uFEFF') ? '\uFEFF' : '';
    const source = original.slice(bom.length) || '{}\n';
    const edits = modify(source,key,value,{formattingOptions:{insertSpaces:true,tabSize:2,eol:source.includes('\r\n')?'\r\n':'\n'}});
    if (!edits.length) return;
    const temp = file+'.'+randomUUID()+'.tmp';
    try {
      const existing = await fs.lstat(file).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
      if (existing && (!existing.isFile() || existing.nlink > 1)) throw new Error('请在官方 CLI 中修改链接的配置文件。');
      await fs.writeFile(temp,bom+applyEdits(source,edits),{flag:'wx',mode:existing ? existing.mode & 0o777 : 0o600});
      if (await readText(file) !== original) continue;
      await fs.rename(temp,file); return;
    } finally {await fs.rm(temp,{force:true});}
  }
  throw new Error('配置正被其他程序修改，请刷新后重试。');
}
function serverInput(op) {
  if (!safeName(op.name)) throw new Error('MCP 名称需以字母或数字开头，使用字母、数字、点、下划线或短横线。');
  if (op.transport === 'stdio') {
    if (typeof op.command !== 'string' || !op.command.trim() || op.command.length > 2000 ||
        /^[\s-]/.test(op.command) || /[\0\r\n]/.test(op.command) || !Array.isArray(op.args) || op.args.length > 128 ||
        op.args.some(s => typeof s !== 'string' || s.length > 4096 || /[\0\r\n]/.test(s)))
      throw new Error('请输入可执行程序和有效的逐项参数。');
    return {command:op.command,args:op.args};
  }
  let url;
  try {url = new URL(op.url);} catch {}
  if (op.transport !== 'http' || !url || !['http:','https:'].includes(url.protocol) ||
      url.username || url.password || url.hash || url.search || op.url.length > 4096)
    throw new Error('请输入不含凭据、查询串或片段的 HTTP(S) MCP 地址。');
  return {url:url.href};
}
function stepPackage(ref,settingsFile,base) {
  const source = typeof ref === 'string' ? ref : ref?.source;
  if (typeof source !== 'string' || !source || source.startsWith('-') || /[\r\n\0]/.test(source)) return;
  const local = path.isAbsolute(source) || /^\.\.?[\\/]/.test(source);
  // Registry references may embed auth details. Use the settings record for
  // actions and never send its raw URL to the renderer.
  let basename;
  if (local) basename = path.basename(source);
  else if (source.startsWith('npm:')) basename = source.slice(4).split('/').pop();
  else {try {basename = path.posix.basename(new URL(source.replace(/^git:/,'')).pathname);} catch {}}
  const label = basename?.replace(/[^a-zA-Z0-9_.@-]/g,'').slice(-100) || 'Step 扩展包';
  const row = makeRow('extension',label,settingsFile,{registration:'installed',description:local ? '本地引用，来源变更在下轮重新加载':'官方包管理器记录',
    status:'已安装，资源可受包过滤规则限制',permissions:['CLI 可加载扩展代码、技能和模板'],actions:[]});
  row.id = makeRow('extension',source,settingsFile,{}).id;
  return {row,source:local ? path.resolve(base,source) : source,local};
}
async function stepCatalog(loc) {
  const rows = [], references = new Map(), agent = loc.user, parent = path.dirname(agent);
  for (const base of [agent,loc.workspace]) {
    const user = base === agent;
    const scope = user ? 'user' : 'workspace';
    const configFile = path.join(user ? parent : base,'config.toml');
    let config;
    try {config = parseToml(await readText(configFile));}
    catch {throw new Error('无法解析 Step Code 的 config.toml，请修复后刷新。');}
    for (const [name,value] of Object.entries(object(config.mcp_servers))) if (safeName(name)) {
      rows.push(mcpRow(name,object(value),configFile,{h:'stepcode',user,disabled:value?.enabled===false,
        scope,scopeLabel:user ? '当前用户配置':'工作区配置',reason:user ? '' : '项目声明，取决于 Step 工作区信任'}));
    }
    const settingsFile = path.join(base,'settings.json'), settings = await readConfig(settingsFile);
    for (const entry of list(config.packages ?? settings.packages)) {
      const parsed = stepPackage(entry,config.packages ? configFile : settingsFile,base);
      if (!parsed) continue;
      parsed.row.scope = scope;
      if (base === agent) parsed.row.actions = [...(parsed.local ? [] : ['update']),'remove'];
      rows.push(parsed.row); references.set(parsed.row.id,parsed.source);
    }
    await scanSkills('stepcode',path.join(base,'skills'),{managed:false,scope,disabled:[]},rows);
    for (const entry of await files(path.join(base,'extensions'))) {
      if (entry.name.startsWith('.')) continue;
      const p = path.join(base,'extensions',entry.name);
      if (entry.isDirectory() ? !await present(path.join(p,'index.ts')) && !await present(path.join(p,'index.js')) :
          !entry.isFile() || !/\.(?:ts|js)$/.test(entry.name)) continue;
      rows.push(makeRow('extension',entry.name,p,{scope,registration:'installed',enabled:null,description:'原生扩展入口',permissions:['CLI 可执行此扩展的本地代码'],
        status:'已发现，CLI 依据启动选项和信任决定加载'}));
    }
    for (const entry of await files(path.join(base,'prompts'))) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      const name = entry.name.slice(0,-3);
      if (safeName(name)) rows.push(makeRow('template',name,path.join(base,'prompts',entry.name),{scope,
        description:'Step 原生提示模板',status:'可在 Step 交互界面使用 /'+name,permissions:['CLI 展开本地模板正文']}));
    }
  }
  await scanSkills('stepcode',path.join(parent,'skills'),{managed:false,scope:'user',disabled:[]},rows);
  for (const entry of await files(path.join(parent,'plugins'))) {
    if (!entry.isDirectory()) continue;
    const f = path.join(parent,'plugins',entry.name,'step.plugin.json');
    const manifest = await readConfig(f);
    if (safeName(manifest.id)) rows.push(makeRow('extension',manifest.id,f,{scope:'user',registration:'installed',enabled:null,description:'Step 插件清单',
      status:'已安装，依赖与服务账号由 Step 确认',permissions:extensionPermissions(manifest)}));
  }
  return {rows,references};
}
// Listing through app-server can load external programs. On a CLI without
// verified extension management, inspect declarations only, never the runtime.
async function codexDeclarations(loc) {
  const rows = [];
  for (const [scope,base] of [['user',loc.user],['workspace',loc.workspace]]) {
    const file = path.join(base,'config.toml');
    let config;
    try {config = parseToml(await readText(file));}
    catch {throw new Error('无法解析 Codex 的 config.toml，请修复后刷新。');}
    for (const [name,server] of Object.entries(object(config.mcp_servers))) {
      if (safeName(name)) rows.push(mcpRow(name,object(server),file,{h:'codex',scope,
        scopeLabel:scope === 'user' ? '当前用户配置' : '工作区配置'}));
    }
    for (const [name,plugin] of Object.entries(object(config.plugins))) {
      if (name.split('@').length === 2 && name.split('@').every(safeName) && typeof plugin?.enabled === 'boolean')
        rows.push(makeRow('plugin',name,file,{scope}));
    }
    for (const [name,role] of Object.entries(object(config.agents))) {
      if (safeName(name) && (role?.description || role?.config_file))
        rows.push(makeRow('agent',name,file,{scope,description:typeof role.description === 'string' ? role.description.slice(0,360) : ''}));
    }
    for (const entry of await files(path.join(base,'agents'))) {
      if (!entry.isFile() || !entry.name.endsWith('.toml')) continue;
      const source = path.join(base,'agents',entry.name);
      let role;
      try {role = parseToml(await readText(source));} catch {continue;}
      if (safeName(role.name) && typeof role.description === 'string')
        rows.push(makeRow('agent',role.name,source,{scope,description:role.description.slice(0,360)}));
    }
    const hooksFile = path.join(base,'hooks.json');
    hooks(await readConfig(hooksFile),hooksFile,scope,rows);
    await scanSkills('codex',path.join(base,'skills'),{scope,disabled:[]},rows);
    const home = scope === 'user' ? loc.home : loc.cwd;
    await scanSkills('codex',path.join(home,'.agents','skills'),{scope,disabled:[]},rows);
  }
  return rows;
}

async function localDeclarations(h,env,cwd) {
  const loc = locations(h,env,cwd);
  if (h === 'codex') return codexDeclarations(loc);
  if (h === 'stepcode') return (await stepCatalog(loc)).rows;
  if (h === 'qwen' || h === 'gemini') return jsonCatalog(h,loc,env);
  throw new Error('此 CLI 没有可用的扩展适配器。');
}
async function snapshot(h,paths,loc) {
  const {rows,references} = h === 'stepcode' ? await stepCatalog(loc) : {rows:await jsonCatalog(h,loc,paths.env)};
  const notices = ['权限与启停读取自当前连接的 CLI 配置。新一轮调用重新加载，工作区信任、账号授权及运行时工具发现由 CLI 决定。'];
  if (h === 'stepcode') notices.push('本地包引用源目录，修改后下轮生效。祖先目录和包内按过滤规则加载的额外技能可在 Step 中查看。');
  if (h === 'gemini') notices.push('安装本地扩展前，需在 Gemini CLI 中信任所选来源目录。扩展启停作用于当前工作目录。');
  if (h === 'gemini' && rows.some(item => item.kind === 'mcp')) {
    notices.push('Gemini 非交互聊天只提供策略允许的工具。可用 TOML 规则的 mcpName 和 toolName 授权单个工具。当前连接的策略目录 · '+path.join(loc.user,'policies'));
  }
  if (h === 'qwen') notices.push('项目 MCP 可能需要在 Qwen 中批准。指定单个服务器的 reconnect 在 0.28.6 存在参数冲突，新启动的聊天轮次会重新连接。');
  return {items:rows,notices,addKinds:addKinds[h],references};
}
async function addItem(h,paths,loc,op,rows) {
  if (!addKinds[h].includes(op.kind)) throw new Error('此 CLI 不支持该安装入口。');
  if (op.kind === 'mcp') {
    const v = serverInput(op);
    if (rows.some(row => row.kind === 'mcp' && row.name.toLowerCase() === op.name.toLowerCase()))
      throw new Error('此连接或工作区已有同名 MCP 服务。');
    if (h === 'stepcode') {
      await official(h,paths,loc.cwd,['mcp','add',op.name,...(v.command ? ['--',v.command,...v.args] : ['--url',v.url])]);
    } else {
      const entry = v.command ? v : h === 'qwen' ? {httpUrl:v.url} : {type:'http',url:v.url};
      await changeFile(path.join(loc.user,'settings.json'),['mcpServers',op.name],data => {
        if (Object.hasOwn(object(data.mcpServers),op.name)) throw new Error('MCP 服务已存在，请刷新。');
        return entry;
      });
    }
    return;
  }
  if (typeof op.path !== 'string' || !path.isAbsolute(op.path)) throw new Error('请选择本地安装目录。');
  const dir = await fs.realpath(op.path);
  if (!(await fs.stat(dir)).isDirectory()) throw new Error('安装来源必须是目录。');
  const manifest = h === 'stepcode' ? 'package.json' : op.kind === 'skill' ? 'SKILL.md' : h+'-extension.json';
  if (!await present(path.join(dir,manifest))) throw new Error('选中目录缺少 '+manifest+'。');
  if (h === 'stepcode') await official(h,paths,loc.cwd,['install',dir]);
  else await official(h,paths,loc.cwd,[op.kind === 'skill' ? 'skills':'extensions','install',dir,'--consent',
    ...(h === 'gemini' && op.kind === 'extension' ? ['--skip-settings'] : [])]);
}
async function mutate(h,paths,loc,item,type,references) {
  if (!item || !item.actions.includes(type)) throw new Error('该操作不适用于此来源或当前状态，请刷新。');
  const settings = path.join(loc.user,'settings.json');
  if (item.kind === 'mcp' && h !== 'stepcode') {
    if (type === 'remove') await changeFile(settings,['mcpServers',item.name],() => undefined);
    if (type === 'enable' || type === 'disable') {
      const on = type === 'enable';
      await changeFile(settings,['mcp','excluded'],s => {
        const kept = list(s.mcp?.excluded).filter(x => !(typeof x === 'string' &&
          (h === 'gemini' ? x.toLowerCase() === item.name.toLowerCase() : x === item.name)));
        return on ? kept : [...kept,item.name];
      });
      if (on && h === 'gemini') {
        const flag = path.join(loc.user,'mcp-server-enablement.json');
        if ((await readConfig(flag))[item.name.toLowerCase()]?.enabled === false)
          await changeFile(flag,[item.name.toLowerCase()],() => undefined);
      }
    }
  } else if (h === 'stepcode') {
    const ref = references.get(item.id);
    await official(h,paths,loc.cwd,item.kind === 'mcp' ? ['mcp','remove',item.name] :
      type === 'update' ? ['update','--extension',ref] : ['remove',ref]);
  } else if (item.kind === 'skill' && type !== 'remove') {
    await changeFile(settings,['skills','disabled'],s => {
      const kept = list(s.skills?.disabled).filter(x => x !== item.name);
      return type === 'enable' ? kept : [...kept,item.name];
    });
  } else {
    const group = item.kind === 'skill' ? 'skills':'extensions';
    await official(h,paths,loc.cwd,[group,type === 'remove' ? 'uninstall':type,item.name,
      ...(['disable','enable'].includes(type) ? ['--scope','workspace'] : [])]);
  }
}
async function run(h,paths,loc,op) {
  let result = await snapshot(h,paths,loc);
  if (op.type !== 'list') {
    const row = result.items.find(item => item.id === op.id);
    if (op.type === 'add') await addItem(h,paths,loc,op,result.items);
    else await mutate(h,paths,loc,row,op.type,result.references || new Map());
    const next = await snapshot(h,paths,loc);
    const now = next.items.find(item => item.id === op.id);
    if (op.type === 'remove' && now || op.type === 'enable' && !now?.enabled ||
        op.type === 'disable' && now?.enabled !== false ||
        op.type === 'add' && op.kind === 'mcp' && !next.items.some(i => i.kind === 'mcp' && i.name === op.name))
      throw new Error('官方配置尚未体现该修改，请刷新后核对工作区策略。');
    result = next;
  }
  const {references,...publicResult} = result;
  return publicResult;
}
function cliExtensions(h,paths,cwd,op={type:'list'}) {
  if (!Object.hasOwn(addKinds,h)) throw new Error('此 CLI 没有可用的扩展适配器。');
  const loc = locations(h,paths.env,cwd), key = h+':'+loc.user;
  const next = (operations.get(key) || Promise.resolve()).catch(() => {}).then(() => run(h,paths,loc,op));
  operations.set(key,next);
  next.finally(() => {if (operations.get(key) === next) operations.delete(key);}).catch(() => {});
  return next;
}
module.exports = {cliExtensions,localDeclarations};
