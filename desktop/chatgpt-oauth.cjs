'use strict';

const {createHash, createPublicKey, randomBytes, verify} = require('node:crypto');
const {createServer} = require('node:http');

// Public local-client protocol: developers.openai.com/siwc/token-sharing-open-source/sign-in
const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const tokenUrl = issuer + '/api/accounts/oauth/token';
const directScope = 'chatgpt.tokens.use.direct';
const requestedScopes = 'openid profile email offline_access resource.invoke ' + directScope;
const dynamicClient = 'dynamic_agent_client';
const callbackPath = '/auth/callback';
const terminalRefreshErrors = new Set(['invalid_grant','invalid_refresh_token','token_expired',
  'refresh_token_expired','refresh_token_invalidated','refresh_token_reused']);

function problem(code, text) {
  return Object.assign(new Error(text), {code});
}

function checkAbort(signal) {
  if (signal?.aborted) throw problem('cancelled', 'ChatGPT 登录已取消或超时。');
}

// Keep token-bearing values bounded and reject values unsafe for HTTP headers.
function tokenText(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 65536 && /^[\x21-\x7e]+$/.test(value);
}

function refreshTime(value) {
  if (typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value)) return Date.parse(value) || 0;
  const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(number) || number <= 0) return 0;
  return number < 1e12 ? number * 1000 : number;
}

function issuedClient(value) {
  if (!tokenText(value) || value === dynamicClient || value.length > 512) {
    throw problem('identity', 'OpenAI 未返回有效的应用注册标识。');
  }
  return value;
}

async function listenForCallback({state, signal}) {
  checkAbort(signal);
  let finish;
  const result = new Promise((resolve, reject) => { finish = {resolve, reject}; });
  result.catch(() => {}); // The browser may still be starting when the user cancels.
  let redirectUri;
  let settled = false;
  const server = createServer({maxHeaderSize:16384, headersTimeout:10000, requestTimeout:10000},
    (request, response) => {
      response.setHeader('content-type', 'text/plain; charset=utf-8');
      response.setHeader('cache-control', 'no-store');
      response.setHeader('referrer-policy', 'no-referrer');
      response.setHeader('content-security-policy', "default-src 'none'; frame-ancestors 'none'");
      const fail = () => { response.statusCode = 400; response.end('无效的登录回调。'); };
      if (!redirectUri || settled || request.method !== 'GET' ||
          request.headers.host !== new URL(redirectUri).host || !request.url.startsWith(callbackPath + '?')) return fail();
      let callback;
      try { callback = new URL(request.url, redirectUri); } catch { return fail(); }
      const args = callback.searchParams;
      if (callback.pathname !== callbackPath || args.get('state') !== state ||
          ['state','code','client_id','error'].some(key => args.getAll(key).length > 1)) return fail();
      if (!args.has('error') && !tokenText(args.get('code'))) return fail();
      settled = true;
      response.end('已收到 ChatGPT 登录结果，可以关闭此页面并返回 CogniX。');
      finish.resolve({code:args.get('code'), clientId:args.get('client_id'), error:args.get('error')});
    });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  redirectUri = 'http://127.0.0.1:' + server.address().port + callbackPath;
  const close = () => {
    signal.removeEventListener('abort', close);
    if (!settled) finish.reject(problem('cancelled', 'ChatGPT 登录已取消或超时。'));
    settled = true;
    server.close();
    server.closeIdleConnections();
  };
  signal.addEventListener('abort', close, {once:true});
  if (signal.aborted) close();
  return {redirectUri, result, close};
}

async function boundedJSON(response) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body || []) {
    bytes += chunk.byteLength;
    if (bytes > 4 * 1024 * 1024) throw problem('response', 'OpenAI 返回的数据超过上限。');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks, bytes).toString('utf8')); }
  catch { throw problem('response', 'OpenAI 返回的数据格式无效。'); }
}

function officialURL(value) {
  let url;
  try { url = new URL(value); } catch {}
  if (!url || url.origin !== issuer || url.username || url.password || url.hash || url.search) {
    throw problem('identity', 'OpenAI 身份服务元数据无效。');
  }
  return url.href;
}

function jwtParts(jwt) {
  if (!tokenText(jwt)) throw problem('identity', '缺少有效的 ChatGPT 身份令牌。');
  const parts = jwt.split('.');
  if (parts.length !== 3 || !parts.every(part => /^[A-Za-z0-9_-]+$/.test(part))) throw problem('identity', 'ChatGPT 身份令牌格式无效。');
  try {
    const [header, claims] = parts.slice(0, 2).map(part => JSON.parse(Buffer.from(part, 'base64url').toString('utf8')));
    return {header, claims, parts};
  } catch { throw problem('identity', 'ChatGPT 身份令牌格式无效。'); }
}

