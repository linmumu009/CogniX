'use strict';

window.CognixArtifactDelivery = (() => {
  const client = window.cognix;
  const t = (zh,en,values) => uiText(zh,en,values);
  const date = value => new Date(value).toLocaleString(document.documentElement.lang);
  const bytes = n => n<1024 ? n+' B' : n<1024**2 ? (n/1024).toFixed(1)+' KiB' : (n/1024**2).toFixed(1)+' MiB';
  const call = (action,input) => client.artifactDelivery(action,input);
  const reason = err => String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/,'');
  function evidence(kind) {
    switch (kind) {
      case 'reported':return t('工具报告写入','Tool reported a write');
      case 'output':return t('本轮输出目录','Turn output folder');
      case 'reference':return t('引用 · 观察到变化','Referenced · change observed');
      case 'observed':return t('观察到变化','Change observed');
      default:return t('旧版记录','Earlier record');
    }
  }

  function source(chat,message,file) {
    const origin=window.displayOrigin?.(message);
    return {chatId:origin?.chat.id || chat.id,replyId:origin?.message.id || message.id,artifactId:file.id};
  }
  function badgeText(kind,delivered,compact) {
    if (delivered && kind==='reference') return t('已交付 · 引用','Delivered · reference');
    if (delivered && kind==='observed') return t('已交付 · 观察到变化','Delivered · change observed');
    if (delivered) return t('已交付','Delivered');
    if (compact && kind==='reference') return t('引用','Reference');
    return evidence(kind);
  }
  // Batch visible cards, including rows in the summary pane. They need
  // neither file reads nor binary attachments to show their current status.
  const queue = new Map();
  const refs = new WeakMap();
  let scheduled = false;
  function schedule(node) {
    queue.set(node,refs.get(node));
    if (scheduled) return;
    scheduled=true;
    queueMicrotask(async()=>{
      scheduled=false;
      const batch=[...queue].filter(([node])=>node.isConnected);
      queue.clear();
      for (let start=0;start<batch.length;start+=128) {
        const group=batch.slice(start,start+128);
        try {
          const records=await call('inspect',group.map(([,ref])=>ref));
          for (const [i,[badge,ref]] of group.entries()) {
            if (!badge.isConnected || refs.get(badge)!==ref) continue;
            const item=records[i];
            badge.toggleAttribute('data-delivered',Boolean(item?.deliveredAt));
            badge.textContent=badgeText(item?.kind,item?.deliveredAt,badge.classList.contains('compact'));
            badge.title=item?.deliveredAt ? evidence(item.kind)+' · '+date(item.deliveredAt) : evidence(item?.kind);
          }
        } catch { /* Cards stay usable during a restore or window refresh. */ }
      }
    });
  }
  function badge(chat,message,file,compact=false) {
    const node=element('small','artifact-evidence'+(compact?' compact':''),
      badgeText(file.evidence,false,compact));
    if (file.evidence && client?.artifactDelivery) {
      refs.set(node,source(chat,message,file));
      queueMicrotask(()=>schedule(node));
    }
    return node;
  }
  client?.onArtifactDeliveryChanged?.(id=>{
    for (const node of document.querySelectorAll('.artifact-evidence')) {
      if (refs.get(node)?.artifactId===id) schedule(node);
    }
  });

  function panel(frame,chat,message,file,reload) {
    const ref=source(chat,message,file);
    const root=element('div','delivery-strip');
    frame.body.parentElement.before(root);
    const versions=element('div','delivery-versions');
    versions.setAttribute('role','group');
    versions.setAttribute('aria-label',t('文件版本','File version'));
    const details=element('details','delivery-info');
    const summary=element('summary');
    const description=element('div','delivery-detail');
    const info=element('p','delivery-note');
    info.setAttribute('role','status');
    details.append(summary,description,info);
    root.append(versions,details);
    let record, snapshot=false, busy=false;
    const args = () => ({...ref,digest:record.digest,keptAt:record.keptAt});
    function choose(useCopy) {
      if (busy || snapshot===useCopy) return;
      snapshot=useCopy;
      void reload();
    }
    root.addEventListener('delivery-change',()=>{if (!busy && frame.alive()) void reload();});
    function preview() {return call('preview',args());}
    function saveCopy() {return call('save',args());}
    async function inspect() {
      if (!client?.artifactDelivery || !file.evidence) return null;
      const [item]=await call('inspect',[ref]);
      return item;
    }
    async function update(action,hash) {
      if (busy) return;
      busy=true;root.inert=true;frame.refresh.disabled=true;
      try {
        await call(action,{...args(),digest:hash});
        if (!frame.alive()) return;
        if (action==='forget') snapshot=false;
        await reload();
        if (frame.alive()) {
          info.textContent=action==='forget' ? t('已删除交付副本，当前文件保持原样。','Saved copy deleted. The current file is unchanged.') :
            action==='mark' ? t('已登记交付版本和摘要。','Delivery and file digest recorded.') :
              t('已在本机保留交付时副本。','Delivered copy saved on this device.');
        }
      } catch (err) {info.textContent=reason(err);}
      finally {
        root.inert=false;busy=false;frame.refresh.disabled=false;
        if (root.isConnected && document.activeElement===document.body) summary.focus({preventScroll:true});
      }
    }
    function render(item,current) {
      record=item;
      versions.replaceChildren();description.replaceChildren();info.textContent='';
      const paragraph = text=>description.append(element('p','',text));
      const controls=element('div','delivery-controls');
      if (!item) {
        summary.textContent=t('未保留交付副本 · 仅当前文件','No saved delivery · current file only');
        paragraph(t('本机无法核验这条记录的交付来源。','The origin of this delivery could not be verified on this device.'));
        return;
      }
      const delivered=Boolean(item.deliveredAt);
      if (item.retained) {
        for (const [key,label] of [[false,t('当前文件','Current file')],[true,t('交付时版本','Delivered version')]]) {
          const target=button(label,'delivery-tab',()=>choose(key));
          target.setAttribute('aria-pressed',String(snapshot===key));
          target.dataset.version=key?'snapshot':'current';
          versions.append(target);
        }
      }
      summary.textContent=item.retained ? t('交付详情','Delivery details') :
        delivered ? t('已交付 · 未留副本，仅当前文件','Delivered · current file only, no saved copy') :
          evidence(item.kind)+' · '+t('交付与版本','Delivery and versions');
      const agent=typeof provider==='function' ? provider(item.harness)?.name : item.harness;
      paragraph([evidence(item.kind),agent,date(item.registeredAt)].filter(Boolean).join(' · '));
      const sourceChat=window.displayOrigin?.(message)?.chat || chat;
      const origin=element('p','delivery-origin',t('来源任务','Source task')+' · '+(sourceChat.title || item.chatId)+' · '+item.replyId.slice(-8));
      origin.title=item.runId;
      description.append(origin);
      if (item.kind==='reference' || item.kind==='observed')
        paragraph(t('目录变化可能来自其他任务。引用和观察记录均不能证明作者。','Another task may have changed this file. Links and change notices do not identify the writer.'));
      if (delivered) {
        paragraph([t('交付时间','Delivered'),date(item.deliveredAt),bytes(item.size)].join(' · '));
        description.append(element('code','delivery-digest','SHA-256 '+item.digest));
      }
      if (item.retained) {
        paragraph(t('本机副本保留于','Local copy saved')+' '+date(item.keptAt));
        const remove=button(t('删除副本','Delete copy'),'dialog-btn danger',()=>{
          if (!remove.dataset.confirm) {
            remove.dataset.confirm='true';remove.textContent=t('确认删除副本','Confirm deletion');
            info.textContent=t('删除后可能无法再次查看交付时的内容。','Deleting the copy may make the delivered version unavailable.');
          } else void update('forget',item.digest);
        });
        remove.addEventListener('blur',()=>{
          delete remove.dataset.confirm;remove.textContent=t('删除副本','Delete copy');info.textContent='';
        });
        controls.append(remove);
      } else {
        paragraph(t('未保留副本，只能查看当前文件。交付仅在本机登记，不会发送给其他人。',
          'Only the current file is available. Marking a delivery records it locally without sending it to anyone.'));
        const available=current?.status==='available' && current.digest &&
          (delivered ? current.digest===item.digest : !current.changed);
        if (available && window.CognixPrivacy?.settings.historyEnabled) {
          paragraph(t('副本仅存本机，单件最多 8 MiB。可在「数据控制」清理。','Copies stay on this device, up to 8 MiB each. Manage them in Data controls.'));
          if (!delivered) controls.append(button(t('仅标记交付','Mark delivered'),'dialog-btn',()=>update('mark',current.digest)));
          controls.append(button(delivered ? t('保留交付副本','Keep a copy') : t('交付并保留副本','Mark and keep a copy'),
            'dialog-btn primary',()=>update('keep',current.digest)));
        } else if (!window.CognixPrivacy?.settings.historyEnabled)
          paragraph(t('须开启聊天历史才能登记交付。','Enable chat history to mark a delivery.'));
        else if (current?.size>8*1024*1024)
          paragraph(t('交付文件上限为 8 MiB，可另存原件。','The delivery limit is 8 MiB. You can save the original separately.'));
        else paragraph(t('当前文件缺失或已更改，无法确认原版本。','The file is missing or has changed. The original version cannot be verified.'));
      }
      description.append(controls);
    }
    return {inspect,render,preview,saveCopy,get snapshot(){return snapshot;},reset(){snapshot=false;}};
  }

  return {badge,panel,evidence,date,bytes};
})();
