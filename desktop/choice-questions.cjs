'use strict';

// Keep native option values in the main process. A question never grants
// permission, even when the labels look like approval buttons.
function choiceQuestions(questions,privacy,requireValues=false) {
  const nonempty = (value,limit) => typeof value === 'string' && value.trim() && value.length <= limit;
  if (!Array.isArray(questions) || !questions.length ||
      questions.length > 12 || new Set(questions.map(q => q?.question)).size !== questions.length) return;
  const preview = [];
  for (const q of questions) {
    if (!nonempty(q?.question,2000) || !nonempty(q.header,256) ||
        !Array.isArray(q.options) || !q.options.length || q.options.length > 30 ||
        q.options.some(o => !nonempty(o?.label,400) || requireValues && !nonempty(o.value,1000) ||
          o.description != null && (typeof o.description !== 'string' || o.description.length > 800)) ||
        new Set(q.options.map(o => o.label)).size !== q.options.length) return;
    preview.push({id:'answer_'+preview.length,question:q.question,header:q.header,multiSelect:q.multiSelect === true,
      isOther:true,options:q.options.map(({label,description}) => ({label,description:description || ''}))});
  }
  const serialized = JSON.stringify(preview);
  if (serialized.length > 24000 || privacy?.contains(serialized)) return;
  return {preview,respond({decision,answers}) {
    if (decision === 'cancel') return {action:'cancel'};
    if (decision !== 'answer' || !answers || Object.keys(answers).length !== preview.length)
      throw new Error('请填写本轮所有问题。');
    if (privacy?.contains(JSON.stringify(answers))) throw new Error('请勿在回答中提交密钥。');
    const content = {answers:Object.create(null)};
    for (const [index,q] of preview.entries()) {
      const answer = answers[q.id];
      const values = q.multiSelect ? answer : [answer];
      if (!Array.isArray(values) || !values.length || values.length > q.options.length+1 ||
          values.some(value => !nonempty(value,4000)) || new Set(values).size !== values.length)
        throw new Error('请填写有效的回答。');
      const native = requireValues ? values.map(value => questions[index].options.find(o => o.label === value)?.value ?? value) : values;
      content[q.id] = q.multiSelect ? native : native[0];
      content.answers[q.question] = native.join(', ');
    }
    if (preview.length === 1) content.answer = content.answer_0;
    return {action:'accept',content};
  }};
}

module.exports={choiceQuestions};
