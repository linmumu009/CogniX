'use strict';

const fs = require('node:fs/promises');
const {constants} = require('node:fs');
const {createHash,randomUUID} = require('node:crypto');
const path = require('node:path');
const YAML = require('yaml');
const {locations,parseConfig,makeRow} = require('./cli-extensions-catalog.cjs');

const disabledSuffix = '.cognix-disabled';
const createdComment = '# Created with CogniX';
const limit = 128 * 1024;
const pending = new Map();
const stale = () => new Error('助手文件已变化，请刷新后重试。');
const conflict = () => new Error('已有同名助手或文件，请刷新并选择其他名称。');
const unsafe = () => new Error('助手目录或文件是链接、别名或特殊文件，请在官方 CLI 中管理。');
const absent = error => error.code === 'ENOENT';
const optional = async file => fs.lstat(file).catch(error => {if (!absent(error)) throw error;return null;});
const samePath = (a,b) => path.relative(a,b)==='';
const sameFile = (a,b) => a.dev===b.dev && a.ino===b.ino;
const str = (value,max) => typeof value==='string' ? value.trim().slice(0,max) : '';
const labels = value => (Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [])
  .map(item => str(item,128)).filter(Boolean).slice(0,64);

// Built-ins and legacy aliases accepted by the packaged Gemini CLI's
// isValidToolName. Native MCP tools have the form mcp_<server>_<tool>.
const geminiTools=new Set([
  'glob','write_todos','write_file','google_web_search','web_fetch','replace','run_shell_command','grep_search',
  'read_many_files','read_file','list_directory','activate_skill','ask_user','tracker_create_task','tracker_update_task',
  'tracker_get_task','tracker_list_tasks','tracker_add_dependency','tracker_visualize','get_internal_docs','enter_plan_mode',
  'exit_plan_mode','update_topic','complete_task','invoke_agent','read_mcp_resource','list_mcp_resources','search_file_content','*','mcp_*'
]);
function validGeminiTool(name) {
  if (geminiTools.has(name) || name.startsWith('discovered_tool_')) return true;
  const qualified=/^mcp_[a-z0-9.:-]+_(\*|[a-z0-9_.:-]+)$/i.exec(name);
  return name.startsWith('mcp_') && !!qualified && !/^_+$/.test(qualified[1]);
}
function validName(h,name) {
  if (typeof name!=='string' || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i.test(name)) return false;
  return h==='gemini' ? /^[a-z0-9_-]{1,160}$/.test(name) :
    /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,48}[\p{L}\p{N}]$/u.test(name) &&
      !['self','system','user','model','tool','config','default','main'].includes(name.toLowerCase());
}
function validTools(h,value) {
  return value===null || Array.isArray(value) && value.length<=64 &&
    value.every(t=>typeof t==='string' && t.length<=128 && /^[^\s\x00-\x1f\x7f,]+$/u.test(t) && (h!=='gemini' || validGeminiTool(t)));
}
function validate(h,{name,description,prompt,tools}) {
  if (!validName(h,name)) throw new Error('请输入此 CLI 支持的助手名称。');
  if (typeof description!=='string' || !description.trim() || description.length>1600 || description.includes('\0'))
    throw new Error('请输入不超过 1,600 个字符的用途说明。');
  if (typeof prompt!=='string' || prompt.trim().length<(h==='qwen'?10:1) || prompt.length>32000 || prompt.includes('\0'))
    throw new Error(h==='qwen'?'Qwen 提示词须为 10 至 32,000 个字符。':'请输入不超过 32,000 个字符的提示词。');
  if (!validTools(h,tools)) throw new Error(h==='gemini'?'请输入 Gemini 支持的工具名或 MCP 工具选择器。':'工具清单须为最多 64 个独立工具名，每项最多 128 个字符。');
  return {name,description:description.trim(),prompt:prompt.trim(),tools};
}

// Resolve the approved base first, then validate each traversed component.
// Never recursively create a path through a pre-existing junction.
async function configDirectory(base,child,create=false) {
  const anchor=await fs.realpath(path.dirname(base)).catch(e=>{if (!absent(e) || create) throw e;return null;});
  if (!anchor) return null;
  let dir=anchor;
  for (const part of [path.basename(base),child]) {
    dir=path.join(dir,part);
    if (create) await fs.mkdir(dir,{mode:0o700}).catch(e=>{if (e.code!=='EEXIST') throw e;});
    const stat=await optional(dir);
    if (!stat) return null;
    if (!stat.isDirectory() || stat.isSymbolicLink() || !samePath(dir,await fs.realpath(dir))) throw unsafe();
  }
  return dir;
}
const assistantDir=(base,create=false)=>configDirectory(base,'agents',create);

