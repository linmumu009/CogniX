'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {serverConfig} = require('./codex-extensions.cjs');

test('Codex MCP accepts structured transports and excludes embedded credentials from HTTP addresses',()=>{
  const add=url=>serverConfig({name:'my-service',transport:'http',url});
  assert.deepEqual(add('https://example.invalid/mcp'),{url:'https://example.invalid/mcp'});
  assert.deepEqual(add('http://[::1]:3456'),{url:'http://[::1]:3456/'});
  for (const denied of ['http://example.invalid','file:///temp/mcp','https://user:pw@site.invalid',
    'https://example.invalid/?token=secret','https://example.invalid/#secret']) assert.throws(()=>add(denied));
  const command=process.execPath,args=['path with spaces','argument with "quotes"'];
  assert.deepEqual(serverConfig({name:'qa',transport:'stdio',command,args}),{command,args});
  for (const change of [{name:'path.with.dots'},{command:'node'},{args:'--help'},{args:['bad\0value']}])
    assert.throws(()=>serverConfig({name:'qa',transport:'stdio',command,args,...change}));
});
