'use strict';

// Inherited credentials are unrelated to the route selected in CogniX.
// Inject only the selected provider's credentials *after* this boundary.
const credential = /(?:^|_)(?:API_?KEY|ACCESS_?KEY(?:_ID)?|PRIVATE_?KEY|AUTH_?TOKEN|ACCESS_?TOKEN|REFRESH_?TOKEN|SESSION_?TOKEN|BEARER|TOKEN|AUTHORIZATION|PASSWORD|PASSWD|SECRET(?:_ACCESS_KEY|_KEY)?|CREDENTIALS?)(?:_|$)|^(?:GH_TOKEN|GITHUB_PAT|SSH_AUTH_SOCK|NPM_CONFIG_USERCONFIG|AWS_PROFILE|NETRC)$/i;
function agentEnvironment(env) {
  return Object.fromEntries(Object.entries(env).filter(([name])=>
    !credential.test(name) && !/^COGNIX_(?:PROVIDER_|MODEL_)/i.test(name)));
}
function protectInherited(privacy,env) {
  for (const [key,value] of Object.entries(env)) {
    if (credential.test(key) && typeof value==='string' && value.length>=8 && value.length<=8192) privacy.remember(value);
  }
}

function checkRoster(group,items,enabled) {
  if (!enabled) throw new Error('项目线程协作已关闭，请在隐私与数据中开启。');
  const agents=group.targets.map(t=>t.harness);
  if (group.distinct && new Set(agents).size!==agents.length)
    throw new Error('请为每个线程选择不同的智能体。');
  for (const id of [group.sourceHarness,...agents]) {
    if (!id || !items.some(row=>row.id===id && row.available && row.cognixInstalled && row.update?.state!=='missing'))
      throw new Error('仅可使用已安装到 CogniX 的智能体。请重新检测安装和模型配置。');
  }
}

// This is a gate on explicit requests, not an OS sandbox for arbitrary programs.
const externalNames = 'cursor(?:-agent)?|opencode|aider|qoder(?:cli)?|copilot|windsurf|claude|codex|qwen|gemini|zcode|deepseek|stepcode|antigravity|agy';
const explicit=new RegExp('^(?:(?:请|麻烦)?(?:帮我|替我)?(?:使用|用|运行|调用|启动|让|打开|通过)\\s*|(?:please )?(?:use|run|call|open|launch|ask) +)((?:(?:本机|系统|外部|本地|外面)(?:安装)?的?\\s*|(?:local|system|external) +)?)('+externalNames+')(?![a-z0-9_-])','i');
function externalIntent(text) {
  const match=explicit.exec(String(text || '').trim());
  if (!match) return;
  if (!match[1] && !/^(cursor|opencode|aider|qoder|copilot|windsurf)/i.test(match[2])) return;
  return agentId(match[2].toLowerCase());
}
const agentCommand=new RegExp('(?:^|[;&|\\x60\\n\\\\/\\s"\\x27])('+externalNames+')(?:\\.(?:exe|cmd|bat|ps1))?(?=\\s|["\\x27,;|&)]|$)','ig');
const agentId=name=>name==='cursor-agent' ? 'cursor' : name;
function commandAgent(command) {
  // Only match the executable or the subject of a lookup, not ordinary
  // arguments such as "git show codex" and text being written to a file.
  const text=String(command || '').replace(/^.*?\b(?:pwsh|powershell|cmd|bash|zsh|sh)(?:\.exe)?["']?\s+.*?(?:-command|-lc|-c|\/c)\s+/i,'');
  const found=[];
  for (const m of text.matchAll(agentCommand)) {
    const start=m.index+m[0].indexOf(m[1]);
    let before=text.slice(0,start).split(/[;&|\x60\n]/).at(-1).trimStart().replace(/^["']\s*/,'');
    if (/[\\/]$/.test(before)) before=before.replace(/(?:^["']?|["'](?=[a-z]:|\/))[^\r\n"']*[\\/]$/i,match=>
      /^(?:[a-z]:|[~./\\]|["'])/i.test(match) || !/\s/.test(match) ? '' : match);
    before=before.trimEnd().replace(/["']$/,'').trimEnd();
    if (!before || /(?:^|\s)(?:where(?:\.exe)?|which|get-command(?: +-name)?|start-process(?: +-filepath)?|npx(?: +-y)?|exec|command -v|env|call|run|--harness)$/i.test(before))
      found.push(agentId(m[1].toLowerCase()));
  }
  return found;
}

function turnGuard({projectThreadTurn,externalAgent,english},stop) {
  const seen=new Set(),failures=[];
  function abort(zh,en) {stop(english ? en : zh);return true;}
  return event=>{
    const approval=event.type==='request' && event.kind==='approval';
    const tool=event.type==='step' && event.kind==='tool';
    const command=approval ? event.approval?.fields?.find(f=>f.kind==='command')?.text :
      tool && /^(执行命令|bash|shell|run_shell_command|commandExecution|terminal)$/i.test(event.title) ?
        event.detail?.split('\n')[0] : '';
    if (command && commandAgent(command).some(id=>projectThreadTurn || id!==externalAgent))
      return abort('已停止本轮。项目线程只使用 CogniX 管理的智能体，调用外部智能体请单独明确提出并确认。',
        'Turn stopped. Project threads use managed agents only. Request and confirm external agent use separately.');
    if (!tool || !event.id || !['done','error'].includes(event.status) || seen.has(event.id)) return false;
    seen.add(event.id);
    if (seen.size>256) seen.delete(seen.values().next().value);
    const detail=String(event.detail || '');
    const denied=event.status==='error' && /CreateProcessAsUserW failed:\s*5\b|拒绝访问|permission denied|access is denied|os error 5\b|operation not permitted/i.test(detail);
    // Some transports only identify the tool. In that case require
    // consecutive failures of that tool rather than guessing a command.
    const key=event.status==='error' && (detail.trim() || event.title) ?
      event.title+'\n'+detail.split('\n')[0].trim().slice(0,512) : null;
    failures.push({key,denied});
    if (failures.length>8) failures.shift();
    if (failures.filter(f=>f.denied).length>=3)
      return abort('连续遇到权限限制，已停止本轮。请检查命令和工作目录的权限，不会自动提高权限或改用外部 CLI。',
        'Repeated access denials. This turn stopped without elevating permissions or switching to an external CLI.');
    if (key && (detail.trim() ? failures : failures.slice(-3)).filter(f=>f.key===key).length>=3)
      return abort('同一操作反复失败，已停止本轮。请检查运行记录后重试。','The same operation failed repeatedly. Check the run log before retrying.');
    return false;
  };
}

module.exports={agentEnvironment,protectInherited,checkRoster,externalIntent,commandAgent,turnGuard};
