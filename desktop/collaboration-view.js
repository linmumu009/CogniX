'use strict';

const feedback=document.getElementById('status'), content=document.getElementById('content');
const text=(tag,value)=>{const node=document.createElement(tag);node.textContent=value;return node;};
let generation=0,timer;

async function refresh() {
  const version=++generation,data=new URLSearchParams(location.hash.slice(1));
  const view=data.get('view'),id=data.get('id'),host=data.get('host');
  if (!view || !/^[A-Za-z0-9_-]{43}$/.test(view) || !/^[a-z0-9-]{36}$/i.test(id || '') || !/^[a-z0-9-]{36}$/i.test(host || '')) {
    feedback.textContent='此链接需要协作身份。请复制完整链接，在 CogniX 的「分享与协作 → 打开链接或邀请」中粘贴。';
    return;
  }
  try {
    const response=await fetch('/cognix/collaboration/v1/objects/'+id,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(9000),
      headers:{'X-Cognix-Collaboration':host,'X-Cognix-View':view}});
    if (!response.ok || response.headers.get('x-cognix-collaboration')!==host) throw new Error();
    const row=await response.json();
    if (version!==generation) return;
    const heading=text('h1',row.content.title);
    content.replaceChildren(heading,...row.content.blocks.map(block=>{
      const section=text('section','');section.append(text('h2',block.label));
      if (block.text) section.append(text('pre',block.text));
      if (block.image && /^data:image\/(png|jpeg|webp|gif);base64,/.test(block.image)) {
        const img=document.createElement('img');img.src=block.image;img.alt=block.label;section.append(img);
      }
      return section;
    }));
    content.hidden=false;feedback.textContent=row.workspace+' · 只读';
  } catch {
    if (version!==generation) return;
    content.replaceChildren();content.hidden=true;
    feedback.textContent='链接已撤销、无法访问，或协作主机暂时离线。';
  }
  timer=setTimeout(refresh,10000);
}

window.addEventListener('hashchange',()=>{
  clearTimeout(timer);content.replaceChildren();content.hidden=true;feedback.textContent='';void refresh();
});
void refresh();
