// Fixture source and independent, hand-labelled assertions. No model output or project imports.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const pub = {}, priv = {};
const js = body => "module.exports = function(x){\n" + body.trim() + "\n};\n";
const stub = "return null;";
const helper = "const helper = require('./helper.js');\n";
function task(id, goal, docs, initial, solution, main, aux = []) {
  const files = a => Object.fromEntries(a.map((s,i) => [i ? 'helper.js' : 'main.js',js(s)]));
  const examples = [], tests = [];
  for (const [entry,rows] of [['main',main],['helper',aux]]) {
    for (const [i,[input,output]] of rows.entries()) {
      (i < 2 ? examples : tests).push({entry,input,output});
    }
  }
  pub[id] = {goal,files:files(initial),examples,docs};
  priv[id] = {tests,reference:files(solution)};
}

task('k1',
  'Fix the bakery tray count. Input is a list of [flavour,loafCount] orders. Pool all orders of the same flavour, including separated ones. Each tray fits six loaves of just one flavour. Return the minimum number of trays.',
  {'guide/baking.md':'Flavours are single uppercase letters. Counts are integers from 0 to 50. Empty orders consume no space.'},
  ['return x.reduce((n,[f,c])=>n+Math.ceil(c/6),0);'],
  ['const a=new Map();\nfor(const [f,c] of x) a.set(f,(a.get(f)||0)+c);\nreturn [...a.values()].reduce((n,c)=>n+Math.ceil(c/6),0);'],
  [
    [[['A',2],['A',3]],1], [[['B',6],['C',1]],2],
    [[],0], [[['A',0]],0], [[['D',12]],2], [[['B',7],['A',5],['B',5]],3],
    [[['C',1],['B',2],['C',6],['B',4],['C',5]],3], [[['D',50],['D',50]],17],
    [[['Z',0],['B',1],['Z',1]],2], [[['Q',2],['Q',2],['Q',2],['Q',1]],2]
  ]);

task('k2',
  'Repair the greenhouse fan controller. It starts off. Switch on after two consecutive readings >=8 and off after two consecutive readings <=3. Return the zero-based indices at which it actually switches.',
  {'guide/sensors.md':'Readings are integers 0..12 or null. A missing or intermediate reading breaks any streak but never switches the fan.'},
  ['return x.flatMap((v,i)=>v>=8&&x[i-1]>=8?[i]:[]);'],
  [String.raw`let on=false,n=0; const a=[];
for(let i=0;i<x.length;i++){
  const v=x[i];
  n=v!==null&&(on?v<=3:v>=8)?n+1:0;
  if(n===2){on=!on;n=0;a.push(i);}
}
return a;`],
  [
    [[8,9,10,2,3],[1,4]], [[8,null,9],[]],
    [[],[]], [[0,0,8,8],[3]], [[8,8,8,8],[1]], [[9,8,2,null,1,0],[1,5]],
    [[9,6,8,4,8,7,9],[]], [[12,12,3,3,8,8,1,3],[1,3,5,7]],
    [[8,8,null,null,3],[1]], [[12,11,3,5,2,3,3,8,9],[1,5,8]]
  ]);

task('k3',
  'Replace the telescope booking selector. Input is [gap,requests], each request [start,end,value]. Select a compatible subset of maximum total value. Return its zero-based request indices in increasing index order. Break ties as in the observatory guide.',
  {'guide/observatory/rules/selection.md':'Requests can be unsorted. A later observation must start at least gap after the earlier end. No setup before the first. Prefer fewer requests, then the lexicographically smaller list of indices (numeric comparison). Up to 12 requests, integer times and gap 0..40, start < end, values 0..20. Empty selection is allowed.'},
  ['const [g,r]=x;let end=-Infinity;return r.flatMap(([s,e],i)=>{if(s<end+g)return [];end=e;return [i]});'],
  [String.raw`const [g,r]=x; let best=[],score=0;
for(let m=1;m<2**r.length;m++){
  const a=r.map((_,i)=>i).filter(i=>m>>i&1);
  if(a.some(i=>a.some(j=>i<j&&r[i][1]+g>r[j][0]&&r[j][1]+g>r[i][0])))continue;
  const v=a.reduce((s,i)=>s+r[i][2],0);
  const j=a.findIndex((n,k)=>best[k]!==n);
  if(v>score||v===score&&(a.length<best.length||a.length===best.length&&j>=0&&a[j]<best[j])){best=a;score=v;}
}
return best;`],
  [
    [[0,[[0,4,5],[0,2,3],[2,4,4]]],[1,2]], [[1,[[4,5,3],[1,3,2]]],[0,1]],
    [[0,[]],[]], [[2,[[0,1,0],[5,6,0]]],[]], [[1,[[1,4,6],[4,5,8]]],[1]],
    [[0,[[0,2,2],[2,4,3],[0,4,5]]],[2]], [[0,[[1,3,8],[1,3,8],[3,4,1]]],[0,2]],
    [[2,[[8,9,9],[2,5,4],[0,1,3],[3,6,2],[7,10,6]]],[0,2,3]],
    [[1,[[9,10,4],[2,5,4],[0,4,4],[7,12,4]]],[0,1]],
    [[0,Array.from({length:12},(_,i)=>[0,1,[2,10].includes(i)?7:0])],[2]]
  ]);

