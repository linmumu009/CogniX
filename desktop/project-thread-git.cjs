'use strict';

// Git worktrees separate ordinary file writes, not access to the common Git
// database. Only accept an exact, locally advertised commit. No fetch, branch
// creation, submodule checkout, filter program or repository hook is needed.
const {execFile} = require('node:child_process');
const {createHash} = require('node:crypto');
const {promisify} = require('node:util');
const fs = require('node:fs/promises');
const path = require('node:path');
const {installedProgram} = require('./workspace-git.cjs');
const exec = promisify(execFile);
const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const invalid = 'Git 工作树或基线已变化，请重新选择。';
const unavailable = '无法安全读取此 Git 仓库，请检查工作区或改用文件副本。';

// Even "worktree remove <one path>" reads sibling commondir files. Queue
// registry operations across batches/windows for this Git common directory,
// including lists used for validation. Never block another repo or a CLI run.
const worktreeQueues = new Map();
async function withWorktrees(common,action) {
  const key = common.normalize().toLowerCase();
  const previous = worktreeQueues.get(key) || Promise.resolve();
  const result = previous.then(action);
  const tail = result.catch(()=>{});
  worktreeQueues.set(key,tail);
  try { return await result; }
  finally { if (worktreeQueues.get(key)===tail) worktreeQueues.delete(key); }
}

async function gitFor(directory,otherDirectory=directory) {
  const program = await installedProgram('git');
  const env = {...process.env};
  // Keep the host's Git config (including its ownership policy), but never
  // inherit a repository, alternate index or redirect from the parent.
  for (const key of Object.keys(env)) {
    if (/^GIT_/i.test(key) && !/^GIT_CONFIG_(?:COUNT|(?:KEY|VALUE)_\d+)$/i.test(key)) delete env[key];
  }
  Object.assign(env,{GIT_TERMINAL_PROMPT:'0',GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',
    GIT_NO_REPLACE_OBJECTS:'1',GIT_ALLOW_PROTOCOL:'',GCM_INTERACTIVE:'never',LC_ALL:'C'});
  const options = ['--no-pager','--literal-pathspecs','-c','protocol.allow=never',
    '-c','core.fsmonitor=false','-c','core.hooksPath=/dev/null','-c','core.symlinks=false',
    '-c','core.protectNTFS=true','-c','core.protectHFS=true','-c','core.longpaths=true',
    '-c','submodule.recurse=false','-c','maintenance.auto=false','-c','gc.auto=0'];
  const run = async (cwd,...args) => {
    try {
      return (await exec(program,[...options,...args],{cwd,windowsHide:true,env,
        maxBuffer:12*1024*1024,timeout:60000})).stdout;
    } catch (error) {
      if (args[0] === 'config' && error.code === 1 && !error.stderr) return '';
      throw new Error(unavailable);
    }
  };
  // A local filter can launch another program even while checking status.
  // An unforced removal can run a second status check in the target.
  const filters = new Set();
  for (const cwd of new Set([directory,otherDirectory])) {
    const keys=await run(cwd,'config','--null','--name-only','--get-regexp','^filter\\..*\\.(process|smudge|clean|required)$');
    for (const key of keys.split('\0')) if (key) filters.add(key);
  }
  if (filters.size > 100) throw new Error(unavailable);
  for (const key of filters) {
    if (!/^filter\.[\w.-]{1,120}\.(?:process|smudge|clean|required)$/i.test(key)) throw new Error(unavailable);
    options.push('-c',key+(/\.required$/i.test(key) ? '=false' : '='));
  }
  return (...args)=>run(directory,...args);
}

async function canonical(directory) {
  if (!path.isAbsolute(directory) || !(await fs.lstat(directory)).isDirectory() ||
      path.relative(directory,await fs.realpath(directory))) throw new Error(invalid);
}

async function repository(directory) {
  // Only use a project that owns this root. Never climb into a parent repo.
  const dot = await fs.lstat(path.join(directory,'.git'));
  if (!dot.isDirectory() && !(dot.isFile() && dot.nlink === 1)) throw new Error(invalid);
  const git = await gitFor(directory);
  const top = (await git('rev-parse','--show-toplevel')).trimEnd();
  if (!top || path.relative(directory,await fs.realpath(top))) throw new Error(invalid);
  const common = path.normalize((await git('rev-parse','--path-format=absolute','--git-common-dir')).trimEnd());
  await canonical(common);
  // .git/worktrees is where Git creates and later deletes the private index.
  await canonical(path.join(common,'worktrees')).catch(error=>{if (error.code !== 'ENOENT') throw error;});
  return {git,common};
}

async function baselines(git) {
  const head = (await git('rev-parse','--verify','HEAD^{commit}')).trim();
  if (!oid.test(head)) throw new Error(invalid);
  const refs = await git('for-each-ref','--count=128','--format=%(objectname)%00%(refname:strip=2)','refs/heads');
  const branches = refs.trimEnd().split('\n').flatMap(line=>{
    const [base,name] = line.split('\0');
    return oid.test(base) && name && name.length <= 256 && !/[\x00-\x1f\ufffd]/.test(name) ? [{name,base}] : [];
  });
  return {head,branches};
}

