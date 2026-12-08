'use strict';

// Playwright serializes this function into the Electron main process, including for packaged builds.
module.exports = function installChatGPTFixture({app, shell}) {
  const {createHash, generateKeyPairSync, sign} = process.getBuiltinModule('node:crypto');
  const appRequire = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json');
  const {ChatGPTAccounts} = appRequire('./desktop/chatgpt-accounts.cjs');
  const {createChatGPTOAuth} = appRequire('./desktop/chatgpt-oauth.cjs');
  const issuer = 'https://auth.openai.com';
  const resource = 'https://api.openai.com/v1';
  const tokenEndpoint = issuer + '/api/accounts/oauth/token';
  const jwksEndpoint = issuer + '/.well-known/jwks.json';
  const revocationEndpoint = issuer + '/oauth/revoke';
  const registration = 'fixture-issued-registration';
  const {privateKey, publicKey} = generateKeyPairSync('rsa',{modulusLength:2048});
  const publicJwk = {...publicKey.export({format:'jwk'}),kid:'fixture-key',alg:'RS256',use:'sig'};
  const stats = globalThis.cognixTestOAuthStats = {exchanges:0,identities:0,catalogs:0,revocations:0};
  const external = globalThis.cognixTestExternal = [];
  const gates = globalThis.cognixTestOAuthGates = {};
  let authorization, catalogsForGrant;
  shell.openExternal = async url => {
    const target = new URL(url);
    if (target.href === 'https://chatgpt.com/settings/usage') external.push(target.href);
    else if (target.origin === issuer && target.pathname === '/api/accounts/authorize') {
      authorization = target.searchParams;
      external.push(target.href);
    } else throw new Error('Unexpected external destination in isolated sign-in test');
  };
  function identityToken() {
    const iat = Math.floor(Date.now()/1000);
    const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    const payload = part({alg:'RS256',kid:publicJwk.kid}) + '.' + part({iss:issuer,aud:registration,
      sub:'fixture-subject',email:'fixture@example.test',iat,exp:iat+3600,nonce:authorization.get('nonce')});
    return payload + '.' + sign('RSA-SHA256',Buffer.from(payload),privateKey).toString('base64url');
  }
  function form(request) {
    if (request.method !== 'POST' ||
        !request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')) {
      throw new Error('Expected a form-encoded POST');
    }
    return request.text().then(body => new URLSearchParams(body));
  }
  async function fetchImpl(url, options) {
    const request = new Request(url,options);
    if (request.url === tokenEndpoint) {
      const body = await form(request);
      if (body.get('client_id') !== registration || body.get('grant_type') !== 'authorization_code' ||
          body.get('redirect_uri') !== authorization.get('redirect_uri') || body.get('resource') !== resource ||
          body.has('client_secret') || !body.get('code_verifier') ||
          createHash('sha256').update(body.get('code_verifier')).digest('base64url') !== authorization.get('code_challenge')) {
        throw new Error('Code exchange did not match the issued registration or PKCE grant');
      }
      stats.exchanges++;
      switch (body.get('code')) {
        case 'fixture-client-rejected': return Response.json({error:'invalid_client'},{status:401});
        case 'fixture-stale-code': return Response.json({error:'invalid_grant'},{status:400});
        case 'fixture-fresh-code':
        case 'fixture-reauthorization':
          if (gates.exchange) await gates.exchange;
          catalogsForGrant = 0;
          return Response.json({token_type:'Bearer',access_token:'fixture-access',refresh_token:'fixture-refresh',
            scope:authorization.get('scope'),expires_in:3600,id_token:identityToken()});
        default: throw new Error('Unexpected authorization code in isolated sign-in test');
      }
    }
    if (request.url === issuer + '/.well-known/openid-configuration' && request.method === 'GET') {
      return Response.json({issuer,token_endpoint:tokenEndpoint,jwks_uri:jwksEndpoint,revocation_endpoint:revocationEndpoint});
    }
    if (request.url === jwksEndpoint && request.method === 'GET') {
      stats.identities++;
      return Response.json({keys:[publicJwk]});
    }
    if (request.url === resource + '/models' && request.method === 'GET' &&
        request.headers.get('authorization') === 'Bearer fixture-access') {
      stats.catalogs++;
      if (gates.catalog) await gates.catalog;
      if (gates.failCatalog) {
        gates.failCatalog = false;
        return new Response(null,{status:503});
      }
      const models = [{slug:'account-a',display_name:'账号模型 A',visibility:'list'},
        {slug:'hidden-model',display_name:'未公开模型',visibility:'hide'}];
      if (++catalogsForGrant > 1) models.push({slug:'gpt-5.4',display_name:'账号模型 B',visibility:'list'});
      return Response.json({models});
    }
    if (request.url === revocationEndpoint) {
      const body = await form(request);
      if (body.get('token') === 'fixture-refresh' && body.get('token_type_hint') === 'refresh_token' &&
          body.get('client_id') === registration) {
        stats.revocations++;
        return new Response(null,{status:200});
      }
    }
    throw new Error('Unexpected request in isolated sign-in test');
  }
  // Rebind the existing account service to the production protocol, replacing only its network/browser transports.
  const protocol = createChatGPTOAuth({fetchImpl,openBrowser:url => shell.openExternal(url)});
  const signIn = ChatGPTAccounts.prototype.signIn;
  ChatGPTAccounts.prototype.signIn = function(...args) {
    this.oauth = protocol;
    return signIn.apply(this,args);
  };
};
