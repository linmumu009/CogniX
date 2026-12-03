'use strict';

// The model can request only the page chosen for this turn. Revocation,
// navigation and cancellation take effect even in a resumed Codex thread.
function turnPageAccess(browser,context,selection,isActive) {
  const matches = tab => Boolean(selection && selection.tabId === tab?.tabId && selection.origin === tab.origin);
  const list = () => isActive() && selection ? browser.grants(context)
    .filter(tab => matches(tab) && tab.grantId && tab.grantId === selection.grantId)
    .map(({tabId,title,url,origin}) => ({tabId,title,url,origin})) : [];
  if (selection != null && !list().length) throw new Error('该网页的工具授权已失效，请重新选择。');
  return {
    list,
    async read(page) {
      if (!matches(page) || !list().length) throw new Error('此轮没有该网页的读取权限。');
      const result = await browser.read({...context,tabId:page.tabId,origin:page.origin,grantId:selection.grantId,findText:page.findText});
      if (!list().length || new URL(result.url).origin !== page.origin) throw new Error('网页或授权已变化。');
      return result;
    },
  };
}

module.exports = {turnPageAccess};
