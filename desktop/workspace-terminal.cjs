'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {execFile,spawn} = require('node:child_process');
const {promisify} = require('node:util');
const readline = require('node:readline');
const {JsonFile} = require('./storage.cjs');

const exec = promisify(execFile);
const system32 = path.join(process.env.SystemRoot || 'C:\\Windows','System32');
const windows = process.platform === 'win32';
const shells = windows ? {
  powershell:{name:'Windows PowerShell',file:path.join(system32,'WindowsPowerShell','v1.0','powershell.exe'),ext:['.ps1']},
  cmd:{name:'命令提示符',file:path.join(system32,'cmd.exe'),ext:['.cmd','.bat']},
  wsl:{name:'WSL · Bash',file:path.join(system32,'wsl.exe'),ext:['.sh']},
} : {
  zsh:{name:'Zsh',file:'/bin/zsh',ext:['.zsh','.sh']},
  bash:{name:'Bash',file:'/bin/bash',ext:['.bash','.sh']},
};
const outputLimit = 256 * 1024;
const clamp = (n,min,max,initial) => Number.isInteger(n) ? Math.max(min,Math.min(max,n)) : initial;
function field(value,max,label) {
  if (typeof value !== 'string' || value.length > max || value.includes('\0')) throw new Error(label+'无效或过长。');
  return value.trim();
}
function commandFields(op) {
  if (!Object.hasOwn(shells,op.shell)) throw new Error('请选择支持的 Shell。');
  return {shell:op.shell,title:field(op.title || '',100,'名称'),command:field(op.command || '',8192,'命令'),
    setup:field(op.setup || '',1024,'环境脚本路径')};
}
async function initScript(cwd,typed,shell) {
  if (!typed) return '';
  const parts = typed.replaceAll('\\','/').split('/');
  if (path.isAbsolute(typed) || /^[A-Za-z]:/.test(typed) || parts.includes('..') || /[\x00-\x1f]/.test(typed)) {
    throw new Error('请填写工作区内环境脚本的相对路径。');
  }
  const file = await fs.realpath(path.resolve(cwd,typed)).catch(() => {throw new Error('找不到工作区环境脚本。');});
  const rel = path.relative(cwd,file);
  if (!rel || rel === '..' || rel.startsWith('..'+path.sep) || path.isAbsolute(rel) ||
      !shells[shell].ext.includes(path.extname(file).toLowerCase()) || !(await fs.stat(file)).isFile())
    throw new Error('环境脚本必须是该 Shell 支持的工作区文件。');
  return file;
}

function shellArguments(cwd,shell,command,setup) {
  if (!windows) {
    if (!setup && !command) return ['-l','-i'];
    const init = setup ? '. "$COGNIX_TERM_INIT" || exit $?\n' : '';
    return ['-l','-c',init+(command || 'exec '+shells[shell].file+' -i')];
  }
  if (shell === 'powershell') {
    const args = ['-NoLogo','-NoProfile'];
    if (!setup && !command) return args;
    if (!command) args.push('-NoExit');
    let script = setup ? ". $env:COGNIX_TERM_INIT\nif (!$?) { exit 1 }\n" : '';
    if (command) script += '$global:LASTEXITCODE=0\n'+command+'\nif (!$?) { if ($LASTEXITCODE) {exit $LASTEXITCODE}; exit 1 }\nexit $LASTEXITCODE';
    return [...args,'-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')];
  }
  if (shell === 'cmd') {
    if (!setup && !command) return ['/D','/V:OFF'];
    // A second cmd parses the command after the setup script set its variables.
    // Expanding the user's command in the first cmd would see the old environment.
    const after = '"'+shells.cmd.file+'" /D /V:OFF /S /C "%COGNIX_TERM_COMMAND%"';
    const script = setup ? '"%COGNIX_TERM_INIT%"'+(command ? ' && '+after : '') : command;
    // cmd parses a raw /S command string; CRT argv escaping changes its quotes.
    return '/D /V:OFF /S '+(command ? '/C' : '/K')+' "'+script+'"';
  }
  const args = ['--cd',cwd,'--exec','/bin/bash'];
  const rel = './'+path.relative(cwd,setup || cwd).split(path.sep).join('/');
  if (!command) return setup ? [...args,'--rcfile',rel,'-i'] : [...args,'-i'];
  return setup ? [...args,'-c','. "$1" && {\n'+command+'\n}','cognix',rel] : [...args,'-c',command];
}

