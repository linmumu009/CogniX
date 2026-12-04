'use strict';

const CognixVaultState = (() => {
  function projection() {
    let sealed=new Map();
    return {
      ordinary(chats,authoritative=chats) {
        // Renderer edits made during a write must never replace a placeholder
        // issued by the main process, even if they refer to the original ID.
        sealed=new Map(authoritative.filter(c => c?.sealed===true).map(c => [c.id,c]));
        return chats.filter(c => c?.sealed!==true && !sealed.has(c?.id));
      },
      withPlaceholders(chats) {
        return [...chats.filter(c => c?.sealed!==true && !sealed.has(c.id)),...sealed.values()];
      },
      has(id) {return sealed.has(id);},
      ids() {return sealed.keys();},
    };
  }
  function validPassphrase(value) {
    return typeof value==='string' && value.isWellFormed() && [...value].length>=8 && new TextEncoder().encode(value).length<=1024;
  }
  return {projection,validPassphrase};
})();
if (typeof module!=='undefined') module.exports=CognixVaultState;
