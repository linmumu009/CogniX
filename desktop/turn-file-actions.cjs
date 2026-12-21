'use strict';

const path = require('node:path');
const {availableEditors,openEditor} = require('./workspace-files.cjs');

// Renderer requests identify a persisted result, never a pathname or program.
// Resolve again when a native menu command is selected and after a save dialog.
async function resolveTurnFile(request,context) {
  const {shared,projects,workspace,reviews,artifacts,t} = context;
  const chat = (await shared.read()).chats.find(chat => chat.id === request.chatId);
  const reply = !chat?.sealed && chat?.messages?.find(m => m.id === request.replyId);
  const denied = () => new Error(t('无法核验本轮文件或工作目录。','The file or working folder could not be verified for this turn.'));
  if (!reply || reply.role !== 'assistant' || (chat.cwd || '') !== request.cwd ||
      (chat.projectId || null) !== request.projectId) throw denied();
  const cwd = await projects.runDirectory(chat,workspace);
  if (request.artifactId) {
    const file = reply.artifacts?.find(item => item.id === request.artifactId);
    if (!file) throw denied();
    const row = artifacts.lookup(file.id);
    if (!cwd || path.relative(cwd,row.cwd) || row.relative.split(path.sep).join('/') !== file.path) throw denied();
    return row;
  }
  if (!request.runId || reply.reviewId !== request.runId) throw denied();
  try {return await reviews.resolveFile(cwd,chat.id,request.runId,request.index);}
  catch {throw denied();}
}

function menuItems({t,canOpen,text,editors,platform,choose}) {
  const item = (label,action,editor) => ({label,click:()=>choose(action,editor)});
  const name = editor => editor.id === 'notepad' ? t('记事本','Notepad') : editor.name;
  const preferred = editors.find(editor=>editor.id === 'cursor') || editors.find(editor=>editor.id === 'vscode');
  return [
    ...(canOpen ? [item(t('打开文件','Open file'),'open')] : []),
    ...(preferred ? [item(t('在 '+name(preferred)+' 中打开','Open in '+name(preferred)),'editor',preferred)] : []),
    ...(editors.length ? [{label:t('打开方式','Open with'),submenu:editors.map(editor=>item(name(editor),'editor',editor))}] : []),
    ...(canOpen || editors.length ? [{type:'separator'}] : []),
    item(t('另存为…','Save as…'),'saveAs'),
    item(t('复制路径','Copy path'),'copyPath'),
    ...(text ? [item(t('复制文件内容','Copy file contents'),'copyText')] : []),
    item(platform === 'darwin' ? t('在 Finder 中显示','Show in Finder') :
      t('在资源管理器中显示','Show in File Explorer'),'reveal'),
  ];
}

async function turnFileAction(request,action,context,host) {
  const {artifacts,electron,entry,t} = context;
  const resolve = () => resolveTurnFile(request,context);
  const scoped = {...host,resolve,copy:value=>electron.clipboard.writeText(value)};
  if (action === 'preview') return artifacts.previewFile(await resolve());
  if (['open','saveAs','reveal'].includes(action)) return artifacts.act(request,action,scoped);
  if (action !== 'menu') throw new Error(t('未知的文件操作。','Unknown file action.'));
  const row = await resolve();
  const status = await artifacts.check(row);
  if (status.status !== 'available') throw new Error(t(status.note,'The original file is missing or has been replaced.'));
  const text = await artifacts.text(row,status).then(()=>true,()=>false);
  // Never pass a workspace/shortcut or arbitrary binary to an editor.
  const extension = path.extname(row.name).slice(1).toLowerCase();
  const editors = ['docx','pptx','xlsx'].includes(extension) ? await availableEditors(extension) :
    text && !/\.(?:code-workspace|lnk|url|webloc|app|exe|com|msi)$/i.test(row.name) ? await availableEditors() : [];
  const choose = (operation,editor) => {
    if (entry.win.isDestroyed()) return;
    artifacts.act(request,operation,{...scoped,editor:filename=>openEditor(editor,filename)}).catch(error=>{
      if (!entry.win.isDestroyed()) void electron.dialog.showMessageBox(entry.win,{type:'error',
        message:t('无法完成文件操作。','Could not complete the file action.'),detail:error.message});
    });
  };
  const template = menuItems({t,canOpen:status.canOpen,text,editors,platform:process.platform,choose});
  electron.Menu.buildFromTemplate(template).popup({window:entry.win});
  return true;
}

module.exports = {resolveTurnFile,turnFileAction,menuItems};
