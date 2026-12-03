'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {generateKeyPairSync, sign, createHash, randomUUID} = require('node:crypto');
const {createChatGPTOAuth} = require('./chatgpt-oauth.cjs');

const issuer = 'https://auth.openai.com';
const api = 'https://api.openai.com/v1';
const hostId = 'urn:uuid:' + randomUUID();
const clientId = 'unit-test-registration';
const grant = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
const {publicKey, privateKey} = generateKeyPairSync('rsa', {modulusLength:2048});
const jwk = {...publicKey.export({format:'jwk'}), alg:'RS256', kid:'test-issuer', use:'sig'};

function jwt(claims) {
  const encode = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const content = encode({alg:'RS256', kid:jwk.kid}) + '.' + encode(claims);
  return content + '.' + sign('RSA-SHA256', Buffer.from(content), privateKey).toString('base64url');
}

function fixture({onBrowser, alterClaims, tokenResponse, refreshResponse, revokeEndpoint, tamperSignature} = {}) {
  const seen = [];
  let authorization;
  const idToken = () => {
    const now = Math.floor(Date.now() / 1000);
    const claims = {iss:issuer, aud:clientId, exp:now + 300, iat:now, sub:'subject-123',
      email:'test@example.test', nonce:authorization.searchParams.get('nonce')};
    let id = jwt({...claims, ...alterClaims});
    if (tamperSignature) {
      const parts = id.split('.');
      parts[2] = Buffer.alloc(256).toString('base64url');
      id = parts.join('.');
    }
    return id;
  };
  const oauth = createChatGPTOAuth({
    async openBrowser(url) {
      authorization = new URL(url);
      assert.equal(authorization.origin, issuer);
      const callback = new URL(authorization.searchParams.get('redirect_uri'));
      assert.equal(callback.hostname, '127.0.0.1');
      assert.equal(callback.pathname, '/auth/callback');
      callback.searchParams.set('state', authorization.searchParams.get('state'));
      callback.searchParams.set('code', 'code-x');
      if (authorization.searchParams.get('client_id') === 'dynamic_agent_client') callback.searchParams.set('client_id', clientId);
      if (onBrowser) await onBrowser({callback, authorization});
      else assert.equal((await fetch(callback)).status, 200);
    },
    async fetchImpl(url, {body, headers, redirect}) {
      assert.equal(redirect, 'error');
      seen.push({url, fields:body && Object.fromEntries(body), headers});
      if (url === issuer + '/.well-known/openid-configuration') return Response.json({
        issuer, jwks_uri:issuer + '/.well-known/jwks.json', revocation_endpoint:revokeEndpoint ?? issuer + '/oauth/revoke',
      });
      if (url === issuer + '/.well-known/jwks.json') return Response.json({keys:[jwk]});
      if (url === issuer + '/api/accounts/oauth/token') {
        if (body.get('grant_type') === 'refresh_token') {
          return refreshResponse || Response.json({access_token:'access-new', refresh_token:'refresh-new', token_type:'Bearer', expires_in:3600});
        }
        return Response.json({access_token:'access-test', refresh_token:'refresh-test', token_type:'Bearer', expires_in:3600,
          id_token:idToken(), scope:grant, ...tokenResponse});
      }
      if (url === issuer + '/oauth/revoke') return new Response(null, {status:200});
      if (url === api + '/models') return Response.json({models:[{slug:'hidden', visibility:'hide'},
        {slug:'model-2', display_name:'模型乙', visibility:'list'}, {slug:'model-1', display_name:'模型甲', visibility:'list'}]});
      throw new Error('Unexpected URL');
    },
  });
  return {oauth, seen, login:() => authorization};
}

test('new registration uses the real loopback callback, fresh PKCE, state, nonce and issued client ID', async () => {
  const f = fixture({async onBrowser({callback}) {
    const forged = new URL(callback);
    forged.searchParams.set('state', 'incorrect-state');
    assert.equal((await fetch(forged)).status, 400);
    const duplicate = new URL(callback);
    duplicate.searchParams.append('code', 'second');
    assert.equal((await fetch(duplicate)).status, 400);
    assert.equal((await fetch(callback)).status, 200);
  }});
  const first = await f.oauth.authorize({hostId});
  const query = f.login().searchParams;
  assert.equal(query.get('client_id'), 'dynamic_agent_client');
  assert.equal(query.get('ext_agent_host_id'), hostId);
  assert.equal(query.get('agent_name_hint'), 'CogniX');
  assert.equal(query.get('scope'), grant);
  assert.equal(query.get('code_challenge_method'), 'S256');
  const fields = f.seen[0].fields;
  assert.equal(fields.client_id, clientId);
  assert.equal(fields.resource, api);
  assert.equal(fields.redirect_uri, query.get('redirect_uri'));
  assert.equal(createHash('sha256').update(fields.code_verifier).digest('base64url'), query.get('code_challenge'));
  assert.equal(first.subject, 'subject-123');
  assert.equal(first.issuer, issuer);
  assert.equal(first.clientId, clientId);
  assert.equal(first.refreshToken, 'refresh-test');
  assert.ok(first.expiresAt > Date.now());
  const next = await f.oauth.authorize({hostId, previous:first});
  assert.equal(next.subject, first.subject);
  assert.equal(f.login().searchParams.get('client_id'), clientId);
  assert.equal(f.login().searchParams.get('id_token_hint'), first.idToken);
  assert.equal(f.login().searchParams.has('agent_name_hint'), false);
  assert.notEqual(f.login().searchParams.get('state'), query.get('state'));
});

