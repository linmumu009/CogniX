'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const {createHash} = require('node:crypto');
const {withCodexServer} = require('./codex-extensions-rpc.cjs');

const connections = new Map();
const authorizations = new Map();
const authMessages = new Map();
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const safeName = name => typeof name === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(name);
const text = value => typeof value === 'string' ? value.replace(/[\x00-\x1f]/g,' ').slice(0,480) : '';
const list = values => Array.isArray(values) ? values : [];
const row = (kind,id,name,source) => ({id,kind,name:text(name),source:text(source),
  description:'',status:'',permissions:[],actions:[],enabled:null});
const toolIdentity = name => typeof name === 'string' && /^[\w-]+$/.test(name);
const authLabel = {unsupported:'未声明 OAuth',notLoggedIn:'尚未完成 OAuth 登录',oAuth:'OAuth 已连接',bearerToken:'使用令牌'};

function serverConfig(op) {
  if (!safeName(op.name)) throw new Error('MCP 名称可用英文字母、数字、下划线和连字符，最多 80 位。');
  if (op.transport === 'http') {
    let u;
    try {u = new URL(op.url);} catch {}
    if (!u || u.username || u.password || u.search || u.hash || !(
      u.protocol === 'https:' || u.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(u.hostname))) {
      throw new Error('请输入无账号、查询串和片段的 HTTPS 地址，本机回环服务也可使用 HTTP。');
    }
    return {url:u.href};
  }
  if (op.transport !== 'stdio' || typeof op.command !== 'string' || !path.isAbsolute(op.command) ||
      op.command.length > 2000 || /[\x00-\x1f]/.test(op.command) ||
      !Array.isArray(op.args) || op.args.length > 64 ||
      op.args.some(arg => typeof arg !== 'string' || arg.length > 4000 || /[\x00-\x1f]/.test(arg))) {
    throw new Error('本地 MCP 需要可执行文件的绝对路径和独立参数。');
  }
  return {command:op.command,args:op.args};
}

function location(server) {
  if (typeof server.url === 'string') {
    try {return 'HTTP · '+new URL(server.url).origin;} catch {return 'HTTP';}
  }
  return 'stdio · '+path.basename(server.command || '本地程序');
}

