'use strict';

// Reproducible, offline. Only the two pinned fixture files are trusted inputs.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const args = process.argv.slice(2);
assert(args.length === 0 || (args.length === 1 && args[0] === '--write'));
const digest = s => crypto.createHash('sha256').update(s).digest('hex');
function load(name, expected) {
  const raw = fs.readFileSync(path.join(__dirname, '..', 'fixtures', name), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(digest(raw), expected, name + ' differs from the sealed file');
  return JSON.parse(raw);
}
const pub = load('public.json', 'cb29568e0ee3e12be77f28402ea0fac16e46758cdd19a1cce414274676e1f839');
const priv = load('private.json', 'c95448d74b783e0fffa9c6116366a786983febf520257cfc5de454c3734dbccd');

// Tokenize complete quoted spans first. A protected space is data, even at an edge.
function fields(s) {
  assert.equal(typeof s, 'string');
  assert(/^[ -~]*$/.test(s));
  const tokens = s.match(/\\.|"(?:\\.|[^"\\])*"|;|\\$|[^"\\;]/g) || [];
  assert.equal(tokens.join(''), s, 'unbalanced input');
  const groups = [[]];
  for (const t of tokens) {
    if (t === ';') groups.push([]);
    else if (t[0] === '"') {
      const decoded = t.slice(1, -1).replace(/\\(.)/g, '$1');
      if (decoded) groups.at(-1).push({text:decoded});
    } else if (t[0] === '\\') groups.at(-1).push({text:t.at(-1)});
    else groups.at(-1).push({text:t, trim:t === ' '});
  }
  return groups.map(a => {
    const start = a.findIndex(t => !t.trim);
    return start < 0 ? '' : a.slice(start, a.findLastIndex(t => !t.trim) + 1).map(t => t.text).join('');
  });
}

const range = n => Array.from({length:n}, (_,i) => i);
const integer = (v,lo,hi) => assert(Number.isInteger(v) && v >= lo && v <= hi, JSON.stringify([v,lo,hi]));
const ring = range(16).concat(range(16));
function packets([start, arrivals]) {
  integer(start,0,15);
  const rejected = [];
  let cursor = start, holes = 0;
  for (const [i,v] of arrivals.entries()) {
    integer(v,0,15);
    const skipped = ring.slice(cursor + 1, cursor + 8).indexOf(v);
    if (skipped === -1) rejected.push(i);
    else { cursor = v; holes += skipped; }
  }
  return [cursor, holes, rejected];
}

const day = 1440, week = 7 * day;
function clock([d,t,z]) {
  integer(d,0,6); integer(t,0,day-1); integer(z,-1800,1800);
  t -= z;
  while (t < 0) { t += day; d = d === 0 ? 6 : d-1; }
  while (t >= day) { t -= day; d = d === 6 ? 0 : d+1; }
  return [d,t];
}
// Translate recurring intervals, clip each copy to a single day, then union in order.
function shifts([z, rows]) {
  integer(z,-1800,1800);
  const intervals = [];
  for (const [d,t,n] of rows) {
    integer(d,0,6); integer(t,0,day-1); integer(n,0,week);
    for (const k of [-2,-1,0,1]) {
      const left = d*day + t - z + k*week;
      intervals.push([left,left+n]);
    }
  }
  intervals.sort((a,b) => a[0]-b[0]);
  return range(7).map(d => {
    let right = d*day, total = 0;
    for (const [a,b] of intervals) {
      const lo = Math.max(right,a), hi = Math.min(b,(d+1)*day);
      if (lo < hi) { total += hi-lo; right = hi; }
    }
    return total;
  });
}

const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
// The 26th successor has reached a cycle. Treat every sink as a self-loop.
function resolve([links, name]) {
  assert(letters.includes(name));
  assert.equal(new Set(links.map(([a]) => a)).size,links.length);
  const successor = new Map(letters.map(c => [c,c]));
  for (const [src,dest] of links) {
    assert(letters.includes(src) && letters.includes(dest)); successor.set(src,dest);
  }
  for (let i=0;i<26;i++) name=successor.get(name);
  let first = name;
  for (let i=0;i<26;i++) { name=successor.get(name); if (name<first) first=name; }
  return first;
}
function ledger([links,entries]) {
  const totals = letters.map(c => [c,0]);
  for (const [name,amount] of entries) {
    integer(amount,-20,20);
    totals[letters.indexOf(resolve([links,name]))][1] += amount;
  }
  // Stable sort leaves equal magnitudes in their original alphabetical order.
  return totals.filter(([,v]) => v !== 0).sort((a,b) => Math.abs(b[1])-Math.abs(a[1]));
}

