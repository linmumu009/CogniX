'use strict';

// Standalone Node.js sender for the URL and key shown in CogniX.
// Reuse the source event's stable ID on every retry.
const http = require('node:http');
const {createHmac} = require('node:crypto');

async function send(endpoint, secret, eventId) {
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/hooks\/([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/.exec(endpoint || '');
  if (!match || Number(match[1]) > 65535) throw new Error('COGNIX_WEBHOOK_URL 须为 CogniX 显示的本机回环端点。');
  if (!/^[A-Za-z0-9_-]{43}$/.test(secret || '')) throw new Error('请在 COGNIX_WEBHOOK_SECRET 中提供绑定时生成的密钥。');
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(eventId)) throw new Error('事件 ID 须为 1 至 128 个字符，以字母或数字开头，可包含 _ . : -。');
  const [, port, bindingId] = match;
  const body = '{}';
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', secret)
    .update(['cognix-schedule-webhook-v1', bindingId, timestamp, eventId, body].join('\n'))
    .digest('hex');
  return new Promise((resolve, reject) => {
    const request = http.request({
      host:'127.0.0.1', port:Number(port), path:'/hooks/' + bindingId, method:'POST', agent:false,
      headers:{'Content-Type':'application/json', 'Content-Length':Buffer.byteLength(body),
        'X-CogniX-Timestamp':timestamp, 'X-CogniX-Event-Id':eventId, 'X-CogniX-Signature':'v1=' + signature},
    }, response => {
      const expected = {200:'duplicate', 202:'accepted'}[response.statusCode];
      // Do not follow redirects or print arbitrary response data.
      if (!expected) {
        reject(new Error('投递未获确认（HTTP ' + response.statusCode + '）。'));
        response.destroy();
        return;
      }
      let size = 0;
      const chunks = [];
      response.on('error', () => reject(new Error('读取本机响应失败。')));
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 1024) {
          reject(new Error('本机端点响应过长。'));
          response.destroy();
        } else chunks.push(chunk);
      });
      response.on('end', () => {
        try {
          if (JSON.parse(Buffer.concat(chunks).toString('utf8')).status === expected) return resolve(expected);
        } catch {}
        reject(new Error('本机端点返回了无效的投递确认。'));
      });
    });
    const timer = setTimeout(() => request.destroy(new Error('timeout')), 15000);
    request.on('close', () => clearTimeout(timer));
    request.on('error', () => reject(new Error('连接本机 Webhook 失败或超时。')));
    request.end(body);
  });
}

async function main() {
  if (process.argv.length !== 3) throw new Error('用法：node send-schedule-webhook.cjs <稳定事件ID>（通过环境变量提供 URL 和密钥）');
  const result = await send(process.env.COGNIX_WEBHOOK_URL, process.env.COGNIX_WEBHOOK_SECRET, process.argv[2]);
  console.log(result);
}

main().catch(error => {console.error(error.message); process.exitCode = 1;});