function mcpRows(config,scope) {
  const records=[];
  const servers=config.config.mcp_servers || {};
  const scopeKey=hash(scope);
  for (const job of authorizations.values()) {
    if (job.scopeKey!==scopeKey) continue;
    const active=Object.hasOwn(servers,job.name) && servers[job.name];
    if (!active || active.enabled===false || hash(active)!==job.digest) job.controller.abort();
  }
  for (const [name,server] of Object.entries(servers)) {
    if (!server || typeof server !== 'object') continue;
    const origins = Object.entries(config.origins || {}).filter(([key]) => key.startsWith('mcp_servers.'+name+'.')).map(([,v])=>v.name);
    const source=origins.find(layer=>layer.type!=='user') || origins[0];
    const editable=safeName(name) && origins.length > 0 && origins.every(layer=>layer.type==='user');
    const item=row('mcp','mcp:'+name,name,source?.file || source?.dotCodexFolder || 'Codex 配置');
    const layer=source?.type;
    item.scope=layer==='project' ? 'workspace' : ['user','system'].includes(layer) ? layer : 'effective';
    item.registration='configured';
    const key=hash([scope,name]), authKey=hash([scope[0],name]), digest=hash(server);
    const cache=connections.get(key);
    if (cache && (cache.digest!==digest || Date.now()-cache.time>15*60000)) connections.delete(key);
    const seen=connections.get(key);
    const auth=authorizations.get(authKey);
    const waiting=auth?.digest===digest && !auth.controller.signal.aborted;
    const last=authMessages.get(authKey);
    item.discovery=seen ? 'connected' : 'cli';
    item.enabled=server.enabled!==false;
    item.status=item.enabled ? (seen?.status || '已配置，尚未检查连接') : '已停用';
    item.description=location(server);
    item.permissions=[server.command ? '启动本地进程，访问权限取决于该程序':'向远程服务发送工具参数',
      ...(server.env || server.env_vars || server.http_headers || server.bearer_token_env_var || server.env_http_headers ? ['配置声明了环境变量或认证信息'] : []),
      ...(server.bearer_token_env_var || server.env_vars?.length || server.env_http_headers ? ['桌面探测使用隔离环境，依赖外部环境变量的连接需在官方 CLI 核对'] : []),
      ...(Array.isArray(server.enabled_tools) ? ['限定工具数量 · '+server.enabled_tools.length] : []),
      ...(Array.isArray(server.disabled_tools) ? ['禁用工具数量 · '+server.disabled_tools.length] : [])];
    if (editable) item.actions.push(item.enabled?'disable':'enable','remove');
    if (item.enabled) item.actions.push('reconnect');
    if (waiting) {
      item.actions=['cancelAuth',...item.actions.filter(a=>a==='disable' || a==='remove')];
      item.status='等待浏览器授权';
    } else {
      if (item.enabled && server.url && ['notLoggedIn','oAuth'].includes(seen?.authStatus)) item.actions.push('authorize');
      if (item.enabled && server.url && seen?.authStatus==='oAuth' && safeName(name)) item.actions.push('logout');
      if (last?.digest===digest) item.status+=' · '+last.message;
    }
    if (server.url) item.permissions.push('移除本地配置后，可在服务商账号中撤销已授予的权限');
    records.push({item,name,key,authKey,digest,server});
    if (seen && item.enabled && !waiting && seen.authStatus!=='notLoggedIn') for (const tool of seen.tools) {
      const full='mcp__'+name+'__'+tool.name;
      const child=row('tool','tool:'+hash(full),tool.name,name);
      child.scope=item.scope;child.discovery='connected';
      child.description=text(tool.description);child.enabled=true;child.status='上次连接已发现';
      child.permissions=tool.readOnlyHint ? ['服务声明只读'] : ['权限由 MCP 服务及 Codex 执行策略决定'];
      if (toolIdentity(name) && toolIdentity(tool.name) && full.length <= 64) child.insertText=full;
      records.push({item:child});
    }
  }
  return records;
}

async function hookRows(config) {
  const records = [];
  const enabled=config.config.features?.codex_hooks === true;
  for (const layer of list(config.layers)) {
    if (layer.disabledReason || !['user','project','system'].includes(layer.name.type)) continue;
    const dir=layer.name.dotCodexFolder || (layer.name.file && path.dirname(layer.name.file));
    if (!dir) continue;
    const file=path.join(dir,'hooks.json');
    try {
      const stat=await fs.lstat(file);
      if (!stat.isFile() || stat.size>512*1024) continue;
      const hooks=JSON.parse(await fs.readFile(file,'utf8')).hooks;
      for (const [event,groups] of Object.entries(hooks || {})) {
        if (!safeName(event) || !Array.isArray(groups)) continue;
        const count=groups.reduce((n,g)=>n+list(g?.hooks).length,0);
        if (!count) continue;
        const item=row('hook','hook:'+hash([file,event]),event,file);
        item.scope=layer.name.type==='project' ? 'workspace' : layer.name.type;
        item.registration='configured';item.discovery='local';
        item.description='已声明 '+count+' 个处理器';
        item.enabled=enabled ? null : false;
        item.status=enabled ? '已配置，执行由 Codex 决定' : 'Codex hooks 功能未启用';
        item.permissions=['在事件触发时运行配置的程序'];
        records.push({item});
      }
    } catch (error) {
      if (error.code!=='ENOENT') records.push({notice:'无法读取 hooks 元数据 · '+text(file)});
    }
  }
  return records;
}

