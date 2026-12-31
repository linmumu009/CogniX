'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {readHandle, previewBytes, isBinaryPreview, maxFileBytes, maxTextBytes} = require('./files.cjs');

const maxPreviewBytes = 2 * 1024 * 1024;
const renderedText = new Set(['md','markdown','mdx','tex','html','htm']);
const pageLines = 120;
const maxLineWidth = 4000;
const ignoredSearchDirs = new Set(['node_modules','.venv','__pycache__','target','dist','build']);
const pathError = '请选择工作目录中的普通文件或目录。';
const sortNames = new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'});

function safePart(part) {
  return part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git' &&
    !/[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(part) &&
    !/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part);
}

// Keep the path passed to the editor and the path used by the preview reader
// inside the same approved, canonical root. A junction can occur at any depth.
async function workspacePath(cwd,relative,kind = 'file') {
  if (typeof relative !== 'string' || relative.length > 4096) throw new Error(pathError);
  const parts = relative ? relative.replaceAll('\\','/').split('/') : [];
  const allowDirectory = kind === 'directory' || kind === 'preview';
  if (!parts.every(safePart) || (!parts.length && !allowDirectory)) throw new Error(pathError);
  let filename = cwd;
  for (const part of parts) {
    // Windows can host case-sensitive directories. Test the actual directory
    // entries as well as the canonical path so a junction cannot alias one.
    if (!(await fs.lstat(filename)).isDirectory()) throw new Error(pathError);
    filename = path.join(filename,part);
  }
  const stats = await fs.lstat(filename,{bigint:true});
  if (stats.isDirectory() ? !allowDirectory : kind === 'directory' || !stats.isFile() || stats.nlink !== 1n)
    throw new Error(pathError);
  const canonical = await fs.realpath(filename);
  if (path.relative(filename,canonical)) throw new Error('工作区无法跟随链接或重定向目录。');
  return {filename,stats};
}

async function readChecked({filename,stats},limit) {
  if (stats.size > limit) throw new Error(limit === maxPreviewBytes ?
    '文件超过文本预览上限（2 MiB）。可在外部编辑器查看。' : '文件超过 8 MiB，无法在应用内预览。');
  const handle = await fs.open(filename,'r');
  try {
    const opened = await handle.stat({bigint:true});
    if (!opened.isFile() || opened.nlink !== 1n || opened.dev !== stats.dev || opened.ino !== stats.ino ||
        opened.birthtimeNs !== stats.birthtimeNs || path.relative(filename,await fs.realpath(filename)))
      throw new Error('读取时文件已被替换，请刷新后重试。');
    return await readHandle(handle,limit);
  } finally { await handle.close(); }
}

async function readText(entry) {
  const bytes = await readChecked(entry,maxPreviewBytes);
  // Most source is UTF-8. Windows PowerShell also creates BOM-tagged UTF-16.
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' :
    bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
  let value;
  try { value = new TextDecoder(encoding,{fatal:true}).decode(bytes); }
  catch { throw new Error('文件编码无法预览。可在外部编辑器查看。'); }
  if (/[\x00-\x08\x0e-\x1f]/.test(value)) throw new Error('二进制文件没有文本预览。');
  return {value,bytes:bytes.length};
}

async function list(cwd,relative,offset = 0) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('目录页码无效。');
  const {filename} = await workspacePath(cwd,relative,'directory');
  const entries = (await fs.readdir(filename,{withFileTypes:true}))
    .filter(item => safePart(item.name) && (item.isFile() || item.isDirectory()))
    .sort((a,b) => Number(b.isDirectory()) - Number(a.isDirectory()) || sortNames.compare(a.name,b.name));
  return {total:entries.length,entries:entries.slice(offset,offset+200).map(item => ({
    name:item.name,path:relative ? relative+'/'+item.name : item.name,kind:item.isDirectory() ? 'directory' : 'file',
  }))};
}

