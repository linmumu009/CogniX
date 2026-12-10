'use strict';

const {randomUUID} = require('node:crypto');
const {JsonFile} = require('./storage.cjs');

const {harnessIds:harnesses} = require('../build/shared/model-capabilities.js');
const builtins = [
  {id:'builtin-project-guide',harness:'codex',name:'项目导读',description:'从工作目录了解项目入口和运行方式。',
    prompt:'请阅读当前工作目录中的项目说明和入口文件，介绍项目用途、主要目录以及运行和测试方法。请引用依据的文件路径。'},
  {id:'builtin-meeting-notes',harness:'gemini',name:'整理会议纪要',description:'把会议材料整理为决定、待办事项和未决问题。',
    prompt:'请根据我提供的会议材料整理决定、负责人、截止时间与未决问题。材料没有说明的事项请标为待确认。\n\n会议材料：'},
  {id:'builtin-code-walkthrough',harness:'qwen',name:'解释代码',description:'逐步解释给定代码，并举例说明边界情况。',
    prompt:'请说明以下代码的输入、输出和关键步骤，举一个正常例子和一个边界例子。\n\n代码：'},
  {id:'builtin-change-summary',harness:'stepcode',name:'变更摘要',description:'从改动中提取用户可见的变化和验证方法。',
    prompt:'请根据我提供的改动整理变更摘要，包括影响范围、用户可见的变化和已经提供的验证证据。\n\n改动：'},
].map(row => ({...row,builtin:true,revision:'builtin-1'}));

function field(value,max,required) {
  if (typeof value !== 'string' || value.length > max || value.includes('\0') || (required && !value.trim()))
    throw new Error('预设的名称、描述或提示词无效。');
  return value.trim();
}

function presetContent(input) {
  if (!input || !harnesses.includes(input.harness)) throw new Error('请选择预设使用的智能体。');
  return {harness:input.harness,name:field(input.name,100,true),description:field(input.description ?? '',500,false),
    prompt:field(input.prompt,32000,true)};
}

class TaskPresets {
  constructor(filename) {this.file = new JsonFile(filename);this.pending = Promise.resolve();}
  async stored() {
    const rows = await this.file.read() ?? [];
    if (!Array.isArray(rows)) throw new Error('无法读取本机任务预设。');
    return rows;
  }
  async list() {await this.pending;return [...builtins,...await this.stored()];}
  edit(operation) {
    const request = this.pending.then(async () => {
      const rows = await this.stored();
      if (operation(rows) !== false) await this.file.write(rows);
      return [...builtins,...rows];
    });
    this.pending = request.catch(() => {});
    return request;
  }
  index(input,rows) {
    const index = rows.findIndex(row => row.id === input?.id);
    if (index < 0 || input.revision !== rows[index].revision) throw new Error('预设已变化或已移除，请刷新后重试。');
    return index;
  }
  save(input) {
    const content = presetContent(input);
    return this.edit(rows => {
      const index = input.id ? this.index(input,rows) : rows.length;
      if (index === rows.length && rows.length >= 256) throw new Error('最多可保存 256 个任务预设。');
      rows[index] = {...content,id:input.id || randomUUID(),revision:randomUUID(),builtin:false};
    });
  }
  remove(input) {return this.edit(rows => {rows.splice(this.index(input,rows),1);});}
}

module.exports = {TaskPresets,presetContent};
