// Only the synchronous assertions used in the upstream excerpts are supported.
let cases=0, checks=0, valid=true;
function record(value) { ++checks; if (value!==true) valid=false; }
function test(label,fn) {
  const prev=checks;
  ++cases;
  if(fn()!==undefined||checks===prev) throw Error('empty assertion');
}
function describe(_,fn){fn();}
const it=test;
function equal(a,b) {
  if(Object.is(a,b))return true;
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
  const keys=Object.keys(a);
  return keys.length===Object.keys(b).length&&keys.every(k=>Object.prototype.hasOwnProperty.call(b,k)&&equal(a[k],b[k]));
}
const assert={
  deepEqual:(a,b)=>record(equal(a,b)),
  match:(s,re)=>record(re.test(s))
};
function expect(actual){
  const eq=b=>record(Object.is(actual,b));
  return {
    toBe:eq, toEqual:b=>record(equal(actual,b)),
    toMatchObject:b=>record(Object.keys(b).every(k=>Object.prototype.hasOwnProperty.call(actual,k)&&equal(actual[k],b[k]))),
    toBeInstanceOf:T=>record(actual instanceof T),
    toHaveLength:n=>record(actual.length===n),
    toBeUndefined:()=>eq(undefined),
    toThrow(){let threw=false;try{actual();}catch{threw=true;}record(threw);},
    to:{equal:eq,be:{oneOf:xs=>record(xs.includes(actual)),get undefined(){eq(undefined);}}}
  };
}
function confirmed(n){return valid&&cases===n&&checks>=n;}