function loadCrate(items) {
  assert(items.length <= 9);
  let weight = 0, flags = 0;
  for (const [w,m] of items) {
    integer(w,1,20); assert(['A','B','C'].includes(m));
    weight += w; flags |= {A:1,B:2,C:4}[m];
  }
  return (flags & 6) === 6 ? null : weight + [1,2,4].filter(bit => flags & bit).length;
}
// Precompute ALL index partitions, independent of load. Each first block contains
// the first unused index. Sort once by number of blocks, then numeric label vector.
const bySize = new Map();
function partitions(n) {
  if (bySize.has(n)) return bySize.get(n);
  const candidates = [];
  function enumerate(mask,blocks) {
    if (!mask) {
      const labels = range(n).map(i => blocks.findIndex(b => b & (1<<i)));
      candidates.push({blocks,labels,key:Number(labels.join(''))});
      return;
    }
    const head = mask & -mask;
    for (let b=mask;b;b=(b-1)&mask) if (b & head) enumerate(mask ^ b, blocks.concat(b));
  }
  enumerate((1<<n)-1, []);
  assert.equal(candidates.length,[1,1,2,5,15,52,203,877,4140,21147][n]);
  candidates.sort((a,b) => a.blocks.length-b.blocks.length || a.key-b.key);
  bySize.set(n,candidates);
  return candidates;
}
function ship([limit,items]) {
  integer(limit,1,20); assert(items.length<=9);
  const ok = range(1<<items.length).map(mask => {
    const value = loadCrate(items.filter((_,i) => mask & (1<<i)));
    return value !== null && value <= limit;
  });
  const winner = partitions(items.length).find(p => p.blocks.every(b => ok[b]));
  return winner ? winner.labels : null;
}

// Mark the union of all matching triples BEFORE deleting. Overlaps account for
// longer runs and a mark set avoids counting a bead twice in one wave.
function settle(row) {
  let score = 0;
  for (let wave=1;;wave++) {
    const marked = new Set();
    for (let i=2;i<row.length;i++) {
      if (row[i] === row[i-1] && row[i-1] === row[i-2]) marked.add(i-2).add(i-1).add(i);
    }
    if (!marked.size) return [row,score];
    score += wave*marked.size;
    row = [...row].filter((_,i) => !marked.has(i)).join('');
  }
}
function rowCheck(row) {
  assert(typeof row === 'string' && /^[ABC]{0,12}$/.test(row));
  return settle(row);
}
function play([row,bag]) {
  assert(typeof bag === 'string' && /^[ABC]{0,3}$/.test(bag));
  const [stable,initial] = rowCheck(row);
  const cache = new Map();
  function optimum(s,remaining) {
    const key = s+'|'+remaining;
    if (cache.has(key)) return cache.get(key);
    const options = [[0,0,s]];
    for (const bead of new Set(remaining)) {
      const left = remaining.replace(bead,'');
      for (let i=0;i<=s.length;i++) {
        const [next,gain] = settle(s.slice(0,i)+bead+s.slice(i));
        const [points,used,final] = optimum(next,left);
        options.push([points+gain,used+1,final]);
      }
    }
    options.sort((a,b) => b[0]-a[0] || a[1]-b[1] || (a[2]<b[2] ? -1 : a[2]>b[2] ? 1 : 0));
    cache.set(key,options[0]);
    return options[0];
  }
  const [score,used,final] = optimum(stable,[...bag].sort().join(''));
  return [score+initial,used,final];
}
const oracle = {
  s1:{main:fields}, s2:{main:packets}, m1:{main:shifts,helper:clock},
  m2:{main:ledger,helper:resolve}, h1:{main:ship,helper:loadCrate}, h2:{main:play,helper:rowCheck}
};