async function checkedFile(file,max) {
  const before=await fs.lstat(file);
  if (!before.isFile() || before.nlink!==1 || before.size>max || !samePath(file,await fs.realpath(file))) throw unsafe();
  const handle=await fs.open(file,constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const stat=await handle.stat();
    if (!sameFile(before,stat) || !stat.isFile() || stat.nlink!==1 || stat.size>max) throw unsafe();
    const bytes=Buffer.alloc(stat.size+1);
    const {bytesRead}=await handle.read(bytes,0,bytes.length,0);
    if (bytesRead!==stat.size) throw stale();
    return {raw:new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,bytesRead)),stat};
  } finally {await handle.close();}
}

async function readDeclaration(file) {
  const {raw,stat}=await checkedFile(file,limit);
  const match=/^(\uFEFF?---[ \t]*\r?\n)([\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$))/.exec(raw);
  if (!match) throw new Error('缺少元数据');
  const doc=YAML.parseDocument(match[2],{schema:'core',logLevel:'silent'});
  if (doc.errors.length || !YAML.isMap(doc.contents)) throw new Error('无效的 YAML 元数据');
  const meta=doc.toJS({maxAliasCount:0});
  if (typeof meta.name!=='string' || !meta.name.trim() || meta.name.length>160 || !str(meta.description,1600))
    throw new Error('缺少名称或说明');
  return {doc,meta,raw,match,body:raw.slice(match[0].length),stat,
    hash:createHash('sha256').update(raw).digest('hex'),
    revision:createHash('sha256').update(path.basename(file)+'\0').update(raw).digest('hex')};
}

function renderExisting(entry,form) {
  const {doc,meta,raw,match,body}=entry;
  const eol=match[1].endsWith('\r\n')?'\r\n':'\n';
  let metadata=match[2];
  if (form.description!==meta.description.trim() || JSON.stringify(form.tools)!==JSON.stringify(meta.tools??null)) {
    if (form.description!==meta.description.trim()) doc.set('description',form.description);
    if (JSON.stringify(form.tools)!==JSON.stringify(meta.tools??null)) {
      if (form.tools===null) doc.delete('tools');else doc.set('tools',form.tools);
    }
    metadata=doc.toString({lineWidth:0}).replace(/\n$/,'').replace(/\r?\n/g,eol);
  }
  const prompt=form.prompt===body.trim() ? body : eol+form.prompt.replace(/\r?\n/g,eol)+eol;
  return prompt===body && metadata===match[2] ? raw : match[1]+metadata+match[3]+prompt;
}
function renderNew(form) {
  const {name,description,prompt,tools}=form;
  return '---\n'+createdComment+'\n'+YAML.stringify({name,description,...(tools!==null && {tools})},{lineWidth:0})+
    '---\n\n'+prompt+'\n';
}
function info(h,file,doc,scope,parked,blocked,grants) {
  const {meta,body,revision}=doc;
  const allowed=labels(meta.tools),denied=labels(meta.disallowedTools);
  const permissions=[allowed.length?'声明可用工具 · '+allowed.join('、'):
    h==='gemini' && Array.isArray(meta.tools) ? '工具清单为空，仅保留 CLI 内部完成操作' : '继承当前会话允许的工具'];
  if (denied.length && h==='qwen') permissions.push('声明排除工具 · '+denied.join('、'));
  if (typeof (meta.approvalMode || meta.permissionMode)==='string') permissions.push('审批模式 · '+str(meta.approvalMode || meta.permissionMode,60));
  if (meta.mcpServers || meta.mcp_servers) permissions.push('声明了助手专用 MCP 连接');
  const local=(!meta.kind || meta.kind==='local') &&
    !['executor','agent_card_url','agent_card_json','auth'].some(k=>Object.hasOwn(meta,k));
  if (!local) permissions.push('由外部服务或执行器处理');
  const tools=Object.hasOwn(meta,'tools')?meta.tools:null;
  const managed=doc.match[2].split(/\r?\n/).some(line=>line===createdComment);
  const needsGrant=h==='gemini' && scope==='workspace',granted=needsGrant && grants?.[meta.name]===doc.hash;
  let status=parked ? '工作区声明已停用' : blocked ? '存在停用此助手的原生配置' : '工作区信任与运行权限由 CLI 核对';
  if (needsGrant && !parked && !blocked) status=granted ? '当前连接已确认此版本，目录信任仍由 Gemini 核对' : '当前连接尚未确认此版本';
  const logical=parked ? file.slice(0,-disabledSuffix.length) : file;
  const item=makeRow('agent',meta.name,logical,{source:file,scope,revision,description:str(meta.description,1600),
    status,enabled:parked || blocked || needsGrant && !granted ? false : managed || granted ? true : null,permissions,promptPreview:str(body,3000)});
  if (needsGrant) item.acknowledged=!!granted;
  if (!parked && !blocked && (!needsGrant || granted) && local && validName(h,meta.name)) item.insertText=h==='gemini' ? '@'+meta.name :
    '请使用 agent 工具委派给 '+meta.name+'（subagent_type="'+meta.name+'", run_in_background=false）。';
  if (scope==='workspace' && local) {
    item.actions=[parked?'enable':'disable'];
    if (body.trim().length<=32000 && meta.description.length<=1600 && validName(h,meta.name) && validTools(h,tools)) {
      item.definition={name:meta.name,description:meta.description,prompt:body.trim(),tools};
      item.actions.unshift('edit');
    }
    if (needsGrant && !parked && !blocked && !granted && grants!==null) {
      const simple=Object.keys(meta).every(k=>['name','description','kind','tools'].includes(k)) &&
        (!Object.hasOwn(meta,'kind') || meta.kind==='local') && doc.doc.warnings.length===0;
      if (simple && item.definition && body.trim()) item.actions.push('acknowledge');
      else item.status+='，请在 Gemini CLI 中审阅完整声明';
    }
  }
  return item;
}