async function search(cwd,{mode,query,scope = ''}) {
  if (!['name','content'].includes(mode) || typeof query !== 'string' || !query.trim() || query.length > 240)
    throw new Error('请输入 1 至 240 个字符的搜索词。');
  const needle = query.toLowerCase(), queue = [scope], results = [];
  const deadline = Date.now()+8000;
  let visited = 0, bytesRead = 0, skipped = 0, limited = false;
  for (let i = 0; i < queue.length && !limited; i++) {
    const parent = queue[i];
    let dir;
    try {
      const {filename} = await workspacePath(cwd,parent,'directory');
      dir = await fs.opendir(filename);
    } catch (error) {
      if (!i) throw error;
      skipped++; continue;
    }
    for await (const item of dir) {
      if (++visited > 16000 || bytesRead > 48*1024*1024 || Date.now() > deadline || results.length >= 150) {
        limited = true; break;
      }
      if (!safePart(item.name)) continue;
      const relative = parent ? parent+'/'+item.name : item.name;
      if (item.isDirectory()) {
        if (!ignoredSearchDirs.has(item.name.toLowerCase())) queue.push(relative);
        continue;
      }
      if (!item.isFile()) continue;
      if (mode === 'name') {
        if (relative.toLowerCase().includes(needle)) results.push({path:relative,line:1});
        continue;
      }
      let file;
      try { file = await readText(await workspacePath(cwd,relative)); } catch { skipped++; continue; }
      bytesRead += file.bytes;
      const lines = file.value.split(/\r\n|\r|\n/);
      for (let n = 0; n < lines.length; n++) {
        const column = lines[n].toLowerCase().indexOf(needle);
        if (column < 0) continue;
        const start = Math.max(0,column-45);
        results.push({path:relative,line:n+1,text:(start ? '…' : '')+lines[n].slice(start,start+180)});
        if (results.length >= 150) {limited = true; break;}
      }
      if (limited) break;
    }
  }
  return {results,limited,skipped};
}

function lineNumber(value) {
  if (value == null) return 1;
  if (!Number.isSafeInteger(value) || value < 1) throw new Error('请输入正整数行号。');
  return value;
}

async function preview(cwd,op) {
  const rich = op.type === 'preview';
  const requestedLine = lineNumber(op.line);
  const entry = await workspacePath(cwd,op.path,rich ? 'preview' : 'file');
  if (entry.stats.isDirectory()) return {kind:'directory',path:op.path};
  const name = path.basename(entry.filename);
  const format = path.extname(name).slice(1).toLowerCase();
  if (rich && isBinaryPreview(format)) {
    const {office,preview} = await previewBytes(name,await readChecked(entry,maxFileBytes));
    return office ? {kind:'office',path:op.path,name,format,office} : {path:op.path,...preview};
  }
  const {value} = await readText(entry);
  const lines = value.split(/\r\n|\r|\n/);
  const line = Math.min(lines.length,requestedLine);
  const start = Math.floor((line-1)/pageLines)*pageLines;
  const page = {path:op.path,total:lines.length,line,first:start+1,lines:lines.slice(start,start+pageLines)
    .map(text => text.length > maxLineWidth ? text.slice(0,maxLineWidth)+'…' : text)};
  if (!rich) return page;
  // Keep source paging and line jumps available even when rendering is too costly.
  if (renderedText.has(format) && Buffer.byteLength(value) <= maxTextBytes) page.text = value;
  return {kind:'text',format,...page};
}

function officeChoices(platform,env,home,extension) {
  const format = {
    docx:['Word','WINWORD','Pages'],xlsx:['Excel','EXCEL','Numbers'],pptx:['PowerPoint','POWERPNT','Keynote'],
  }[extension];
  if (!format) return [];
  const [product,exe,alternative] = format;
  if (platform === 'darwin') {
    const apps = ['Microsoft '+product,alternative,'LibreOffice'];
    if (extension === 'docx') apps.push('TextEdit');
    return apps.map(app=>[app,app,['/Applications',path.join(home,'Applications'),'/System/Applications']
      .map(dir=>path.join(dir,app+'.app'))]);
  }
  if (platform !== 'win32') return [];
  const roots = [env.ProgramFiles,env['ProgramFiles(x86)']].filter(root=>root && path.isAbsolute(root));
  return [
    ['office','Microsoft '+product,roots.flatMap(root=>['root',''].map(dir=>path.join(root,'Microsoft Office',dir,'Office16',exe+'.EXE')))],
    ['libreoffice','LibreOffice',roots.map(root=>path.join(root,'LibreOffice','program','soffice.exe'))],
  ];
}

