'use strict';

// The edge binds two specific turns, not a chat title or the latest response.
// A copied branch, imported message or stale link cannot grant read access.
const CognixProjectThreadState = (() => {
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
  return {valid,related,matches,describe,origin,statusOf};
})();

if (typeof module !== 'undefined') module.exports = CognixProjectThreadState;
