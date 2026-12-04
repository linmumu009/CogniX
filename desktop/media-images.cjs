'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {validateAttachment, maxFileBytes} = require('./files.cjs');
const {providerEndpoints} = require('./providers.cjs');

const sizeChoices = new Set(['auto','1024x1024','1024x1536','1536x1024']);
const supportedMime = new Map([['image/png','png'],['image/jpeg','jpg'],['image/webp','webp']]);
const maxResponseBytes = Math.ceil(maxFileBytes / 3) * 4 + 256 * 1024;

async function readImage(response) {
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('图像服务未接受请求（HTTP '+response.status+'）。请检查图像模型、账户权限和所选尺寸。');
  }
  const parts = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > maxResponseBytes) throw new Error('返回的图像超过本机大小限制。请选择较小尺寸后重试。');
    parts.push(chunk);
  }
  let encoded;
  try {encoded = JSON.parse(Buffer.concat(parts).toString('utf8')).data[0].b64_json;} catch {}
  if (typeof encoded !== 'string' || !encoded) throw new Error('图像服务没有返回受支持的 Base64 图像。');
  const name = 'CogniX-'+randomUUID().slice(0,8)+'.png';
  // GPT Image returns PNG by default. A proxy that ignores the requested
  // format must not be able to introduce an executable file or remote URL.
  const image = validateAttachment({name,kind:'image',mime:'image/png',dataUrl:'data:image/png;base64,'+encoded});
  if (process.versions.electron && require('electron').nativeImage.createFromBuffer(Buffer.from(encoded,'base64')).isEmpty())
    throw new Error('图像服务返回的文件无法解码。');
  return image;
}

async function requestImage(connection, request, source, signal) {
  if (!['openai-chat','openai-responses'].includes(connection.protocol)) throw new Error('请选择支持 Images API 的供应商连接。');
  const {baseUrl} = providerEndpoints(connection.baseUrl,connection.protocol,connection.model);
  const headers = {};
  if (connection.apiKey) headers.Authorization = 'Bearer '+connection.apiKey;
  const params = {model:connection.model,prompt:request.prompt.trim(),size:request.size,n:1,output_format:'png'};
  let body;
  if (source) {
    body = new FormData();
    for (const [key,value] of Object.entries(params)) body.append(key,String(value));
    const bytes = Buffer.from(source.dataUrl.split(',')[1],'base64');
    body.append('image',new Blob([bytes],{type:source.mime}),'reference.'+supportedMime.get(source.mime));
  } else {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(params);
  }
  const timeout = AbortSignal.timeout(5 * 60 * 1000);
  const stop = AbortSignal.any([signal,timeout]);
  try {
    const response = await fetch(baseUrl+(source ? '/images/edits' : '/images/generations'),{
      method:'POST',headers,body,signal:stop,redirect:'error',
    });
    return await readImage(response);
  } catch (error) {
    if (signal.aborted) throw new Error('图像请求已取消。');
    if (timeout.aborted) throw new Error('图像服务超时，请稍后重试。');
    if (error instanceof TypeError) throw new Error('无法连接图像服务，请检查供应商地址。');
    throw error;
  }
}

async function runImage({owner,request,connection,signal,shared,state}) {
  if (!['generate','edit','variation'].includes(request?.mode) || !sizeChoices.has(request.size))
    throw new Error('请选择有效的图像操作和尺寸。');
  if (typeof request.prompt !== 'string' || !request.prompt.trim() || request.prompt.length > 32000)
    throw new Error('请填写图像描述，最多 32000 个字符。');
  const runId = randomUUID(), chatId = request.chatId;
  await shared.reserve({chatId,runId,headId:request.headId},owner.id);
  try {
    const chat = (await shared.read()).chats.find(c => c.id === chatId);
    let source;
    if (request.mode !== 'generate') {
      const input = request.source;
      if (!supportedMime.has(input?.mime)) throw new Error('请选择 PNG、JPEG 或 WebP 参考图。');
      if (input.imageHash && !input.dataUrl) {
        const known = [...(chat.draftFiles || []),...chat.messages.flatMap(m => m.attachments || [])]
          .find(f => f.kind === 'image' && f.imageHash === input.imageHash);
        if (!known) throw new Error('这段对话中找不到参考图，请重新选择。');
        source = await state.loadImage(known);
      } else source = validateAttachment(input);
      if (source.kind !== 'image' || !supportedMime.has(source.mime)) throw new Error('参考图格式无效。');
    }
    signal.throwIfAborted();
    const result = await requestImage(connection,request,source,signal);
    signal.throwIfAborted();
    const question = {id:randomUUID(),parentId:request.headId || null,role:'user',text:request.prompt.trim()};
    if (source) {question.attachments = [source]; question.files = [source.name];}
    const modeName = {generate:'生成图片',edit:'编辑图片',variation:'图像变体'}[request.mode];
    const reply = {id:randomUUID(),parentId:question.id,role:'assistant',status:'done',
      text:modeName+' · '+request.size, providerId:connection.id,providerName:connection.name,model:connection.model,
      attachments:[result],files:[result.name],imageOperation:request.mode,imageSize:request.size};
    const update = {headId:reply.id,updated:Date.now(),archived:false};
    const latest = (await shared.read()).chats.find(c => c.id === chatId);
    signal.throwIfAborted();
    if (!latest || latest.headId !== chat.headId || !shared.owned(runId,owner.id,chatId))
      throw new Error('原对话已变化，无法保存图像。');
    if (!latest.messages.length && latest.title === '新对话') update.title = question.text.slice(0,40);
    await shared.commit({edits:[{id:chatId,oldHead:chat.headId,change:{set:update,unset:[]},
      messages:[question,reply].map(create => ({id:create.id,create}))}]},{source:owner.id,primary:false});
    return {chatId,replyId:reply.id};
  } finally {shared.release(runId,owner.id);}
}

async function saveImage({attachment,state,chooseDestination,commit=operation=>operation()}) {
  const extension = supportedMime.get(attachment?.mime);
  if (!extension) throw new Error('无法保存此图像格式。');
  const destination = await chooseDestination(path.parse(attachment.name || 'CogniX').name+'.'+extension);
  if (!destination) return false;
  const ext = path.extname(destination).slice(1).toLowerCase();
  if (ext !== extension && !(extension === 'jpg' && ext === 'jpeg')) throw new Error('请选择与图像格式一致的扩展名。');
  return commit(async () => {
    const original = await state.loadImage(attachment);
    const temp = path.join(path.dirname(destination),'.cognix-image-'+randomUUID()+'.tmp');
    try {
      await fs.writeFile(temp,Buffer.from(original.dataUrl.split(',')[1],'base64'),{flag:'wx',mode:0o600});
      await fs.rename(temp,destination);
      return true;
    } finally {await fs.rm(temp,{force:true});}
  });
}

module.exports = {runImage,saveImage};
