'use strict';

(() => {
  const model = CognixFlashcardsModel;
  const {el,control,t:text,errorText,nameFrom,questionFrom,field,create} = CognixStudyDialog;

  function open(data,editing) {
    const panel = create('flashcards',data,renderRound);
    if (!panel) return;
    const {heading,status,body,change,focusCurrent} = panel;
    const editingCopy = {title:data.title,cards:data.cards.map(card => ({...card}))};

    function renderRound() {
      const session = panel.session;
      heading.textContent = session.title;
      status.textContent = '';
      body.replaceChildren();
      const {round,cards} = session;
      body.dataset.stage = 'practice';
      const index = round.results.length;
      const current = cards[round.order[index]];
      const tools = el('div','flashcards-tools study-footer');
      if (!session.id) {
        tools.append(control(text('返回编辑','Edit cards'),() => {
          editingCopy.title = session.title;editingCopy.cards = cards.map(card => ({...card}));renderEditor();
        }),control(text('保存到资料库','Save to Library'),panel.save,true));
      } else {
        tools.append(el('span','flashcards-library-label',text('资料库 · 闪卡','Library · Flashcards')));
      }
      if (!current) {
        const known = round.results.filter(Boolean).length;
        const summary = el('div','flashcards-summary');
        const title = el('h3','',text('本轮完成','Round complete'));
        title.dataset.focus = '';title.tabIndex = -1;
        const remaining = model.missed(round);
        const stats = el('p','study-score',text('记住 '+known+' / '+index+' 张','Recalled '+known+' of '+index));
        const actions = el('div','flashcards-tools');
        if (remaining.length) actions.append(control(text('重试未记住','Retry missed'),() => change(model.newRound(cards.length,remaining)),true));
        actions.append(control(text('再练全部','Practice all again'),() => change(model.newRound(cards.length)),!remaining.length));
        summary.append(title,stats,actions);
        body.append(summary,tools);focusCurrent();return;
      }

      const detail = el('div','flashcards-detail');
      detail.append(panel.progress(text('第 '+(index+1)+' / '+round.order.length+' 张','Card '+(index+1)+' of '+round.order.length),
        index,round.order.length));
      const shuffle = control(text('洗牌','Shuffle'),() => {
        const remaining = round.order.slice(index);
        let next = model.shuffle(remaining);
        if (next.every((id,i) => id === remaining[i])) next = [...next.slice(1),next[0]];
        change({...round,order:[...round.order.slice(0,index),...next],revealed:false});
      });
      shuffle.disabled = round.order.length - index < 2;
      shuffle.title = text('打乱还未自测的卡片','Shuffle the remaining cards');
      detail.append(shuffle);

      const card = el('section','flashcard-face');
      card.dataset.side = round.revealed ? 'answer' : 'question';
      const side = el('h3','',round.revealed ? text('答案','Answer') : text('问题','Question'));
      side.id = 'flashcardSide';
      side.tabIndex = -1;side.dataset.focus = '';
      const value = el('p','',round.revealed ? current.back : current.front);
      value.id = 'flashcardText';
      side.setAttribute('aria-describedby',value.id);
      card.append(side,value);
      card.setAttribute('aria-labelledby',side.id);
      const actions = el('div','flashcards-tools study-actions');
      actions.append(control(round.revealed ? text('看问题','Show question') : text('翻面看答案','Flip to answer'),
        () => change({...round,revealed:!round.revealed}),!round.revealed));
      if (round.revealed) {
        for (const [label,result] of [[text('没记住','Missed'),false],[text('记住了','Recalled'),true]]) {
          const grade = control(label,() => change({...round,results:[...round.results,result],revealed:false}),result);
          grade.classList.add('study-grade');
          grade.prepend(CognixIcon(result ? 'check' : 'x'));
          actions.append(grade);
        }
      }
      body.append(detail,card,actions,tools);focusCurrent();
    }

    function renderEditor(focusIndex) {
      panel.resetClose();
      body.dataset.stage = 'editor';
      heading.textContent = text('制作闪卡','Make flashcards');
      status.textContent = '';
      const form = el('form','flashcards-editor');
      form.append(el('p','flashcards-caption',text('检查从回答提取的内容。每张卡写一个问题和一个答案。',
        'Review the text taken from the reply. Add one question and one answer per card.')));
      form.append(field(text('卡组名称','Deck name'),editingCopy.title,model.maxTitle,value => {editingCopy.title=value;}));
      editingCopy.cards.forEach((card,index) => {
        const row = el('fieldset','flashcards-fields');
        row.append(el('legend','',text('卡片 '+(index+1),'Card '+(index+1))),
          field(text('问题','Question'),card.front,model.maxFront,value => {card.front=value;},true),
          field(text('答案','Answer'),card.back,model.maxBack,value => {card.back=value;},true));
        const remove = control(text('移除卡片','Remove card'),() => {
          editingCopy.cards.splice(index,1);renderEditor(Math.max(0,index-1));
        });
        remove.disabled = editingCopy.cards.length < 2;
        row.append(remove);form.append(row);
      });
      const add = control(text('添加卡片','Add card'),() => {
        editingCopy.cards.push({front:'',back:''});renderEditor(editingCopy.cards.length-1);
      });
      add.disabled = editingCopy.cards.length >= model.maxCards;
      const start = el('button','dialog-btn primary',text('开始自测','Start practice'));
      start.type = 'submit';
      const actions = el('div','flashcards-tools');actions.append(add,start);form.append(actions);
      form.oninput = () => panel.resetClose();
      form.onsubmit = event => {
        event.preventDefault();
        try {
          const title = model.title(editingCopy.title), cards = model.deck(editingCopy.cards);
          const session = panel.session;
          const round = session.round && JSON.stringify(cards) === JSON.stringify(session.cards)
            ? session.round : model.newRound(cards.length);
          panel.session = {title,cards,round};renderRound();
        } catch (error) {status.textContent = errorText(error);}
      };
      body.replaceChildren(form);
      (Number.isInteger(focusIndex) ? form.querySelectorAll('fieldset')[focusIndex]?.querySelector('textarea') :
        form.querySelector('input'))?.focus();
    }

    if (editing) renderEditor();else renderRound();
  }

  function fromReply(chat,reply) {
    const title = nameFrom(chat.title,text('复习卡组','Review deck'));
    open({title,cards:model.suggest(reply.text,questionFrom(chat,reply))},true);
  }

  window.CognixFlashcards = {fromReply,fromLibrary:data => open(data,false)};
})();
