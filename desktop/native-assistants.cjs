'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const YAML = require('yaml');
const {locations,files,readConfig,makeRow} = require('./cli-extensions-catalog.cjs');

const clean = (value,max) => typeof value === 'string' ? value.replace(/\0/g,'').trim().slice(0,max) : '';
const labels = value => (Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [])
  .map(item => clean(item,120)).filter(Boolean).slice(0,64);

async function declaration(filename) {
  const handle = await fs.open(filename,'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 128 * 1024) throw new Error('不可读取');
    const raw = (await handle.readFile('utf8')).replace(/^\uFEFF/,'');
    const match = /^---[^\S\r\n]*\r?\n([\s\S]*?)\r?\n---[^\S\r\n]*(?:\r?\n|$)/.exec(raw);
    if (!match) throw new Error('缺少元数据');
    const meta = YAML.parse(match[1],{schema:'core',maxAliasCount:0,logLevel:'silent'});
    if (!meta || typeof meta.name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(meta.name) ||
        !clean(meta.description,600)) throw new Error('缺少名称或说明');
    return {meta,prompt:clean(raw.slice(match[0].length),3000)};
  } finally {await handle.close();}
}

// These files describe upstream assistants. Tool registration and invocation
// still depend on workspace trust and the running CLI's resolved policy.
async function nativeAssistants(h,env,cwd) {
  const loc = locations(h,env,cwd), items = [], notices = [];
  const settings = await Promise.all([loc.user,loc.workspace].map(base => readConfig(path.join(base,'settings.json'))));
  for (const base of new Set([loc.workspace,loc.user])) {
    const dir = path.join(base,'agents');
    const entries = await files(dir);
    if (!entries.length) continue;
    const expected = path.join(await fs.realpath(path.dirname(base)),path.basename(base),'agents');
    if (path.relative(expected,await fs.realpath(dir))) {notices.push('已跳过重定向的助手目录 · '+dir);continue;}
    for (const entry of entries) {
      if (!entry.isFile() || !/\.md$/i.test(entry.name)) continue;
      const filename = path.join(dir,entry.name);
      try {
        const {meta,prompt} = await declaration(filename);
        const permissions = [];
        const allowed = labels(meta.tools), denied = labels(meta.disallowedTools);
        permissions.push(allowed.length ? '声明可用工具 · '+allowed.join('、') : '工具由 CLI 的当前策略决定');
        if (denied.length) permissions.push('声明排除工具 · '+denied.join('、'));
        if (typeof meta.permissionMode === 'string') permissions.push('审批模式 · '+clean(meta.permissionMode,60));
        if (meta.kind === 'remote' || meta.executor) permissions.push('由外部服务或执行器处理');
        const disabled = h === 'gemini' && settings.some(s => s.experimental?.enableAgents === false || s.agents?.overrides?.[meta.name]?.enabled === false);
        items.push(makeRow('agent',meta.name,filename,{enabled:disabled ? false : null,description:clean(meta.description,600),
          status:disabled ? '存在停用此助手的原生配置' : '已发现助手声明，加载由 CLI 的信任和权限策略决定',
          permissions,promptPreview:prompt}));
      } catch {notices.push('无法解析助手声明 · '+filename);}
    }
  }
  return {items,notices};
}

module.exports = {nativeAssistants};