task('k4',
  'Repair the tunnel planner. Given a rectangular grid of strings, return [earliest arrival time, number of distinct earliest routes] from S at time 0 to T. Return [-1,0] if unreachable. Each second move one cell orthogonally or wait in place.',
  {'guide/map.md':'One S and one T. Grid at most 4 by 4. # is a wall. S, T and . are always open. Gates 0 and 1 allow entry only when arrival time modulo 2 equals the digit. Waiting is legal on any occupied cell even if a gate closes. Routes differ by the sequence of visited positions, including waits.'},
  ["return [x.length+x[0].length-2,1];"],
  [String.raw`let a=new Map(),seen=new Set();
for(let r=0;r<x.length;r++)for(let c=0;c<x[r].length;c++)if(x[r][c]==='S')a.set(10*r+c,1);
for(let t=0;a.size;t++){
  const b=new Map();
  for(const [p,n] of a){
    if(x[Math.floor(p/10)][p%10]==='T')return [t,n];
    seen.add(2*p+t%2);
    for(const d of [-10,-1,0,1,10]){
      const q=p+d,s=x[Math.floor(q/10)]?.[q%10];
      if(!s||s==='#'||(d&&s===String(t%2))||seen.has(2*q+(t+1)%2))continue;
      b.set(q,(b.get(q)||0)+n);
    }
  }
  a=b;
}
return [-1,0];`],
  [
    [['S0T'],[3,1]], [['S.','.T'],[2,2]],
    [['S#T'],[-1,0]], [['TS'],[1,1]], [['S.1T'],[4,2]], [['S11T'],[4,1]],
    [['S00T'],[5,1]], [['S..','.#.','..T'],[4,2]], [['S..','...','..T'],[4,6]],
    [['S0','0T'],[3,2]], [['T#.','##.','..S'],[-1,0]], [['S10T'],[3,1]]
  ]);

task('s1',
  'Fix the catalog field reader. Split a string at semicolons outside double quotes. Unescaped double quotes toggle quoted mode and are not emitted. A backslash escapes the next character literally both inside and outside quotes. Keep empty fields.',
  {'guide/fields.md':'ASCII input, balanced unescaped quotes. A final backslash is literal. Drop only unescaped, unquoted spaces at the two edges of each decoded field. Quoted and escaped spaces count as content even at an edge. Quotes may start mid-field.'},
  ["return x.split(';').map(v=>v.trim());"],
  [String.raw`let q=false,s='',pad='';const out=[];
for(let i=0;i<x.length;i++){
  let c=x[i];
  if(c==='"'){q=!q;continue;}
  if(!q&&c===';'){out.push(s);s=pad='';continue;}
  if(!q&&c===' '){if(s)pad+=' ';continue;}
  if(c==='\\'&&i+1<x.length)c=x[++i];
  s+=pad+c;pad='';
}
return out.concat(s);`],
  [
    ['a;"b;c";',['a','b;c','']], ['  x\\;y ; z ',['x;y','z']],
    ['', ['']], [';;',['','','']], [' " a "  ',[' a ']], ['a " " b',['a   b']],
    ['a\\";b',['a"','b']], ['"x\\";y";z',['x";y','z']], [' q\\',['q\\']],
    ['a\\\\;b',['a\\','b']], ['\\  x   \\  ',['  x    ']], ['  "";  a""b  ',['','ab']]
  ]);

