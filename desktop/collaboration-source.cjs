'use strict';

const path=require('node:path');
const {validateAttachment}=require('./files.cjs');
const {conversationPath,restoreConversation}=require('../renderer/conversation.js');
const {isId}=require('./remote-wire.cjs');
const {fail,kinds,maxText}=require('./collaboration-wire.cjs');

const refs=new Set(['chat','folder','url','project']);

function label(value,fallback) {
  return String(value || '').replace(/[\x00-\x1f]/g,' ').trim() || fallback;
}

function textBlock(title,text,type='content') {
  return {type,label:label(title,'内容').slice(0,300),text:String(text ?? '').replaceAll('\0','\uFFFD')};
}

function attachment(file,loadImage,required=false) {
  const type=refs.has(file.format) || file.projectContext ? 'reference' : 'attachment';
  let name=label(file.name,'附件');
  if (type==='attachment') name=path.win32.basename(name) || '附件';
  if (file.kind==='document') return textBlock(name,'此分享包含 PDF 文件名，原件未随分享传送。',type);
  if (file.kind!=='image') return textBlock(name,file.text,type);
  if (!file.dataUrl && (!file.imageHash || file.unavailable)) {
    if (required) fail(404,'找不到此图片原件。');
    return null;
  }
  return {type,label:name.slice(0,300),text:'',imagePending:async ()=>{
    const image=file.dataUrl ? file : await loadImage(file);
    return validateAttachment({...file,name,mime:image.mime,dataUrl:image.dataUrl}).dataUrl;
  }};
}

async function conversation({shared,artifacts},input) {
  const state=await shared.read();
  const saved=state?.chats.find(chat=>chat.id===input.id);
  if (!saved) fail(404,'找不到已保存的对话。');
  if (saved.sealed) fail(403,'请先解锁此聊天，再选择分享内容。');
  const chat=structuredClone(saved);
  restoreConversation(chat,state.version!==2,true);
  if (input.kind==='answer') {
    const answer=chat.messages.find(row=>row.id===input.message && row.role==='assistant' && row.status==='done');
    if (!answer) fail(404,'找不到这条已完成的回答版本。');
    const question=chat.messages.find(row=>row.id===answer.parentId && row.role==='user');
    return {title:chat.title,blocks:[textBlock('回答',answer.text),
      ...(question?.text ? [textBlock('原提问',question.text,'reference')] : []),
      ...files([question,answer],shared),...await outputs(answer,artifacts)]};
  }
  const messages=conversationPath(chat).filter(message=>message.role==='user' || message.status==='done');
  if (!messages.length) fail(404,'此分支还没有可分享的消息。');
  return {title:chat.title,blocks:[...messages.map(row=>textBlock(row.role==='user' ? '提问' : '回答',row.text)),...files(messages,shared)]};
}

function files(messages,shared) {
  return messages.filter(Boolean).flatMap(message=>message.attachments || [])
    .map(file=>attachment(file,entry=>shared.file.loadImage(entry))).filter(Boolean);
}

async function outputs(answer,artifacts) {
  const cover=answer.artifacts || [];
  // Existing registered results may be included separately. Reading a result
  // is restricted to ArtifactStore's checked path and never dereferences text.
  const blocks=[];
  for (const item of cover.slice(0,10)) {
    try {
      const row=await artifacts.preview(item.id,{rich:false});
      if (row.preview) blocks.push(attachment(row.preview));
    } catch {} // A moved or unsupported result does not prevent sharing the answer.
  }
  return blocks.filter(Boolean);
}

async function source(stores,input) {
  if (!kinds.includes(input?.kind) || !isId(input.id)) fail(400,'无效的分享对象。');
  const {shared,projects,library,schedules,presets,artifacts}=stores;
  let item;
  if (['answer','chat'].includes(input.kind)) item=await conversation(stores,input);
  else if (['project','page'].includes(input.kind)) {
    const project=projects.list().projects.find(row=>row.id===input.id);
    if (!project) fail(404,'找不到此项目。');
    if (input.kind==='project') item={title:project.name,blocks:[textBlock('项目名称',project.name),
      ...(project.instructions ? [textBlock('项目说明与指令',project.instructions,'reference')] : [])]};
    else {
      const page=project.pages.find(row=>row.id===input.page);
      if (!page) fail(404,'找不到此页面。');
      const version=input.version != null && input.version!==page.version ? projects.pageHistory({projectId:project.id,pageId:page.id,version:input.version}) : page;
      item={title:version.title,blocks:[textBlock('页面正文',version.text)]};
    }
  } else if (input.kind==='material') {
    const file=library.get(input.id);item={title:file.name,blocks:[attachment(file,undefined,true)]};
  } else if (input.kind==='task') {
    const task=(await schedules.list()).tasks.find(row=>row.id===input.id);
    if (!task) fail(404,'找不到此计划任务。');
    item={title:task.name,blocks:[textBlock('任务说明',task.prompt)]};
  } else if (input.kind==='preset') {
    const preset=(await presets.list()).find(row=>row.id===input.id);
    if (!preset) fail(404,'找不到此助手预设。');
    item={title:preset.name,blocks:[textBlock('助手提示词',preset.prompt),
      ...(preset.description ? [textBlock('助手说明',preset.description)] : [])]};
  } else {
    const {name,preview}=await artifacts.preview(input.id,{rich:false});
    if (!preview) fail(404,'此成果没有可分享的文本或图片预览。');
    item={title:name,blocks:[attachment(preview,undefined,true)]};
  }
  const blocks=[];
  let size=0;
  for (const block of item.blocks.slice(0,240)) {
    const {imagePending,...value}=block;
    if (value.text.length>maxText) value.text=value.text.slice(0,maxText-10)+'\n…（节选）';
    if (imagePending) {
      try {value.image=await imagePending();}
      catch {value.unavailable=true;}
    }
    size+=Buffer.byteLength(value.text)+(value.image?.length || 0);
    if (size>14*1024*1024) fail(413,'原对象过大，请改为分享单条回答或较小的附件。');
    blocks.push(value);
  }
  return {kind:input.kind,title:label(item.title,'共享内容').slice(0,180),blocks,truncated:item.blocks.length>240};
}

module.exports={source};
