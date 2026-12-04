'use strict';

const CognixQuizModel = (() => {
  const cards = typeof module !== 'undefined' ? require('./flashcards-model.js') : CognixFlashcardsModel;
  const format = 'cognix-quiz';
  const maxQuestions = 30;
  const maxOptions = 4;
  const maxOption = 600;

  function deck(questions) {
    if (!Array.isArray(questions) || !questions.length || questions.length > maxQuestions)
      throw new Error('测验需要 1–30 道题。');
    return questions.map(question => {
      const {prompt,options,correct} = question || {};
      if (!Array.isArray(options) || options.length < 2 || options.length > maxOptions ||
          !Number.isInteger(correct) || correct < 0 || correct >= options.length)
        throw new Error('每题需要 2–4 个选项，并标记一个正确选项。');
      const cleaned = options.map(option => cards.field(option,maxOption));
      if (new Set(cleaned.map(normalize)).size !== cleaned.length) throw new Error('同一题的选项不能重复。');
      return {prompt:cards.field(prompt,cards.maxFront),options:cleaned,correct};
    });
  }

  function decode(text) {
    const data = JSON.parse(text);
    if (data?.version !== 1) throw new Error('此测验格式暂不受支持。');
    return deck(data.questions);
  }

  const normalize = option => option.normalize('NFKC').toLowerCase();

  function fromReply(text,question) {
    const suggestions = cards.suggest(text,question).slice(0,maxQuestions);
    return suggestions.map(({front,back},i) => {
      const expected = back.slice(0,maxOption);
      const options = [expected];
      for (let n = 1; n < suggestions.length && options.length < maxOptions; n++) {
        const candidate = suggestions[(i+n)%suggestions.length].back;
        if (candidate && candidate.length <= maxOption && !options.some(s => normalize(s) === normalize(candidate)))
          options.push(candidate);
      }
      if (options.length < 2) options.push('');
      const order = cards.shuffle(options.map((_,index) => index));
      return {prompt:front,options:order.map(index => options[index]),correct:order.indexOf(0)};
    });
  }

  function newRound(size,order = Array.from({length:size},(_,i) => i)) {
    return {order,answers:[]};
  }

  function validateRound(round,questions) {
    const {order,answers} = round || {};
    if (!Array.isArray(order) || !order.length || order.length > questions.length || new Set(order).size !== order.length ||
        order.some(id => !Number.isInteger(id) || id < 0 || id >= questions.length) ||
        !Array.isArray(answers) || answers.length > order.length ||
        answers.some((answer,i) => !Number.isInteger(answer) || answer < 0 || answer >= questions[order[i]].options.length))
      throw new Error('测验作答记录无效。');
    return {order:[...order],answers:[...answers]};
  }

  function marked(questions,{order,answers}) {
    return answers.map((choice,index) => {
      const id = order[index], question = questions[id];
      return {id,question,choice,right:choice === question.correct};
    });
  }

  return {format,maxQuestions,maxOptions,maxOption,deck,decode,fromReply,newRound,validateRound,marked};
})();

if (typeof module !== 'undefined') module.exports = CognixQuizModel;