async function catalog(call,cwd,scope) {
  const config=await call('config/read',{cwd,includeLayers:true});
  const records=mcpRows(config,scope);
  const notices=[];
  for (const [name,role] of Object.entries(config.config.agents || {})) {
    if (!safeName(name) || !role || typeof role!=='object' || !(role.config_file || role.description)) continue;
    const origin=config.origins?.['agents.'+name+'.description'] || config.origins?.['agents.'+name+'.config_file'];
    const item=row('agent','agent:'+name,name,role.config_file || origin?.name?.file || 'Codex 配置');
    const layer=origin?.name?.type;
    item.scope=layer==='project' ? 'workspace' : ['user','system'].includes(layer) ? layer : 'effective';
    item.registration='configured';item.discovery='cli';
    item.enabled=config.config.features?.multi_agent ?? null;
    item.description=text(role.description);
    item.permissions=['子智能体使用角色配置及 Codex 当前工作区的权限'];
    item.status=item.enabled===false ? '多智能体功能已停用' : '已发现角色，是否调用由当前 Codex 会话决定';
    if (item.enabled===true) item.insertText='请使用 Codex 子智能体 '+name+' 处理以下任务：';
    records.push({item});
  }
  try {
    const skills=await call('skills/list',{cwds:[cwd],forceReload:true});
    for (const entry of list(skills.data)) {
      if (entry.errors?.length) notices.push('Codex 报告 '+entry.errors.length+' 项技能元数据错误。');
      for (const skill of list(entry.skills)) {
        const item=row('skill','skill:'+hash(skill.path),skill.name,skill.path);
        item.scope=skill.scope==='repo' ? 'workspace' : skill.scope;
        item.registration='installed';item.discovery='cli';
        item.description=text(skill.shortDescription || skill.description);
        item.enabled=skill.enabled;item.status=skill.enabled ? '已启用' : '已停用';
        item.permissions=list(skill.dependencies?.tools).map(tool=>text(tool.type+' · '+tool.value));
        if (!item.permissions.length) item.permissions=['技能说明交给 Codex 处理，工具受当前会话权限约束'];
        if (skill.scope!=='admin') item.actions=[skill.enabled?'disable':'enable'];
        if (skill.enabled && toolIdentity(skill.name)) item.insertText='$'+skill.name;
        records.push({item,skill});
      }
    }
  } catch (error) {notices.push(error.message);}
  try {
    const plugins=await call('plugin/list',{cwds:[cwd],forceRemoteSync:false});
    if (plugins.marketplaceLoadErrors?.length) notices.push('有 '+plugins.marketplaceLoadErrors.length+' 个 Codex 插件目录载入失败。');
    if (plugins.remoteSyncError) notices.push('Codex 未能同步远程插件目录。');
    for (const marketplace of list(plugins.marketplaces)) for (const plugin of list(marketplace.plugins)) {
      const item=row('plugin','plugin:'+hash([marketplace.path,plugin.id]),plugin.interface?.displayName || plugin.name,
        marketplace.name+' · '+(plugin.source?.path || marketplace.path));
      item.description=text(plugin.interface?.shortDescription);item.enabled=plugin.installed && plugin.enabled;
      item.scope='effective';item.registration=plugin.installed ? 'installed' : 'not-installed';item.discovery='cli';
      item.status=plugin.installed ? (plugin.enabled?'已安装并启用':'已安装，已停用') : '可发现，未安装';
      item.permissions=list(plugin.interface?.capabilities).map(text);
      item.permissions.push(plugin.authPolicy==='ON_USE'?'使用时按插件要求授权':'安装时检查插件授权要求');
      if (plugin.installPolicy!=='NOT_AVAILABLE') {
        if (!plugin.installed) item.actions=['install'];
        else {
          if (/^[\w-]+@[\w-]+$/.test(plugin.id)) item.actions.push(plugin.enabled?'disable':'enable');
          if (plugin.installPolicy==='AVAILABLE') {
            if (plugin.source?.type==='local' && plugin.enabled) item.actions.push('update');
            item.actions.push('remove');
          }
        }
      }
      records.push({item,plugin,marketplace});
    }
  } catch (error) {notices.push(error.message);}
  for (const record of await hookRows(config)) {
    if (record.notice) notices.push(record.notice);else records.push(record);
  }
  return {config,records,notices};
}

function publicCatalog(data) {
  return {items:data.records.map(r=>r.item),notices:data.notices,addKinds:['mcp']};
}

