'use strict';

// Parse only the user's own composer command. Never scan a transcript, tool
// result or selected reference for instructions to launch another conversation.
const CognixProjectThreadIntent = (() => {
  const agents = {
    'Codex':'codex', 'Claude Code':'claude', 'Qwen Code':'qwen', 'Gemini CLI':'gemini',
    'Step Code':'stepcode', 'Antigravity':'antigravity', 'ZCode':'zcode', 'DeepSeek Harness':'deepseek',
  };
  const key = text => text.toLowerCase().replace(/ /g,'');
  const agentIds = new Map(Object.entries(agents).map(([name,id])=>[key(name),id]));
  const agentName = '('+Object.keys(agents).join('|').replace(/ /g,' *')+')';
  const zhAgent = new RegExp('^(?:用|使用|通过) *'+agentName+' *','i');
  const enAgent = new RegExp('^(?:with|using) +'+agentName+'\\b *','i');
  const zhCreate = new RegExp('^(?:新建|另建|创建|新开|另开|开启|开|发起) *'+
    '(?:(\\d{1,9}|[一二两三四五六七八九十几多]{1,3}) *)?(?:[个条] *)?'+
    '(?:(?:新的?|独立的?|单独的?) *){0,2}(?:'+agentName+' *)?(?:项目)?(?:子?线程|会话|对话|聊天) *','i');
  const enCreate = new RegExp('^(?:create|start|open) +'+
    '(?:(an?|one|two|three|four|five|six|seven|eight|nine|ten|multiple|several|\\d{1,9}) +)?'+
    '(?:(?:new|independent|separate|project) +){0,3}(?:'+agentName+' +)?((?:sub-?)?threads?|chats?|conversations?)\\b *','i');
  const zhProject = /^在(?:当前|本|这个|此|该|同一个)?项目(?:下|里|内|中)?[，, ]*/;
  const enProject = /^in (?:this|the (?:same|current)) project\b[, ]*/i;
  const zhLinked = /^(?:(?:继续|再)?(?:问问?|询问|追问)(?:一下|下)?|向|给)(?:刚才|刚刚|关联|之前)(?:新建|创建)?的?(?:那个|那条)?(?:(?:独立|单独)的?)?(?:子?线程|会话|对话|聊天)/;
  const enLinked = /^(?:ask|follow up (?:with|in)|send (?:a message )?to) the (?:linked|previous|newly created) (?:(?:independent|separate) )?(?:(?:sub-?)?thread|conversation|chat)\b */i;
  const zhAsk = /^(?:分别)?(?:询问|问一问|问问|问(?!题))(?:一下|下)?/;
  const zhSend = /^(?:分别|原样|逐字|只|仅|[给向](?:[他她它]们?|(?:这个|该|新)线程))*(?:发送|转发|发(?!起|布)|说(?!明))(?:给[他她它]们?)?(?:(?:以下|这条|一条)?(?:消息|内容))?(?:给[他她它]们?)?/;
  const enAsk = /^ask(?: (?:it|him|her|them|each))?\b/i;
  const enSend = /^(?:send|message|tell)(?: (?:it|him|her|them|each))?(?: (?:the following |this |a )?message)?(?: (?:exactly|verbatim|only))?\b/i;
  const zhWait = /^[，,。 ]*(?:然后|并)?等(?:待)?(?:他|她|它|对方|新线程)?(?:回答|回复|答复)(?:完)?(?:之后|以后|后)?(?:再)?(?:把(?:结果|回答|回复|答案))?(?:告诉我|转给我|发给我|汇报给我|转发给我|总结给我)[。！!]?$/;
  const enWait = /^[, .]*(?:and )?(?:then )?wait for (?:its |their |the |a )?(?:reply|response|answer)(?: and (?:tell me|report back|let me know))?[.!]?$/i;
  // Outside a quoted payload, these are instructions to the current chat.
  const noDispatch = text =>
    /先别|(?:不要|(?<!分)别|勿|不用|无需|不必|禁止|(?:先|暂时?|暂且|现在|还)不)(?:真的|实际|再|自动|直接|立即|马上)?(?:发|转发|建|新建|创建|执行|追问|询问|问)/.test(text) ||
    /(?:只|仅)(?:是|需|要)?(?:起草|写草稿|草稿)|(?:等待?|待|经)我(?:的)?(?:确认|同意|批准|允许)|算了|(?:^|[\s，,（(。；;—])(?:取消|撤回|作废)(?:发送|提问|操作)?[）)！!。.\s]*$/.test(text) ||
    /\b(?:do not|don['’]t|without (?:actually )?(?:sending|posting|asking|forwarding)|no need to (?:send|post|ask|forward))\b/i.test(text) ||
    /\b(?:draft only|just (?:a )?draft|cancel (?:this|that|it)|never ?mind|hold off|wait for my (?:approval|confirmation|permission|go-ahead))\b/i.test(text);
  const aboutFollowup = text =>
    /^[，, ]*(?:(?:的?时候?|[之以]?[前后])(?=[，,。？?为何怎可是否能要需会报出提没失败]|$)|的(?:方式|入口|功能|操作|意思))/.test(text) ||
    /^[，, ]*(?:需要|要不要|会|是否|为什么|为何|怎么|如何).{0,32}(?:授权|确认|批准|权限|扣费|收费|失败|报错)/.test(text) ||
    /^,? *(?:does (?:this|that|it) (?:require|need)|requires?) (?:user )?(?:approval|permission|confirmation)\b/i.test(text);
  const quotes = {'“':'”','‘':'’','「':'」','『':'』','"':'"',"'":"'"};
  const numbers = ['','one','two','three','four','five','six','seven','eight','nine','ten'];
  function countOf(word,plural) {
    if (!word) return plural ? 0 : 1;
    if (/^\d+$/.test(word)) return Number(word);
    if (/^an?$/i.test(word)) return 1;
    const english = numbers.indexOf(word.toLowerCase());
    if (english > 0) return english;
    const digit = x => x.length === 1 ? '一二三四五六七八九'.indexOf(x)+1 : 0;
    if (word === '两') return 2;
    const tens = /^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/.exec(word);
    return tens ? (digit(tens[1]) || 1)*10 + digit(tens[2]) : digit(word);
  }

  // Only parse routing clauses in an explicit request to create a conversation.
  // Quoted payloads (including agent names or exclusions) stay literal.
  const aliases = new Map([...agentIds,...Object.values(agents).map(id => [id,id]),
    ['deepseekharness','deepseek'],['千问','qwen'],['通义千问','qwen'],['agy','antigravity']]);
  const nameList = value => value.split(/\s*(?:、|\/|和|与|及|\band\b|\+)\s*/i)
    .map(name => aliases.get(key(name.trim()).replace(/[-_]/g,'')));

  // A split is a suggestion for a review form, never an executable command.
  // Resolve ordered references only when every slot is present exactly once.
  const actor = '(前者|后者|第一|第二|第三|第四|第[1-4]|另?一个|one\\b|the other\\b|(?:the +)?(?:first|second|third|fourth|former|latter)\\b|'+
    'DeepSeek(?: *Harness)?|Claude(?: *Code)?|Qwen(?: *Code)?|Step *Code|Gemini(?: *CLI)?|通义千问|千问|Codex|ZCode|Antigravity|agy)(?![a-z0-9_-])';
  const taskPrefix = '(?:(?:让|请|由|给|安排|使用|用|ask +|have +|use +)\\s*)?'+actor+
    '(?:个|条)?(?:线程|对话|智能体| +thread\\b)?\\s*(?:来?负责|来|to\\b)?\\s*[:：]?\\s*';
  const firstTask = new RegExp('^'+taskPrefix,'i');
  const ordered = ['第一','第二','第三','第四','first','second','third','fourth'];
  function divided(result,value) {
    const {count,include=[],exclude=[]}=result;
    if (count<2 || count>4 || result.unresolved || !value || value.length>128000) return;
    const body=value.trim().replace(/^[。.，,;；：:\s]+/,'');
    const raw=body.replace(/^(?:分别|分工|各自|respectively\b)\s*[:：]?\s*/i,'');
    const ambiguous={...result,confirm:true,prompt:'',split:true,unresolvedTasks:true};
    if (!firstTask.test(raw)) {
      if (/^(?:分别|分工|各自)/.test(body) && !/^(?:询问|问|发送|发消息|说|用|使用)/.test(raw))
        return ambiguous;
      return;
    }
    // An unqualified "one ... the other ..." can describe programming
    // threads. Leave those requests to the active agent.
    if (/^(?:一个|one\b)/i.test(raw) && /进程|线程池|生产者|消费者|互斥|信号量|套接字|消息队列|\b(?:socket|mutex|pthread|queue|semaphore|producer|consumer)\b/i.test(raw))
      return;
    const parts=[],names=Array(count).fill(null),tasks=Array(count).fill(null);
    // Quoted text stays together, including phrases that look like other roles.
    let start=0,close;
    for (let i=0;i<raw.length;i++) {
      if (close) {if (raw[i]===close) close=undefined;continue;}
      if (quotes[raw[i]] && (raw[i]!=="'" || !/[a-z]/i.test(raw[i-1] || ''))) {close=quotes[raw[i]];continue;}
      const sep=/[，,;；、。\n]/.test(raw[i]) ? 1 :
        raw[i]===' ' && /^ and /i.test(raw.slice(i,i+5)) ? 5 : 0;
      if (sep && i>start && firstTask.test(raw.slice(i+sep).trimStart().replace(/^and +/i,''))) {
        parts.push(raw.slice(start,i).trim());
        start=i+sep;
        if (parts.length>4) break;
      }
    }
    parts.push(raw.slice(start).trim());
    if (parts.length===1 && !/^(?:分别|分工|前者|后者|第[一二三四1-4]|让|(?:ask |have )?(?:the )?(?:first|second|former|latter)\b)/i.test(body)) return;
    if (parts.length!==count || close) return ambiguous;
    for (const [position,part] of parts.entries()) {
      const chunk=part.replace(/^and +/i,'');
      const match=firstTask.exec(chunk);
      if (!match) return ambiguous;
      const token=match[1].toLowerCase().replace(/^the +/,'');
      let id=aliases.get(key(token));
      let prompt=chunk.slice(match[0].length).trim();
      let index;
      if (id) {
        index=include.length ? include.indexOf(id) : position;
      } else if (/^(一个|另一个|one|other)$/.test(token)) {
        if (count!==2 || /^(另一个|other)$/.test(token) && !position) return ambiguous;
        index=position;
      } else if (/^(前者|后者|former|latter)$/.test(token)) {
        if (count!==2) return ambiguous;
        index=/^(前者|former)$/.test(token) ? 0 : 1;
      } else index=/^第[1-4]$/.test(token) ? Number(token[1])-1 : ordered.indexOf(token)%4;
      // "第二条让 Claude Code 核数" binds Claude to slot two even if
      // mentioned first. A conflicting or partial roster needs review.
      if (!id) {
        const nested=firstTask.exec(prompt);
        if (nested && aliases.has(key(nested[1]))) {
          id=aliases.get(key(nested[1]));
          prompt=prompt.slice(nested[0].length).trim();
        } else if (/^(?:让|请|由|安排|ask |have )\s*[a-z][\w.-]+/i.test(prompt)) return ambiguous;
      }
      if (id && (exclude.includes(id) || names.includes(id) || include.length && include[index]!==id)) return ambiguous;
      if (index<0 || index>=count || tasks[index] || !prompt) return ambiguous;
      names[index]=id;
      tasks[index]={prompt:quotes[prompt[0]] && quotes[prompt[0]]===prompt.at(-1) ? prompt.slice(1,-1) : prompt};
    }
    if (names.some(Boolean) && !names.every(Boolean) && include.length!==count) return ambiguous;
    return {...result,confirm:true,prompt:'',split:true,tasks,
      ...(names.some(Boolean) && {include:include.length ? include : names,distinct:true})};
  }
  const omission=/^(?:但)?(?:不要(?:用|使用)?|排除|不含|不包括|不用|不使用|除了?|except\b|exclude\b|excluding\b|without\b)\s*(.+?)(?:以外|之外)?$/i;
  function routed(input,result) {
    if (!/(?:cli|智能体|代理|agent|排除|不要|不含|不包括|不用|不使用|除|except|exclude|excluding|without|分别用|分别使用|[、+]|(?:使用|用|with|using).{1,64}(?:和|与|及|\band\b))/i.test(input)) return;
    const clauses = [],separators=[];
    let start=0, close;
    for (let i=0;i<input.length;i++) {
      if (close) {if (input[i] === close) close=undefined;continue;}
      if (quotes[input[i]] && (input[i]!=="'" || !/[a-z]/i.test(input[i-1] || ''))) close=quotes[input[i]];
      else if (/[，,；;]/.test(input[i]) || /[。！!.？?\s]/.test(input[i]) &&
        /^(?:但)?(?:不要|排除|不含|不包括|不用|不使用|除|except\b|exclude\b|excluding\b|without\b)/i.test(input.slice(i+1,i+32).trimStart())) {
        clauses.push(input.slice(start,i).trim());
        separators.push(input[i]+(/^\s*/.exec(input.slice(i+1))[0]));
        start=i+1;
      }
    }
    clauses.push(input.slice(start).trim());
    const include=[],exclude=[],parts=[];
    let distinct=false, invalid=false, mode;
    for (const [index,part] of clauses.entries()) {
      if (!part) continue;
      const clause=part.replace(/[。.!！]$/,'').trim();
      const different=/^(?:每|各|分别|用|使用|选择|不同|不一样|智能体|cli|代理|each\b|with\b|use\b|using\b|different\b|distinct\b|one\b)/i.test(clause) &&
        /cli|智能体|代理|agent/i.test(clause) && /不同|不一样|不重复|不能重复|different|distinct|unique/i.test(clause);
      if (different) {distinct=true;mode=null;continue;}
      const omit=omission.exec(clause);
      const use=/^(?:(?:分别|各自)?(?:使用|用|选择|指定)|(?:using|with|use)\s+)\s*(.+)$/i.exec(clause);
      const names=nameList((omit || use)?.[1] || clause);
      // “用 Codex 写提纲” assigns a brief. “用 Codex 和 Claude” names
      // a roster. Neither is permission to run a partially recognized team.
      if (use && !names.every(Boolean) && firstTask.test(use[1]) && !/[、+和与及/]|\band\b/i.test(use[1])) {
        mode=null;
        parts.push((parts.length ? separators[index-1] || '' : '')+part);
        continue;
      }
      if (omit || use || (mode || names.length>1) && names.every(Boolean)) {
        if (omit) mode=exclude;
        else if (use || !mode) mode=include;
        if (omit && names.every(id=>!id) && parts.length && !/^(?:[a-z\d_ -]+|千问)$/i.test(omit[1])) {
          // A constraint on the task, e.g. “不要改文件”, belongs to the message.
          mode=null;
          parts.push((separators[index-1] || '')+part);
          continue;
        }
        if (names.some(id=>!id)) invalid=true;
        else mode.push(...names);
        continue;
      }
      mode=null;
      parts.push((parts.length ? separators[index-1] || '' : '')+part);
    }
    if (!distinct && !include.length && !exclude.length && !invalid) {
      const head=clauses.find(Boolean) || '';
      if (!(result.count > 1 && /(?:cli|智能体|agent)/i.test(head) &&
          !/^(?:分别)?(?:询问|问|发|ask|send)/i.test(head) && !firstTask.test(head.replace(/^分别\s*/,'')))) return;
      invalid=true;
    }
    let payload=parts.join('').replace(/^(?:并且|然后|并|and\s+)?\s*(?:分别|各自|各)?(?:(?:询问|问问?)(?:[他她它]们?[\s，,]*(?=你是谁|[“「『"]))?|发送|发消息|ask(?:\s+(?:each|them|it))?\b|send\b)\s*[:：]?\s*/i,'');
    if (close || !payload && parts.length) invalid=true;
    const literal=quotes[payload[0]] && payload.at(-1)===quotes[payload[0]];
    if (literal) payload=payload.slice(1,-1);
    else if (/^(?:它|他|她)们?是谁[？?]?$/.test(payload)) payload='你是谁？';
    else if (/^who (?:they are|it is)[?]?$/i.test(payload)) payload='Who are you?';
    if (result.harness) include.unshift(result.harness);
    if (include.length>1 && result.count===0) result.count=include.length;
    if (include.length>result.count || include.length>1 && include.length!==result.count) invalid=true;
    const review={...result,confirm:true,prompt:invalid ? '' : payload,distinct:distinct || include.length>1,
      include,exclude,unresolved:invalid};
    return !literal && divided(review,payload) || review;
  }

  function plan(intent,choices) {
    const {include=[],exclude=[],count=1,distinct=false}=intent;
    const candidates=choices.filter(c=>!c.disabled && !exclude.includes(c.id)).map(c=>c.id);
    const requested=include.length ? include : intent.harness ? [intent.harness] : [];
    const ids=distinct ? [...requested,...candidates.filter(id=>!requested.includes(id))].slice(0,count) :
      Array.from({length:Math.min(count,4)},()=>requested[0] || candidates[0]);
    const valid=Number.isInteger(count) && count>=1 && count<=4 && !intent.unresolved &&
      requested.length<=count && ids.length===count && ids.every(id=>candidates.includes(id)) &&
      (!distinct || new Set(ids).size===count);
    return {ids,valid,available:candidates.length};
  }

  // A missing quantity (0) or a plural assignment must be resolved by the
  // user. Do not truncate a larger requested number to the local concurrency cap.
  function parse(text) {
    if (typeof text !== 'string') return null;
    let input=text.trim();
    const en=/^[a-z]/i.test(input);
    const project=en ? enProject : zhProject, agent=en ? enAgent : zhAgent;
    const wait=en ? enWait : zhWait;
    const result={action:'create',prompt:'',harness:null,count:1,confirm:true};
    let subthread=false;
    const done = (prompt,review=false) => ({...result,prompt,
      confirm:review || subthread || !prompt.trim() || result.count !== 1});
    function setAgent(name) {
      if (!name) return true;
      if (result.harness) return false;
      result.harness=agentIds.get(key(name));
      return true;
    }
    function modifiers() {
      input=input.replace(project,'');
      const match=agent.exec(input);
      if (match) {
        if (!setAgent(match[1])) return false;
        input=input.slice(match[0].length).replace(project,'');
      }
      return true;
    }
    input=input.replace(en ? /^please +/i : /^(?:请|麻烦)?(?:帮我|给我|替我)? */,'');
    // A list can precede the verb. Keep it out of the message, and let the
    // same review step check unknown names or a conflicting thread count.
    let prefix='';
    if (!en) {
      const leading=/^((?:分别)?(?:使用|用|选择)\s*[^，,；;。]{1,100}?)(?=(?:在(?:当前|这个|本|该|此)?项目(?:中|下|内|里)?)?(?:新建|创建|新开|另开|开|发起))/.exec(input.replace(project,''));
      if (leading && /[、+和与及/]/.test(leading[1])) {
        prefix=leading[1].trim()+'，';
        input=input.replace(project,'').slice(leading[0].length);
      }
    }
    const linked=(en ? enLinked : zhLinked).exec(input);
    if (!linked && !modifiers()) return null;
    const command=linked || (en ? enCreate : zhCreate).exec(input);
    if (!command) return null;
    // "Independent subthread" can also refer to a worker or an internal
    // agent task. Review creation and follow-up alike, never auto-dispatch.
    subthread=/(?:子线程|sub-?threads?) *$/i.test(command[0]);
    if (subthread && !/(?:独立|单独|\bindependent\b|\bseparate\b)/i.test(command[0])) return null;
    input=input.slice(command[0].length);
    let thread=false;
    if (linked) {
      result.action='followup';
      input=input.trimStart();
    } else {
      if (!setAgent(command[2])) return null;
      thread=/(?:线程|threads?) *$/i.test(command[0]);
      result.count=countOf(command[1],en && /s$/i.test(command[3]));
      const leadingList=/^(?:using|with)\s+[^,;\n]{1,100}\band\b(?!\s+(?:then\s+)?(?:ask|send|tell|message|wait|have)\b)/i.test(input.replace(project,''));
      if (en && leadingList) input=input.replace(project,'');
      else if (!modifiers()) return null;
      if (prefix) input=prefix+input;
      if (/^[。.!！]?$/.test(input)) return subthread ? null : done('');
      if (!subthread && !noDispatch(input)) {
        const assignment=routed(input,result) || divided(result,input);
        if (assignment) return assignment;
      }
    }
    const comma=/^[，,]/.test(input);
    input=input.replace(en ? /^,? *(?:and +)?(?:then +)?/i : /^[，, ]*(?:并且|并|然后|再)?(?:请)? */,'');
    // In “问问题时…” the second 问 belongs to 问题. Never strip it as 问问.
    if (!en && /^(?:分别)?问问题/.test(input)) return null;
    const ask=(en ? enAsk : zhAsk).exec(input);
    const send=ask ? null : (en ? enSend : zhSend).exec(input);
    if (subthread && !linked && !ask && !send) return null;
    if (linked && /^[给向]/.test(linked[0]) && !send) return null;
    if (ask || send) input=input.slice((ask || send)[0].length).trimStart();
    if (ask && !en && !/^[他她它]们?是谁/.test(input)) input=input.replace(/^[他她它]们? */,'');
    const delimited=/^[:：]/.test(input);
    if (!ask && !send && !linked && !delimited) return null;
    if (delimited) input=input.slice(1).trimStart();

    // A programming thread that sends a request, event or signal is not a chat.
    if (send && !delimited && /^(?:给|到|至|向|to\b)/i.test(input)) return null;
    const close=quotes[input[0]];
    const bareSend=send && !delimited && !close &&
      !/(?:原样|逐字|只|给|向|\b(?:exactly|verbatim|it|him|her|them|each|only)\b)/i.test(send[0]);
    if (bareSend && (!/(?:消息|\bmessage\b)/i.test(send[0]) ||
        /^(?:时|后|前|失败|成功|报错|为什么|为何|怎么|如何|(?:when|if|after|before|once|until|while)\b)/i.test(input))) return null;
    // A colon alone or a send without an addressee can describe a worker.
    // Leave technical questions in the composer and review ambiguous prose.
    const ambiguous=thread && !ask && !send || bareSend;
    if (ambiguous && !close && (/(?:进程|线程池|死锁|阻塞|定时|每隔|循环|信号量|队列|套接字|如何|怎么)/.test(input) ||
        /\b(?:socket|stdout|stdin|mutex|semaphore|deadlock|queue|pthread|how)\b/i.test(input))) return null;
    const end=close ? input.indexOf(close,1) : -1;
    const suffix=end>0 ? input.slice(end+1).trim() : input;
    const implicit=linked && !comma && !delimited && !close;
    if (noDispatch(suffix) || (linked && (implicit || end>0) && aboutFollowup(suffix)) ||
        /(?:这句(?:话|命令|指令)|是什么意思|怎么实现|如何实现|(?:其他|另一个)项目|主线程|子线程)/.test(suffix) ||
        /\b(?:another project|what does this|how to implement|main thread|worker thread)\b/i.test(suffix)) return null;
    if (end>0 && (/^[。.!！]?$/.test(suffix) || wait.test(suffix))) return done(input.slice(1,end),ambiguous);
    if (close) return done(input,true);
    if (!ask && !send && !linked && /[(){};\x60]|^执行代码/.test(input)) return null;
    if ((ask || /^ask /i.test(linked?.[0])) && !delimited) {
      const identity=(en ? /^who (?:it|he|she|they) (?:is|are)\b/i : /^[他她它]们?是谁/).exec(input);
      if (identity) {
        const tail=input.slice(identity[0].length).trim();
        if (/^[？?。.!！]?$/.test(tail) || wait.test(tail)) return done(en ? 'Who are you?' : '你是谁？');
        return done(input,true);
      }
    }
    // Unquoted compound commands may include instructions for the source.
    // Let the user review the complete remainder rather than invent a boundary.
    const aside=!delimited && /[（(—]|\bbut\b/i.test(input);
    return done(input, implicit || ambiguous || aside || /[\r\n]|[，,；;。!！?？].|然后|并且|等待|再把|是对的吗|这样可以吗|\band (?:then|wait|send)\b/i.test(input));
  }
  return {parse,plan};
})();
if (typeof module !== 'undefined') module.exports = CognixProjectThreadIntent;