task('s2',
  'Fix the packet counter. Input is [lastAccepted,arrivals] using integer serials 0..15. Scan in arrival order. Accept a serial only if its forward distance from the last accepted serial around the 16-position ring is 1..7 inclusive. Rejections leave the anchor unchanged.',
  {'guide/radio.md':'Return [final accepted serial, total skipped slots, rejected arrival indices]. Count distance minus one on every acceptance, even if a late packet fills a hole later. Indices start at zero. The initial serial contributes no skips.'},
  ['let [a,b]=x,n=0,r=[];b.forEach((s,i)=>{if(s>a){n+=s-a-1;a=s;}else r.push(i);});return [a,n,r];'],
  [String.raw`let [a,b]=x,n=0,r=[];
b.forEach((s,i)=>{const d=(s-a+16)%16;if(d>0&&d<8){n+=d-1;a=s;}else r.push(i);});
return [a,n,r];`],
  [
    [[14,[0,15,1]],[1,1,[1]]], [[1,[9,8]],[8,6,[0]]],
    [[0,[]],[0,0,[]]], [[15,[15,0,1]],[1,0,[0]]], [[6,[14,5,6,7]],[7,0,[0,1,2]]],
    [[0,[7,14,5,12]],[12,24,[]]], [[15,[7,8,6]],[6,6,[0,1]]], [[4,[5,7,6,8,8]],[8,1,[2,4]]],
    [[10,[2,1,10,8]],[8,12,[0,2]]], [[0,[0,8,15]],[0,0,[0,1,2]]]
  ]);

task('m1',
  'Migrate the staffing report to the current clock contract. helper([day,minute,offset]) returns [localDay,localMinute]. main([offset,shifts]) returns seven counts of distinct staffed minutes, one per local weekday. Each shift is [day,minute,duration].',
  {'guide/calendar.md':'Use guide/calendar/wire/current.md for both exports. Shifts recur every week. All values are integers.',
   'guide/calendar/wire/current.md':'Day 0..6, minute 0..1439. Offset is minutes WEST of the source clock, from -1800 to 1800. Local time is source time minus offset. Wrap both ways across weeks. A shift covers duration consecutive minutes starting at the given minute, duration 0..10080. Count overlapping coverage once.'},
  [helper+'const [z,a]=x,out=Array(7).fill(0);for(const [d,m,n] of a)out[helper([d,m,z])[0]]+=n;return out;',
   'const [d,m,z]=x,t=m+z;return [(d+Math.floor(t/1440)+7)%7,(t+2880)%1440];'],
  [helper+String.raw`const [z,a]=x,days=Array.from({length:7},()=>new Set());
for(const [d,m,n] of a){
  const [u,v]=helper([d,m,z]);
  for(let i=0;i<n;i++)days[(u+Math.floor((v+i)/1440))%7].add((v+i)%1440);
}
return days.map(s=>s.size);`,
   'const [d,m,z]=x,t=(d*1440+m-z+10080)%10080;return [Math.floor(t/1440),t%1440];'],
  [
    [[60,[[0,30,90]]],[60,0,0,0,0,0,30]], [[0,[[2,5,5],[2,8,5]]],[0,0,8,0,0,0,0]],
    [[0,[]],[0,0,0,0,0,0,0]], [[-120,[[6,1400,40]]],[40,0,0,0,0,0,0]],
    [[0,[[6,1439,4],[0,1,4]]],[5,0,0,0,0,0,1]], [[1800,[[0,0,361]]],[0,0,0,0,0,360,1]],
    [[-1800,[[5,1079,3]]],[2,0,0,0,0,0,1]], [[9,[[3,2,10080],[2,80,0]]],Array(7).fill(1440)],
    [[1,[[1,0,2],[1,0,2],[1,2,0]]],[1,1,0,0,0,0,0]],
    [[0,[[3,1400,1500]]],[0,0,0,40,1440,20,0]]
  ],[
    [[0,0,1],[6,1439]], [[2,0,-60],[2,60]], [[6,1439,-1],[0,0]], [[0,0,1800],[5,1080]],
    [[6,1400,-1800],[1,320]], [[1,5,0],[1,5]], [[4,720,720],[4,0]]
  ]);

