'use strict';

// Keep in-progress answers on the active card, never in conversation drafts or history.
const CognixRequestQuestions = (() => {
  function render({item,prefill,card,header,title,body,actions,submit}) {
    const {questions} = item;
    const count = element('span');
    title.append(CognixIcon('chat'),count);
    const fold = iconButton('x','','request-close',() => collapse(!body.hidden));
    function collapse(hidden) {
      body.hidden = actions.hidden = hidden;
      const label = hidden ? uiText('展开问题','Show question') : uiText('收起问题','Collapse question');
      fold.title = label;fold.setAttribute('aria-label',label);
      fold.setAttribute('aria-expanded',String(!hidden));
      fold.replaceChildren(CognixIcon(hidden ? 'chevron-down' : 'x'));
    }
    header.append(fold);collapse(false);
    if (item.decisions.includes('deny')) {
      const decline = button(uiText('拒绝','Decline'),'request-action',() => submit('deny'));
      decline.dataset.decision = 'deny';
      actions.append(decline);
    }
    const canSkip = item.decisions.includes('cancel');
    if (canSkip) {
      const skip = button(uiText('跳过','Skip'),'request-action',() => submit('cancel'));
      skip.dataset.decision = 'cancel';
      if (questions.length > 1) skip.textContent = uiText('全部跳过','Skip all');
      actions.append(skip);
    }
    if (item.requiresPrefill && !prefill) {
      count.textContent = uiText('问题','Question');
      body.append(element('p','request-prompt',uiText('请在发起本轮的窗口查看并编辑原文。','Review the original text in the window that started this run.')));
      return;
    }

    let index = 0;
    const back = button(uiText('上一题','Back'),'request-action',() => show(index-1,true));
    const send = button('','request-action',() => {
      if (send.disabled) return;
      if (index < questions.length-1) return show(index+1,true);
      submit('answer',Object.fromEntries(pages.map(page => [page.id,page.value()])));
    });
    send.dataset.decision = 'answer';
    actions.prepend(back);actions.append(send);
    const pages = questions.map(q => {
      const page = element('div','request-question');
      const prompt = [q.header && q.header !== q.question && !item.extensionMethod && q.header,q.question || q.header]
        .filter(Boolean).join(' · ');
      page.append(element('p','request-prompt',prompt+(q.multiSelect ? uiText('（可多选）',' (Select all that apply)') : '')));
      body.append(page);
      let input;
      const selected = new Set();
      const choices = [];
      function choose(choice) {
        if (!q.multiSelect) {
          if (q.optional && selected.has(choice)) choice = undefined;
          selected.clear();
        }
        if (choice) {
          if (selected.has(choice)) selected.delete(choice);
          else selected.add(choice);
        }
        for (const row of choices) row.button.setAttribute('aria-pressed',String(selected.has(row)));
        if (choice && input && !q.multiSelect) input.value = '';
        update();
      }
      if (!q.isSecret) for (const [i,option] of (q.options || []).entries()) {
        const row = button('','request-choice',() => choose(choice));
        const choice = {button:row,value:option.label};
        choices.push(choice);
        row.setAttribute('aria-pressed','false');
        const text = element('span','',option.label);
        if (option.description) text.append(element('small','',option.description));
        row.append(element('kbd','',String(i+1)),text,CognixIcon('check'));
        page.append(row);
      }
      if (!choices.length || q.isOther) {
        const field = element('label','request-answer');
        field.append(CognixIcon(q.isSecret ? 'lock' : 'edit'));
        input = element(q.multiline && !q.isSecret ? 'textarea' : 'input');
        if (input.tagName === 'INPUT') input.type = q.isSecret ? 'password' : 'text';
        else input.rows = 3;
        input.setAttribute('aria-label',q.question || q.header);
        input.maxLength = item.extensionMethod ? 32000 : 4000;
        input.autocomplete = 'off';
        input.placeholder = q.placeholder || (choices.length ? uiText('或自行撰写回复','Or write your own reply') : uiText('输入回复','Write a reply'));
        if (prefill && Object.hasOwn(prefill,q.id)) input.value = prefill[q.id];
        input.oninput = () => choose(undefined);
        input.onkeydown = event => {
          if (event.key === 'Enter' && !event.isComposing && !event.repeat && !q.multiline) {
            event.preventDefault();send.click();
          }
        };
        field.append(input);actions.prepend(field);
      }
      return {id:q.id,page,choices,input,value() {
        const values = [...selected].map(choice => choice.value);
        if (!q.multiSelect) return values[0] ?? input?.value ?? '';
        if (input?.value.trim() && !values.includes(input.value)) values.push(input.value);
        return values;
      }};
    });
    function update() {
      const current = pages[index];
      const value = current.value();
      send.disabled = !questions[index].optional && !(Array.isArray(value) ? value.length : value.trim()) && !(item.extensionMethod && current.input);
    }
    function show(i,focus) {
      index = i;
      count.textContent = uiText('问题','Question')+(pages.length > 1 ? ' '+(i+1)+' / '+pages.length : '');
      pages.forEach(({page,input},j) => {
        page.hidden = j !== i;
        if (input) input.parentElement.hidden = page.hidden;
      });
      back.hidden = i === 0;
      send.textContent = i === pages.length-1 ? uiText('发送','Send') : uiText('下一题','Next');
      update();
      body.scrollTop = 0;
      if (focus) (pages[i].choices[0]?.button || pages[i].input).focus({preventScroll:true});
    }
    card.addEventListener('keydown',event => {
      if (body.hidden || event.isComposing || event.repeat || event.altKey || event.ctrlKey || event.metaKey ||
          event.target.matches('input,textarea') || !/^[1-9]$/.test(event.key)) return;
      const option = pages[index].choices[Number(event.key)-1]?.button;
      if (option) {event.preventDefault();option.focus();option.click();}
    });
    show(0,false);
  }
  return {render};
})();
