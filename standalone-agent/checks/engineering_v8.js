async ([files,bodies]) => {
  // Compiled in a fresh, ephemeral context with all network requests denied.
  // Never interpolate input or test sources into the page or worker bootstrap.
  function worker() {
    'use strict';
    /* MODULE LOADER */
    const deliver=self.postMessage.bind(self);
    self.onmessage=async e=>{
      const [files,body,id]=e.data;
      self.onmessage=null;
      for (const key of ['crypto','postMessage','Worker','SharedWorker','importScripts','fetch',
        'XMLHttpRequest','WebSocket','indexedDB','caches','BroadcastChannel']) {
        Object.defineProperty(self,key,{value:undefined,writable:key==='crypto'});
      }
      let value='exception';
      try { value=(await guest(files,body))===true?'pass':'mismatch'; }
      catch {}
      deliver([id,value]);
    };
  }
  const url=URL.createObjectURL(new Blob(['('+worker.toString()+')()'],{type:'text/javascript'}));
  function evaluateTest(body) {
    return new Promise(resolve=>{
      const id=Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
      const job=new Worker(url);
      let closed=false;
      const finish=value=>{
        if(closed) return;
        closed=true;
        clearTimeout(timer);
        job.terminate();
        resolve(value);
      };
      const timer=setTimeout(()=>finish('limit'),2500);
      job.onerror=()=>finish('worker-error');
      job.onmessage=e=>finish(e.data[0]===id?e.data[1]:'invalid');
      job.postMessage([files,body,id]);
    });
  }
  try {
    const result=[];
    for (let i=0;i<bodies.length;i+=3) {
      result.push(...await Promise.all(bodies.slice(i,i+3).map(evaluateTest)));
    }
    return result;
  } finally { URL.revokeObjectURL(url); }
}