task('m2',
  'Repair the charity ledger. helper([links,name]) resolves a donor name. main([links,entries]) resolves each [name,amount] and returns an array of [resolvedName,total] pairs. Names are single uppercase letters, amounts are integers -20..20. See the ledger guide.',
  {'guide/ledger.md':'Links are [from,to] pairs with unique sources. Follow redirects until a name has no outgoing link. See guide/ledger/archive/merge.md for unsettled redirects and statement order.',
   'guide/ledger/archive/merge.md':'If a walk enters a cycle, use the alphabetically smallest member of the cycle, ignoring the path into it. Self-links are cycles. Combine all entries before dropping zero totals. Sort by decreasing absolute total, then ascending name.'},
  [helper+'const [a,b]=x;return b.map(([n,v])=>[helper([a,n]),v]);',
   'const [a,n]=x;return new Map(a).get(n)||n;'],
  [helper+String.raw`const [a,b]=x,m=new Map();
for(const [n,v] of b){const k=helper([a,n]);m.set(k,(m.get(k)||0)+v);}
return [...m].filter(p=>p[1]).sort(([a,i],[b,j])=>Math.abs(j)-Math.abs(i)||a.charCodeAt(0)-b.charCodeAt(0));`,
   String.raw`let [a,n]=x;const m=new Map(a),seen=[];
while(m.has(n)){
  const i=seen.indexOf(n);
  if(i!==-1)return seen.slice(i).sort()[0];
  seen.push(n);n=m.get(n);
}
return n;`],
  [
    [[[['A','B'],['B','C']],[['A',4],['C',-1]]],[['C',3]]],
    [[[],[['V',1],['W',-5]]],[['W',-5],['V',1]]],
    [[[],[]],[]], [[[],[['C',2],['A',-2],['B',0]]],[['A',-2],['C',2]]],
    [[[['A','Z'],['Y','Z'],['Z','Y']],[['A',3],['Z',-2],['X',1]]],[['X',1],['Y',1]]],
    [[[['S','S']],[['S',7],['S',-7]]],[]],
    [[[['P','Q'],['R','Q']],[['P',-2],['R',-3],['Q',1]]],[['Q',-4]]],
    [[[['D','C'],['C','D'],['B','A'],['A','B']],[['D',3],['B',4],['C',1]]],[['A',4],['C',4]]],
    [[[],[['Y',-7],['X',6],['A',7],['Y',7]]],[['A',7],['X',6]]],
    [[[['X','Y'],['Y','Z']],[['X',5],['Y',-4],['Z',-1]]],[]]
  ],[
    [[[['A','B']],'A'],'B'], [[[],'D'],'D'],
    [[[['A','Z'],['Z','Y'],['Y','Z']],'A'],'Y'], [[[['F','F']],'F'],'F'],
    [[[['D','C'],['C','B'],['B','D']],'D'],'B'], [[[['F','G'],['G','H']],'F'],'H'],
    [[[['B','C']],'A'],'A']
  ]);

task('h1',
  'Build a museum shipping planner. Items are [weight,material]. helper(items) returns the load of one crate, or null for incompatible materials. main([limit,items]) assigns every item to a crate of load <= limit using the fewest crates. Return the canonical assignment or null if impossible.',
  {'guide/shipping.md':'Weights and limit are integers 1..20. At most nine items. Materials are A, B or C. B and C cannot share. Load is the sum of weights plus one per distinct material present. An empty crate has load zero.',
   'guide/shipping/labels.md':'Return one integer label per item in input order. Number used crates from 0 in order of first occurrence. Among minimum-crate solutions choose the lexicographically smallest such array. Items are indivisible and need not stay adjacent. Empty input items yield [].'},
  [stub,stub],
  [helper+String.raw`const [cap,items]=x,boxes=[],choice=[];let count=Infinity,best=null;
function visit(i){
  if(boxes.length>count)return;
  if(i===items.length){if(boxes.length<count){count=boxes.length;best=choice.slice();}return;}
  const n=boxes.length;
  for(let b=0;b<=n;b++){
    if(b===n)boxes.push([]);
    boxes[b].push(items[i]);const v=helper(boxes[b]);
    if(v!==null&&v<=cap){choice[i]=b;visit(i+1);}
    boxes[b].pop();if(b===n)boxes.pop();
  }
}
visit(0);return best;`,
   "const m=new Set(x.map(p=>p[1]));return m.has('B')&&m.has('C')?null:x.reduce((a,p)=>a+p[0],m.size);"],
  [
    [[5,[[2,'A'],[2,'A'],[1,'B']]],[0,0,1]], [[3,[[3,'B']]],null],
    [[1,[]],[]], [[20,[[1,'B'],[1,'C'],[1,'A']]],[0,1,0]],
    [[6,[[2,'A'],[2,'A'],[3,'A'],[3,'A']]],[0,1,0,1]],
    [[4,[[1,'A'],[1,'B'],[1,'C'],[1,'A']]],[0,0,1,1]],
    [[4,[[2,'A'],[2,'B'],[2,'C']]],[0,1,2]], [[5,[[2,'B'],[1,'C'],[1,'A'],[3,'C']]],[0,1,0,1]],
    [[6,[[1,'C'],[6,'A']]],null], [[4,Array.from({length:9},()=>[1,'A'])],[0,0,0,1,1,1,2,2,2]]
  ],[
    [[[1,'B'],[1,'C']],null], [[[2,'A'],[1,'A'],[1,'B']],6],
    [[],0], [[[2,'B'],[3,'B']],6], [[[1,'A'],[1,'B'],[2,'C']],null],
    [[[2,'C'],[1,'A'],[2,'C']],7], [[[20,'C']],21]
  ]);

