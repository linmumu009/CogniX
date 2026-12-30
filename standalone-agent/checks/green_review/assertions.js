// Small adapters for the assertion and registration APIs used by the archived
// suites. This text, callers, tests and candidate are compiled only in the guest.
const tests = [];
const test = (name, run) => { tests.push([name,run]); };
const it = test;
const describe = (_title,build) => build();
function check(ok) { if (!ok) throw Error('assertion'); }
function matches(a,b) {
  if (Object.is(a,b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (b instanceof Map || b instanceof Set) {
    return a.constructor === b.constructor && same(Array.from(a), Array.from(b));
  }
  if (Array.isArray(b) && (!Array.isArray(a) || a.length !== b.length)) return false;
  return Object.keys(b).every(k => matches(a[k], b[k]));
}
const assert = {
  equal(a,b) { check(Object.is(a,b)); },
  deepEqual(a,b) { check(same(a,b)); },
  throws(fn,expected) {
    try {fn();} catch(e) {
      if (expected instanceof RegExp) check(expected.test(String(e)));
      else if (typeof expected === 'function') check(expected(e));
      else if (expected) check(matches(e,expected));
      return;
    }
    throw Error('no exception');
  }
};
function expect(a) {
  return {
    to: { equal(b){assert.equal(a,b);} },
    not: {toBe(b){check(!Object.is(a,b));}},
    toBe(b) {assert.equal(a,b);},
    toBeInstanceOf(v) {check(a instanceof v);},
    toMatchObject(b) {check(matches(a,b));}
  };
}
const jest = {fn(f) {
  const mock={calls:[],instances:[]};
  function fn(...args){
    mock.calls.push(args);
    mock.instances.push(this);
    return f.apply(this,args);
  }
  fn.mock=mock;
  return fn;
}};
const context={
  test:async (_title,f)=>{ tests.push([_title,f]); },
  mock:{fn(f=()=>{}){
    const calls=[];
    function fn(...args){calls.push({arguments:args});return f.apply(this,args);}
    fn.mock={calls,callCount:()=>calls.length};
    return fn;
  }}
};
async function finish(){
  const failed=[];
  for(let j=0;j<tests.length;j++){
    try {await tests[j][1](context);} catch(e){failed.push(j);}
  }
  return {n:tests.length,failed};
}