const slash = '\\';
const quoted = text => '"' + text + '"';
const catalog = [
  '   ;   ;   ;', '"";"";""', ' ;"  ";  ', 'ab""  ;""  cd', ' ";";";;" ; ";"', '  ""  x  ""  ',
  'a   ""   b;   ', ';;"x;y";;', 'a"b;c"d; "e;f " g', ' "  a" "b  " ', 'a""b";"c""d', 'a;b;;;c;',
  slash, slash+' ', slash+'  ', ' '+slash+' '+slash+'   ', '  q'+slash+'    ; x', slash+';'+slash+';',
  ' x'+slash+'" y ;'+slash+'"', quoted(slash+'"')+';x', quoted('a'+slash+';b')+';z',
  'u'+slash.repeat(2)+';  '+slash, 'a'+slash.repeat(3)+';b', 'a'+slash.repeat(4)+';b',
  slash.repeat(5), ' ;'+slash.repeat(6), quoted(slash.repeat(2))+';', ' '+slash+'; '+quoted(' ')+'  ',
  quoted('!'+slash+'" ;')+slash+';', 'a "  "  ""  ;    b',
  quoted('a'+slash.repeat(3)+'"b')+';y', '  '+slash+' ' +quoted('')+slash+'  ',
  slash+'x;'+slash+'0;'+slash+';'+slash+'z', quoted(';')+quoted(';')+';'+quoted(''),
  ('x'+slash+';'+quoted(' ; ')).repeat(12)+';;', '  '.repeat(70)+quoted(' x ')+slash+' '
];
const radio = [
  ...range(16).map(a => [a,[0,8,15,7,7,8,14,15,6,0].map(d => (a+d)%16)]),
  ...range(16).map(a => [a,range(20).map(i => (a+(a+1)*(i+1))%16)]),
  [13,[]], [8,range(16).reverse()], [11,Array(18).fill(3).concat([2,3,4,12,11])],
  [1,range(100).map(i => (i*i+3*i+15)%16)]
];
const calendar = [
  [-1800,[]], [1800,[[6,1439,0]]], [0,[[0,0,10079]]], [1,[[0,0,10079]]],
  [-1800,[[6,1439,10080]]], [1800,[[0,0,10080]]], [-1799,[[6,1439,10079]]],
  [1799,[[0,1,10079],[0,0,1]]], [0,[[0,0,1440],[1,0,1440],[2,0,1]]],
  [0,[[6,1439,1],[0,0,1],[0,1,1]]], [1440,[[4,0,2881]]], [-1440,[[5,1439,1442]]],
  [719,[[2,719,60],[2,720,58],[2,730,5]]], [-720,[[2,719,2],[2,721,3]]],
  [90,[[0,30,80],[6,1420,110],[0,5,20]]], [-91,[[6,1349,10],[0,0,10],[6,1350,30]]],
  [1500,[[1,59,4],[1,60,3],[1,60,3]]], [-1500,[[5,1380,30],[5,1350,40]]],
  [17,[[4,110,13],[4,100,10],[4,122,15],[4,137,0]]], [0,[[0,1,5040],[3,720,5040]]],
  [60,[[1,0,7500],[6,0,5000]]], [-59,range(7).map(d => [d,1380,3])],
  [837,range(7).map(d => [6-d,837,1439])], [-1800,range(14).map(i => [i%7,1439-i,1440])]
];
const times = [
  [0,0,-1800],[0,1439,1800],[6,1439,-1800],[6,0,1800],[0,1,1442],[5,1438,-1443],
  [0,0,1440],[6,0,-1440],[3,1023,1024],[4,1439,1439],[0,1,0],[1,60,-1380]
];
// Each two-letter token is a directed link. Names never leave the ASCII alphabet.
const links = spec => spec ? spec.split(' ').map(s => [...s]) : [];
const chain = letters.slice(1).map((c,i) => [letters[i],c]);
const cycle = chain.concat([['Z','A']]);
const longTail = chain.concat([['Z','X']]);
const donors = [
  [chain,'A'],[cycle,'Z'],[longTail,'A'],[longTail,'V'],[chain.slice().reverse(),'M'],
  [links('AE EG GZ ZZ'),'A'],[links('DA AC CE ED'),'E'],[links('AZ ZB BY YC CB'),'A'],
  [links('BB'),'A'],[links('AQ QP PR RY YR'),'P'],
  [links('AZ ZA BY YB CX XC'),'Y'],[links('ZQ QB BR RB XA'),'Z']
];
const accounts = [
  [chain,letters.map(c => [c,20])], [cycle,letters.map((c,i) => [c,i%2 ? -20 : 20])],
  [longTail,[['Z',7],['A',20],['J',-20],['Y',-6]]], [chain.slice().reverse(),[['A',-13],['Z',1]]],
  [links('BB CC DD'),[]], [[],[['A',0],['B',0]]], [[],letters.slice().reverse().map(c => [c,1])],
  [[],[['A',-20],['B',20],['A',20],['C',-20],['Z',-1]]],
  [links('AB BC CD DC'),[['A',4],['D',3],['C',-7],['E',6]]],
  [links('XA YB AB BA'),[['Y',-2],['X',-2],['B',5]]],
  [links('AN NZ ZN'),[['A',4],['N',-8],['T',4],['C',-4]]],
  [links('ZB YA AX XB BB'),[['Y',20],['A',20],['B',-1],['Z',-10]]],
  [links('DA EB FC'),[['D',1],['E',-3],['F',2],['A',-1],['B',6],['C',1]]],
  [links('AF FE ED DC CB BA'),[['A',1],['B',3],['F',6]]],
  [links('QR RS SQ XY YZ ZX'),[['Q',2],['R',3],['Z',-5]]],
  [links('XY YZ ZX QR RS SQ'),[['Y',-5],['S',3],['R',2]]],
  [links('AA BB DD'),[['D',-3],['B',-3],['C',-3],['A',3]]],
  [links('AM BM CM MD DN NE'),[['E',20],['C',0],['B',20],['A',20]]],
  [links('AB BC CD DE EE'),[['A',20],['A',-20],['B',-20],['A',1]]],
  [links('XZ YZ ZZ AB BA'),[['X',8],['Y',-8],['A',0],['Z',1],['B',1]]],
  [links('AP PQ QR RS ST TQ'),[['A',-4],['P',4],['T',4],['Z',5]]],
  [links('AZ ZY YX XW WV VU UT TS SR RR'),[['A',-19],['G',18]]],
  [[],[['Q',2],['P',10],['O',-11],['N',3],['M',-2]]],
  [links('XY YX AB BA'),range(41).map(i => ['ABXY'[i%4],20-i])]
];
function items(spec) {
  return spec.split(' ').map(token => [Number(token.slice(1)),token[0]]);
}
const crates = [
  'A20', 'B20', 'C1', 'A1 B1', 'C1 A1', 'A20 C20 A20', 'B20 B20 B20 B20 B20 B20 B20 B20 B20',
  'B1 A1 A1 A1 A1 A1 A1 A1 C1', 'C20 A19 B18', 'A1 A1 A1 B1 B1 B1 A1 A1 A1',
  'C2 C2 A2 A2 C2 C2 A2 A2 C2','B9 C10 B3'
].map(items);
const shipments = [
  [20,'A20'],[20,'C19'],[1,'A1'],[2,'A1 B1 C1 A1 C1 C1 B1 B1 A1'],
  [20,'A1 A1 A1 A1 A1 A1 A1 A1 A1'],[20,'B1 A1 A1 A1 A1 A1 A1 A1 C1'],
  [20,'A2 A2 A2 A2 A2 A2 A2 A2 A20'],[20,'A18 B1'],[20,'A17 B1'],
  [20,'B19 C19 B19 C19 B19 C19 B19 C19 B19'],[8,'A3 A3 A4 A4 A3 A4'],
  [8,'A1 A2 A3 A4 A5 A6'],[7,'B2 C2 A1 A1 C3 B3'],[6,'A1 B1 C1 A1 A1 B1 C1'],
  [10,'A4 B3 C3 A2 A1 B4 C4'],[9,'C4 A3 B4 A3 C1 B1'],
  [8,'A2 A2 B3 C3 B2 C2 A2'],[7,'B1 B2 A2 C1 C2 A2 B3 C3 A1'],
  [6,'A1 A1 A1 A1 A1 A1 A1 A1 A1'],[6,'A2 B2 A2 C2 A2 B2 A2 C2 A2'],
  [11,'A1 A2 A3 A4 A5 A6 A7 A8 A9'],[9,'B2 C2 B2 C2 B2 C2 B2 C2 A1'],
  [20,'C10 C9 B10 B9 A4 A4 A4 A4 A3'],[12,'A3 C4 B5 A6 A1 B2 C1 A2 C3']
].map(([limit,spec]) => [limit,items(spec)]);
const rows = [
  'AAAAAAAAAAAA','ABABABABABAB','AAABBBCCCABC','AAABBBAAACCC','AABBBCCCAA','ABCCCBBAA',
  'ABBCCAAACBBA','ABCAAACCBBAA','ABBAAACCBBA','AABBCCCAAABB','ABBBCCCAAAB','ACCCCAAAACAA'
];
const puzzles = [
  ['','AAA'],['','ABC'],['ABCCBA',''],['AAAABBBBCCCC',''],['AAABBAA','B'],
  ['ABABABABABAB','C'],['AAAAAAAAAAAA','BBB'],['AA','BBA'],['A','AA'],['C','CCC'],
  ['AABB','BA'],['CABBAACCBBAA','ABB'],['CAABBAAC','CB'],['ABCABC','AAA'],
  ['BBAACCBB','CA'],['AAABBBCCCABC','BBC'],['ABBCCAAACBBA','AB'],['AABAABAA','ABA'],
  ['AABBCCAABBCC','C'],['AABBCCAABBCC','AAB'],['ABCABCABCABC','CBA'],
  ['CABBACCABBAC','ABC'],['ABBACCAB','BAC'],['ABBACCAB','CAB']
];
const inputs = {
  s1:{main:catalog}, s2:{main:radio}, m1:{main:calendar,helper:times},
  m2:{main:accounts,helper:donors}, h1:{main:shipments,helper:crates}, h2:{main:puzzles,helper:rows}
};