const jsonObject=value=>value!==null && typeof value==='object' && !Array.isArray(value);
async function readGrants(dir) {
  if (!dir) return {raw:null,data:{}};
  const file=path.join(dir,'agents.json');
  let contents;
  try {contents=await checkedFile(file,2*1024*1024);} catch (e) {if (absent(e)) return {raw:null,data:{}};throw e;}
  const data=JSON.parse(contents.raw);
  if (!jsonObject(data)) throw new Error('Gemini 助手确认文件格式无效。');
  return {...contents,data};
}
function grantsAt(data,cwd) {
  const value=Object.hasOwn(data,cwd)?data[cwd]:{};
  if (!jsonObject(value)) throw new Error('该工作区的 Gemini 助手确认记录格式无效。');
  return value;
}

// Gemini 0.71.1 keys its native acknowledgement by Config.getProjectRoot(),
// exact agent name and SHA256 of the complete UTF-8 Markdown. The folder
// trust store is independent and is never modified by this operation.
async function acknowledge(loc,source,doc,recheckSource) {
  const dir=await configDirectory(loc.user,'acknowledgments',true);
  const dirStat=await fs.lstat(dir),file=path.join(dir,'agents.json'),cwd=path.resolve(loc.cwd);
  async function checkDirectory() {
    if (await configDirectory(loc.user,'acknowledgments')!==dir || !sameFile(dirStat,await fs.lstat(dir))) throw unsafe();
  }
  for (let attempt=0;attempt<3;attempt++) {
    const before=await readGrants(dir);
    const entries=grantsAt(before.data,cwd);
    const data={...before.data,[cwd]:{...entries,[doc.meta.name]:doc.hash}};
    const output=JSON.stringify(data,null,2)+'\n';
    if (Buffer.byteLength(output)>2*1024*1024) throw new Error('Gemini 助手确认记录超过大小限制。');
    const temp=path.join(dir,'.cognix-ack-'+randomUUID()+'.tmp');
    try {
      await checkDirectory();
      await fs.writeFile(temp,output,{flag:'wx',mode:before.stat?before.stat.mode & 0o777:0o600});
      await recheckSource();
      if ((await readDeclaration(source)).revision!==doc.revision) throw stale();
      await checkDirectory();
      const latest=await readGrants(dir);
      if (latest.raw!==before.raw || latest.stat && !sameFile(latest.stat,before.stat)) continue;
      if (before.stat) await fs.rename(temp,file);
      else {
        try {await fs.link(temp,file);}
        catch (e) {
          if (e.code==='EEXIST') continue;
          if (!['ENOTSUP','EOPNOTSUPP','EPERM'].includes(e.code)) throw e;
          await copyExclusive(temp,file);
        }
      }
      return;
    } finally {
      await checkDirectory();
      await fs.rm(temp,{force:true});
    }
  }
  throw new Error('Gemini 确认记录正被修改，请重新预览后重试。');
}

