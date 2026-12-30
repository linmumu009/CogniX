'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {launchTurn,validateRun} = require('./bridge.cjs');
const {subscriptionId} = require('./qwen-subscription-profile.cjs');

// Only process/OS prerequisites and network transport settings pass through.
// Native account homes, shell hooks, tracing and telemetry destinations stay out.
function isolatedPaths(paths, directory) {
  const env = {};
  for (const [key,value] of Object.entries(paths.env)) {
    if (/^(?:PATH|PATHEXT|SystemRoot|WINDIR|ComSpec|SystemDrive|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|LANG|LC_ALL|TZ|HTTPS?_PROXY|NO_PROXY|NODE_EXTRA_CA_CERTS|COGNIX_(?:(?:USER_)?HARNESS_DIR|HARNESS_PROFILE_DIR|MANAGED_ONLY))$/i.test(key)) env[key] = value;
  }
  Object.assign(env,{
    HOME:directory,USERPROFILE:directory,APPDATA:directory,LOCALAPPDATA:directory,
    TMP:directory,TEMP:directory,TMPDIR:directory,XDG_CONFIG_HOME:directory,XDG_CACHE_HOME:directory,
    XDG_STATE_HOME:directory,XDG_DATA_HOME:directory,CODEX_SQLITE_HOME:directory,
    GEMINI_CLI_TRUST_WORKSPACE:'true',GEMINI_CLI_TRUSTED_FOLDERS_PATH:path.join(directory,'trust.json'),
    GEMINI_CLI_NO_RELAUNCH:'true',DO_NOT_TRACK:'1',
  });
  return {...paths,env,ephemeral:true,interactiveCodex:false,interactiveStep:false,
    providerDirectory:path.join(directory,'provider'),imageDirectory:path.join(directory,'images')};
}

class TemporaryTurns {
  constructor({directory,bridge,connectionFor,emit,validateCache}) {
    Object.assign(this,{directory,bridge,connectionFor,emit,validateCache});
    this.runs = new Map();
  }
  get busy() {return this.runs.size > 0;}
  async init() {
    this.validateCache?.();
    await fs.mkdir(this.directory,{recursive:true,mode:0o700});
    this.directory = path.resolve(this.directory);
    const stat = await fs.lstat(this.directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('临时运行目录不可用。');
    // The single-instance lock is held. Only recover our own interrupted runs.
    for (const entry of await fs.readdir(this.directory,{withFileTypes:true})) {
      if (/^turn-[A-Za-z0-9]{6}$/.test(entry.name)) await this.remove(path.join(this.directory,entry.name));
    }
  }
  async remove(directory) {
    if (path.dirname(directory) !== this.directory || !/^turn-[A-Za-z0-9]{6}$/.test(path.basename(directory))) throw new Error('临时目录无效。');
    await fs.rm(directory,{recursive:true,force:true,maxRetries:6,retryDelay:100});
  }
  async start(owner,input) {
    const {runId,harness,providerId,providerRevision,model,prompt,approvalMode,reasoningEffort} = input || {};
    const request = {runId,harness,providerId,providerRevision,model,prompt,approvalMode,reasoningEffort,approvalVersion:input?.approvalVersion};
    validateRun(request);
    if (providerId === subscriptionId) throw new Error('临时聊天不能使用千问订阅的持久授权档案。');
    if (!providerId || !model) throw new Error('临时聊天需要选择已配置的模型供应商或 ChatGPT 账号。');
    if (this.runs.has(owner)) throw new Error('请等待当前临时回复结束。');
    const run = {providerId,cancelled:false,child:null};
    this.runs.set(owner,run);
    const publish = event => this.emit(owner,{...event,runId});
    run.closed = (async () => {
      let directory,terminal;
      try {
        const provider = await this.connectionFor(request);
        if (!provider) throw new Error('临时聊天的连接不可用。');
        this.validateCache?.();
        directory = await fs.mkdtemp(path.join(this.directory,'turn-'));
        const cwd = path.join(directory,'workspace');
        await fs.mkdir(cwd,{mode:0o700});
        if (!run.cancelled) {
          const paths = isolatedPaths(this.bridge(),directory);
          run.child = launchTurn(paths,request,cwd,event => {
            if (['done','cancelled','error'].includes(event.type)) {
              terminal = {...event};
              delete terminal.usage;
            }
            else if (!run.cancelled && event.type === 'delta') publish(event);
          },provider);
          await run.child.closed;
        }
      } catch (error) {terminal = {type:'error',message:error.message};}
      finally {
        try {if (directory) await this.remove(directory);}
        catch {terminal = {type:'error',message:'临时运行目录未能清理。请结束占用该目录的程序并重启 CogniX 后复查。'};}
        this.runs.delete(owner);
      }
      publish(terminal || {type:run.cancelled ? 'cancelled' : 'error',message:'临时运行已结束。'});
    })();
    await run.closed;
  }
  async stop(owner) {
    const run = this.runs.get(owner);
    if (!run) return;
    run.cancelled = true;
    try {await run.child?.stop();} finally {await run.closed;}
  }
  async stopProvider(id) {
    await Promise.all([...this.runs].filter(([,run]) => run.providerId === id).map(([owner]) => this.stop(owner)));
  }
  async stopAll() {await Promise.all([...this.runs.keys()].map(id => this.stop(id)));}
}

module.exports = {TemporaryTurns};