function editorChoices(platform,env,home) {
  if (platform === 'darwin') {
    const roots = ['/Applications',path.join(home,'Applications')];
    return [
      ['cursor','Cursor',roots.map(dir => path.join(dir,'Cursor.app'))],
      ['vscode','Visual Studio Code',roots.map(dir => path.join(dir,'Visual Studio Code.app'))],
      ['textedit','TextEdit',['/System/Applications/TextEdit.app','/Applications/TextEdit.app']],
    ];
  }
  if (platform !== 'win32') return [];
  const roots = [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA,'Programs'),
    env.ProgramFiles,env['ProgramFiles(x86)']].filter(root=>root && path.isAbsolute(root));
  const editorDirs = roots.map(root => path.join(root,'Microsoft VS Code'));
  // VS Code's installer also adds its bin directory to PATH on custom drives.
  for (const entry of (env.PATH || '').split(path.delimiter)) {
    const dir = entry.replace(/^"|"$/g,'');
    if (path.isAbsolute(dir) && path.basename(dir).toLowerCase() === 'bin' &&
        path.basename(path.dirname(dir)).toLowerCase() === 'microsoft vs code') editorDirs.push(path.dirname(dir));
  }
  return [
    ['cursor','Cursor',roots.map(root => path.join(root,'cursor','Cursor.exe'))],
    ['vscode','Visual Studio Code',editorDirs.map(dir => path.join(dir,'Code.exe'))],
    ['notepadpp','Notepad++',roots.map(root => path.join(root,'Notepad++','notepad++.exe'))],
    ['notepad','记事本',env.SystemRoot ? [path.join(env.SystemRoot,'System32','notepad.exe')] : []],
  ];
}

async function availableEditors(extension) {
  const home = require('node:os').homedir();
  const choices = extension ? officeChoices(process.platform,process.env,home,extension) :
    editorChoices(process.platform,process.env,home);
  const installed = [];
  for (const [id,name,filenames] of choices) {
    for (const filename of new Set(filenames)) {
      const stat = await fs.lstat(filename).catch(()=>null);
      if (process.platform === 'darwin' ? !stat?.isDirectory() : !stat?.isFile()) continue;
      installed.push({id,name,filename}); break;
    }
  }
  return installed;
}

function editorCommand(editor,filename,line) {
  if (editor.filename.endsWith('.app')) return ['/usr/bin/open',['-a',editor.filename,filename]];
  const args = line && ['vscode','cursor'].includes(editor.id) ? ['--reuse-window','--goto',filename+':'+line+':1'] :
    line && editor.id === 'notepadpp' ? ['-n'+line,filename] : [filename];
  return [editor.filename,args];
}

async function openEditor(editor,filename,line) {
  const [executable,args] = editorCommand(editor,filename,line);
  await new Promise((resolve,reject) => {
    const child = spawn(executable,args,{cwd:path.dirname(executable),shell:false,detached:true,stdio:'ignore'});
    child.once('error',reject);
    child.once('spawn',() => {child.unref(); resolve();});
  });
}

async function runFileAction(cwd,op) {
  switch (op?.type) {
    case 'info': {
      await workspacePath(cwd,'','directory');
      return {cwd,editors:(await availableEditors()).map(({id,name}) => ({id,name}))};
    }
    case 'list': return list(cwd,op.path ?? '',op.offset);
    case 'search': return search(cwd,op);
    case 'read':
    case 'preview': return preview(cwd,op);
    case 'editor': {
      const {filename} = await workspacePath(cwd,op.path);
      const editor = (await availableEditors()).find(entry => entry.id === op.editor);
      if (!editor) throw new Error('此编辑器未安装，或其安装位置已变更。');
      await openEditor(editor,filename,lineNumber(op.line));
      return {opened:true};
    }
    default: throw new Error('未知的文件操作。');
  }
}

module.exports = {runFileAction,workspacePath,availableEditors,openEditor,editorChoices,officeChoices,editorCommand};
