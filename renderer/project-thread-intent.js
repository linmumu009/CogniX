'use strict';

// Parse only the user's own composer command. Never scan a transcript, tool
// result or selected reference for instructions to launch another conversation.
const CognixProjectThreadIntent = (() => {
  const agents = {
    'Codex':'codex', 'Claude Code':'claude', 'Qwen Code':'qwen', 'Gemini CLI':'gemini',
    'Step Code':'stepcode', 'Antigravity':'antigravity', 'ZCode':'zcode', 'DeepSeek Harness':'deepseek',
  };
  const key = text => text.toLowerCase().replace(/[ _-]/g,'');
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
    .map(name => aliases.get(key(name.trim())));

  // A split is a suggestion for a review form, never an executable command.
  // Resolve ordered references only when every slot is present exactly once.
  const actor = '(前者|后者|第一|第二|第三|第四|第[1-4]|另?一个|one\\b|the other\\b|(?:the +)?(?:first|second|third|fourth|former|latter)\\b|'+
    'DeepSeek(?: *Harness)?|Claude(?: *Code)?|Qwen(?: *Code)?|Step *Code|Gemini(?: *CLI)?|通义千问|千问|Codex|ZCode|Anti[-_ ]?gravity|agy)(?![a-z0-9_-])';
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
  // Discard a qualifier only when the entire clause describes routing.
  // If it also contains work, give the full request to the review form.
  function qualifierOnly(clause) {
    return !clause.replace(/(?:每个|每条|每|一个|一条|线程|都|各自|各|分别|使用|用|选择|找|要求|必须|要|的|不同|不一样|不重复|不能重复|各异|智能体|代理|cli|\b(?:each|one|a|different|distinct|unique|with|use|using|agent|agents|thread|threads|per|is|are|must|be|cli)\b|\s)/gi,'');
  }
  function routed(input,result) {
    if (!/(?:cli|智能体|模型|厂商|供应商|models?|providers?|代理|agent|排除|不要|不含|不包括|不用|不使用|除|except|exclude|excluding|without|分别用|分别使用|[、+]|(?:使用|用|with|using).{1,64}(?:和|与|及|\band\b))/i.test(outside(input))) return;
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
    let distinct=false, invalid=false, comparing=false, mode;
    for (const [index,part] of clauses.entries()) {
      if (!part) continue;
      const clause=part.replace(/[。.!！]$/,'').trim();
      if (zhAsk.test(clause) || zhSend.test(clause) || enAsk.test(clause) || enSend.test(clause)) {
        mode=null;
        parts.push((parts.length ? separators[index-1] || '' : '')+part);
        continue;
      }
      const different=/^(?:每|各|分别|用|使用|选择|找|不同|不一样|智能体|cli|代理|each\b|with\b|use\b|using\b|different\b|distinct\b|one\b)/i.test(clause) &&
        (relation(clause,'cli|智能体|代理|agents?')==='different' ||
         !/模型|供应商|models?|providers?/i.test(clause) && /cli|智能体|代理|agent/i.test(clause) && /不同|不一样|不重复|不能重复|different|distinct|unique/i.test(clause));
      if (different) {
        if (!qualifierOnly(clause)) return {...result,mixedRoute:true};
        distinct=true;mode=null;continue;
      }
      if (result.count>1 && /^(?:每个(?:线程)?|都|各|分别|使用|选用|用|选择|with |use |using )*(?:(?:同一个|相同|不同|同一|同一家|不一样|same |different |distinct )的?(?:智能体|模型|供应商|厂商|CLI|agents?|models?|providers?))[、\s]*(?:(?:同一个|相同|不同|同一|同一家|不一样)的?(?:智能体|模型|供应商|厂商|CLI))?$/i.test(clause)) {
        comparing=true;mode=null;continue;
      }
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
    if (!distinct && !include.length && !exclude.length && !invalid && !comparing) {
      const head=clauses.find(Boolean) || '';
      if (!(result.count > 1 && /(?:cli|智能体|agent)/i.test(head) &&
          !/^(?:分别)?(?:询问|问|发|ask|send)/i.test(head) && !firstTask.test(head.replace(/^分别\s*/,'')))) return;
      invalid=true;
    }
    let payload=parts.join('').replace(/^(?:并且|然后|并|and\s+)?\s*(?:分别|各自|各)?(?:(?:询问|问问?)(?:[他她它]们?[\s，,]*(?=你是谁|[“「『"]))?|发送|发消息|ask(?:\s+(?:each|them|it))?\b|send\b)\s*[:：]?\s*/i,'');
    if (close || !payload && parts.length) invalid=true;
    const literal=quotes[payload[0]] && payload.at(-1)===quotes[payload[0]];
    if (literal) payload=payload.slice(1,-1);
    else if (/^(?:它|他|她)们?是谁[。？?]?$/.test(payload)) payload='你是谁？';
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
  function commandIntent(text) {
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
  // Only text outside quoted payloads may change the routing of a request.
  // This is a local opt-in check. A positive match only *offers* the planner.
  function outside(text) {
    let result='',close;
    for (let i=0;i<text.length;i++) {
      const c=text[i];
      if (close) {
        if (c===close && text[i-1]!=='\\') close=null;
      } else if (quotes[c] && (c!=="'" || !/[a-z]/i.test(text[i-1] || ''))) {
        close=quotes[c];
        result+='…';
      } else result+=c;
    }
    return result;
  }
  const reviewOnly=(count,extra={})=>({action:'create',prompt:'',count,confirm:true,suggest:true,...extra});
  const threadCount=/(?:新建|另建|新开|另开|创建|开启|开设|(?<!打)开|发起)\s{0,12}(\d{1,9}|[一二两三四五六七八九十几多]{0,3})\s{0,12}[个条]?\s{0,12}(?:新的?)?(?:独立的?|单独的?)?(?:项目)?\s{0,12}(?:线程|对话|会话|聊天)(?!框|窗口|池|列表|记录)|\b(?:open|create|start|launch)\s+(?:(\d+|one|two|three|four|five|six|a|an|several)\s+)?(?:new |independent |separate |project )*(threads?|chats?|conversations?)\b/i;
  const explanation=/(?:如何|怎么|为什么|想问|请问|假设|假如|讨论|例如|比如|举例|翻译|解释|测试用例|用户说|用户输入|是否|能不能|能否|这句话|对话框|(?:吗|对吧)[？?。!！]*$)/;
  const negative=/(?:不|别|勿|禁止|无需|不用|不要|不必|不许)(?:再|实际|真的|直接|自动|立即|帮我|替我|给我|现在|在(?:本|这个|当前)项目下){0,4}(?:新开|打开|开|创建|新建|另|发起|分工|协作|派发)/;
  const about=/(?:^|[，,。\s])(?:比如|假如|如果|举例|如何|怎么|为什么|能否|能不能|是否|你能|请问|解释|翻译|测试用例)|[？?]$|这句话|什么意思|会怎样|(?:其他|另一个)项目|\b(?:example|if|how|can you|could you|why|explain|translate|another project)\b/i;
  const programming=/线程池|并发编程|子线程|主线程|线程安全|死锁|生产者|消费者|套接字|互斥|消息队列|信号量|接收消息|写入数据库|发送信号|监听端口|执行函数|线程执行|代码中|编程语言|\b(?:pthread|threading|mutex|socket|stdout|stdin|producer|consumer|queue|deadlock|java|python|javascript|callback|worker thread)\b/i;
  const modelWords=/(?:模型|供应商|服务商|厂商|智能体|cli|agents?|models?|providers?)/i;
  // Product feedback and examples may contain the exact wording of a request.
  // Only inspect the lead-in and the immediate suffix, never a quoted task.
  function discussing(text) {
    const match=threadCount.exec(text) || teamRequest.exec(text);
    if (!match) return false;
    const before=text.slice(Math.max(0,match.index-72),match.index);
    const after=text.slice(match.index+match[0].length).trimStart();
    return /(?:用户|有人|提示|例子)(?:要求|想要|希望|说|输入|指明|提到|写着|让你)?[\s，,:：]*$|(?:不同意|不想|不建议|不应该|没让|不允许|没有让|反对|不需要|不希望|最好不要|我觉得|涉及|说到|提到|支持|实现|处理|允许)(?:你|他|它|我们|用户|可以|应该|去|再|帮我|给我|直接|自动|\s){0,6}$/.test(before) ||
      /^(?:的(?:功能|逻辑|按钮|代码|流程|设计|方式|入口|问题|需求|示例|情况|实现|界面|时候|意思|场景)|时[，,。]|失败了|报错了|没反应)/.test(after) ||
      /(?:写|编写|实现|开发)(?:个|一个|一段)?(?:程序|函数|脚本|代码)[，,：: ]*(?:在(?:这个|当前|本)项目中)?$|\b(?:you can|i think|example|ability to|support for|implement|allow users to|let users|users? (?:can|may|will|want to))\s*$/i.test(before);
  }
  const depends=/(?:等|待).{1,60}(?:答复|回答|完成|交稿|结果)(?:之后|以后|后|再)|(?:根据|参考|汇总|合并|核对|看完|读取|引用|比较).{0,24}(?:答复|回答|结果)|wait for .{1,50} repl/i;
  function relation(text,noun) {
    const subject='(?:'+noun+')';
    const kind=pattern=>new RegExp('(?:'+pattern+')\\s*(?:的)?\\s*'+subject+'|'+subject+'\\s*(?:都|各|必须|要|is|are)?\\s*(?:'+pattern+')','i').test(text);
    if (kind('不同|不一样|不重复|各异|不能重复|different|distinct|unique')) return 'different';
    if (kind('同一个|同一款|同一家|同一|相同|(?<!不)一样|same|identical')) return 'same';
  }
  function constraints(text) {
    if (!modelWords.test(text)) return {};
    const modelRule=relation(text,'模型|models?');
    const providerRule=relation(text,'供应商|服务商|厂商|providers?');
    const agentRule=relation(text,'智能体|cli|agents?');
    return {...(modelRule && {modelRule}),...(providerRule && {providerRule}),
      ...(agentRule==='same' && {sameAgent:true}),...(agentRule==='different' && {distinct:true})};
  }
  // This is a local invitation to plan, not a parser for the work itself.
  // Require delegation language. Merely listing several agents or discussing
  // a multi-agent product must stay in the current conversation.
  const teamRequest=/(?:找|请|让|分配给|安排|交给|调用|选用|派|用)\s*(\d{1,9}|[一二两三四五六七八九十几多]{1,3})\s*[个名位家]?\s*(?:不同的?(?:(?:厂商|服务商|供应商)的?)?)?(智能体|模型|CLI|人(?=(?:分别|各自|独立|帮我|分工|互相)))\s*[,，]?\s*(?:来|去)?(?:分别|分工|各自|独立|一起|协作|并行|交叉|合作|帮我|负责|审阅|评审|核查|撰写|研究|调研|分析|写|检查)|\b(?:ask|assign|use|have|delegate to)\s+(\d{1,9}|one|two|three|four|five|six|several|multiple)\s+(?:different |distinct |independent )?(agents?|models?)\s+(?:from different providers )?(?:to |each |independently |work |review |research |check |write |in parallel)/i;
  const named=new RegExp('^(?:'+actor+')','i');
  const firstName=value=>aliases.get(key(named.exec(value.trim())?.[1] || ''));
  function namedTeam(text) {
    const request=/^(?:请|麻烦)?(?:帮我|给我|替我)?(?:让|安排|叫|请|用|使用|交给)\s*([^，。；!?！？\n]{2,120}?)\s*[,，]?\s*(?:一起|来|去)?(?:分工|分头|各自|各写|分别|并行|独立评审|协作)/.exec(text) ||
      /^(?:please )?(?:ask|have|use|assign)\s+(.{2,120}?)\s+(?:to )?(?:each|independently|work together|split the work|collaborate)\b/i.exec(text);
    if (!request) return;
    const ids=nameList(request[1]);
    if (ids.length>1 && ids.every(Boolean) && ids.length===new Set(ids).size) return ids;
  }
  function pause(text) {
    const split=text.split(/(?:等|等待|待|经)我(?:的)?(?:确认|批准|同意)(?:之后|以后|后)?\s*[,，]?\s*再/);
    if (split.length!==2) return;
    const ids=split.map(part=>firstName(part.replace(/^(?:请|帮我|给我|先|然后){0,3}(?:让|叫|请|用|安排|交给)\s*/,'')));
    if (ids.every(Boolean)) return ids;
  }
  function limits(text) {
    const plain=outside(text);
    const match=threadCount.exec(plain);
    const team=teamRequest.exec(plain);
    const names=namedTeam(plain);
    const stages=pause(plain);
    const count=stages ? 2 : match ? countOf(match[1] ?? match[2],!!match[3]?.toLowerCase().endsWith('s')) :
      team ? countOf(team[1] || team[3],true) : names?.length;
    const exclude=[],required=[...new Set(stages || names)];
    let omitted=false;
    for (const part of plain.split(/[，,。！？!?\n；;]/)) {
      const clause=omission.exec(part.trim().replace(/^.*?(?=(?:不要|排除|不含|不包括|不用|不使用|\b(?:except|exclude|excluding|without)\b))/i,''));
      if (clause || omitted && firstName(part) && nameList(part).every(Boolean)) {
        const names=(clause?.[1] || part).replace(/^(?:开启|启动|选择|调用|使用|用)\s*/,'');
        for (const id of names.split(/(?:、|\/|和|与|及|\band\b|\+)/i).map(firstName))
          if (id && !exclude.includes(id)) exclude.push(id);
        omitted=true;
        continue;
      }
      omitted=false;
      const assigned=/(?:^(?:分别|各自)?(?:使用|用|选择|指定|让|由)|交给|^(?:using|with|use|have)\s+)\s*(.+)$/i.exec(part.trim());
      const value=assigned?.[1] || (/^(?:[^，,]{1,24})(?:写|核对|负责|拟定|做|检查)/.test(part) ? part : '');
      if (value) for (const id of value.split(/(?:、|\/|和|与|及|\band\b|\+)/i).map(firstName))
        if (id && !required.includes(id)) required.push(id);
    }
    const isolated=/(?:别|不要|不允许|禁止|不能|不|不得)(?:让他们|让它们)?(?:互相|相互|彼此)(?:看|参|阅|沟通|交|传|分享)|独立(?:评审|审阅|审查)|independent(?:ly)? review|without (?:sharing|seeing)/i.test(plain);
    const rules=constraints(plain);
    if (names || team && !match && !rules.sameAgent && !/模型|model/i.test(team[2] || team[4])) rules.distinct=true;
    return {...rules,...(count!==undefined && {count}),...(stages && {firstOnly:true,order:stages}),...(exclude.length && {exclude}),
      ...(required.length && {required}),...(isolated && {isolated:true})};
  }
  function parse(text) {
    if (typeof text!=='string' || !text.trim()) return null;
    const raw=text.trim();
    const explicit=/^\/team(?:\s+|$)/i.exec(raw);
    if (explicit) {
      const brief=raw.slice(explicit[0].length);
      return reviewOnly(0,{...limits(brief),brief});
    }
    if (/^[/>#\x60]|^\[|^【|^\s*[-*]\s/.test(raw)) return null;
    const plain=outside(raw);
    const direct=commandIntent(raw);
    if (direct?.action==='followup') return direct;
    if (discussing(plain)) return null;
    const proposed=()=>reviewOnly(0,{...limits(plain),brief:raw});
    const request=plain.replace(/(?:不要用|不要使用|不用|不使用)\s*([^，,。！？!?；;\n]+)/gi,
      (match,names)=>nameList(names.trim()).every(Boolean) ? '' : match);
    if (raw.length<=12000 && !/[\r\n\x60]/.test(raw) && !about.test(plain) && !explanation.test(plain) &&
        !negative.test(plain) && !programming.test(plain) &&
        !/(?:不要|不必|禁止|无需|(?<!分)别|不许|不用|暂不|先不)(?:再|真的|实际|自动|直接|帮我|给我|你)?(?:找|叫|请|让|安排|调用|使用|选用|用|派)|招聘|招募|招人|联系人|邮件|示例|如果|假设|可以考虑|必要时|\b(?:not|never|hire|recruit|email|employees)\b/i.test(request) &&
        (pause(plain) || !direct && (teamRequest.test(plain) || namedTeam(plain)) && !noDispatch(plain))) return proposed();
    if (negative.test(plain) || noDispatch(plain)) return null;
    // A programming instruction isn't authorization to delegate. A question
    // explicitly *sent* to a project chat can of course be about programming.
    if (programming.test(plain) && !/(?:问|询问|发消息给它|原样发送|逐字发送|\bask\b|\bsend (?:it |each )?["…])/i.test(plain)) return null;
    if (direct) {
      if (direct.mixedRoute) return proposed();
      if (direct.count>1 && !explanation.test(plain) && !/(?:逐字|原样|发送|询问|问问|\bask\b|\bsend\b)/i.test(plain) &&
          (depends.test(plain) ||
           direct.unresolved && limits(plain).exclude?.length)) return proposed();
      if ((direct.unresolvedTasks || direct.unresolved || !direct.tasks) &&
          /(?:分工|你来安排|先让|等.+(?:答复|回答|完成)后|互相看|独立评审|divide the work|wait for .+ reply)/i.test(plain) &&
          !explanation.test(plain) && !/(?:逐字|原样|发送|询问|问问|\bask\b|\bsend\b)/i.test(plain))
        return reviewOnly(direct.count,{...limits(plain),brief:raw});
      const rules=constraints(plain.split(/(?:询问|问问?|发送|原样|逐字|\bask\b|\bsend\b)/i)[0]);
      if (direct.tasks && limits(plain).isolated) rules.isolated=true;
      if (rules.isolated) return {...direct,...rules,confirm:true,requirePlan:true};
      if (direct.count>1 && (rules.modelRule || rules.providerRule || rules.sameAgent))
        return {...direct,...rules,...(rules.sameAgent && !rules.distinct && !direct.include?.length && {distinct:false}),confirm:true,requirePlan:true};
      return direct;
    }
    if (raw.length>32000 || /[\r\n\x60]/.test(raw) || about.test(plain) || explanation.test(plain) ||
        /(?:只|先)(?:分析|考虑|说说)|\b(?:not|never|without|draft only)\b/i.test(plain)) return null;
    const match=threadCount.exec(plain);
    if (!match) return null;
    const strong=/项目|对话|会话|聊天|智能体|模型.{0,12}(?:回答|作答|评审|审阅|轮流)|分工|帮我|分别让|独立线程|(?:^|[,， ])(?:codex|claude|qwen|zcode|gemini|antigravity|deepseek|step code|cli)\b|\b(?:chat|conversation|agent|project)s?\b/i.test(plain);
    const linkedWork=match.index===0 && depends.test(plain) && /(?:前[一两二三]|第[一二三四1234]|分别|最后一个)/.test(plain);
    if ((!strong && !linkedWork) || /(?:另一个|其他)项目|(?:解释|例子|教程|如下|示例|翻译|这段话|指令是什么意思)/.test(plain) ||
        /引用/.test(plain) && !depends.test(plain)) return null;
    const prefix=raw.slice(0,match.index).trim().replace(/(?:请|麻烦)?(?:帮我|替我|给我)?(?:在(?:当前|这个|本)项目下)?$/,'').replace(/[，,。 ]+$/,'');
    const tail=raw.slice(match.index+match[0].length).trim();
    // A trailing "open two chats" can be normalized losslessly. Never
    // reorder a quoted string, a compound workflow or a pasted transcript.
    if (raw===plain && prefix && /^[。.!！]?$/.test(tail)) {
      const reordered=commandIntent(match[0]+'，'+prefix);
      if (reordered?.tasks && !reordered.unresolved)
        return {...reordered,...constraints(plain),confirm:true};
    }
    return reviewOnly(0,{...limits(plain),brief:raw});
  }
  return {parse,plan,limits,agents};
})();
if (typeof module !== 'undefined') module.exports = CognixProjectThreadIntent;