// The sole executable source is the hash-checked reference. No candidate path or code is accepted.
function sealed(id,entry,input) {
  const ref = priv[id].reference;
  function get(file) {
    const module = {exports:null};
    vm.runInNewContext(ref[file], {module,require:request => {
      assert.equal(request,'./helper.js');
      return get('helper.js');
    }});
    return module.exports;
  }
  return JSON.parse(JSON.stringify(get(entry+'.js')(structuredClone(input))));
}
const key = (entry,input) => JSON.stringify([entry,input]);
const prior = id => pub[id].examples.concat(priv[id].tests);
const seen = new Set(Object.keys(pub).flatMap(prior).map(t => key(t.entry,t.input)));
const extra = {};
for (const [id,sets] of Object.entries(inputs)) {
  for (const {entry,input,output} of prior(id)) {
    assert.deepStrictEqual(oracle[id][entry](input),output,id+' prior '+key(entry,input));
  }
  const checks = [];
  for (const [entry,cases] of Object.entries(sets)) {
    assert.equal(cases.length,entry === 'helper' ? 12 : sets.helper ? 24 : 36,id+' '+entry);
    for (const input of cases) {
      const k = key(entry,input);
      assert(!seen.has(k), id+' duplicate '+k);
      seen.add(k);
      const output = oracle[id][entry](structuredClone(input));
      assert.deepStrictEqual(output,sealed(id,entry,input),id+' '+k);
      checks.push({entry,input,output});
    }
  }
  extra[id] = checks;
  console.log(id,'original',prior(id).length,'new',checks.length,'main',sets.main.length,'helper',sets.helper?.length||0);
}
// Hand-derived anchors include the maximum number of waves at both entry points.
function anchor(id,entry,input,answer) {
  const test = extra[id].find(t => key(t.entry,t.input) === key(entry,input));
  assert(test);
  assert.deepStrictEqual(test.output,answer);
}
anchor('s1','main','a'+slash.repeat(3)+';b',['a'+slash+';b']);
anchor('s2','main',radio[22],[2,120,[]]); // start at 6 and advance by 7 twenty times
anchor('m1','main',[1,[[0,0,10079]]],[1440,1440,1440,1440,1440,1440,1439]);
anchor('m2','helper',[longTail,'A'],'X');
anchor('h1','main',[8,items('A1 A2 A3 A4 A5 A6')],[0,1,2,2,1,0]);
anchor('h2','helper','ABCAAACCBBAA',['',30]);
anchor('h2','main',['CABBAACCBBAA','ABB'],[45,3,'']);
const target = path.join(__dirname,'extra.json');
const json = JSON.stringify(extra,null,2)+'\n';
if (args[0] === '--write') fs.writeFileSync(target,json,'utf8');
assert.equal(fs.readFileSync(target,'utf8').replace(/\r\n/g,'\n'),json);
console.log('extra.json SHA-256',digest(json));
