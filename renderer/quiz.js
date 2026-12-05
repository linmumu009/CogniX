'use strict';

(() => {
  const model = CognixQuizModel;
  const {maxFront,maxTitle,title:checkedTitle} = CognixFlashcardsModel;
  const {el,control,t,errorText,nameFrom,questionFrom,field,create} = CognixStudyDialog;
  const letters = 'ABCD';

  function open(data,editing) {
    const panel = create('quiz',data,renderRound);
    if (!panel) return;
    const {heading,status,body,change,focusCurrent} = panel;
    const edit = {title:data.title,questions:structuredClone(data.questions)};
    let submitted = null;

    function renderRound() {
      const {id,title,questions,round,conflict,existing} = panel.session;
      heading.textContent = title;status.textContent = '';
      body.dataset.stage = 'practice';
      body.replaceChildren();
      const index = round.answers.length;
      const question = questions[round.order[index]];
      const previous = round.order[index-1];
      if (submitted && (conflict || existing || submitted.index !== index-1 || submitted.id !== previous ||
        submitted.choice !== round.answers[index-1])) submitted = null;
      if (submitted) renderFeedback(questions[previous],round,index-1);
      else if (question) renderQuestion(question,round,index);
      else renderResults(questions,round);
      const tools = el('div','flashcards-tools study-footer');
      if (id) tools.append(el('span','flashcards-library-label',t('资料库 · 测验','Library · Quiz')));
      else tools.append(control(t('返回编辑','Edit questions'),() => {
        edit.title = title;edit.questions = structuredClone(questions);renderEditor();
      }),control(t('保存到资料库','Save to Library'),panel.save,true));
      body.append(tools);focusCurrent();
    }

    function questionProgress(round,index) {
      const total = round.order.length;
      return panel.progress(t('第 '+(index+1)+' / '+total+' 题','Question '+(index+1)+' of '+total),round.answers.length,total);
    }

    function optionContent(index,value) {
      const key = el('span','quiz-letter',letters[index]);
      key.setAttribute('aria-hidden','true');
      return [key,el('span','quiz-option-text',value)];
    }

    function renderQuestion(question,round,index) {
      const form = el('form','flashcards-editor');
      const group = el('fieldset','quiz-options');
      const prompt = el('legend','quiz-prompt',question.prompt);
      prompt.tabIndex = -1;prompt.dataset.focus = '';
      group.append(prompt);
      const submit = el('button','dialog-btn primary',t('提交答案','Submit answer'));
      submit.type = 'submit';submit.disabled = true;
      question.options.forEach((value,i) => {
        const label = el('label','quiz-option');
        const input = el('input');
        input.type = 'radio';input.name = 'choice';input.value = i;input.required = true;
        input.onchange = () => {submit.disabled = false;panel.resetClose();};
        label.append(...optionContent(i,value),input);group.append(label);
      });
      const tools = el('div','flashcards-tools study-actions');tools.append(submit);
      form.append(questionProgress(round,index),group,tools);
      form.onsubmit = event => {
        event.preventDefault();
        const selected = new FormData(form).get('choice');
        if (selected === null) return;
        const choice = Number(selected);
        submitted = {index,id:round.order[index],choice};
        change({...round,answers:[...round.answers,choice]});
      };
      body.append(form);
    }

    function renderFeedback(question,round,index) {
      const choice = round.answers[index];
      const right = choice === question.correct;
      const result = el('section','quiz-feedback');
      result.dataset.result = right ? 'correct' : 'incorrect';
      const title = el('h3','study-verdict',right ? t('答对了','Correct') : t('答错了','Incorrect'));
      title.prepend(CognixIcon(right ? 'check' : 'x'));
      title.tabIndex = -1;title.dataset.focus = '';
      result.append(title,el('p','quiz-prompt',question.prompt));

      const list = el('ul','quiz-reviewed');
      question.options.forEach((value,i) => {
        const row = el('li','quiz-option');
        row.append(...optionContent(i,value));
        if (i === question.correct) {
          row.dataset.result = 'correct';
          row.append(el('strong','study-verdict',t('正确答案','Correct answer')));
        } else if (i === choice) {
          row.dataset.result = 'incorrect';
          row.append(el('strong','study-verdict',t('你的选择','Your choice')));
        }
        list.append(row);
      });
      const done = round.answers.length === round.order.length;
      const actions = el('div','flashcards-tools study-actions');
      actions.append(control(done ? t('查看成绩','View score') : t('下一题','Next question'),() => {
        submitted = null;renderRound();
      },true));
      result.append(list,actions);
      body.append(questionProgress(round,index),result);
    }

    function renderResults(questions,round) {
      const marked = model.marked(questions,round);
      const correct = marked.filter(row => row.right).length;
      const summary = el('div','flashcards-summary');
      const title = el('h3','study-score',t('答对 '+correct+' / '+marked.length+' 题','Score: '+correct+' / '+marked.length));
      title.dataset.focus = '';title.tabIndex = -1;
      const actions = el('div','flashcards-tools');
      const missed = marked.filter(row => !row.right).map(row => row.id);
      if (missed.length) actions.append(control(t('只重做错题','Retry incorrect'),() =>
        change(model.newRound(questions.length,missed)),true));
      actions.append(control(t('重做全部','Retry all'),() => change(model.newRound(questions.length)),!missed.length));
      summary.append(title,actions);
      const results = el('ol','quiz-results');
      for (const {question,choice,right} of marked) {
        const row = el('li','quiz-result');
        row.dataset.result = right ? 'correct' : 'incorrect';
        row.append(el('h4','',question.prompt),el('strong','study-verdict',right ? t('正确','Correct') : t('错误','Incorrect')),
          el('p','',t('你选了 ','You chose ')+question.options[choice]));
        if (!right) row.append(el('p','',t('正确答案 ','Correct answer ')+question.options[question.correct]));
        results.append(row);
      }
      body.append(summary,results);
    }

    function editQuestion(question,index) {
      const isOnly = edit.questions.length === 1;
      const group = el('fieldset','flashcards-fields');
      group.append(el('legend','',t('题目 '+(index+1),'Question '+(index+1))),
        field(t('题干','Prompt'),question.prompt,maxFront,value => {question.prompt = value;},true));
      const options = el('div','quiz-edit-options');
      question.options.forEach((option,i) => {
        const row = el('div','quiz-edit-option');
        const flag = el('label','quiz-correct');
        const input = el('input');
        input.type = 'radio';input.name = 'correct-'+index;input.checked = i === question.correct;
        input.onchange = () => {question.correct = i;};
        flag.append(input,el('span','',t('把 '+letters[i]+' 设为正确选项','Mark '+letters[i]+' correct')));
        const remove = control(t('移除选项 '+letters[i],'Remove option '+letters[i]),() => {
          question.options.splice(i,1);
          if (question.correct === i) question.correct = 0;
          else if (question.correct > i) question.correct--;
          renderEditor(index);
        });
        remove.disabled = question.options.length <= 2;
        row.append(field(t('选项 '+letters[i],'Option '+letters[i]),option,model.maxOption,value => {question.options[i]=value;},true),flag,remove);
        options.append(row);
      });
      const tools = el('div','flashcards-tools');
      const add = control(t('添加选项','Add option'),() => {question.options.push('');renderEditor(index,true);});
      add.disabled = question.options.length >= model.maxOptions;
      const remove = control(t('移除题目','Remove question'),() => {edit.questions.splice(index,1);renderEditor(Math.max(0,index-1));});
      remove.disabled = isOnly;
      tools.append(add,remove);group.append(options,tools);
      return group;
    }

    function renderEditor(index,focusLast = false) {
      panel.resetClose();
      submitted = null;
      body.dataset.stage = 'editor';
      heading.textContent = t('制作测验','Make a quiz');status.textContent = '';
      const form = el('form','flashcards-editor');
      form.append(el('p','flashcards-caption',t('检查题干和选项，每道题设一个正确答案。',
        'Check each question and its options. Mark one correct answer per question.')),
      field(t('测验名称','Quiz name'),edit.title,maxTitle,value => {edit.title=value;}));
      edit.questions.forEach((question,i) => form.append(editQuestion(question,i)));
      const add = control(t('添加题目','Add question'),() => {
        edit.questions.push({prompt:'',options:['',''],correct:0});renderEditor(edit.questions.length-1);
      });
      add.disabled = edit.questions.length >= model.maxQuestions;
      const start = el('button','dialog-btn primary',t('开始答题','Start quiz'));start.type = 'submit';
      const tools = el('div','flashcards-tools');tools.append(add,start);form.append(tools);
      form.oninput = () => panel.resetClose();
      form.onsubmit = event => {
        event.preventDefault();
        try {
          const title = checkedTitle(edit.title), questions = model.deck(edit.questions), before = panel.session;
          const round = before.round && JSON.stringify(before.questions) === JSON.stringify(questions)
            ? before.round : model.newRound(questions.length);
          panel.session = {title,questions,round};renderRound();
        } catch (error) {status.textContent = errorText(error);}
      };
      body.replaceChildren(form);
      if (Number.isInteger(index)) {
        const fields = form.querySelectorAll('fieldset')[index]?.querySelectorAll('textarea');
        (focusLast ? fields?.[fields.length-1] : fields?.[0])?.focus();
      } else form.querySelector('input').focus();
    }

    if (editing) renderEditor();else renderRound();
  }

  function fromReply(chat,reply) {
    const title = nameFrom(chat.title,t('练习测验','Practice quiz'));
    open({title,questions:model.fromReply(reply.text,questionFrom(chat,reply))},true);
  }

  window.CognixQuiz = {fromReply,fromLibrary:data => open(data,false)};
})();