test('browser denial and explicit cancellation release the port and leave tokens untouched', async () => {
  const decline = fixture({async onBrowser({callback}) {
    callback.searchParams.delete('code');
    callback.searchParams.set('error', 'access_denied');
    await fetch(callback);
  }});
  await assert.rejects(decline.oauth.authorize({hostId}), {code:'cancelled'});
  assert.equal(decline.seen.length, 0);
  const controller = new AbortController();
  const cancelled = fixture({onBrowser:async () => {controller.abort();}});
  await assert.rejects(cancelled.oauth.authorize({hostId, signal:controller.signal}), {code:'cancelled'});
  assert.equal(cancelled.seen.length, 0);
  await assert.rejects(fetch(cancelled.login().searchParams.get('redirect_uri')));
});

test('identity-only grants and untrusted identity tokens cannot establish a ChatGPT plan connection', async () => {
  await assert.rejects(fixture({tokenResponse:{scope:'openid profile email'}}).oauth.authorize({hostId}), {code:'permission'});
  for (const alterClaims of [{iss:'https://wrong.test'},{aud:'other'},{aud:[clientId,'other']},
    {nonce:'stale'},{exp:1},{iat:Math.floor(Date.now() / 1000) + 3600}]) {
    await assert.rejects(fixture({alterClaims}).oauth.authorize({hostId}), {code:'identity'});
  }
  await assert.rejects(fixture({tamperSignature:true}).oauth.authorize({hostId}), {code:'identity'});
  const previous = {issuer, subject:'other-account', clientId};
  await assert.rejects(fixture().oauth.authorize({hostId, previous}), {code:'identity'});
  const swapped = fixture({async onBrowser({callback}) {
    callback.searchParams.set('client_id', 'other-registration');
    await fetch(callback);
  }});
  await assert.rejects(swapped.oauth.authorize({hostId, previous}), {code:'identity'});
  assert.equal(swapped.seen.length, 0);
});

test('refresh rotates tokens, catalog filters by registration, revocation sends only the refresh token', async () => {
  const f = fixture();
  const first = await f.oauth.authorize({hostId});
  const current = await f.oauth.refresh(first);
  assert.equal(current.idToken, first.idToken);
  assert.equal(current.scope, first.scope);
  assert.equal(current.accessToken, 'access-new');
  assert.equal(current.refreshToken, 'refresh-new');
  assert.deepEqual(f.seen.at(-1).fields, {grant_type:'refresh_token', client_id:clientId, refresh_token:'refresh-test', resource:api});
  assert.deepEqual(await f.oauth.models(current), [{id:'model-2', name:'模型乙'}, {id:'model-1', name:'模型甲'}]);
  assert.equal(f.seen.at(-1).headers.authorization, 'Bearer access-new');
  await f.oauth.revoke(current);
  assert.deepEqual(f.seen.at(-1).fields, {token:'refresh-new', token_type_hint:'refresh_token', client_id:clientId});
  await assert.rejects(fixture({revokeEndpoint:'https://foreign.test/revoke'}).oauth.revoke(current), {code:'identity'});
  await assert.rejects(fixture({refreshResponse:Response.json({error:'invalid_grant'}, {status:400})}).oauth.refresh(current), {code:'reauth'});
});

test('refresh clears only terminal grants and preserves credentials on configuration or infrastructure errors', async () => {
  const previous = {clientId, refreshToken:'test-refresh', scope:grant};
  for (const code of ['invalid_grant','invalid_refresh_token','token_expired',
    'refresh_token_expired','refresh_token_invalidated','refresh_token_reused']) {
    const {oauth} = fixture({refreshResponse:Response.json({error:{code}}, {status:400})});
    await assert.rejects(oauth.refresh(previous), {code:'reauth'});
  }
  for (const [status,error] of [[401,'invalid_client'],[429,'rate_limit_exceeded'],[502,'invalid_grant']]) {
    const {oauth} = fixture({refreshResponse:Response.json({error}, {status})});
    await assert.rejects(oauth.refresh(previous), {code:'http'});
  }
  const offline = createChatGPTOAuth({fetchImpl:async () => {throw new Error('offline');}});
  await assert.rejects(offline.refresh(previous), {code:'network'});
});

test('earliest refresh timestamps accept epoch seconds, milliseconds or ISO dates', async () => {
  const timestamp = Date.parse('2026-12-04T12:30:00Z');
  for (const value of [timestamp / 1000, timestamp, '2026-12-04T12:30:00Z']) {
    const {oauth} = fixture({tokenResponse:{earliest_refresh_at:value}});
    assert.equal((await oauth.authorize({hostId})).earliestRefreshAt, timestamp);
  }
});
