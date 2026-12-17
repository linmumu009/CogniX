'use strict';

const {isDeepStrictEqual} = require('node:util');
const {choiceQuestions} = require('./choice-questions.cjs');

// Qwen 0.x tunnels AskUserQuestion through request_permission. "Submit"
// without the separate, index-keyed answers payload would lose the answers.
function qwenQuestions(call,options,privacy) {
  const meta = call._meta;
  if (meta?.toolName !== 'ask_user_question' || meta.qwenInteractionKind !== 'user_question' ||
      call.kind !== 'think' || !isDeepStrictEqual(meta.qwenQuestions,call.rawInput?.questions) ||
      !Array.isArray(options) || options.length !== 2 ||
      !options.some(o=>o?.kind==='allow_once' && o.optionId==='proceed_once') ||
      !options.some(o=>o?.kind==='reject_once' && o.optionId==='cancel')) return;
  const form = choiceQuestions(meta.qwenQuestions,privacy);
  if (!form) return;
  return {preview:form.preview,decisions:['answer','cancel'],respond(action) {
    const {content} = form.respond(action);
    if (!content) return {outcome:{outcome:'cancelled'}};
    const answers = Object.fromEntries(form.preview.map((q,i)=>[i,content.answers[q.question]]));
    return {outcome:{outcome:'selected',optionId:'proceed_once'},answers};
  }};
}

const object = x => x && typeof x === 'object' && !Array.isArray(x);
const text = (s,max=400) => typeof s === 'string' && s.trim() && s.length <= max;
const validRange = (min,max,valid) => (min == null || valid(min)) && (max == null || valid(max)) &&
  (min == null || max == null || min <= max);
const size = n => Number.isSafeInteger(n) && n >= 0;
const allowed = (obj,keys) => Object.keys(obj).every(k=>keys.includes(k));
const sensitive = /password|passwd|passphrase|api[\s_-]*key|access[\s_-]*token|private[\s_-]*key|secret|credential|密码|密钥|口令|令牌|验证码/i;

function fieldSpec(field) {
  if (!object(field)) return;
  const multi = field.type === 'array';
  const common = ['type','title','description','default','_meta'];
  if (field.type === 'boolean' && allowed(field,common)) return new Map([['是',true],['否',false]]);
  if (multi) {
    if (!allowed(field,[...common,'items','minItems','maxItems']) ||
        !validRange(field.minItems,field.maxItems,size) || !object(field.items) || field.items.type != null && field.items.type !== 'string' ||
        !allowed(field.items,['type','enum','anyOf','_meta'])) return;
  } else if (field.type === 'string') {
    // Don't run a remote pattern in the main process, or ignore its validation.
    if (!allowed(field,[...common,'minLength','maxLength','enum','oneOf']) ||
        !validRange(field.minLength,field.maxLength,size) || field.minLength > 4000) return;
    if (field.enum == null && field.oneOf == null) return new Map();
  } else if (['integer','number'].includes(field.type) && allowed(field,[...common,'minimum','maximum']) &&
      validRange(field.minimum,field.maximum,field.type === 'integer' ? Number.isSafeInteger : Number.isFinite)) {
    return new Map();
  } else return;

  const plain = multi ? field.items.enum : field.enum;
  const titled = multi ? field.items.anyOf : field.oneOf;
  const values = plain ?? titled;
  if (plain != null && titled != null || !Array.isArray(values) || !values.length || values.length > 30 ||
      multi && (field.minItems > values.length || field.maxItems === 0)) return;
  const choices = new Map();
  for (const option of values) {
    const label = plain ? option : option?.title;
    const value = plain ? option : option?.const;
    if (!text(label) || !text(value) || choices.has(label) || [...choices.values()].includes(value)) return;
    choices.set(label,value);
  }
  return choices;
}

