'use strict';

const {execFile} = require('node:child_process');
const {createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const locks = new Map();
const zero = value => value.split('\0').filter(Boolean);
const digest = (...values) => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const git = (cwd,args,options) => run('git',cwd,['--literal-pathspecs','--no-pager','-c','core.fsmonitor=false',...args],options);
const clean = text => String(text).replace(/(https?:\/\/)[^\s/@]+@/gi,'$1***@')
  .replace(/\b(?:gh[pousr]_[\w-]+|github_pat_[\w-]+)\b/g,'***').trim().slice(0,2000);

const programPaths = new Map();
async function installedProgram(name) {
  if (programPaths.has(name)) return programPaths.get(name);
  const executable = process.platform === 'win32' ? name+'.exe' : name;
  for (const entry of (process.env.PATH || '').split(path.delimiter)) {
    const directory = entry.replace(/^"(.*)"$/,'$1');
    if (!path.isAbsolute(directory)) continue;
    const candidate = path.join(directory,executable);
    if (await fs.stat(candidate).then(stat=>stat.isFile(),()=>false)) {
      programPaths.set(name,candidate);return candidate;
    }
  }
  throw new Error('找不到程序，请先安装 '+name+' 并加入 PATH。');
}

async function run(exe,cwd,args,{input,env,timeout = 20000} = {}) {
  // Windows otherwise searches the opened workspace for git.exe and gh.exe.
  const program = await installedProgram(exe);
  const processEnv={...process.env};
  for (const key of ['GIT_DIR','GIT_COMMON_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_OBJECT_DIRECTORY','GIT_ALTERNATE_OBJECT_DIRECTORIES','GIT_NAMESPACE','GIT_PREFIX'])
    delete processEnv[key];
  return new Promise((resolve,reject) => {
    const options = {cwd,windowsHide:true,encoding:'utf8',maxBuffer:12*1024*1024,timeout,
      env:{...processEnv,GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never',GH_PROMPT_DISABLED:'1',
        GIT_OPTIONAL_LOCKS:'0',LC_ALL:'C',...env}};
    const child = execFile(program,args,options,(error,stdout,stderr) => {
      if (!error) return resolve(stdout);
      const detail = error.code === 'ENOENT' ? '找不到程序，请先安装 '+exe+'。' :
        error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? '输出超过预览上限，请在项目终端检查。' :
        error.killed ? '命令超时，请检查仓库或网络后重试。' : clean(stderr) || '命令执行失败。';
      reject(new Error(detail));
    });
    child.stdin.on('error',() => {});
    child.stdin.end(input);
  });
}

function rowFrom(record) {
  if (record.startsWith('? ')) return {path:record.slice(2),index:'.',work:'?',untracked:true};
  if (record.startsWith('u ')) {
    const fields = record.split(' ');
    return {path:fields.slice(10).join(' '),index:fields[1][0],work:fields[1][1],conflict:true};
  }
  if (!record.startsWith('1 ')) return null;
  const [,xy,sub,headMode,indexMode,workMode,headBlob,indexBlob,...parts] = record.split(' ');
  return {path:parts.join(' '),index:xy[0],work:xy[1],headBlob,indexBlob,headMode,indexMode,workMode,
    special:sub !== 'N...' || [headMode,indexMode,workMode].some(mode => ['120000','160000'].includes(mode))};
}

async function status(cwd) {
  const [raw,remoteList] = await Promise.all([
    git(cwd,['status','--porcelain=v2','-z','--branch','--no-renames','--untracked-files=all']),
    git(cwd,['remote']),
  ]);
  const records = zero(raw);
  const branch = records.find(s => s.startsWith('# branch.head '))?.slice(14) || '';
  const object = records.find(s => s.startsWith('# branch.oid '))?.slice(13) || '';
  const head = object === '(initial)' ? '' : object;
  const reference = digest(branch,head);
  const files = records.map(rowFrom).filter(Boolean);
  for (const file of files) {
    file.staged = !file.untracked && file.index !== '.';
    file.stageToken = digest(reference,file.path,file.index,file.headMode,file.indexMode,file.indexBlob);
  }
  return {repository:true,branch,head,reference,files,remotes:remoteList.trim().split(/\r?\n/).filter(Boolean),
    upstream:records.find(s => s.startsWith('# branch.upstream '))?.slice(18) || ''};
}

async function workHash(cwd,file) {
  const location = path.join(cwd,file.path);
  const parent = await fs.realpath(path.dirname(location)).catch(() => null);
  if (parent && path.relative(path.dirname(location),parent) !== '') throw new Error('请在文件树检查重定向的目录。');
  let stat;
  try {stat = await fs.lstat(location);} catch (error) {if (error.code === 'ENOENT') return 'missing'; throw error;}
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new Error('链接、子模块与特殊文件可在项目终端中检查。');
  const hash = createHash('sha256');
  const handle = await fs.open(location,'r');
  try {
    const actual = await handle.stat();
    if (actual.nlink !== 1 || actual.dev !== stat.dev || actual.ino !== stat.ino ||
        path.relative(location,await fs.realpath(location)) !== '') throw new Error('文件位置已变化，请重新检查。');
    const buffer = Buffer.allocUnsafe(65536);
    for (;;) {
      const {bytesRead} = await handle.read(buffer,0,buffer.length,null);
      if (!bytesRead) break;
      hash.update(buffer.subarray(0,bytesRead));
    }
    return hash.digest('hex');
  } finally {await handle.close();}
}

async function preview(cwd,file,side) {
  if (file.conflict || file.special) throw new Error('请在项目终端检查冲突、链接或子模块。');
  const staged = side === 'staged';
  if (staged ? !file.staged : file.work === '.') throw new Error('文件状态已变化，请刷新。');
  const initialHash = staged ? file.indexBlob : await workHash(cwd,file);
  let patch;
  if (file.untracked) {
    const source = await fs.open(path.join(cwd,file.path),'r');
    try {
      const metadata = await source.stat();
      if (!metadata.isFile() || metadata.nlink !== 1) throw new Error('此文件已被替换，请在文件树重新检查。');
      const bytes = Buffer.alloc(192*1024);
      const {bytesRead} = await source.read(bytes,0,bytes.length,0);
      const content = bytes.subarray(0,bytesRead);
      if (metadata.size > bytes.length) patch = '文件超过 192 KiB，可从文件树查看。';
      else if (content.includes(0)) patch = '二进制文件';
      else {
        const lines = content.toString('utf8').split(/\r?\n/);
        if (lines.at(-1) === '') lines.pop();
        patch = lines.length ? '@@ -0,0 +1,'+lines.length+' @@\n'+lines.map(line=>'+'+line).join('\n') : '空文件';
      }
    } finally {await source.close();}
  } else {
    patch = await git(cwd,['diff','--no-ext-diff','--no-textconv','--no-renames','--no-color',
      ...(staged ? ['--cached'] : []),'--',file.path]);
    if (!patch) patch = '当前修改没有可显示的文本差异。';
  }
  if (!staged && initialHash !== await workHash(cwd,file)) throw new Error('预览期间文件已变化，请重试。');
  const workHunks = [];
  if (staged && file.work !== '.' && file.work !== 'D') {
    const unstaged = await git(cwd,['diff','--no-ext-diff','--no-textconv','--no-color','--unified=0','--',file.path]);
    for (const line of unstaged.split('\n')) {
      const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (hunk) workHunks.push({oldStart:Number(hunk[1]),oldCount:Number(hunk[2] ?? 1),newCount:Number(hunk[4] ?? 1)});
    }
  }
  return {patch:patch.slice(0,300000),truncated:patch.length>300000,workHunks,
    fileExists:file.work !== 'D' && !(!file.untracked && file.index === 'D'),
    token:digest(file.stageToken,side,initialHash,patch)};
}

async function gitInfo(cwd) {
  let root;
  try {root = (await git(cwd,['rev-parse','--show-toplevel'])).trim();}
  catch (error) {if (/not a git repository|must be run in a work tree/i.test(error.message)) return {repository:false}; throw error;}
  if (path.relative(cwd,await fs.realpath(root)) !== '') {
    return {repository:false,note:'此目录属于上级 Git 仓库。选择仓库根目录后可以审阅或修改其工作树。'};
  }
  return {repository:true};
}

function listedFile(state,name,side) {
  const row = state.files.find(f=>f.path === name && (side === 'staged' ? f.staged : f.work !== '.'));
  if (!row || path.isAbsolute(name) || name.split(/[\\/]/).some(part=>part === '..' || part.toLowerCase() === '.git'))
    throw new Error('文件已变化，请刷新 Git 面板。');
  return row;
}

async function checkedBranch(cwd,value) {
  if (typeof value !== 'string' || !value || value.length > 512 || value.startsWith('-') ||
      value.includes('@{') || /[\x00-\x1f]/.test(value)) throw new Error('分支名无效。');
  await git(cwd,['check-ref-format','refs/heads/'+value]);
  return value;
}

async function refs(cwd) {
  const [names,trees] = await Promise.all([
    git(cwd,['for-each-ref','--format=%(refname:strip=2)','refs/heads']),
    git(cwd,['worktree','list','--porcelain','-z']),
  ]);
  const worktrees = [];
  for (const field of zero(trees)) {
    if (field.startsWith('worktree ')) worktrees.push({path:field.slice(9)});
    else if (field.startsWith('branch ')) worktrees.at(-1).branch = field.slice(7).replace(/^refs\/heads\//,'');
    else if (field.startsWith('HEAD ')) worktrees.at(-1).head = field.slice(5);
  }
  return {branches:names.trim().split(/\r?\n/).filter(Boolean),worktrees};
}

async function pullRequest(cwd) {
  let raw;
  try {raw = await run('gh',cwd,['pr','view','--json','number,title,state,url,reviewDecision,statusCheckRollup']);}
  catch (error) {
    if (/gh auth login|not logged in|HTTP 401/i.test(error.message)) throw new Error('请先在项目终端用 gh auth login 登录 GitHub，再刷新 PR 检查。');
    if (/no pull requests? found|no pull request associated/i.test(error.message)) throw new Error('当前分支尚无关联 PR。');
    throw error;
  }
  const pr = JSON.parse(raw);
  return {number:pr.number,title:pr.title,state:pr.state,url:pr.url,review:pr.reviewDecision,
    checks:(pr.statusCheckRollup || []).map(item=>({name:item.name || item.context,
      status:item.conclusion || item.state || item.status}))};
}

async function selectedCommit(cwd,state,op) {
  if (!Array.isArray(op.files) || !op.files.length || op.files.length > 1000 ||
      typeof op.message !== 'string' || !op.message.trim() || op.message.length > 8192 || op.message.includes('\0')) {
    throw new Error('请勾选已暂存的文件并填写提交说明。');
  }
  const selected = op.files.map(({path,token}) => {
    const file = listedFile(state,path,'staged');
    if (!file.staged || file.stageToken !== token || file.conflict || file.special)
      throw new Error('暂存内容已变化，或文件类型需要在终端处理。请重新检查。');
    return file;
  });
  if (state.files.some(f=>f.conflict)) throw new Error('请先解决当前仓库的合并冲突。');
  if (state.branch === '(detached)') throw new Error('请先创建或切换到本地分支。');
  const admin = (await git(cwd,['rev-parse','--absolute-git-dir'])).trim();
  for (const marker of ['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-merge','rebase-apply','sequencer']) {
    if (await fs.stat(path.join(admin,marker)).then(()=>true,()=>false)) throw new Error('请先在项目终端完成正在进行的合并或变基。');
  }
  const common = (await git(cwd,['rev-parse','--path-format=absolute','--git-common-dir'])).trim();
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-git-commit-'));
  try {
    // A private HEAD and index let git commit honor identities, signing and
    // hooks without exposing other staged files or changing the live index.
    await fs.writeFile(path.join(temporary,'commondir'),common+'\n');
    await fs.writeFile(path.join(temporary,'HEAD'),(state.head || 'ref: refs/worktree/cognix-initial')+'\n');
    await fs.copyFile(path.join(admin,'config.worktree'),path.join(temporary,'config.worktree'))
      .catch(error=>{if (error.code !== 'ENOENT') throw error;});
    const env = {GIT_DIR:temporary,GIT_WORK_TREE:cwd,GIT_INDEX_FILE:path.join(temporary,'index')};
    const sandboxGit = (args,input) => git(cwd,args,{env,input});
    await sandboxGit(['read-tree',...(state.head ? [state.head] : ['--empty'])]);
    const entries = selected.map(file =>
      (file.index === 'D' ? '0 '+'0'.repeat(file.headBlob.length) : file.indexMode+' '+file.indexBlob)+'\t'+file.path+'\0').join('');
    await sandboxGit(['update-index','-z','--index-info'],entries);
    const tree = (await sandboxGit(['write-tree'])).trim();
    await sandboxGit(['commit','--quiet','-F','-'],op.message.trim()+'\n');
    const commit = (await sandboxGit(['rev-parse','HEAD'])).trim();
    if ((await sandboxGit(['rev-parse','HEAD^{tree}'])).trim() !== tree)
      throw new Error('提交钩子修改了所选内容，请重新检查并在项目终端提交。');
    const latest = await status(cwd);
    if (latest.reference !== state.reference || selected.some(row=>!latest.files.some(f=>f.path===row.path && f.stageToken===row.stageToken)))
      throw new Error('提交期间分支或暂存区已变化，请刷新后重试。');
    await git(cwd,['update-ref','-m','commit: '+op.message.trim().split(/\r?\n/)[0],
      'refs/heads/'+state.branch,commit,state.head || '0'.repeat(commit.length)]);
    return {commit};
  } finally {
    // Only the private directory returned by mkdtemp belongs to this operation.
    await fs.rm(temporary,{recursive:true,force:true,maxRetries:3});
  }
}

async function execute(cwd,op,options) {
  const info = await gitInfo(cwd);
  if (!info.repository) {
    if (op.type === 'status') return info;
    throw new Error(info.note || '当前目录没有 Git 工作树。');
  }
  if (op.type === 'refs') return refs(cwd);
  if (op.type === 'pr') return pullRequest(cwd);
  const state = await status(cwd);
  if (op.type === 'status') return state;
  if (op.type === 'diff') return preview(cwd,listedFile(state,op.path,op.side),op.side);
  if (op.ref !== state.reference) throw new Error('分支或 HEAD 已变化，请重新检查。');
  if (['stage','unstage','restore'].includes(op.type)) {
    const side = op.type === 'unstage' ? 'staged' : 'work';
    const file = listedFile(state,op.path,side);
    if ((await preview(cwd,file,side)).token !== op.token) throw new Error('文件自预览后已变化，请刷新后重新检查。');
    if (op.type === 'stage') await git(cwd,['add','--',file.path]);
    else if (op.type === 'unstage') {
      const args = state.head ? ['restore','--staged'] : ['rm','--cached','-f'];
      await git(cwd,[...args,'--',file.path]);
    } else {
      if (!op.confirm || file.untracked || file.index === 'D') throw new Error('只能在确认后将已跟踪文件恢复为其暂存版本。');
      await git(cwd,['restore','--worktree','--',file.path]);
    }
    return {};
  }
  if (op.type === 'commit') return selectedCommit(cwd,state,op);
  if (op.type === 'switch' || op.type === 'branch') {
    const name = await checkedBranch(cwd,op.branch);
    await git(cwd,['switch','--no-overwrite-ignore','--no-guess',...(op.type === 'branch' ? ['-c'] : []),name]);
  } else if (op.type === 'worktreeAdd') {
    const name = await checkedBranch(cwd,op.branch);
    if (!state.head) throw new Error('请先创建第一份提交。');
    if (typeof op.target !== 'string' || !path.isAbsolute(op.target)) throw new Error('请选择工作树目录。');
    const target = await fs.realpath(op.target);
    if (!options.approvedDirectories?.has(target) || (await fs.readdir(target)).length)
      throw new Error('请选择已批准的空目录作为新工作树。');
    await git(cwd,['worktree','add','-b',name,'--',target,state.head]);
  } else if (op.type === 'push') {
    const branch = await checkedBranch(cwd,state.branch);
    if (!op.confirm || !state.head || branch === '(detached)' || !state.remotes.includes(op.remote) || op.remote.startsWith('-'))
      throw new Error('请检查要推送的本地分支与远程名称。');
    // Explicit source and destination avoid applying unrelated push refspecs.
    await git(cwd,['push','--no-force','--no-follow-tags','--set-upstream','--',op.remote,'refs/heads/'+branch+':refs/heads/'+branch],{timeout:90000});
  } else throw new Error('未知 Git 操作。');
  return {};
}

async function runGitAction(cwd,op,options = {}) {
  if (!op || typeof op.type !== 'string') throw new Error('请选择 Git 操作。');
  const root = await fs.realpath(cwd);
  const key = process.platform === 'win32' ? root.toLowerCase() : root;
  const task = (locks.get(key) || Promise.resolve()).catch(()=>{}).then(()=>execute(root,op,options));
  locks.set(key,task);
  try {return await task;}
  finally {if (locks.get(key) === task) locks.delete(key);}
}

module.exports = {runGitAction,installedProgram};
