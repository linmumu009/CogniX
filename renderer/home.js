'use strict';

window.CognixHome = (() => {
  const starters = {
    chat:[
      ['spark','梳理想法','Explore an idea','请帮我梳理一个想法。先问我目标和限制，再一起列出可以验证它的步骤。','Help me explore an idea. Ask about my goal and constraints, then suggest ways to test it.'],
      ['chat','起草消息','Draft a message','请帮我起草一条消息。先问收件人、目的和期望的语气。','Help me draft a message. Ask about the recipient, purpose, and tone first.'],
      ['list','制定计划','Make a plan','请帮我把任务拆成一份可执行的计划。先问我目标、截止时间和现有资源。','Help me make an actionable plan. Ask about the goal, deadline, and available resources first.'],
    ],
    work:[
      ['list','拆解项目里程碑','Plan milestones','请按目标、依赖和截止时间帮我拆解项目里程碑。先确认我们要交付什么。','Help me plan project milestones around goals, dependencies, and deadlines. First clarify the deliverable.'],
      ['library','整理项目资料','Organize project material','请帮我整理我提供的项目资料，提炼结论，并列出缺失的信息。','Help me organize the project material I provide. Summarize conclusions and identify missing information.'],
      ['chat','拟一份进度更新','Draft a progress update','请帮我拟一份简短的项目进度更新。先问已完成的事、风险和下一步。','Help me draft a short project progress update. Ask about completed work, risks, and next steps.'],
    ],
    codex:[
      ['code','理解代码','Understand code','请帮我了解现有代码。请先确认工作目录或我发来的代码材料。','Help me understand the existing code. First confirm the working directory or code material I provide.'],
      ['search','定位问题','Investigate an issue','请帮我定位一个代码问题。先问我预期行为、实际表现和复现步骤。','Help me investigate a code issue. Start by asking about the expected behavior, actual behavior, and reproduction steps.'],
      ['list','设计测试','Design tests','请帮我设计一组验证改动的测试。先确认要保留的行为和改动范围。','Help me design tests for a change. First confirm the expected behavior and scope.'],
    ],
  };
  const starterButtons = [...document.querySelectorAll('[data-starter]')];

  function sync(chat,scene,kind) {
    const compact = kind === 'quick' || kind === 'mini';
    const context = $('welcomeContext');
    context.hidden = Boolean(chat.messages.length) || compact || scene === 'chat';
    if (chat.messages.length) return;
    $('welcome').querySelector('h1').textContent = uiText(compact ? (kind === 'mini' ? 'Mini' : '快速提问') :
      scene === 'work' ? '接下来要推进什么？' : scene === 'codex' ? '要处理哪个代码问题？' : '今天想做点什么？');

    if (!context.hidden) {
      const project = projectFor(chat);
      const target = scene === 'work' ? $('openProjects') : $('pickFolder');
      const directory = chat.cwd || project?.directory;
      const label = scene === 'work' ? project?.name || uiText('项目与 Space') :
        directory ? directory.split(/[\\/]/).filter(Boolean).pop() : uiText('选择工作目录');
      const action = scene === 'work' ? uiText('选择项目','Choose a project') : uiText('选择工作目录','Choose working directory');
      context.querySelector('i').replaceChildren(CognixIcon(scene === 'work' ? 'layers' : 'folder'));
      context.querySelector('span').textContent = label;
      context.title = scene === 'codex' && directory ? directory : action;
      context.setAttribute('aria-label',label === action ? action : action + ' · ' + label);
      context.onclick = () => target.click();
    }

    (starters[scene] || starters.chat).forEach(([icon,zh,en,prompt,english],i) => {
      const button = starterButtons[i];
      button.querySelector('i').replaceChildren(CognixIcon(icon));
      button.querySelector('span').textContent = uiText(zh,en);
      button.dataset.prompt = uiText(prompt,english);
    });
  }

  function wire() {
    for (const button of starterButtons) button.onclick = () => {
      const prompt = $('prompt');
      const existing = prompt.value;
      const addition = existing.trim() ? '\n\n' + button.dataset.prompt : button.dataset.prompt;
      prompt.setRangeText(addition, existing.length, existing.length, 'end');
      prompt.dispatchEvent(new Event('input'));
      prompt.focus();
    };
  }

  return {sync,wire};
})();
