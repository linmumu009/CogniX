'use strict';

// A parser, never an evaluator. No tsconfig, package resolution, plugins or disk emit.
const ts = require(process.argv[2]);
const files = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
const config = {
  target: ts.ScriptTarget.ES2020,
  module: ts.ModuleKind.CommonJS,
  allowJs: true,
  noResolve: true,
  newLine: ts.NewLineKind.LineFeed,
};
const results = files.map(([path, source]) => {
  const result = ts.transpileModule(source, {
    fileName: path, reportDiagnostics: true, compilerOptions: config,
  });
  const error = result.diagnostics.find(d => d.category === ts.DiagnosticCategory.Error);
  if (error) {
    const line = error.file && error.start != null
      ? error.file.getLineAndCharacterOfPosition(error.start).line + 1 : 0;
    return {error: 'TS' + error.code + ' line ' + line};
  }
  return {code: result.outputText};
});
process.stdout.write(JSON.stringify(results));
