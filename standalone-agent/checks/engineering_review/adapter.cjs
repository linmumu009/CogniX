// Compatibility helpers evaluated inside the isolated JS guest only.
// The input objects used by these tests are plain data and arrays.
function require(specifier) {
  return load(specifier.split('/').pop());
}
globalThis.structuredClone = value => {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(structuredClone);
  return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,structuredClone(v)]));
};
globalThis.Event = class Event { constructor(type) { this.type = type; } };
// A single inert, reserved-domain URL occurs in the reopen test.
globalThis.URL = class URL {
  constructor(raw) {
    if (raw !== 'https://example.test/releases') throw new Error('not a fixture URL');
    Object.assign(this,{hostname:'example.test',username:'',password:'',href:raw,
      protocol:'https:',pathname:'/releases',search:'',hash:''});
  }
  toString() { return this.href; }
};
globalThis.EventTarget = class EventTarget {
  constructor() { this.listeners = new Map(); }
  addEventListener(type,fn) {
    if (!this.listeners.has(type)) this.listeners.set(type,[]);
    this.listeners.get(type).push(fn);
  }
  dispatchEvent(event) {
    for (const fn of this.listeners.get(event.type)||[]) fn.call(this,event);
    return true;
  }
};
function insist(ok) { if (!ok) throw new Error('repository assertion failed'); }
const assert = {
  ok: insist,
  equal(a,b) { insist(Object.is(a,b)); },
  notEqual(a,b) { insist(!Object.is(a,b)); },
  deepEqual(a,b) { insist(same(a,b)); },
  notDeepEqual(a,b) { insist(!same(a,b)); },
  match(a,b) { insist(b.test(a)); },
  doesNotMatch(a,b) { insist(!b.test(a)); },
  throws(fn,pattern) {
    try { fn(); } catch(e) { insist(pattern.test(String(e))); return; }
    throw new Error('no exception');
  },
  async rejects(promise,pattern) {
    try { await promise; } catch(e) { insist(pattern.test(String(e))); return; }
    throw new Error('no rejection');
  }
};
let body;
function test(title,callback) {
  if (body || !title || typeof callback !== 'function') throw new Error('invalid test');
  body=callback;
}
