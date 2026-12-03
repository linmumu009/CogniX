'use strict';

const http = require('node:http');
const {once} = require('node:events');
const {randomUUID} = require('node:crypto');

// A loopback-only protected resource and authorization server for the native
// Codex MCP OAuth client. No personal account or external provider is involved.
async function oauthFixture() {
  const token=randomUUID(),code=randomUUID(),visits=[];
  let base;
  const server=http.createServer(async (req,res)=>{
    const url=new URL(req.url,base);visits.push(req.method+' '+url.pathname);
    const send=(status,body,headers={})=>res.writeHead(status,{'content-type':'application/json',...headers}).end(JSON.stringify(body));
    if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) return send(200,{
      resource:base+'/mcp',authorization_servers:[base],scopes_supported:['receipt:read']});
    if (url.pathname.startsWith('/.well-known/oauth-authorization-server')) return send(200,{
      issuer:base,authorization_endpoint:base+'/authorize',token_endpoint:base+'/token',
      registration_endpoint:base+'/register',response_types_supported:['code'],
      token_endpoint_auth_methods_supported:['none'],grant_types_supported:['authorization_code','refresh_token'],
      code_challenge_methods_supported:['S256'],scopes_supported:['receipt:read']});
    if (url.pathname==='/authorize') {
      const dest=new URL(url.searchParams.get('redirect_uri'));
      if (!['localhost','127.0.0.1','[::1]'].includes(dest.hostname)) return send(400,{});
      dest.searchParams.set('state',url.searchParams.get('state'));dest.searchParams.set('code',code);
      return res.writeHead(302,{location:dest.href}).end();
    }
    const chunks=[];for await(const chunk of req) chunks.push(chunk);
    const body=Buffer.concat(chunks).toString('utf8');
    if (url.pathname==='/register') return send(201,{...JSON.parse(body),client_id:'local-test-client',token_endpoint_auth_method:'none'});
    if (url.pathname==='/token') {
      if (new URLSearchParams(body).get('code')!==code) return send(400,{error:'invalid_grant'});
      return send(200,{access_token:token,token_type:'Bearer',scope:'receipt:read',expires_in:3600});
    }
    if (url.pathname!=='/mcp') return send(404,{});
    if (req.headers.authorization!=='Bearer '+token) return send(401,{},{
      'www-authenticate':'Bearer resource_metadata="'+base+'/.well-known/oauth-protected-resource", scope="receipt:read"'});
    if (req.method!=='POST') return send(405,{});
    const {method,id,params}=JSON.parse(body);
    if (id==null) return res.writeHead(202).end();
    const result=method==='initialize' ? {protocolVersion:params.protocolVersion,capabilities:{tools:{}},
      serverInfo:{name:'protected-fixture',version:'1'}} : method==='tools/list' ?
      {tools:[{name:'stamp',inputSchema:{type:'object',properties:{}}}]} : {};
    return send(200,{jsonrpc:'2.0',id,result});
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  base='http://127.0.0.1:'+server.address().port;
  return {url:base+'/mcp',visits,close() {
    server.closeAllConnections();return new Promise(resolve=>server.close(resolve));
  }};
}
module.exports={oauthFixture};
