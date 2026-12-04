'use strict';

const CognixFlashcardsModel = (() => {
  const format = 'cognix-cards';
  const maxCards = 40;
  const maxFront = 240;
  const maxBack = 1200;
  const maxTitle = 100;

  function field(value, limit) {
    if (typeof value !== 'string' || !value.trim() || value.length > limit || value.includes('\0'))
      throw new Error('请填写卡组名称及每张卡的正反面，并检查长度限制。');
    return value.trim().replace(/\r\n?/g,'\n');
  }

  function deck(cards) {
    if (!Array.isArray(cards) || !cards.length || cards.length > maxCards)
      throw new Error('卡组需要 1–40 张卡片。');
    return cards.map(card => ({front:field(card?.front,maxFront),back:field(card?.back,maxBack)}));
  }

  function title(value) {
    const name = field(value,maxTitle);
    if (/[<>:"\\/|?*\x00-\x1f]/.test(name)) throw new Error('卡组名称包含文件名不允许的符号。');
    return name;
  }

  function decode(text) {
    const data = JSON.parse(text);
    if (data?.version !== 1) throw new Error('此闪卡格式暂不受支持。');
    return deck(data.cards);
  }

  function newRound(size, order = Array.from({length:size},(_,i) => i)) {
    return {order,results:[],revealed:false};
  }

  function validateRound(round,size) {
    const {order,results,revealed} = round || {};
    if (!Array.isArray(order) || !order.length || order.length > size || new Set(order).size !== order.length ||
        order.some(id => !Number.isInteger(id) || id < 0 || id >= size) ||
        !Array.isArray(results) || results.length > order.length || results.some(result => typeof result !== 'boolean') ||
        typeof revealed !== 'boolean' || (revealed && results.length === order.length))
      throw new Error('闪卡练习记录无效。');
    return {order:[...order],results:[...results],revealed};
  }

  function shuffle(order, random = Math.random) {
    const shuffled = order.slice();
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [shuffled[i],shuffled[j]] = [shuffled[j],shuffled[i]];
    }
    return shuffled;
  }

  const missed = ({order,results}) => order.filter((_id,index) => results[index] === false);
  const inline = text => text.replace(/!\[([^\]]*)\]\([^)]+\)|\[([^\]]+)\]\([^)]+\)/g,'$1$2')
    .replace(/\*\*([^*\n]+)\*\*|__([^_\n]+)__|\x60([^\n\x60]+)\x60/g,'$1$2$3').trim();
  const clip = (value,limit) => value.length <= limit ? value : value.slice(0,limit - 1).trimEnd()+'…';

  function suggest(text, question) {
    let fence = '';
    const lines = text.slice(0,65536).split(/\r?\n/).filter(line => {
      const tag = /^\s{0,3}(\x60{3,}|~{3,})/.exec(line)?.[1];
      if (!fence && tag) {fence = tag;return false;}
      if (!fence) return true;
      if (tag?.[0] === fence[0] && tag.length >= fence.length && line.trim() === tag) fence = '';
      return false;
    });
    const cards = [];
    const add = (front,back) => {
      front = inline(front); back = inline(back);
      if (front && back && front.length <= maxFront && back.length <= maxBack &&
          cards.length < maxCards && !cards.some(card => card.front === front))
        cards.push({front,back});
    };

    // Questions followed by an answer marker may span paragraphs.
    const q = /^(?:Q(?:uestion)?|问题|问)\s*[:：]\s*(.+)$/i;
    const a = /^(?:A(?:nswer)?|答案|答)\s*[:：]\s*(.*)$/i;
    let front = '', back = null;
    for (const raw of lines) {
      const line = inline(raw.replace(/^\s*(?:[-*+]\s+|\d+[.)、]\s*|#{1,6}\s+)/,''));
      const match = q.exec(line);
      if (match) {
        if (back) add(front,back.join('\n'));
        front = match[1];back = null;
      } else if (front && back === null) {
        const answer = a.exec(line);
        if (answer) back = [answer[1]];
      } else if (back) back.push(line);
    }
    if (back) add(front,back.join('\n'));
    if (cards.length) return cards;

    for (const line of lines) {
      const definition = /^\s*(?:[-*+]\s+|\d+[.)、]\s*)?(\*\*[^*]+\*\*|__[^_]+__)(?:\s*[:：–—]\s*|\s+)(.+)$/.exec(line);
      if (definition) add(definition[1],definition[2]);
      else {
        const item = /^\s*(?:[-*+]\s+|\d+[.)、]\s*)([^:：]{1,75})[:：]\s*(.+)$/.exec(line);
        if (item) add(item[1],item[2]);
      }
    }
    if (cards.length) return cards;

    const sections = lines.join('\n').split(/^(?=#{1,6} )/m);
    for (const section of sections) {
      const match = /^#{1,6}\s+([^\n]+)\n+([\s\S]+)$/.exec(section.trim());
      if (match) add(match[1],match[2]);
    }
    if (cards.length) return cards;
    return [{front:clip(inline(question || ''),maxFront),back:clip(inline(lines.join('\n')),maxBack)}];
  }

  return {format,maxCards,maxFront,maxBack,maxTitle,field,deck,title,decode,newRound,validateRound,shuffle,missed,suggest};
})();

if (typeof module !== 'undefined') module.exports = CognixFlashcardsModel;