function createChatGPTOAuth({openBrowser, fetchImpl = fetch, listen = listenForCallback}) {
  async function request(url, options = {}, signal, empty = false) {
    const deadline = AbortSignal.timeout(20000);
    let response;
    try {
      response = await fetchImpl(url, {...options, redirect:'error',
        signal:signal ? AbortSignal.any([signal, deadline]) : deadline});
      if (response.ok && empty) { await response.body?.cancel(); return; }
      if (response.ok) return await boundedJSON(response);
      const detail = await boundedJSON(response).catch(() => null);
      const refresh = options.body?.get('grant_type') === 'refresh_token';
      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        const codes = [detail?.error?.code, detail?.error, detail?.code];
        if (refresh ? codes.some(code => terminalRefreshErrors.has(code)) :
            response.status === 401 || codes.includes('invalid_grant')) {
          throw problem('reauth', 'ChatGPT 授权已失效，请重新登录。');
        }
        if (codes.includes('invalid_client')) throw problem('http', 'OpenAI 未接受此应用注册，请检查客户端配置。');
        if (response.status === 403 || codes.includes('invalid_scope')) throw problem('permission', '当前 ChatGPT 账号未获此项权限。');
      }
      throw problem('http', 'OpenAI 请求失败（HTTP ' + response.status + '）。');
    } catch (error) {
      checkAbort(signal);
      if (error instanceof Error && ['reauth','permission','response','http'].includes(error.code)) throw error;
      throw problem('network', '无法连接 OpenAI，请检查网络后重试。');
    }
  }

  async function metadata(signal) {
    const discovery = await request(issuer + '/.well-known/openid-configuration', {}, signal);
    if (discovery?.issuer !== issuer) throw problem('identity', 'OpenAI 身份服务签发者无效。');
    return discovery;
  }

  async function identity(jwt, clientId, nonce, previous, refresh, signal) {
    const {header, claims, parts} = jwtParts(jwt);
    if (header?.alg !== 'RS256' || !tokenText(header.kid) || header.crit) throw problem('identity', 'ChatGPT 身份令牌签名算法无效。');
    const config = await metadata(signal);
    const jwks = await request(officialURL(config.jwks_uri), {}, signal);
    const jwk = Array.isArray(jwks?.keys) && jwks.keys.find(key => key?.kid === header.kid &&
      key.kty === 'RSA' && (!key.use || key.use === 'sig') && (!key.alg || key.alg === 'RS256'));
    let validSignature = false;
    try {
      if (jwk) validSignature = verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]),
        createPublicKey({key:jwk, format:'jwk'}), Buffer.from(parts[2], 'base64url'));
    } catch {}
    if (!validSignature) throw problem('identity', 'ChatGPT 身份令牌签名验证失败。');
    const now = Date.now() / 1000;
    const audiences = Array.isArray(claims?.aud) ? claims.aud : [claims?.aud];
    if (!claims || claims.iss !== issuer || !audiences.includes(clientId) ||
        ((audiences.length > 1 || claims.azp != null) && claims.azp !== clientId) ||
        !tokenText(claims.sub) || !Number.isSafeInteger(claims.exp) || claims.exp <= now ||
        !Number.isSafeInteger(claims.iat) || claims.iat > now + 60 || claims.iat > claims.exp ||
        (claims.nbf != null && (!Number.isSafeInteger(claims.nbf) || claims.nbf > now + 60)) ||
        ((!refresh || claims.nonce != null) && claims.nonce !== nonce)) {
      throw problem('identity', 'ChatGPT 身份令牌的签发者、受众、时间或随机校验值无效。');
    }
    if (previous && (previous.subject !== claims.sub || previous.issuer !== issuer || clientId !== previous.clientId)) {
      throw problem('identity', '所选 ChatGPT 账号与授权结果不一致，请重新选择。');
    }
    // The registration binds the workspace. Some ID tokens provide no human-readable workspace name.
    return {subject:claims.sub, issuer, email:typeof claims.email === 'string' ? claims.email : previous?.email || '',
      accountId:claims.sub, workspace:previous?.workspace || ''};
  }

  async function connection(data, clientId, nonce, previous, refreshing, signal) {
    const scope = data?.scope ?? (refreshing ? previous.scope : '');
    if (typeof scope !== 'string' || !scope.split(/\s+/).includes(directScope)) {
      throw problem('permission', '当前授权仅允许身份登录。请重新授权使用 ChatGPT 套餐后再运行模型。');
    }
    if (!tokenText(data.access_token) || String(data.token_type).toLowerCase() !== 'bearer' ||
        !Number.isSafeInteger(data.expires_in) || data.expires_in <= 0) throw problem('response', 'OpenAI 返回的授权信息不完整。');
    const refreshToken = data.refresh_token ?? (refreshing ? previous.refreshToken : '');
    if (!tokenText(refreshToken)) throw problem('reauth', '缺少可续期的 ChatGPT 授权，请重新登录。');
    let id = previous;
    if (data.id_token || !refreshing) id = await identity(data.id_token, clientId, nonce, previous, refreshing, signal);
    return {clientId, issuer:id.issuer, subject:id.subject, email:id.email, accountId:id.accountId,
      workspace:id.workspace, nonce, scope, idToken:data.id_token || previous.idToken,
      accessToken:data.access_token, refreshToken, expiresAt:Date.now() + data.expires_in * 1000,
      earliestRefreshAt:refreshTime(data.earliest_refresh_at)};
  }

  async function form(url, fields, signal, empty) {
    return request(url, {method:'POST', body:new URLSearchParams(fields)}, signal, empty);
  }

  return {
    async authorize({hostId, previous, signal}) {
      if (!/^urn:uuid:[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(hostId)) {
        throw problem('host', '本机 ChatGPT 登录标识无效。');
      }
      const deadline = AbortSignal.timeout(5 * 60 * 1000);
      const attempt = signal ? AbortSignal.any([signal, deadline]) : deadline;
      checkAbort(attempt);
      const state = randomBytes(32).toString('base64url');
      const nonce = randomBytes(32).toString('base64url');
      const verifier = randomBytes(48).toString('base64url');
      const initialClient = previous ? issuedClient(previous.clientId) : dynamicClient;
      const listener = await listen({state, signal:attempt});
      try {
        const login = new URL(issuer + '/api/accounts/authorize');
        const query = {client_id:initialClient, ext_agent_host_id:hostId, response_type:'code',
          redirect_uri:listener.redirectUri, scope:requestedScopes, resource, state, nonce,
          code_challenge_method:'S256', code_challenge:createHash('sha256').update(verifier).digest('base64url')};
        if (previous) {
          if (previous.idToken) query.id_token_hint = previous.idToken;
          if (previous.email) query.login_hint = previous.email;
        } else query.agent_name_hint = 'CogniX';
        login.search = new URLSearchParams(query).toString();
        checkAbort(attempt);
        try { await openBrowser(login.href); }
        catch { throw problem('browser', '无法打开系统浏览器完成 ChatGPT 登录。'); }
        const reply = await listener.result;
        checkAbort(attempt);
        if (reply.error) throw problem(reply.error === 'access_denied' ? 'cancelled' : 'signin', 'ChatGPT 授权未完成。');
        const clientId = issuedClient(reply.clientId ?? (previous ? initialClient : null));
        if (previous && clientId !== initialClient) throw problem('identity', '授权回调与已选注册不匹配。');
        const data = await form(tokenUrl, {grant_type:'authorization_code', client_id:clientId, code:reply.code,
          code_verifier:verifier, redirect_uri:listener.redirectUri, resource}, attempt);
        const result = await connection(data, clientId, nonce, previous, false, attempt);
        checkAbort(attempt);
        return result;
      } finally { listener.close(); }
    },
    async refresh(previous) {
      const clientId = issuedClient(previous.clientId);
      if (!tokenText(previous.refreshToken)) throw problem('reauth', '请重新登录 ChatGPT。');
      const data = await form(tokenUrl, {grant_type:'refresh_token', client_id:clientId,
        refresh_token:previous.refreshToken, resource});
      return connection(data, clientId, previous.nonce, previous, true);
    },
    async revoke(previous) {
      if (!previous.refreshToken) return;
      const config = await metadata();
      await form(officialURL(config.revocation_endpoint), {token:previous.refreshToken,
        token_type_hint:'refresh_token', client_id:issuedClient(previous.clientId)}, undefined, true);
    },
    async models(current) {
      if (!tokenText(current.accessToken)) throw problem('reauth', '请重新登录 ChatGPT。');
      const result = await request(resource + '/models', {headers:{authorization:'Bearer ' + current.accessToken}});
      if (!Array.isArray(result?.models)) throw problem('response', 'ChatGPT 未返回账号模型目录。');
      const models = new Map();
      for (const item of result.models) {
        if (item?.visibility === 'list' && typeof item.slug === 'string' &&
            /^[A-Za-z0-9][A-Za-z0-9_.:@+/\-]{0,255}$/.test(item.slug)) {
          models.set(item.slug, {id:item.slug, name:typeof item.display_name === 'string' ? item.display_name : item.slug,
            ...require('../renderer/model-capabilities.js').normalize(item)});
        }
      }
      return [...models.values()];
    },
  };
}

module.exports = {createChatGPTOAuth};