async function reconnect(call,target) {
  // Codex probes all enabled servers when this method is first requested.
  let cursor=null,found;
  const cursors=new Set();
  do {
    const page=await call('mcpServerStatus/list',{limit:100,cursor});
    found=list(page.data).find(server=>server.name===target.name);
    cursor=page.nextCursor;
    if (cursors.has(cursor)) break;
    cursors.add(cursor);
  } while (!found && cursor);
  if (!found) throw new Error('Codex 未发现这个 MCP 连接，请核对服务配置后重试。');
  const {enabled_tools,disabled_tools}=target.server;
  const tools=Object.values(found.tools || {}).filter(tool=>
    (!Array.isArray(enabled_tools) || enabled_tools.includes(tool.name)) &&
    !list(disabled_tools).includes(tool.name)).map(t=>({name:text(t.name),description:text(t.description),
      readOnlyHint:t.annotations?.readOnlyHint===true}));
  const status=(tools.length ? '上次连接发现 '+tools.length+' 个工具' : '未发现可调用工具')+' · '+(authLabel[found.authStatus] || '授权状态未知');
  if (connections.size >= 256) connections.delete(connections.keys().next().value);
  connections.set(target.key,{digest:target.digest,time:Date.now(),tools,status,authStatus:found.authStatus});
}

function cancelCodexExtensionAuth(providerId) {
  const matching=[...authorizations.values()].filter(auth=>providerId===undefined || auth.providerId===providerId);
  for (const auth of matching) auth.controller.abort();
  return Promise.allSettled(matching.map(auth=>auth.finished));
}

async function beginAuth(paths,cwd,scope,target) {
  if (!paths.openExtensionAuth) throw new Error('无法打开系统浏览器。');
  if (authorizations.has(target.authKey)) throw new Error('该 MCP 服务已有授权进行中。');
  const controller=new AbortController(),launched=Promise.withResolvers(),done=Promise.withResolvers();
  const auth={controller,digest:target.digest,scopeKey:hash(scope),name:target.name,providerId:paths.extensionProviderId};
  authorizations.set(target.authKey,auth);authMessages.delete(target.authKey);
  const timeout=setTimeout(()=>controller.abort(),125000);
  controller.signal.addEventListener('abort',()=>done.resolve(false),{once:true});
  const login=withCodexServer(paths,cwd,async call=>{
    const result=await call('mcpServer/oauth/login',{name:target.name,timeoutSecs:120});
    const u=new URL(result.authorizationUrl);
    if (u.username || u.password || !(u.protocol==='https:' ||
        u.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(u.hostname)))
      throw new Error('Codex 返回了不可打开的授权地址。');
    controller.signal.throwIfAborted();
    await paths.openExtensionAuth(u.href);
    launched.resolve();
    if (!await done.promise) throw new Error('MCP 授权未完成。');
  },{signal:controller.signal,notify(method,params) {
    if (method==='mcpServer/oauthLogin/completed' && params?.name===target.name) done.resolve(params.success===true);
    if (method==='close') done.resolve(false);
  }});
  auth.finished=login.then(async ()=>{
    controller.signal.throwIfAborted();
    await withCodexServer(paths,cwd,async call=>{
      const config=await call('config/read',{cwd,includeLayers:true});
      const current=mcpRows(config,scope).find(r=>r.item.id===target.item.id);
      if (!current || current.digest!==target.digest || !current.item.enabled) return;
      await reconnect(call,current);
    },{signal:controller.signal});
    return 'Codex 已完成授权';
  }).catch(()=>{
    launched.reject(new Error('Codex 无法启动此服务的账号授权，请检查其 OAuth 配置后重试。'));
    return controller.signal.aborted ? '授权已取消或超时' : '授权或重新连接未完成，请重试';
  }).then(message=>{
    clearTimeout(timeout);
    if (authorizations.get(target.authKey)===auth) {
      authorizations.delete(target.authKey);
      if (authMessages.size>=256) authMessages.delete(authMessages.keys().next().value);
      authMessages.set(target.authKey,{digest:target.digest,message});
      paths.onExtensionAuthChanged?.();
    }
  });
  await launched.promise;
}