async function basePath(dir) {
  // A new user-data home may not yet exist. Compare equivalent canonical
  // paths before creating anything under an aliased workspace.
  try {return await fs.realpath(dir);}
  catch (e) {
    if (!absent(e)) throw e;
    const parent=path.dirname(dir);
    if (parent===dir) throw e;
    return path.join(await basePath(parent),path.basename(dir));
  }
}
async function nativeAssistants(h,env,cwd) {
  if (!['gemini','qwen'].includes(h)) throw new Error('当前 CLI 不支持工作区助手文件。');
  const loc=locations(h,env,cwd),items=[],notices=[];
  const settings=[];
  const userBase=await basePath(loc.user),workspaceBase=await basePath(loc.workspace);
  const shared=samePath(userBase,workspaceBase);
  const bases=shared?[loc.user]:[loc.workspace,loc.user];
  if (shared && !samePath(loc.workspace,loc.user)) notices.push('工作区助手目录指向个人配置，仅展示个人助手。');
  let grants={};
  if (h==='gemini') {
    try {grants=grantsAt((await readGrants(await configDirectory(loc.user,'acknowledgments'))).data,path.resolve(cwd));}
    catch {grants=null;notices.push('无法验证 Gemini 的助手确认记录，请检查当前连接的配置。');}
  }
  if (h==='gemini') for (const base of bases) {
    const expected=path.join(await basePath(path.dirname(base)),path.basename(base));
    try {
      if (!samePath(expected,await fs.realpath(base))) throw unsafe();
      const file=path.join(expected,'settings.json');
      settings.push(parseConfig((await checkedFile(file,2*1024*1024)).raw,file));
    } catch (e) {if (!absent(e)) notices.push('无法验证助手开关 · '+base);}
  }
  for (const base of bases) {
    const scope=base===loc.user?'user':'workspace';
    let dir;
    try {dir=await assistantDir(base);} catch {notices.push('已跳过无法验证的助手目录 · '+base);continue;}
    if (!dir) continue;
    for (const entry of await fs.readdir(dir,{withFileTypes:true})) {
      const parked=scope==='workspace' && entry.name.endsWith('.md'+disabledSuffix);
      if (!parked && !entry.name.toLowerCase().endsWith('.md')) continue;
      if (h==='gemini' && (entry.name.startsWith('_') || !parked && !entry.name.endsWith('.md'))) continue;
      const file=path.join(dir,entry.name);
      try {
        const doc=await readDeclaration(file);
        const blocked=settings.some(s=>s.experimental?.enableAgents===false || s.agents?.overrides?.[doc.meta.name]?.enabled===false);
        items.push(info(h,file,doc,scope,parked,blocked,grants));
      } catch {notices.push('无法解析或安全读取助手声明 · '+file);}
    }
  }
  const activeCounts=new Map();
  for (const item of items) if (!item.source.endsWith(disabledSuffix)) activeCounts.set(item.name,(activeCounts.get(item.name)||0)+1);
  for (const item of items) if (!item.source.endsWith(disabledSuffix) && activeCounts.get(item.name)>1) {
    item.actions=item.actions.filter(a=>a!=='acknowledge');
    delete item.insertText;
    item.status+='，存在同名声明，请停用冲突项或在官方 CLI 中核对';
  }
  return {items,notices,addKinds:['agent']};
}

