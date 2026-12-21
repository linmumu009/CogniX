'use strict';

// Only the host sees the native update. The renderer can return a decision for
// this request, never a new pattern, rule destination, or permission mode.
function matchingRule(update,tool,privacy) {
  if (update?.type !== 'addRules' || update.behavior !== 'allow' ||
      !Array.isArray(update.rules) || update.rules.length !== 1 ||
      Object.keys(update).some(key => !['type','behavior','rules','destination'].includes(key))) return;
  const rule = update.rules[0];
  if (typeof tool !== 'string' || !/^[\w.-]{1,96}$/.test(tool) || rule?.toolName !== tool ||
      Object.keys(rule).some(key => !['toolName','ruleContent'].includes(key))) return;
  const pattern = rule.ruleContent;
  if (typeof pattern !== 'string' || !pattern.trim() || /^[*\s]+$/.test(pattern) ||
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(pattern)) return;
  const text = tool+'('+pattern+')';
  if (text.length > 300 || privacy?.contains(text)) return;
  return text;
}

// A suggested pattern alone does not identify the operation being approved.
// In particular, a description is no substitute for the actual shell command.
function hasRuleInput(tool,input) {
  if (typeof input === 'string') return Boolean(input.trim());
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  if (tool === 'Bash' || Object.hasOwn(input,'command'))
    return typeof input.command === 'string' && Boolean(input.command.trim());
  return Object.keys(input).length > 0;
}

function claudeRule(op,paths) {
  if (paths.ephemeral || !paths.interactiveApprovals || op.suppress_always_allow_rule ||
      op.suppressAlwaysAllowRule || !Array.isArray(op.permission_suggestions) || op.permission_suggestions.length > 16 ||
      !hasRuleInput(op.tool_name,op.input) || paths.privacy?.contains(JSON.stringify(op.input))) return;
  const grants = op.permission_suggestions.filter(update => update?.type === 'addRules');
  if (grants.length !== 1 || !['session','localSettings'].includes(grants[0].destination)) return;
  const text = matchingRule(grants[0],op.tool_name,paths.privacy);
  // Claude runs with isolated setting sources. Limit even suggested local
  // rules to this process rather than writing a file we won't read next turn.
  if (text) return {preview:{scope:'run',text},update:{...grants[0],destination:'session'}};
}

function zcodeRule(p,paths) {
  if (paths.ephemeral || !paths.interactiveApprovals || p.approvalMode === 'user-once' ||
      p.optionsPolicy || !Array.isArray(p.options) || p.options.length > 32 ||
      !hasRuleInput(p.toolName,p.input) || paths.privacy?.contains(JSON.stringify(p.input))) return;
  const offers = p.options.filter(o => o?.optionId === 'allow_project');
  const response = offers[0]?.response;
  if (offers.length !== 1 || offers[0].kind !== 'allow_always' || response?.decision !== 'allow' ||
      !Array.isArray(response.permissionUpdates) || response.permissionUpdates.length !== 1) return;
  const update = response.permissionUpdates[0];
  if (update?.destination !== undefined) return;
  const text = matchingRule(update,p.toolName,paths.privacy);
  if (text) return {preview:{scope:'project',text},update};
}

module.exports = {claudeRule,zcodeRule};