async function npmCommands(cwd) {
  const filename = path.join(cwd,'package.json');
  try {
    if ((await fs.realpath(filename)).toLowerCase() !== filename.toLowerCase()) return [];
    const stat = await fs.stat(filename);
    if (!stat.isFile() || stat.size > 1024*1024) return [];
    const {scripts} = JSON.parse(await fs.readFile(filename,'utf8'));
    return Object.keys(scripts || {}).filter(s => /^[a-z\d_][a-z\d_:./-]{0,127}$/i.test(s)).slice(0,100)
      .map(name => ({id:'npm:'+name,title:'npm run '+name,shell:windows?'powershell':'zsh',
        command:(windows?'npm.cmd':'npm')+' run '+name,setup:''}));
  } catch {return [];}
}

class WorkspaceTerminals {
  constructor(dataDir,bridge) {
    this.file = new JsonFile(path.join(dataDir,'workspace-terminals.json'));
    this.commandFile = new JsonFile(path.join(dataDir,'workspace-commands.json'));
    this.savingCommands = Promise.resolve();
    this.bridge = bridge;
    this.sessions = new Map();
    this.commands = [];
    this.closing = false;
    this.ready = null;
    this.wslProbe = null;
  }
  async load() {
    const [stored,commands] = await Promise.all([this.file.read(),this.commandFile.read()]);
    this.commands = commands || [];
    for (const info of stored?.sessions || []) {
      if (info.status === 'running') info.status = 'interrupted';
      this.sessions.set(info.id,{info,output:'',end:0,restored:true});
    }
  }
  save() {
    return this.file.write({sessions:[...this.sessions.values()].map(s => s.info)});
  }
  editCommands(change) {
    const saved=this.savingCommands.then(async () => {
      const {commands,value}=change(this.commands);
      await this.commandFile.write(commands);
      this.commands=commands;
      return value;
    });
    this.savingCommands=saved.catch(()=>{});
    return saved;
  }
  async shellList() {
    if (!windows) return Promise.all(Object.entries(shells).map(async ([id,{name,file}])=>({
      id,name,available:await fs.access(file).then(()=>true,()=>false),
    })));
    // WSL may be installed without a Linux distribution. Re-check when the user
    // reopens the terminal panel after setting a distribution up.
    if (!this.wslProbe || Date.now()-this.wslProbe.at > 10000) {
      const probe = exec(shells.wsl.file,['--list','--quiet'],{encoding:'buffer',windowsHide:true,timeout:2500,
        env:{...process.env,WSL_UTF8:'1'}}).then(({stdout}) => Boolean(stdout.toString().replace(/\0/g,'').trim())).catch(() => false);
      this.wslProbe = {at:Date.now(),probe};
    }
    const wsl = await this.wslProbe.probe;
    return Object.entries(shells).map(([id,{name}]) => ({id,name,available:id !== 'wsl' || wsl}));
  }
  async action(cwd,op) {
    await (this.ready ||= this.load().catch(err => {this.ready=null;throw err;}));
    if (this.closing) throw new Error('终端服务正在关闭。');
    cwd = await fs.realpath(cwd);
    if (!op || typeof op !== 'object') throw new Error('终端操作无效。');
    if (op.type === 'list') return [...this.sessions.values()].filter(s => s.info.cwd === cwd).map(s => s.info).reverse();
    if (op.type === 'commands') return {shells:await this.shellList(),scripts:await npmCommands(cwd),
      saved:this.commands.filter(cmd => cmd.cwd === cwd)};
    if (op.type === 'saveCommand') {
      const def = commandFields(op);
      if (!def.title || !def.command) throw new Error('请输入常用命令的名称和命令行。');
      await initScript(cwd,def.setup,def.shell);
      return this.editCommands(current=>{
        const previous=current.find(cmd => cmd.cwd === cwd && cmd.title === def.title);
        const row={...def,cwd,id:previous?.id || randomUUID()};
        return {commands:[...current.filter(item=>item.id!==row.id),row],value:row};
      });
    }
    if (op.type === 'deleteCommand') {
      return this.editCommands(current=>({commands:current.filter(cmd => cmd.cwd !== cwd || cmd.id !== op.id)}));
    }
    if (op.type === 'start') return this.start(cwd,op);
    const s = this.sessions.get(op.id);
    if (!s || s.info.cwd !== cwd) throw new Error('此工作区找不到指定终端。');
    if (op.type === 'read') {
      const begin = s.end - s.output.length;
      const offset = Number.isSafeInteger(op.offset) ? op.offset : 0;
      return {info:s.info,text:s.output.slice(Math.max(0,offset-begin)),offset:s.end,lost:offset<begin,restored:!!s.restored};
    }
    if (op.type === 'remove') {
      if (s.info.status === 'running') throw new Error('请先停止这个终端。');
      this.sessions.delete(op.id);
      try {await this.save();} catch(error) {this.sessions.set(op.id,s);throw error;}
      return;
    }
    if (!s.proc || s.info.status !== 'running') throw new Error('此终端已经结束。');
    if (op.type === 'stop') {this.stop(s);await s.closed;return;}
    if (op.type === 'input') {
      if (typeof op.data !== 'string' || !op.data.length || op.data.length>65536) throw new Error('终端输入无效或过长。');
      return this.send(s,{type:'input',data:op.data});
    }
    if (op.type === 'resize') return this.send(s,{type:'resize',cols:clamp(op.cols,20,400,92),rows:clamp(op.rows,5,150,25)});
    throw new Error('未知的终端操作。');
  }
  send(s,message) {
    return new Promise((resolve,reject) => s.proc.stdin.write(JSON.stringify(message)+'\n',err => err ? reject(err) : resolve()));
  }
  stop(s) {
    s.stopping = true;
    if (windows) s.proc.kill();
    else s.proc.stdin.end();
  }
  async start(cwd,op) {
    const def = commandFields(op);
    const setup = await initScript(cwd,def.setup,def.shell);
    if (def.shell === 'wsl' && !(await this.shellList()).find(row => row.id==='wsl').available)
      throw new Error('请先安装并初始化一个 WSL 发行版。');
    if (!this.bridge) throw new Error('找不到已安装的 CogniX 终端桥。');
    const current = [...this.sessions.values()];
    if (current.filter(s => s.info.status==='running').length >= 16) throw new Error('已有 16 个终端在运行，请先停止一个。');
    const history = current.filter(s => s.info.status!=='running');
    for (const s of history.slice(0,Math.max(0,history.length-127))) this.sessions.delete(s.info.id);
    const info = {id:randomUUID(),cwd,shell:def.shell,title:def.title || shells[def.shell].name,
      status:'running',started:Date.now(),exitCode:null};
    const s = {info,output:'',end:0};
    this.sessions.set(info.id,s);
    try { await this.save(); }
    catch (error) {this.sessions.delete(info.id);throw error;}
    if (this.closing) {info.status='stopped';await this.save();throw new Error('终端服务正在关闭。');}
    let started, failed, finished;
    const beginning = new Promise((resolve,reject) => {started=resolve;failed=reject;});
    s.closed = new Promise(resolve => {finished=resolve;});
    const proc = spawn(this.bridge,['terminal-host',process.execPath,path.join(__dirname,'terminal-host.cjs')],
      {cwd,windowsHide:true,stdio:['pipe','pipe','pipe']});
    s.proc = proc;
    const timer = setTimeout(() => {s.error='终端启动超时。';proc.kill();},15000);
    const output = readline.createInterface({input:proc.stdout,crlfDelay:Infinity});
    output.on('line',line => {
      let msg;
      try {msg=JSON.parse(line);} catch {return;}
      if (msg.ready) {clearTimeout(timer);started();}
      if (typeof msg.data === 'string') {
        s.output+=msg.data; s.end+=msg.data.length;
        if (s.output.length>outputLimit*2) s.output=s.output.slice(-outputLimit);
      }
      if (msg.error) s.error = String(msg.error).slice(0,500);
      if (Number.isInteger(msg.exitCode)) info.exitCode = msg.exitCode;
    });
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data',data => {s.error=((s.error || '')+data).slice(-500);});
    proc.stdin.on('error',() => {}); // An in-flight input can race normal shell exit.
    proc.on('error',error => {s.error=error.message;});
    proc.once('close',async () => {
      clearTimeout(timer);
      s.proc=null;info.ended=Date.now();
      info.status=s.stopping ? 'stopped' : info.exitCode === 0 && !s.error ? 'done' : 'failed';
      if (s.error && !s.stopping) info.error=s.error;
      try {await this.save();} catch(error) {info.error='保存退出状态失败。'+error.message;} finally {
        failed(new Error(info.error || '终端已在启动前退出。'));finished();
      }
    });
    this.send(s,{type:'start',file:shells[def.shell].file,args:shellArguments(cwd,def.shell,def.command,setup),
      setup,afterSetup:def.shell==='cmd' && setup ? def.command : '',cols:clamp(op.cols,20,400,92),
      rows:clamp(op.rows,5,150,25)}).catch(error=>{s.error=error.message;proc.kill();});
    await beginning;
    return info;
  }
  async close() {
    this.closing=true;
    await this.ready;
    const pending=[];
    for (const s of this.sessions.values()) if (s.proc) {this.stop(s);pending.push(s.closed);}
    await Promise.all(pending);
    await Promise.all([this.file.pending,this.savingCommands]);
  }
}
module.exports = {WorkspaceTerminals};
