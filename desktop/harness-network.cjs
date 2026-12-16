'use strict';

// Only transport failures can switch sources. Never retry a malformed release
// or a failed integrity check against a different publisher endpoint.
class ReleaseUnavailable extends Error {}

function transportFailure(url,error) {
  const code=error?.cause?.code || error?.message?.match(/net::(ERR_[A-Z_]+)/)?.[1];
  const reason=error?.name==='TimeoutError' || error?.name==='AbortError' ? '连接超时' :
    /^[A-Z0-9_]{1,64}$/.test(code) ? code : '连接失败';
  return new ReleaseUnavailable('无法访问 '+new URL(url).hostname+'（'+reason+'）。请检查网络或系统代理后重试。');
}

async function fetchRelease(url,options) {
  // Electron uses the system proxy/PAC settings. The standalone verifier and
  // Node tests run without an Electron session.
  const system=process.versions.electron && process.type==='browser' &&
    (url.startsWith('https://downloads.claude.ai/') || url.startsWith('https://registry.npmjs.org/@anthropic-ai/'));
  try {
    return await (system ? require('electron').net.fetch(url,{...options,credentials:'omit',cache:'no-store'}) :
      fetch(url,options));
  } catch (error) {throw transportFailure(url,error);}
}

module.exports={ReleaseUnavailable,fetchRelease,transportFailure};
