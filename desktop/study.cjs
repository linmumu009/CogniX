'use strict';

const flashcards = require('../renderer/flashcards-model.js');
const quiz = require('../renderer/quiz-model.js');

const formats = new Map([
  ['flashcards',{key:'cards',model:flashcards,round:(input,cards) => flashcards.validateRound(input,cards.length)}],
  ['quiz',{key:'questions',model:quiz,round:quiz.validateRound}],
]);

function studyFormat(kind) {
  const format = formats.get(kind);
  if (!format) throw new Error('学习资料类型无效。');
  return format;
}

function restoreReview(snapshot,review) {
  const format = [...formats.values()].find(({model}) => snapshot.kind === 'text' && snapshot.format === model.format);
  if (!format) throw new Error('学习进度对应的资料类型无效。');
  return format.round(review,format.model.decode(snapshot.text));
}

module.exports = {studyFormat,restoreReview,studyTitle:flashcards.title};