async function codexExtensions(paths,cwd,op={type:'list'}) {
  const scope=[path.resolve(paths.env.CODEX_HOME || path.join(os.homedir(),'.codex')),path.resolve(cwd)];
  let editedId=op.id;
  const notices=[];
  const initial=await withCodexServer(paths,cwd,async call=>{
    const data=await catalog(call,cwd,scope);
    if (op.type==='list') return publicCatalog(data);
    const current=data.records.find(r=>r.item.id===op.id);
    const version=data.config.layers?.find(layer=>layer.name.type==='user')?.version;
    const write=async (keyPath,value)=>{
      const result=await call('config/value/write',{keyPath,value,mergeStrategy:'replace',expectedVersion:version});
      if (result.status!=='ok') throw new Error('设置已保存，但被优先级更高的 Codex 配置覆盖。');
    };
    if (op.type==='add' && op.kind==='mcp') {
      const server=serverConfig(op);
      editedId='mcp:'+op.name;
      if (data.records.some(r=>r.item.id===editedId)) throw new Error('该名称已被 Codex 使用。');
      if (server.command && !(await fs.stat(server.command).catch(()=>null))?.isFile()) throw new Error('未找到 MCP 可执行文件。');
      await write('mcp_servers.'+op.name,server);return;
    }
    if (!current?.item.actions.includes(op.type)) throw new Error('扩展状态已变化，或 Codex 不支持此操作，请刷新。');
    if (current.item.kind==='mcp') {
      const auth=authorizations.get(current.authKey);
      if (op.type==='authorize') return beginAuth(paths,cwd,scope,current);
      if (auth && ['cancelAuth','disable','remove'].includes(op.type)) {
        auth.controller.abort();
        await auth.finished;
      }
      if (op.type==='cancelAuth') return;
      authMessages.delete(current.authKey);
      connections.delete(current.key);
      if (op.type==='logout') {
        try {
          await exec(paths.executable,['extension-cli','--harness','codex','mcp','logout',current.name],
            {env:paths.env,cwd,timeout:12000,windowsHide:true,shell:false,maxBuffer:65536});
        } catch {throw new Error('Codex 未能清除本机授权，请重试。');}
        return reconnect(call,current);
      }
      if (op.type==='reconnect') return reconnect(call,current);
      const key='mcp_servers.'+current.name;
      if (op.type==='remove') await write(key,null);
      else await write(key+'.enabled',op.type==='enable');
    } else if (current.skill) {
      await call('skills/config/write',{path:current.skill.path,enabled:op.type==='enable'});
    } else if (current.plugin) {
      if (op.type==='install' || op.type==='update') {
        const result=await call('plugin/install',{marketplacePath:current.marketplace.path,pluginName:current.plugin.name,forceRemoteSync:false});
        for (const app of list(result.appsNeedingAuth)) notices.push('此插件还需要连接账号 · '+text(app.name));
      }
      else if (op.type==='remove') await call('plugin/uninstall',{pluginId:current.plugin.id,forceRemoteSync:false});
      else await write('plugins.'+current.plugin.id+'.enabled',op.type==='enable');
    }
  });
  if (initial) return initial;
  const result=publicCatalog(await withCodexServer(paths,cwd,call=>catalog(call,cwd,scope)));
  result.notices.push(...notices);
  const saved=result.items.find(i=>i.id===editedId);
  if (op.type==='remove' ? (saved && !saved.actions.includes('install')) :
      !saved || (op.type==='disable' && saved.enabled) ||
      (op.type==='enable' && !saved.enabled) || (op.type==='logout' && saved.actions.includes('logout')) ||
      (op.type==='install' && saved.actions.includes('install'))) {
    throw new Error('Codex 读回的扩展状态与请求不同，请刷新检查生效的配置。');
  }
  return result;
}

module.exports={codexExtensions,serverConfig,cancelCodexExtensionAuth};
