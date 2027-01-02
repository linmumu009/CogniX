'use strict';

// Directory notifications and links are useful for navigation. They cannot
// attribute a write to the current turn when several agents share a folder.
const CognixTurnFileEvidence = (() => {
  const produced = file => file?.evidence === 'reported' || file?.evidence === 'output';
  const related = file => file?.evidence != null && !produced(file);
  // Historical turns did not record evidence. Preserve their readable state
  // without treating them as verified writes in new collaboration receipts.
  const hasResult = files => Array.isArray(files) &&
    files.some(file => typeof file?.id === 'string' && file.id && !related(file));
  function resultPaths(reply) {
    const files = Array.isArray(reply.artifacts) ? reply.artifacts : [];
    const pathOf = file => file?.path || file?.name;
    const key = name => typeof name === 'string' ? name.replaceAll('\\','/').replace(/^\.\//,'').toLowerCase() : '';
    const excluded = new Set(files.filter(related).map(file=>key(pathOf(file))));
    // Older messages may also list an observed path among workspace changes.
    return [...(reply.changedPaths || []).filter(name=>!excluded.has(key(name))),
      ...files.filter(file=>!related(file)).map(pathOf)];
  }
  return {produced,related,hasResult,resultPaths};
})();

if (typeof module !== 'undefined') module.exports = CognixTurnFileEvidence;
