'use strict';

// Shared by the editable preview and the host. A model is identified by its
// configured ID. Two protocol routes owned by one provider are not two providers.
const CognixThreadRouting=(()=>{
  const owner=id=>/^api:([a-z0-9_-]+):[a-z-]+$/.exec(id || '')?.[1] || id || '';
  function policy(value={}) {
    const rules={};
    for (const k of ['modelRule','providerRule']) {
      const kind=value[k];
      if (!kind) continue;
      if (!['same','different'].includes(kind)) throw Error('请核对模型和供应商要求。');
      rules[k]=kind;
    }
    if (value.sameAgent) rules.sameAgent=true;
    if (value.distinct) rules.distinct=true;
    if (value.firstOnly) rules.firstOnly=true;
    if (value.isolated) rules.isolated=true;
    return rules;
  }
  function issue(rows,rules={}) {
    if (!rows.length) return '';
    if (rules.sameAgent && rules.distinct) return 'conflict';
    const match=(kind,keys)=>!kind || keys.every(Boolean) &&
      new Set(keys).size===(kind==='same'?1:keys.length);
    if (!match(rules.sameAgent?'same':rules.distinct?'different':'',rows.map(r=>r.harness)))
      return rules.sameAgent ? 'sameAgent':'distinct';
    if (!match(rules.modelRule,rows.map(r=>r.model))) return 'model-'+rules.modelRule;
    if (!match(rules.providerRule,rows.map(r=>owner(r.providerId)))) return 'provider-'+rules.providerRule;
    return '';
  }

  // Before a paid call, reject impossible requirements locally. If an
  // unusually large search reaches the limit, let the proposal validator
  // check the actual solution rather than incorrectly ruling it out.
  function feasible(rows,rules) {
    const required=rules.order || rules.required || [];
    const n=rules.count || Math.max(required.length,1);
    const usable=rows.filter(r=>!rules.exclude?.includes(r.harness) && !issue([r],rules));
    if (!usable.length || required.length>n || n>4 || required.some(id=>!usable.some(r=>r.harness===id)) ||
        rules.sameAgent && new Set(required).size>1 ||
        rules.distinct && new Set(usable.map(r=>r.harness)).size<n ||
        rules.modelRule==='different' && new Set(usable.map(r=>r.model)).size<n ||
        rules.providerRule==='different' && new Set(usable.map(r=>owner(r.providerId))).size<n) return false;
    if (!rules.modelRule && !rules.providerRule && !rules.order) return true;
    const selected=[];
    let remaining=10000;
    function fits(i) {
      if (i===n) return true;
      for (const r of usable) {
        if (--remaining<0) return true;
        if (required[i] && required[i]!==r.harness) continue;
        selected.push(r);
        if (!issue(selected,rules) && fits(i+1)) return true;
        selected.pop();
      }
      return false;
    }
    return fits(0);
  }

  // Prefer the active agent, then each agent's existing model preference.
  // The search is only a UI suggestion. Bound work on very large catalogs.
  function suggest(choices,intent,source) {
    if (!intent.modelRule && !intent.providerRule || intent.modelKeys || intent.unresolved ||
        intent.count<2 || intent.count>4) return;
    const pool=choices.filter(c=>!c.disabled && !intent.exclude?.includes(c.id));
    const options=pool.flatMap(c=>c.variants.filter(v=>!v.disabled && !issue([v.r],intent)));
    const preferred=intent.harness || intent.include?.[0] || source;
    const order=options.filter(v=>v.r.harness===preferred).concat(options.filter(v=>v.r.harness!==preferred));
    const selected=[];
    let steps=0;
    function pick(i) {
      if (i===intent.count) return true;
      const name=intent.include?.[i] || (!intent.distinct && (intent.harness || selected[0]?.r.harness));
      for (const option of order) {
        if (++steps>20000) return false;
        if (name && option.r.harness!==name) continue;
        selected.push(option);
        if (!issue(selected.map(v=>v.r),intent) && pick(i+1)) return true;
        selected.pop();
      }
      return false;
    }
    return pick(0) ? {include:selected.map(v=>v.r.harness),modelKeys:selected.map(v=>v.key)} : undefined;
  }

  // Edges are one-way. References are original plan slots, not indices in
  // the filtered selection. Dropping an input must invalidate its recipients.
  function validInputs(after,earlier) {
    return after===undefined || Array.isArray(after) && after.length<=3 &&
      after.every((n,i)=>Number.isInteger(n) && earlier.includes(n) && n>(after[i-1] || 0));
  }
  return {owner,policy,issue,feasible,suggest,validInputs};
})();
if (typeof module!=='undefined') module.exports=CognixThreadRouting;