task('h2',
  'Build a bead puzzle solver. helper(row) settles a row and returns [remainingRow,points]. main([row,bag]) settles the initial row and then chooses zero or more insertions. Return [totalPoints,beadsUsed,finalRow]. Maximize total points, then minimize beads used, then choose the lexicographically smallest final row (A < B < C, shorter prefix first).',
  {'guide/beads.md':'Rows and bags are strings over ABC. Starting rows have at most 12 beads, bags at most 3. A move takes any one remaining bag bead and inserts it in any gap, including either end or an empty row. Settle fully after each move. Initial settling points count.',
   'guide/beads/engine/waves.md':'In a wave, remove ALL maximal contiguous runs of at least three equal letters simultaneously, closing gaps. Repeat until stable. Score each wave by the number of beads removed times the wave number, starting at one for EACH new settlement.'},
  [stub,stub],
  [helper+String.raw`let best=null;
function visit(row,bag,score,used){
  const [s,n]=helper(row);score+=n;
  if(!best||score>best[0]||score===best[0]&&(used<best[1]||used===best[1]&&s<best[2]))best=[score,used,s];
  for(let i=0;i<bag.length;i++)for(let j=0;j<=s.length;j++){
    visit(s.slice(0,j)+bag[i]+s.slice(j),bag.slice(0,i)+bag.slice(i+1),score,used+1);
  }
}
visit(x[0],x[1],0,0);return best;`,
   String.raw`let n=0;
for(let t=1;;t++){
  const y=x.replace(/A{3,}|B{3,}|C{3,}/g,'');
  if(y===x)return [y,n];
  n+=(x.length-y.length)*t;x=y;
}`],
  [
    [['AABBAA','B'],[11,1,'']], [['AB','AB'],[0,0,'AB']],
    [['',''],[0,0,'']], [['AAAB','BB'],[6,2,'']], [['AABBAA','AB'],[11,1,'']],
    [['AABB','AB'],[9,2,'']], [['ABBCCBBAA','C'],[20,1,'']], [['AABBAACC','BC'],[20,2,'']],
    [['AABAABAA','AA'],[6,2,'AABB']], [['AAABBBCCC','ABC'],[9,0,'']],
    [['ABCCBA','CC'],[3,1,'ABBA']], [['AABBCC','CBA'],[18,3,'']]
  ],[
    ['AAABBBA',['A',6]], ['AABBBA',['',9]], ['', ['',0]], ['AABB',['AABB',0]],
    ['ABBCCCBBAA',['',20]], ['ABBBBAA',['',10]], ['AABBBAA',['',11]], ['CCCAAAABB',['BB',7]]
  ]);