// Publish only into an empty slot, including on Windows where rename would
// otherwise replace a file written by a different editor.
async function copyExclusive(from,to) {
  try {await fs.copyFile(from,to,constants.COPYFILE_EXCL);}
  catch (e) {if (e.code==='EEXIST') throw conflict();throw e;}
}
async function change(h,env,cwd,op) {
  const loc=locations(h,env,cwd);
  if (!['gemini','qwen'].includes(h) || samePath(await basePath(loc.user),await basePath(loc.workspace))) throw new Error('请选择独立的 Gemini 或 Qwen 工作区。');
  const {items}=await nativeAssistants(h,env,cwd);
  const dir=await assistantDir(loc.workspace,op.type==='add');
  if (!dir) throw stale();
  const directoryStat=await fs.lstat(dir);
  async function recheckDir() {
    if (await assistantDir(loc.workspace)!==dir || !sameFile(directoryStat,await fs.lstat(dir))) throw unsafe();
  }
  const existing=items.find(item=>item.id===op.id && item.revision===op.revision && item.scope==='workspace' && item.actions.includes(op.type));
  let destination,content,expected;
  if (op.type==='add') {
    const form=validate(h,op);
    if (items.some(i=>i.name.toLowerCase()===form.name.toLowerCase())) throw conflict();
    const basename=h==='gemini' && form.name.startsWith('_') ? 'agent.'+form.name : form.name;
    destination=path.join(dir,basename+'.md');
    if (await optional(destination+disabledSuffix)) throw conflict();
    content=renderNew(form);
  } else {
    if (!existing || !op.revision || existing.revision!==op.revision) throw stale();
    destination=existing.source;
    if (!samePath(path.dirname(destination),dir)) throw unsafe();
    expected=await readDeclaration(destination);
    if (expected.revision!==op.revision) throw stale();
    if (op.type==='acknowledge') return acknowledge(loc,destination,expected,recheckDir);
    if (op.type==='edit') {
      if (op.name!==undefined && op.name!==existing.name) throw new Error('助手名称不能在编辑中更改。');
      content=renderExisting(expected,validate(h,{...op,name:existing.name}));
      if (content===expected.raw) return;
    } else {
      const target=op.type==='disable' ? destination+disabledSuffix : destination.slice(0,-disabledSuffix.length);
      if (op.type==='enable' && items.some(i=>i.id!==existing.id && i.name.toLowerCase()===existing.name.toLowerCase())) throw conflict();
      await recheckDir();
      const already=await optional(target);
      if (already) {
        // A crash can leave both copies. Retrying finishes the transfer only
        // when both originals still agree; a different destination is kept.
        const copy=await readDeclaration(target);
        if (copy.raw!==expected.raw) throw conflict();
      } else await copyExclusive(destination,target);
      try {
        const saved=await readDeclaration(target),current=await readDeclaration(destination);
        if (current.revision!==expected.revision || saved.raw!==expected.raw) throw stale();
        await recheckDir();
        await fs.unlink(destination);
      } catch (e) {
        // Retain an externally edited copy, including a replaced link.
        const saved=await readDeclaration(target).catch(()=>null);
        if (!already && saved?.raw===expected.raw && sameFile(directoryStat,await fs.lstat(dir))) await fs.unlink(target);
        throw e;
      }
      return;
    }
  }
  if (Buffer.byteLength(content)>limit) throw new Error('修改后的助手声明超过 128 KiB。');
  await recheckDir();
  const temp=path.join(dir,'.cognix-agent-'+randomUUID()+'.tmp');
  try {
    await fs.writeFile(temp,content,{flag:'wx',mode:expected?expected.stat.mode & 0o777:0o600});
    await recheckDir();
    if (!expected) await copyExclusive(temp,destination);
    else {
      const current=await readDeclaration(destination);
      if (current.revision!==expected.revision || !sameFile(current.stat,expected.stat) || current.stat.mode!==expected.stat.mode) throw stale();
      await fs.rename(temp,destination);
    }
  } finally {
    if (await assistantDir(loc.workspace)===dir && sameFile(directoryStat,await fs.lstat(dir)))
      await fs.rm(temp,{force:true});
  }
}

function changeNativeAssistant(h,env,cwd,op) {
  if (!op || !['add','edit','enable','disable','acknowledge'].includes(op.type)) throw new Error('不支持此助手操作。');
  // Workspaces can share an acknowledgement file, and provider profiles
  // can share a workspace. Serialize the short native-file mutations.
  const key=h;
  const task=(pending.get(key) || Promise.resolve()).then(()=>change(h,env,cwd,op));
  const end=task.catch(()=>{}).finally(()=>{if (pending.get(key)===end) pending.delete(key);});
  pending.set(key,end);
  return task;
}

module.exports={nativeAssistants,changeNativeAssistant};
