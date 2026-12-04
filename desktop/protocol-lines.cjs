'use strict';

// The native protocols frame messages with LF. Node's readline would also
// split U+2028 and U+2029, both valid unescaped characters in a JSON string.
function readProtocolLines(stream,maxBytes,receive,fail,isFinished) {
  let chunks = [], size = 0, failed = false;
  function deliver() {
    if (!size) return;
    const line = Buffer.concat(chunks,size).toString('utf8');
    chunks = []; size = 0;
    if (line.trim()) receive(line);
  }
  function report(error) {
    failed = true; chunks = []; size = 0;
    fail(error);
  }
  stream.on('data',chunk => {
    if (failed || isFinished()) return;
    try {
      let start = 0;
      while (start < chunk.length && !isFinished()) {
        const lf = chunk.indexOf(10,start);
        const part = chunk.subarray(start,lf < 0 ? chunk.length : lf);
        size += part.length;
        if (size > maxBytes) throw new Error('CLI 单条协议消息超过大小限制。');
        if (part.length) chunks.push(part);
        if (lf < 0) break;
        deliver();
        start = lf + 1;
      }
    } catch (error) {report(error);}
  });
  stream.once('end',() => {
    if (!failed && !isFinished()) {
      try {deliver();} catch (error) {report(error);}
    }
  });
}

module.exports = {readProtocolLines};
