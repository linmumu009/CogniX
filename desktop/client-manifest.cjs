'use strict';

// The desktop never learns a trust root from the network or from its renderer.
// [] denotes the existing GitHub-only trust policy until the signing rollout.
const {createHash,createPublicKey,verify} = require('node:crypto');
const {repository,version,compare} = require('./maintenance.cjs');
const {failure,site} = require('./client-transfer.cjs');
const {maxBytes,headerSize} = require('./client-delta.cjs');

function pinnedKeys() {
  // A damaged installation should disable updates, not prevent the app
  // from starting or silently revert it to the unpinned GitHub policy.
  try {return Object.freeze(require('./client-update-keys.json'));}
  catch {return null;}
}
const publicKeys = pinnedKeys();
const filename = 'CogniX-stable.json';
const staticManifest = site+'/releases/'+filename;
const day = 86400000;
const suffixes = Object.freeze({
  installer:'win-x64-setup.exe',portable:'win-x64.zip',
  arm64:'macos-arm64.dmg',x64:'macos-x64.dmg',
});
const macZipSuffixes=Object.freeze({arm64:'macos-arm64.zip',x64:'macos-x64.zip'});
const formats=[...Object.values(suffixes),...Object.values(macZipSuffixes)];
const assetURL=(v,name)=>repository+'/releases/download/v'+v+'/'+name;
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const hash=val=>typeof val==='string' && /^[a-f0-9]{64}$/.test(val);
const bytes=n=>Number.isSafeInteger(n) && n>0 && n<=maxBytes;
const releaseVersion=v=>typeof v==='string' && v && version(v)===v;

function requireFields(obj,...fields) {
  if (!obj || typeof obj!=='object' || Array.isArray(obj) ||
      fields.length!==Object.keys(obj).length || !fields.every(k=>Object.hasOwn(obj,k))) throw failure('invalid');
}

// Only the six known distributions and their immediately applicable patches.
// A missing patch is valid. A mismatched or duplicate entry is not.
function checkManifest(doc,now=Date.now()) {
  requireFields(doc,'schema','product','channel','version','issuedAt','expiresAt','body','assets');
  const {schema,product,channel,version:v,issuedAt,expiresAt,body,assets}=doc;
  if (schema!==1 || product!=='CogniX' || channel!=='stable' || !releaseVersion(v) ||
      typeof body!=='string' || body.length>64000 || !Array.isArray(assets) ||
      assets.length<4 || assets.length>12 || !Number.isSafeInteger(issuedAt) || !Number.isSafeInteger(expiresAt) ||
      issuedAt>now+10*60000 || expiresAt<=issuedAt || expiresAt-issuedAt>90*day) throw failure('invalid');
  if (expiresAt<=now) throw failure('expired');
  const files=new Map(),patches=new Map();
  let from;
  for (const row of assets) {
    const patch=Object.hasOwn(row??{},'from');
    requireFields(row,'name','size','sha256',...(patch ? ['from','baseSha256','baseSize'] : []));
    if (!bytes(row.size) || !hash(row.sha256) || typeof row.name!=='string') throw failure('invalid');
    if (patch) {
      if (!releaseVersion(row.from) || compare(row.from,v)!=='older' || from && from!==row.from ||
          !hash(row.baseSha256) || !bytes(row.baseSize)) throw failure('invalid');
      from=row.from;
    }
    const suffix=formats.find(s=>row.name==='CogniX-'+v+'-'+s+(patch ? '.from-'+row.from+'.delta' : ''));
    const table=patch ? patches : files;
    if (!suffix || table.has(suffix)) throw failure('invalid');
    table.set(suffix,row);
  }
  if (Object.values(suffixes).some(s=>!files.has(s))) throw failure('missing-asset');
  for (const [suffix,patch] of patches) {
    const file=files.get(suffix);
    if (!file || patch.size<headerSize+8 || patch.size>=file.size || patch.sha256===file.sha256) throw failure('invalid');
  }
  // Keep the package identities stable when release notes or expiry are renewed.
  const identities=assets.map(a=>[a.name,a.size,a.sha256,a.from,a.baseSha256,a.baseSize]).sort();
  return {version:v,assetHash:digest(JSON.stringify(identities))};
}

function base64(value) {
  if (typeof value!=='string' || !value) throw failure('signature');
  const result=Buffer.from(value,'base64');
  if (result.toString('base64')!==value) throw failure('signature');
  return result;
}

function parseKeys(keys=publicKeys) {
  try {
    if (!Array.isArray(keys) || keys.length>4) throw Error();
    return keys.map(value=>{
      const key=createPublicKey({key:base64(value),format:'der',type:'spki'});
      if (key.asymmetricKeyType!=='ed25519') throw Error();
      return key;
    });
  } catch {throw failure('signature');}
}

function verifyManifest(text,keys=publicKeys,now=Date.now()) {
  let doc;
  try {
    const envelope=JSON.parse(text);
    requireFields(envelope,'payload','signature');
    const payload=base64(envelope.payload),signature=base64(envelope.signature);
    if (signature.length!==64 || !parseKeys(keys).some(key=>verify(null,payload,key,signature))) throw Error();
    doc=JSON.parse(payload.toString('utf8'));
    if (!payload.equals(Buffer.from(JSON.stringify(doc)))) throw Error();
  } catch {throw failure('signature');}
  const record=checkManifest(doc,now);
  const assets=doc.assets.map(({name,size,sha256})=>({
    name,size,state:'uploaded',digest:'sha256:'+sha256,browser_download_url:assetURL(doc.version,name),
  }));
  return {record,doc,data:{tag_name:'v'+doc.version,draft:false,prerelease:false,body:doc.body,assets}};
}

module.exports={suffixes,macZipSuffixes,publicKeys,filename,staticManifest,assetURL,digest,
  parseKeys,checkManifest,verifyManifest};