async function inspectRepository(directory) {
  const empty = {git:false,head:'',branches:[],dirty:false};
  try {
    const {git} = await repository(directory);
    const refs = await baselines(git);
    const dirty = Boolean(await git('status','--porcelain=v1','-z','--no-renames','--untracked-files=normal','--ignore-submodules=all'));
    return {git:true,...refs,dirty};
  } catch (error) {
    return error.code === 'ENOENT' ? empty : {...empty,note:unavailable};
  }
}

async function baselinePlan(directory,base,isPrivate) {
  if (!oid.test(base)) throw new Error(invalid);
  const {git,common} = await repository(directory);
  const refs = await baselines(git);
  if (refs.head !== base && !refs.branches.some(row=>row.base === base)) throw new Error(invalid);
  const tree = await git('ls-tree','-rlz',base);
  let bytes = 0, count = 0;
  for (const entry of tree.split('\0')) {
    if (!entry) continue;
    const row = /^(100644|100755|160000) (?:blob|commit) [0-9a-f]+ +([0-9]+|-)\t([^\x00-\x1f\ufffd]+)$/.exec(entry);
    if (!row || isPrivate(row[3]) || row[3].includes('\\'))
      throw new Error('此基线含链接、受保护文件或不支持的路径。请选用需要的文件副本。');
    bytes += row[2] === '-' ? 0 : Number(row[2]);
    if (++count > 50000 || bytes > 1024**3) throw new Error('基线超过 50,000 项或 1 GiB，请改用文件副本。');
  }
  return {bytes,add(target,validate) {
    return withWorktrees(common,async()=>{
      // Recheck the empty, app-owned destination after waiting for the queue.
      await validate();
      await git('worktree','add','--no-checkout','--detach','--',target,base);
      return verifyLinks(directory,target,common);
    });
  },async populate(target,signature) {
    // A gitdir-specific include may introduce filters visible only to the
    // new worktree. Discover and disable those *before* writing its files.
    // By now the caller also has the signature needed to roll back failures.
    await withWorktrees(common,()=>verifyBaseline(git,target,base));
    const checkout = await gitFor(target);
    if (await verifyLinks(directory,target,common) !== signature) throw new Error(invalid);
    await checkout('--work-tree='+target,'read-tree','-m','-u','--no-sparse-checkout',base);
  }};
}

async function pointer(file) {
  const stats = await fs.lstat(file);
  if (!stats.isFile() || stats.nlink !== 1 || stats.size > 16384 ||
      path.relative(file,await fs.realpath(file))) throw new Error(invalid);
  return (await fs.readFile(file,'utf8')).trimEnd();
}

// Verify both pointers. A replaced .git file must not silently redirect
// subsequent turns or make cleanup operate on a different working tree. Only
// creation/removal need Git processes, not each terminal or file-panel event.
async function verifyLinks(directory,target,common) {
  const file = path.join(target,'.git');
  const line = await pointer(file);
  if (!line.startsWith('gitdir: ')) throw new Error(invalid);
  const admin = path.resolve(target,line.slice(8));
  if (common && path.relative(path.join(common,'worktrees'),path.dirname(admin))) throw new Error(invalid);
  await canonical(admin);
  if (path.relative(file,path.resolve(admin,await pointer(path.join(admin,'gitdir'))))) throw new Error(invalid);
  const commonPath = path.resolve(admin,await pointer(path.join(admin,'commondir')));
  if (path.relative(commonPath,path.dirname(path.dirname(admin)))) throw new Error(invalid);
  const source = path.join(directory,'.git');
  const dot = await fs.lstat(source,{bigint:true});
  const stats = await fs.stat(admin,{bigint:true});
  return createHash('sha256').update(JSON.stringify([admin,String(stats.dev),String(stats.ino),String(stats.birthtimeNs),
    String(dot.dev),String(dot.ino),String(dot.birthtimeNs),dot.isDirectory() ? null : await pointer(source)])).digest('hex');
}

async function verifyBaseline(git,target,base) {
  const records = (await git('worktree','list','--porcelain','-z')).split('\0\0');
  const row = records.map(record=>record.split('\0')).find(parts=>
    parts[0].startsWith('worktree ') && !path.relative(target,parts[0].slice(9)));
  if (!row || !row.includes('HEAD '+base) || !row.includes('detached') ||
      row.some(item=>item === 'locked' || item.startsWith('locked '))) throw new Error(invalid);
}

async function checkWorktree(directory,target,signature,remove) {
  if (!remove) {
    if (await verifyLinks(directory,target) !== signature) throw new Error(invalid);
    return;
  }
  const {git,common} = await repository(directory);
  return withWorktrees(common,async()=>{
    const {base,validate,onlyClean} = remove;
    await validate();
    if (await verifyLinks(directory,target,common) !== signature) throw new Error(invalid);
    const cleanup=onlyClean ? await gitFor(directory,target) : git;
    await verifyBaseline(cleanup,target,base);
    if (onlyClean) {
      // A cancelled preparation has no authority to discard user edits,
      // even if the new files are ignored. Disable worktree-local filters.
      if (await cleanup('-C',target,'status','--porcelain=v1','-z','--no-renames','--untracked-files=all',
        '--ignored=traditional','--ignore-submodules=all')) throw new Error(invalid);
    }
    await validate();
    if (await verifyLinks(directory,target,common) !== signature) throw new Error(invalid);
    // No prune, branch deletion or forced removal of locked worktrees.
    await cleanup('worktree','remove',...(onlyClean ? [] : ['--force']),'--',target);
  });
}

module.exports = {inspectRepository,baselinePlan,checkWorktree,oid};
