'use strict';

const path = require('node:path');
const {createHash,randomUUID} = require('node:crypto');
const {portableProvider} = require('./providers.cjs');
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

// A terminal belongs to a work directory on this computer. Only a project
// association is portable. Never restore a source path as a trusted directory.
async function loadTerminals(terminals) {
  await (terminals.ready ||= terminals.load().catch(error => {terminals.ready=null;throw error;}));
  await terminals.savingCommands;
}

async function exportSettings({projects,providers,terminals,dataDirectory}) {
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
  return {providers:(await providers.list()).map(portableProvider),commands,sessions};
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

async function prepareSettings(imported, {dataDirectory}, {projectIds = new Map()} = {}) {
  const providers = items(imported?.providers,2048).map(row => ({...portableProvider(row),revision:randomUUID()}));
  function terminal(row) {
    if (!row || !['cmd','powershell','wsl'].includes(row.shell) || typeof row.id !== 'string' || row.id.length > 200)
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
  return {providers,commands,sessions};
}

async function applySettings(plan,{providers,terminals}) {
  if (!plan) return;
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
