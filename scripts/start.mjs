import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const script = {win32:'windows.mjs',darwin:'macos.mjs'}[process.platform];
if (!script) {
  console.error('CogniX development currently supports Windows and macOS.');
  process.exitCode = 1;
} else {
  const entry = fileURLToPath(new URL('./'+script,import.meta.url));
  const result = spawnSync(process.execPath,[entry,'start',...process.argv.slice(2)],{stdio:'inherit'});
  if (result.error) console.error(result.error.message);
  process.exitCode = result.status ?? 1;
}
