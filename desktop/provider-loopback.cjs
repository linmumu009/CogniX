'use strict';

const {once}=require('node:events');

// Windows can assign a low ephemeral port to listen(0). Fetch clients reject
// certain ports before sending *any* bytes, even on loopback. The non-system
// entries are from https://fetch.spec.whatwg.org/#port-blocking .
const blocked=new Set([1719,1720,1723,2049,3659,4045,4190,5060,5061,6000,6566,
  6665,6666,6667,6668,6669,6679,6697,10080]);

// Bind the private relay itself. Do not check a port with a separate socket,
// alter a user-configured URL, forward a probe, or retry a model request.
async function listenForFetch(server,signal) {
  for (let i=0;i<8;i++) {
    signal?.throwIfAborted();
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const {port}=server.address();
    if (!signal?.aborted && port>=1024 && !blocked.has(port)) return 'http://127.0.0.1:'+port;
    await new Promise((resolve,reject)=>{
      server.close(error=>error?reject(error):resolve());
      server.closeAllConnections();
    });
    signal?.throwIfAborted();
  }
  throw new Error('未能为本地模型连接分配可用端口，消息尚未发送。');
}

module.exports={listenForFetch};
