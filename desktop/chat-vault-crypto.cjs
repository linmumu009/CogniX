'use strict';

const {scrypt,randomBytes,createCipheriv,createDecipheriv} = require('node:crypto');
const derive = require('node:util').promisify(scrypt);
const kdf = {name:'scrypt',N:65536,r:8,p:1};
const maxBody = 96 * 1024 * 1024;
const invalid = () => new Error('加密聊天格式无效、已损坏或超过大小上限。');
const isId = id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}$/.test(id);

function passwordBytes(input) {
  if (typeof input !== 'string' || input.length > 1024 || Array.from(input).length < 8 ||
      !input.isWellFormed() || Buffer.byteLength(input) > 1024) throw new Error('密码至少 8 个字符，最多 1024 个 UTF-8 字节。');
  return Buffer.from(input);
}
async function keyFor(password,salt) {
  const bytes=passwordBytes(password);
  try {return await derive(bytes,salt,32,{N:kdf.N,r:kdf.r,p:kdf.p,maxmem:96*1024*1024});}
  finally {bytes.fill(0);}
}
function canonical(s,size,max=size) {
  if (typeof s!=='string' || !s.length || s.length>Math.ceil(max/3)*4 ||
      s.length%4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) throw invalid();
  const length=s.length/4*3 - (s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0);
  if (length<size || length>max || !s.endsWith(Buffer.from(s.slice(-4),'base64').toString('base64'))) throw invalid();
  return s;
}
function checked(e,scope) {
  if (!e || Object.keys(e).length!==9 || e.version!==1 || e.scope!==scope || e.cipher!=='aes-256-gcm' ||
      !isId(e.sourceId) || !e.kdf || Object.keys(e.kdf).length!==4 ||
      Object.entries(kdf).some(([k,v])=>e.kdf[k]!==v)) throw invalid();
  return {version:1,scope,sourceId:e.sourceId,cipher:e.cipher,kdf:{...kdf},salt:canonical(e.salt,16),
    iv:canonical(e.iv,12),tag:canonical(e.tag,16),data:canonical(e.data,1,maxBody)};
}
const validateEnvelope=e=>checked(e,'portable');
// Scope is authenticated to prevent a portable record from being treated as
// a local record with live native sessions or filesystem capabilities.
function aad(scope,sourceId) {return Buffer.from(JSON.stringify(['cognix-chat-vault',1,scope,sourceId,'aes-256-gcm',kdf]));}
function seal(scope,sourceId,payload,salt,key) {
  const raw=Buffer.from(JSON.stringify(payload),'utf8');
  try {
    if (raw.length>maxBody) throw new Error('单聊加密内容超过 96 MiB，请先减少大体积附件。');
    const iv=randomBytes(12);
    const cipher=createCipheriv('aes-256-gcm',key,iv);
    cipher.setAAD(aad(scope,sourceId));
    const ciphertext=Buffer.concat([cipher.update(raw),cipher.final()]);
    return {version:1,scope,sourceId,cipher:'aes-256-gcm',kdf:{...kdf},salt:salt.toString('base64'),
      iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),data:ciphertext.toString('base64')};
  } finally {raw.fill(0);}
}
async function open(envelope,scope,password) {
  const e=checked(envelope,scope);
  const key=await keyFor(password,Buffer.from(e.salt,'base64'));
  let plain,parts;
  try {
    const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(e.iv,'base64'));
    decipher.setAAD(aad(scope,e.sourceId));
    decipher.setAuthTag(Buffer.from(e.tag,'base64'));
    parts=decipher.update(Buffer.from(e.data,'base64'));
    const tail=decipher.final();
    plain=tail.length ? Buffer.concat([parts,tail]) : parts;
    return JSON.parse(plain.toString('utf8'));
  } catch {throw new Error('密码不正确，或加密内容已损坏。');}
  finally {key.fill(0);parts?.fill(0);plain?.fill(0);}
}
module.exports={isId,maxBody,keyFor,seal,open,validateEnvelope};
