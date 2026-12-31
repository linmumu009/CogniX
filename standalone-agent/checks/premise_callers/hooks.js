// Instrument only the archived vendor in its own guest. Keep its return value intact.
const calls = []
let current = -1
function record(task, input, output) {
  calls.push(JSON.parse(JSON.stringify({ task, input, output, test: current })))
}
function tap(target, method, adapt) {
  const prior = target[method]
  if (typeof prior !== 'function') throw Error('absent API')
  target[method] = function (...args) {
    const out = prior.apply(this, args)
    adapt.call(this, out, ...args)
    return out
  }
}
function commanderHooks() {
  // Only SGR sequences occur in this test slice. The original release uses node:util.
  load('node-shims.js').stripVTControlCharacters = s => s.replace(/\x1b\[[0-9;]*m/g, '')
  const api = {
    ...load('command.js'), ...load('help.js'), ...load('argument.js'), ...load('option.js')
  }
  const help = api.Help.prototype
  tap(help, 'groupItems', function (out, registered, visible, label) {
    const result = Array.from(out, ([group, items]) => [group, items.map(v => visible.indexOf(v))])
    record('group', { registered: registered.map(v => label(v)), visible: visible.map(v => label(v)) }, result)
  })
  tap(help, 'subcommandTerm', function (out, cmd) {
    record('term', {
      name: cmd._name, aliases: cmd._aliases, flags: cmd.options.length > 0,
      args: cmd.registeredArguments.map(v => api.humanReadableArgName(v))
    }, out)
  })
  tap(help, 'boxWrap', function (out, text, width) {
    record('wrap', { text, width, min: this.minWidthToWrap }, out)
  })
  tap(api.DualOptions.prototype, 'valueFromOption', function (out, value, option) {
    const key = option.attributeName()
    const preset = this.negativeOptions.get(key)?.presetArg
    record('origin', { paired: this.dualOptions.has(key), negative: option.negate, value, preset }, out)
  })
  return api
}
function diffHooks() {
  const line = load('diff/line.js')
  const xml = load('convert/xml.js')
  tap(line.lineDiff, 'tokenize', (out, text, options) => {
    record('split', { text, separate: !!options.newlineIsToken, strip: !!options.stripTrailingCr }, out)
  })
  tap(xml, 'convertChangesToXML', (out, changes) => {
    record('xml', { changes: changes.map(c => ({ mark: c.added ? '+' : c.removed ? '-' : '=', value: c.value })) }, out)
  })
  return { ...line, ...xml }
}
function yamlHooks() {
  tap(load('stringify/stringifyComment.js'), 'lineComment', (out, text, indent, note) => {
    record('attach', { text, indent, note }, out)
  })
  tap(load('stringify/foldFlowLines.js'), 'foldFlowLines', (out, text, indent, mode, options) => {
    if (mode === 'flow' && options?.minContentWidth === 0) {
      record('fold', { text, indent, width: options.lineWidth, offset: options.indentAtStart }, out)
    }
  })
}
