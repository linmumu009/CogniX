'use strict';

const path = require('node:path');
const {execFile} = require('node:child_process');
const {providerEndpoints} = require('./providers.cjs');

const recordingLimit = 25_000_000;
const transcriptLimit = 512 * 1024;
const audioExtensions = new Map([['audio/webm','webm'],['audio/ogg','ogg'],['audio/mp4','mp4']]);

async function transcribe(connection, request, signal) {
  if (!connection || !['openai-chat','openai-responses'].includes(connection.protocol) || !connection.model) {
    throw new Error('请选择支持录音转写的 OpenAI 兼容供应商和模型。');
  }
  const format = String(request?.mimeType || '').split(';')[0].toLowerCase();
  if (!audioExtensions.has(format) || !(request.audio instanceof Uint8Array) ||
      !request.audio.byteLength || request.audio.byteLength > recordingLimit) {
    throw new Error('录音为空、格式不支持或超过 25 MB。');
  }
  const {baseUrl} = providerEndpoints(connection.baseUrl,connection.protocol);
  const body = new FormData();
  body.append('model',connection.model);
  body.append('file',new Blob([request.audio],{type:format}),'recording.'+audioExtensions.get(format));
  const timed = AbortSignal.timeout(120_000);
  let response;
  try {
    response = await fetch(baseUrl+'/audio/transcriptions',{method:'POST',body,
      signal:signal ? AbortSignal.any([timed,signal]) : timed,redirect:'manual',
      headers:connection.apiKey ? {Authorization:'Bearer '+connection.apiKey} : {}});
  } catch {
    if (signal?.aborted) throw new Error('听写已取消。');
    throw new Error(timed.aborted ? '转写超时，可重试本次录音。' : '无法连接转写服务，请检查供应商地址和网络。');
  }
  if (!response.ok) {
    await response.body?.cancel();
    if ([401,403].includes(response.status)) throw new Error('转写鉴权失败，请检查所选连接的密钥与模型权限。');
    if ([404,405,415,422,501].includes(response.status)) throw new Error('此连接或模型不支持录音转写，请选择支持 /audio/transcriptions 的模型。');
    throw new Error('转写服务请求失败（HTTP '+response.status+'）。');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body || []) {
    size += chunk.length;
    if (size > transcriptLimit) throw new Error('转写结果过长。');
    chunks.push(chunk);
  }
  let result;
  try {result = JSON.parse(Buffer.concat(chunks,size).toString('utf8'));} catch {}
  if (typeof result?.text !== 'string' || !result.text.trim()) throw new Error('服务没有返回文字，可重录或重试。');
  return result.text.trim();
}

function systemSpeech(request, signal) {
  if (process.platform !== 'win32') throw new Error('当前系统没有 Windows 本机朗读服务。');
  if (signal?.aborted) throw new Error('朗读已取消。');
  const executable = path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  return new Promise((resolve,reject) => {
    const child = execFile(executable,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',
      path.join(__dirname,'media-read-aloud.ps1')],{windowsHide:true,encoding:'buffer',signal,
      timeout:35000,maxBuffer:20*1024*1024},(error,stdout) => {
      if (error) return reject(new Error(signal?.aborted ? '朗读已取消。' : 'Windows 未能合成语音，请检查已安装的语音包或选择其他音色。'));
      resolve(stdout);
    });
    child.stdin.on('error',() => {}); // Cancellation can close stdin while the request is in transit.
    child.stdin.end(JSON.stringify(request),'utf8');
  });
}

async function listVoices(signal) {
  const bytes = await systemSpeech({mode:'voices'},signal);
  const voices = JSON.parse(bytes.toString('utf8'));
  return voices.filter(item => typeof item?.name === 'string' && typeof item.lang === 'string');
}

async function synthesize(request, signal) {
  if (typeof request?.text !== 'string' || !request.text.trim() || request.text.length > 1000 ||
      typeof request.voice !== 'string' || request.voice.length > 300) throw new Error('朗读文字或音色无效。');
  const bytes = await systemSpeech({mode:'speak',text:request.text,voice:request.voice},signal);
  if (bytes.toString('ascii',0,4) !== 'RIFF' || bytes.toString('ascii',8,12) !== 'WAVE' || bytes.length <= 44) {
    throw new Error('所选音色没有生成有效音频，可更换 Windows 音色重试。');
  }
  return new Uint8Array(bytes.buffer,bytes.byteOffset,bytes.length);
}

module.exports = {transcribe,listVoices,synthesize};
