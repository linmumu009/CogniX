'use strict';
// Narrow adapter for the archived synchronous Jest, Chai and node:test assertions.
let count=0, ok=true, checks=0;
function record(answer){++checks;if(answer!==true)ok=false;}
function deepEqual(x,y){
  if(x===y)return true;
  if(!x||!y||typeof x!=='object'||typeof y!=='object')return false;
  if(Array.isArray(x)!==Array.isArray(y)||Array.isArray(x)&&x.length!==y.length)return false;
  const keys=Object.keys(x);
  return keys.length===Object.keys(y).length&&keys.every(k=>Object.prototype.hasOwnProperty.call(y,k)&&deepEqual(x[k],y[k]));
}
function test(name,fn){
  const before=checks;
  ++count;
  if(fn()!==undefined||checks===before)throw Error("unchecked");
}
const assert={equal:(x,y)=>record(x===y),deepEqual:(x,y)=>record(deepEqual(x,y))};
function expect(x){
  const deep=y=>assert.deepEqual(x,y);
  return {
    toBe:y=>assert.equal(x,y),toHaveBeenCalledTimes:n=>assert.equal(x.n,n),
    to:{eql:deep,deep:{equal:deep,equals:deep},throw:text=>{
      let msg='';
      try{x();}catch(e){msg=e.message;}
      record(typeof msg==='string'&&msg.includes(text));
    }}
  };
}
module.exports={test,it:test,expect,assert,confirmed:n=>n===count&&ok&&checks>=n};
