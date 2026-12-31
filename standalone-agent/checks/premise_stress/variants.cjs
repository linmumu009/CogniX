'use strict'
// Source text is only parsed. Candidate evaluation belongs to separate disposable VMs.
const ts = require(process.argv[2])
const fs = require('node:fs')
if (ts.version !== '5.9.3') throw Error('parser version changed')
const requests = JSON.parse(fs.readFileSync(0, 'utf8'))
const binary = new Map([
  ['===', ['==','!==']], ['!==', ['!=','===']], ['==', ['===']], ['!=',['!==']],
  ['<=', ['<']], ['>=', ['>']], ['<', ['<=']], ['>', ['>=']],
  ['&&', ['||']], ['||', ['&&','??']], ['??', ['||']]
])
function scan({source, lines, types}) {
  const parse = src => ts.createSourceFile('run.js', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const root = parse(source)
  if (root.parseDiagnostics.length) throw Error('cannot parse submitted source')
  const result = new Map(), touched = new Set(lines)
  const candidates = new Map()
  function propose(node, replacement, kind) {
    const from = node.getStart(root), to = node.end
    const line = root.getLineAndCharacterOfPosition(from).line + 1
    if (!touched.has(line)) return
    const text = source.slice(from, to)
    if (!text || replacement === text || text.length > 180) return
    const code = source.slice(0,from)+replacement+source.slice(to)
    if (result.has(code) || parse(code).parseDiagnostics.length) return
    result.set(code, {kind, line, text, replacement, code})
  }
  function access(node) {
    return ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) &&
      Object.hasOwn(types, node.name.text)
  }
  function collect(n) {
    if (access(n)) {
      const root = n.expression.text
      if (!candidates.has(root)) candidates.set(root,new Set())
      candidates.get(root).add(n.name.text)
    }
    ts.forEachChild(n, collect)
  }
  collect(root)
  function scanToken(n) {
    // Avoid changing loop bounds and counter updates, and avoid changing assignment destinations.
    if (ts.isForStatement(n)||ts.isWhileStatement(n)||ts.isDoStatement(n)||
        ts.isForInStatement(n)||ts.isForOfStatement(n)) return scanToken(n.statement)
    if (ts.isBinaryExpression(n)) {
      const op = n.operatorToken.getText(root)
      for (const alt of binary.get(op)||[]) propose(n.operatorToken,alt,'condition')
      if (['||','&&','??'].includes(op)) propose(n,'('+n.left.getText(root)+')','fallback')
      if (op==='=') return scanToken(n.right)
    } else if (ts.isIfStatement(n)||ts.isConditionalExpression(n)) {
      for (const alt of ['true','false']) propose(ts.isIfStatement(n)?n.expression:n.condition,alt,'branch')
    } else if (ts.isRegularExpressionLiteral(n)) {
      const token=n.getText(root), end=token.lastIndexOf('/'), flags=token.slice(end+1)
      const newFlags=flags.includes('g')?flags.replace('g',''):flags+'g'
      // Only alter replacement semantics. Do not introduce state into iterative matching.
      if(ts.isCallExpression(n.parent) && n.parent.expression.getText(root).endsWith('.replace'))
        propose(n,token.slice(0,end+1)+newFlags,'pattern')
    } else if (ts.isNumericLiteral(n) && /^[012]$/.test(n.text)) {
      for(const alt of [Number(n.text)-1,Number(n.text)+1]) {
        if(alt>=0)propose(n,String(alt),'boundary')
      }
    } else if (access(n)) {
      for(const other of candidates.get(n.expression.text))
        if(types[other]===types[n.name.text])propose(n.name,other,'field')
    } else if (n.kind===ts.SyntaxKind.TrueKeyword || n.kind===ts.SyntaxKind.FalseKeyword) {
      propose(n,n.kind===ts.SyntaxKind.TrueKeyword?'false':'true','flag')
    }
    ts.forEachChild(n,scanToken)
  }
  scanToken(root)
  return [...result.values()]
}
process.stdout.write(JSON.stringify(requests.map(scan)))