function parseAnswer(field,choices,value) {
  const invalid = () => {throw new Error('请按照问题中的类型、范围和选项填写答复。');};
  if (field.type === 'array') {
    if (!Array.isArray(value) || !value.length || value.length < field.minItems || value.length > (field.maxItems ?? choices.size) ||
        new Set(value).size !== value.length || value.some(v=>!choices.has(v))) invalid();
    return value.map(v=>choices.get(v));
  }
  if (!text(value,4000) || choices.size && !choices.has(value)) invalid();
  if (field.type === 'boolean') return choices.get(value);
  if (field.type === 'string') {
    const answer = choices.get(value) ?? value;
    const length = [...answer].length;
    if (length < field.minLength || length > (field.maxLength ?? 4000)) invalid();
    return answer;
  }
  const n = Number(value);
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value) || !Number.isFinite(n) ||
      field.type === 'integer' && !Number.isSafeInteger(n) || n < (field.minimum ?? -Infinity) ||
      n > (field.maximum ?? Infinity)) invalid();
  return n;
}

// ACP v1 elicitation/create. Keep field names and typed values local, and
// never apply schema defaults on the user's behalf.
function acpForm(params,privacy) {
  const schema = params?.requestedSchema;
  if (params?.mode !== 'form' || params.requestId != null || !text(params.message,1000) ||
      schema?.type !== 'object' || !object(schema.properties) ||
      !allowed(schema,['type','properties','required','title','description','_meta','$schema'])) return;
  const entries = Object.entries(schema.properties), required = schema.required ?? [];
  if (!entries.length || entries.length > 12 || !Array.isArray(required) || required.length > entries.length ||
      required.some(k=>typeof k!=='string' || !Object.hasOwn(schema.properties,k))) return;
  const source = JSON.stringify([params.message,schema]);
  if (source.length > 24000 || sensitive.test(source) || privacy?.contains(source)) return;
  const preview = [], specs = [];
  for (const [key,field] of entries) {
    const choices = fieldSpec(field);
    if (!choices || !text(key,128) || ['__proto__','constructor','prototype'].includes(key) ||
        field.title != null && !text(field.title) || field.description != null && !text(field.description,800)) return;
    const optional = !required.includes(key);
    const range = field.type === 'array' ? ['项',field.minItems,field.maxItems] :
      field.type === 'string' ? ['字',field.minLength,field.maxLength] :
      field.type === 'boolean' ? [] : [field.type === 'integer' ? '整数' : '数值',field.minimum,field.maximum];
    const [type,min,max] = range;
    const limit = min != null || max != null ? type+' '+(min ?? '…')+' – '+(max ?? '…') :
      !choices.size && field.type !== 'string' ? type : '';
    const question = [params.message,field.title || key,field.description,limit,optional && '选填'].filter(Boolean).join(' · ');
    preview.push({id:'field_'+preview.length,question,optional,multiSelect:field.type === 'array',
      options:[...choices].map(([label,value])=>({label,...(typeof value === 'string' && value !== label && {description:value})}))});
    specs.push({key,field,choices});
  }
  if (JSON.stringify(preview).length > 24000) return;
  return {preview,decisions:['answer','deny','cancel'],respond({decision,answers}) {
    if (decision === 'cancel') return {action:'cancel'};
    if (decision === 'deny') return {action:'decline'};
    if (decision !== 'answer' || !object(answers) || Object.keys(answers).some(id=>!preview.some(q=>q.id===id)) ||
        privacy?.contains(JSON.stringify(answers))) throw new Error('无法提交这份表单，请检查答复。');
    const content = Object.create(null);
    for (const [i,q] of preview.entries()) {
      const {key,field,choices} = specs[i];
      const raw = answers[q.id];
      if (q.optional && (raw === undefined || raw === '' || q.multiSelect && Array.isArray(raw) && !raw.length)) continue;
      content[key] = parseAnswer(field,choices,raw);
    }
    return {action:'accept',content};
  }};
}

module.exports = {acpForm,qwenQuestions};
