'use strict';

// The edge binds two specific turns, not a chat title or the latest response.
// A copied branch, imported message or stale link cannot grant read access.
const CognixProjectThreadState = (() => {
  const workspacePath = typeof require === 'function' ? require('./conversation.js').currentWorkspacePath : currentWorkspacePath;
  const valid = c => Boolean(c?.projectId && !c.sideChat && !c.sealed && !c.historyOnly && !c.temporary &&
    Array.isArray(c.messages));
  const related = (a,b) => valid(a) && valid(b) && a !== b && a.id !== b.id &&
    a.projectId === b.projectId && (a.cwd || '') === (b.cwd || '');

  function matches(source,message,chat,question,reply) {
    return related(source,chat) && message?.role === 'assistant' && !message.inherited &&
      question?.role === 'user' && !question.inherited && reply?.role === 'assistant' && !reply.inherited &&
      reply.parentId === question.id && question.threadSource?.chatId === source.id &&
      question.threadSource.replyId === message.id;
  }

  function statusOf(reply) {
    if (!reply) return 'missing';
    if (reply.status === 'pending') {
      const waiting = reply.timeline?.find(item => item.status === 'waiting');
      return waiting ? (waiting.kind === 'question' ? 'question' : 'approval') : 'running';
    }
    if (reply.status === 'cancelled') return reply.threadInterrupted ? 'interrupted' : 'cancelled';
    if (reply.status === 'done') return reply.text?.trim() ? 'done' : 'error';
    return reply.status === 'error' ? 'error' : 'unknown';
  }

  function describe(chats, source, message) {
    if (!valid(source) || message?.role !== 'assistant' || message.inherited ||
        !Array.isArray(message.threadLinks) || message.threadLinks.length > 4) return [];
    return message.threadLinks.map(link => {
      const chatId = link?.chatId, replyId = link?.replyId;
      const chat = chats.find(item => item.id === chatId);
      const missing = {chatId,replyId,status:'missing'};
      if (!related(source,chat)) return missing;
      const reply = chat.messages.find(item => item.id === replyId && item.role === 'assistant');
      const question = reply && chat.messages.find(item => item.id === reply.parentId && item.role === 'user');
      if (!matches(source,message,chat,question,reply)) return missing;
      return {chatId,replyId,chat,question,reply,status:statusOf(reply)};
    });
  }

  function origin(chats, chat) {
    if (!valid(chat)) return null;
    const first = chat.messages[0], link = first?.threadSource;
    if (!link || first.inherited || first.parentId != null) return null;
    const source = chats.find(item => item.id === link.chatId);
    if (!related(source,chat)) return null;
    const reply = source.messages.find(item => item.id === link.replyId);
    if (!describe(chats,source,reply).some(row => row.question === first)) return null;
    return {chatId:source.id,replyId:reply.id,chat:source};
  }

  // Navigation follows the specific answer opened by the user, or the latest
  // linked exchange on this path. The original edge still owns the chat and
  // is the only one used by canFollow to authorize another message.
  function returnLink(chats,chat,anchorId) {
    const root = origin(chats,chat);
    if (!root) return null;
    const path = workspacePath(chat);
    const end = anchorId ? path.findIndex(m => m.id === anchorId) : path.length-1;
    for (let i = end-1; i >= 0; i--) {
      const question = path[i], link = question.threadSource;
      if (question.role !== 'user' || !link) continue;
      if (link.chatId !== root.chatId) return null;
      const reply = root.chat.messages.find(m => m.id === link.replyId);
      const rows = describe(chats,root.chat,reply).filter(r => r.question === question);
      if (rows.length !== 1 || rows[0].reply !== path[i+1]) return null;
      return {...root,replyId:reply.id};
    }
    return null;
  }

  // Reading an exact historical result remains possible after switching
  // versions. Continuing it also requires both current paths to agree.
  function canFollow(chats,source,target) {
    if (!related(source,target) || source.archived || target.archived || origin(chats,target)?.chat !== source) return false;
    // Choose the newest visible reference *before* validating it. A broken
    // reference must not silently delegate to a different, older version.
    const latest = workspacePath(source).findLast(m => Array.isArray(m.threadLinks) &&
      m.threadLinks.some(link => link?.chatId === target.id));
    if (!latest) return false;
    const rows = describe(chats,source,latest).filter(row => row.chatId === target.id);
    if (rows.length !== 1 || rows[0].chat !== target) return false;
    const path = workspacePath(target);
    // A sibling branch may retain the first request but drop a follow-up
    // that the target still remembers. Both paths must agree on the newest
    // exchange. Unrelated regular messages in either chat remain valid.
    return path.findLast(m => m.role === 'user' && m.threadSource) === rows[0].question &&
      path.includes(rows[0].reply);
  }
  return {valid,related,matches,describe,origin,returnLink,statusOf,canFollow};
})();

if (typeof module !== 'undefined') module.exports = CognixProjectThreadState;
