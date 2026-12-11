'use strict';

// A short-lived native PTY host for one terminal. The Rust parent owns its
// Windows job. EOF on stdin also closes the job after an Electron crash.
const readline = require('node:readline');
const pty = require('node-pty');

let terminal, ending = false, outputReady = false, pendingSize;
function emit(event) { return process.stdout.write(JSON.stringify(event)+'\n'); }
function finish(event) {
  if (ending) return;
  ending = true;
  process.stdout.write(JSON.stringify(event)+'\n',() => process.exit(0));
}
function resize() {
  if (!outputReady || !pendingSize || ending) return;
  const {cols,rows}=pendingSize;
  pendingSize=null;
  try {terminal.resize(cols,rows);}
  catch(error) {
    // ConPTY keeps draining output after the process has exited. Its actual
    // exit code arrives on onExit when that drain finishes.
    if (error.message !== 'Cannot resize a pty that has already exited') finish({error:error.message});
  }
}
const input = readline.createInterface({input:process.stdin,crlfDelay:Infinity});
input.on('line',line => {
  try {
    const message = JSON.parse(line);
    if (message.type === 'start' && !terminal) {
      const env = {...process.env};
      delete env.ELECTRON_RUN_AS_NODE;
      if (message.setup) env.COGNIX_TERM_INIT = message.setup;
      if (message.afterSetup) env.COGNIX_TERM_COMMAND = message.afterSetup;
      terminal = pty.spawn(message.file,message.args,{
        cwd:process.cwd(),env,cols:message.cols,rows:message.rows,name:'xterm-256color',useConpty:true,
      });
      terminal.onData(data => {
        if (!outputReady) queueMicrotask(()=>{outputReady=true;resize();});
        if (!emit({data})) {
          terminal.pause();
          process.stdout.once('drain',() => { if (!ending) terminal.resume(); });
        }
      });
      terminal.onExit(({exitCode}) => finish({exitCode}));
      emit({ready:true});
    } else if (message.type === 'input') terminal.write(message.data);
    else if (message.type === 'resize') {pendingSize=message;resize();}
  } catch (error) {finish({error:error.message});}
});
input.on('close',() => {
  if (process.platform !== 'win32' && terminal && !ending) terminal.kill();
  process.exit(0);
});
process.stdout.on('error',() => process.exit(0));