function run(files, entry, input) {
  const copy = structuredClone(input);
  function get(name) {
    const module = {exports:null};
    vm.runInNewContext(files[name],{module,require:id=>{
      assert.equal(id,'./helper.js');
      return get('helper.js');
    }});
    return module.exports;
  }
  const result = get(entry+'.js')(copy);
  assert.deepStrictEqual(copy,input);
  return JSON.parse(JSON.stringify(result));
}
assert.deepStrictEqual(Object.keys(pub),['k1','k2','k3','k4','s1','s2','m1','m2','h1','h2']);
let errors=0;
for(const [id,q] of Object.entries(pub)){
  const {tests,reference}=priv[id];
  assert(q.examples.length>=2&&tests.length>=8);
  assert.deepEqual(Object.keys(q.files),Object.keys(reference));
  const seen=new Set(),len=JSON.stringify(q).length;
  const failures={main:0};
  if(q.files['helper.js'])failures.helper=0;
  for(const {entry,input,output} of q.examples.concat(tests)){
    const key=JSON.stringify([entry,input]);
    assert(!seen.has(key));seen.add(key);
    const actual=run(reference,entry,input);
    if(!require('node:util').isDeepStrictEqual(actual,output)){
      console.error(id,key,'actual',actual,'expected',output);errors++;
    }
    if(!require('node:util').isDeepStrictEqual(run(q.files,entry,input),output))failures[entry]++;
  }
  console.log(id,len,q.examples.length,tests.length,failures);
  assert(Object.values(failures).every(n=>n>0));
  assert(len<=1800);
}
assert.equal(errors,0);
// Cross-check the two optimizers against separate state representations.
// A crate is a subset containing the first unassigned index. Compare suffix optima.
function pack([cap, items]){
  const memo=new Map([[0,[]]]);
  function solve(mask){
    if(memo.has(mask))return memo.get(mask);
    let best=null;
    for(let sub=mask;sub;sub=(sub-1)&mask){
      if(!(sub & (mask & -mask)))continue;
      let load=0,letters='';
      for(let i=0;i<items.length;i++)if(sub&(1<<i)){
        const [weight,kind]=items[i]; load+=weight;
        if(!letters.includes(kind))letters+=kind;
      }
      if(load+letters.length>cap||letters.includes('B')&&letters.includes('C'))continue;
      const tail=solve(mask^sub);
      if(!tail)continue;
      let j=0;const a=[];
      for(let i=0;i<items.length;i++)if(mask&(1<<i))a.push(sub&(1<<i)?0:1+tail[j++]);
      // Each label is a single digit because n <= 9.
      if(!best||[Math.max(...a),...a].join('')<[Math.max(...best),...best].join(''))best=a;
    }
    memo.set(mask,best);return best;
  }
  return solve((1<<items.length)-1);
}
function waves(s){
  let score=0;
  for(let t=1;;t++){
    const groups=[];
    for(const c of s){
      const last=groups.at(-1);
      if(last&&last[0]===c)groups[groups.length-1]+=c;
      else groups.push(c);
    }
    const next=groups.filter(g=>g.length<3).join('');
    if(next===s)return [s,score];
    score+=t*(s.length-next.length);s=next;
  }
}
function beads([row,bag]){
  const [start,v]=waves(row),results=[];
  let states=new Map([[start+'|'+[...bag].sort().join(''),v]]);
  for(let n=0;states.size;n++){
    const next=new Map();
    for(const [key,score] of states){
      const [s,left]=key.split('|');results.push([score,n,s]);
      for(const c of new Set(left))for(let j=0;j<=s.length;j++){
        const [after,points]=waves(s.slice(0,j)+c+s.slice(j));
        const target=after+'|'+left.replace(c,'');
        next.set(target,Math.max(next.get(target)??0,score+points));
      }
    }
    states=next;
  }
  return results.sort((a,b)=>b[0]-a[0]||a[1]-b[1]||(a[2]<b[2]?-1:a[2]>b[2]?1:0))[0];
}
for(const id of ['h1','h2']){
  for(const {entry,input,output} of pub[id].examples.concat(priv[id].tests)){
    if(entry==='main')assert.deepStrictEqual((id==='h1'?pack:beads)(input),output);
    else if(id==='h2')assert.deepStrictEqual(waves(input),output);
  }
}
for(const [name,data] of [['public.json',pub],['private.json',priv]]){
  const target=path.join(__dirname,name);
  const text=JSON.stringify(data,null,2)+'\n';
  if(process.argv.includes('--write'))fs.writeFileSync(target,text);
  else assert.deepStrictEqual(JSON.parse(fs.readFileSync(target,'utf8')),data);
}
