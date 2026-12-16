'use strict';

const path = require('node:path');
const {createHash,randomUUID} = require('node:crypto');
const {portableProvider} = require('./providers.cjs');
const {presetContent} = require('./task-presets.cjs');
const {preparePortable} = require('./schedules.cjs');
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

// A terminal belongs to a work directory on this computer. Only a project
// association is portable. Never restore a source path as a trusted directory.
async function loadTerminals(terminals) {
  await (terminals.ready ||= terminals.load().catch(error => {terminals.ready=null;throw error;}));
  await terminals.savingCommands;
}

async function exportSettings({projects,providers,terminals,dataDirectory,presets,schedules},protectedIds=new Set()) {
  await loadTerminals(terminals);
  const roots = new Map();
  for (const project of projects.list().projects) {
    const cwd = project.directory || path.join(dataDirectory,'project-workspaces',project.id);
    roots.set(path.resolve(cwd).toLowerCase(),project.id);
  }
  function entry(row) {
    const {id,shell,title} = row;
    return {id,shell,title,projectId:roots.get(path.resolve(row.cwd).toLowerCase()) || null};
  }
  const commands = terminals.commands.map(row => ({...entry(row),command:row.command,setup:row.setup}));
  const sessions = [...terminals.sessions.values()].map(({info}) => ({...entry(info),started:info.started,
    ended:info.ended,exitCode:info.exitCode,status:info.status === 'running' ? 'interrupted' : info.status}));
  const taskPresets = presets ? (await presets.list()).filter(row => !row.builtin).map(row => ({id:row.id,...presetContent(row)})) : [];
  return {providers:(await providers.list({grouped:true})).map(portableProvider),commands,sessions,taskPresets,
    ...(schedules ? {schedules:await schedules.exportPortable(protectedIds)} : {})};
}

function items(value,max) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > max) throw new Error('备份中的设置数量无效。');
  return value;
}
function field(value,max) {
  if (typeof value !== 'string' || value.length > max || value.includes('\0')) throw new Error('终端备份字段无效。');
  return value;
}

async function prepareSettings(imported, {dataDirectory,presets,schedules}, {projectIds = new Map(),chats = new Map(),protectedIds=new Set()} = {}) {
  const providers = items(imported?.providers,2048).map(row => ({...portableProvider(row),revision:randomUUID()}));
  function terminal(row) {
    if (!row || !['cmd','powershell','wsl','zsh','bash'].includes(row.shell) || typeof row.id !== 'string' || row.id.length > 200)
      throw new Error('无效的终端记录。');
    const projectId = projectIds.get(row.projectId);
    if (projectId && !uuid.test(projectId)) throw new Error('无效的恢复项目编号。');
    const cwd = projectId ? path.join(dataDirectory,'project-workspaces',projectId) : path.join(dataDirectory,'workspace');
    const id = 'import-'+createHash('sha256').update(JSON.stringify([projectId || '',row.id])).digest('hex');
    return {id,cwd,title:field(row.title,100),shell:row.shell};
  }
  const commands = items(imported?.commands,20000).map(row => {
    const setup = field(row.setup || '',1024);
    if (setup && (path.win32.isAbsolute(setup) || /[:\x00-\x1f]/.test(setup) || setup.split(/[\\/]/).includes('..')))
      throw new Error('终端环境脚本路径无效。');
    return {...terminal(row),command:field(row.command,8192),setup};
  });
  const stamp = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const sessions = items(imported?.sessions,20000).map(row => ({...terminal(row),started:stamp(row.started) || 0,
    ended:stamp(row.ended),exitCode:Number.isSafeInteger(row.exitCode) ? row.exitCode : null,
    status:['done','failed','stopped'].includes(row.status) ? row.status : 'interrupted'}));
  const taskPresets = items(imported?.taskPresets,256).map(row => {
    if (!uuid.test(row?.id)) throw new Error('备份中的预设编号无效。');
    return {id:row.id,...presetContent(row),builtin:false,revision:randomUUID()};
  });
  if (taskPresets.length && presets) {
    const existing = (await presets.list()).filter(row => !row.builtin);
    if (new Set([...existing,...taskPresets].map(row => row.id)).size > 256) throw new Error('还原后将超过 256 个本机任务预设。');
  }
  const schedulePlan=preparePortable(imported?.schedules,chats,protectedIds);
  if (schedulePlan.tasks.length && schedules) {
    const saved=await schedules.list();
    if (new Set([...saved.tasks,...schedulePlan.tasks].map(row => row.id)).size > 256)
      throw new Error('恢复后将超过 256 个计划任务。');
  }
  return {providers,commands,sessions,taskPresets,schedules:schedulePlan};
}

async function applySettings(plan,{providers,terminals,presets,schedules}) {
  if (!plan) return;
  if (plan.schedules?.tasks.length && schedules) await schedules.importPortable(plan.schedules);
  if (plan.taskPresets?.length) await presets.edit(rows => {
    const ids = new Set(rows.map(row => row.id));
    for (const row of plan.taskPresets) if (!ids.has(row.id)) {rows.push(row);ids.add(row.id);}
  });
  if (plan.providers?.length) await providers.mutate(records => {
    for (const row of plan.providers) if (!records.some(existing => existing.id === row.id))
      records.push({...portableProvider(row),revision:row.revision,encryptedKey:''});
  });
  await loadTerminals(terminals);
  if (plan.commands?.length) await terminals.editCommands(current => {
    const commands = [...current];
    for (const row of plan.commands) if (!commands.some(saved => saved.id === row.id ||
        (saved.cwd === row.cwd && saved.title === row.title && saved.command === row.command && saved.setup === row.setup && saved.shell === row.shell)))
      commands.push(row);
    return {commands};
  });
  if (plan.sessions?.length) {
    // Restored rows have no PTY or stdin. Running requires a new user action.
    const staged = plan.sessions.filter(info => !terminals.sessions.has(info.id));
    if (staged.length) {
      const sessions = [...terminals.sessions.values()].map(row => row.info).concat(staged);
      await terminals.file.write({sessions});
      for (const info of staged) terminals.sessions.set(info.id,{info,output:'',end:0,restored:true});
    }
  }
}

module.exports = {exportSettings,prepareSettings,applySettings};
