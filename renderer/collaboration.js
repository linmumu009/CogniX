'use strict';

window.CognixCollaboration = (() => {
  const t=(zh,en)=>uiText(zh,en);
  const service=()=>window.cognix.collaboration;
  const type={answer:['回答版本','Answer version'],chat:['对话','Conversation'],page:['Space 页面','Space page'],
    project:['项目','Project'],material:['资料','Library item'],task:['计划任务','Scheduled task'],
    preset:['助手预设','Assistant preset'],artifact:['成果','Artifact']};
  const roles={view:['查看','View'],chat:['聊天与评论','Chat and comment'],edit:['编辑','Edit'],
    owner:['管理员','Administrator'],deny:['禁止访问','No access'],inherit:['继承','Inherit']};
  const kindLabel=kind=>t(...type[kind]);
  const roleLabel=role=>t(...roles[role]);
  const control=(name,action,primary=false)=>button(name,'dialog-btn'+(primary ? ' primary' : ''),action);
  const paragraph=(zh,en)=>element('p','modal-note',t(zh,en));
  const input=(value='',kind='text')=>Object.assign(element('input','modal-input'),{type:kind,value});
  const area=(value='',rows=5)=>Object.assign(element('textarea','modal-input'),{value,rows});
  let returnFocus;

  function feedback(view,state,text) {
    if (!view.dialog.open) return;
    view.status.dataset.state=state;
    view.status.textContent=text;
  }

  function avatar(name) {
    const letters=name.trim().split(/\s+/).slice(0,2).map(word=>Array.from(word)[0]).join('');
    const badge=element('span','share-avatar',letters.toLocaleUpperCase() || '·');
    badge.setAttribute('aria-hidden','true');
    return badge;
  }

  function person(name,detail) {
    const item=element('div','share-person'),text=element('div','share-person-text');
    text.append(element('strong','',name));
    if (detail) text.append(element('span','share-muted',detail));
    item.append(avatar(name),text);
    return item;
  }
  function field(name,node) {
    const label=element('label',node.type==='checkbox' ? 'share-field share-checkbox' : 'share-field'),caption=element('span','',name);
    caption.id='collaboration-'+uid();node.setAttribute('aria-labelledby',caption.id);
    label.append(caption,node);return label;
  }
  const select=(entries,value='')=>{
    const node=element('select','modal-input');
    for (const [id,title] of entries) node.append(optionFor(id,title));
    node.value=value;return node;
  };
  const roleSelect=(choices,value)=>select(choices.map(role=>[role,roleLabel(role)]),value);

  function screen(title) {
    const previous=$('collaborationDialog');
    if (!previous?.open) returnFocus=document.activeElement;
    if (previous) {previous.close();previous.remove();}
    const dialog=element('dialog','collaboration-dialog');dialog.id='collaborationDialog';
    dialog.setAttribute('aria-labelledby','collaborationTitle');
    const header=element('div','modal-head'),heading=element('h2','',title);heading.id='collaborationTitle';
    header.append(heading,iconButton('x',t('关闭分享与协作','Close collaboration'),'icon-btn',()=>dialog.close()));
    const body=element('div','share-body'),status=element('p','share-status');status.setAttribute('role','status');
    dialog.append(header,body,status);document.body.append(dialog);
    dialog.addEventListener('keydown',event=>{if (event.key==='Escape') event.stopPropagation();});
    dialog.addEventListener('close',()=>{
      dialog.remove();
      if (!document.querySelector('dialog[open]') && returnFocus?.isConnected)
        (returnFocus.getClientRects().length ? returnFocus : $('toggleSidebar')).focus({preventScroll:true});
    },{once:true});
    dialog.showModal();
    return {dialog,body,status,heading};
  }

  async function run(view,operation) {
    if (view.busy) return;
    const origin=document.activeElement;
    view.busy=true;view.body.inert=true;view.body.setAttribute('aria-busy','true');
    feedback(view,'busy',t('正在处理…','Working…'));
    try {await operation();}
    catch(error) {feedback(view,'error',providerError(error));}
    finally {
      view.busy=false;view.body.inert=false;view.body.removeAttribute('aria-busy');
      if (view.dialog.open) {
        if (view.status.dataset.state==='busy') feedback(view,'','');
        const explicit=view.focusAfter;
        const target=explicit || (view.body.contains(origin) ? origin : null);
        view.focusAfter=null;
        target?.focus({preventScroll:!explicit});
      }
    }
  }

  function blockView(block,showLabel=true) {
    const section=element('section','share-block');
    if (showLabel) section.append(element('strong','',block.label));
    if (block.text) section.append(element('pre','',block.text));
    if (block.image && /^data:image\/(?:png|jpeg|webp|gif);base64,/.test(block.image)) {
      const image=element('img');image.src=block.image;image.alt=block.label;section.append(image);
    }
    if (block.unavailable) section.append(paragraph('图片原件不可用。','The original image is unavailable.'));
    return section;
  }

  function rows(holder,items,draw) {
    for (const item of items) holder.append(draw(item));
    return holder;
  }

  function linkOutput(view,value,label) {
    const output=element('div','share-link');
    const header=element('p','share-link-label',label);header.prepend(CognixIcon('link'));
    const box=input(value,'url');box.readOnly=true;box.setAttribute('aria-label',t('生成的分享链接','Generated share link'));
    const copy=control(t('复制链接','Copy link'),async ()=>{
      try {await navigator.clipboard.writeText(value);feedback(view,'success',t('已复制链接。','Link copied.'));}
      catch {
        box.focus();box.select();
        feedback(view,'error',t('无法写入剪贴板。请按 Ctrl+C 复制选中的链接。','Clipboard unavailable. Press Ctrl+C to copy the selected link.'));
      }
    },true);
    copy.prepend(CognixIcon('copy'));
    const actions=element('div','share-link-actions');actions.append(box,copy);
    output.append(header,actions);
    view.body.querySelector('.share-link-slot')?.replaceChildren(output);
    feedback(view,'success',t('链接已就绪。','Link is ready.'));
    if (view.busy) view.focusAfter=copy; else copy.focus();
  }

  function hostForm(view,info,onSave) {
    const {policy,address}=info.host;
    const form=element('form','share-form share-host-form');
    const name=input(policy.name),port=input(String(policy.port),'number'),url=input(policy.address,'url');
    name.required=true;name.maxLength=80;port.min='1024';port.max='65535';port.required=true;
    url.placeholder='https://example.org';
    const toggle=(key,zh,en)=>field(t(zh,en),Object.assign(input('','checkbox'),{checked:policy[key],name:key}));
    form.append(field(t('工作区名称','Workspace name'),name),field(t('回环端口','Loopback port'),port),
      field(t('分享地址（通过 HTTPS 或回环隧道）','Share address (HTTPS or a local tunnel)'),url),
      toggle('enabled','启用协作主机','Enable collaboration host'),toggle('allowInvites','允许一次性成员邀请','Allow one-time member invitations'),
      toggle('allowLinks','允许持链接者在浏览器查看','Allow anyone with a browser view link'),
      toggle('allowPresets','允许分享助手预设','Allow shared assistant presets'));
    const saveButton=control(t('保存协作设置','Save collaboration settings'),()=>{},true);saveButton.type='submit';form.append(saveButton);
    form.onsubmit=event=>{
      event.preventDefault();void run(view,async ()=>{
        const patch=Object.fromEntries([...form.querySelectorAll('input[type=checkbox]')].map(node=>[node.name,node.checked]));
        await service().host('configure',{...patch,name:name.value,port:Number(port.value),address:url.value});
        await onSave();
      });
    };
    const state=element('span','share-badge',info.host.online ? t('主机在线','Host online') : t('主机离线','Host offline'));
    state.dataset.state=info.host.online ? 'success' : 'idle';
    const status=element('div','share-line');status.append(state);
    if (info.host.online || info.host.error) status.append(element('span','share-muted',info.host.error || address));
    return [status,paragraph('服务绑定本机。另一台设备需要能访问设置中的分享地址。',
      'The service binds locally. Other devices need access to the share address above.'),form];
  }

  function open() {
    const view=screen(t('分享与协作','Sharing and collaboration'));
    void run(view,async ()=>{
      const info=await service().info();
      if (!info.allowed) {view.body.append(paragraph('请先开启聊天历史，或等待本机数据维护结束。','Enable history or wait for local data maintenance.'));return;}
      const settings=element('details','share-settings');settings.open=!info.host.online;
      settings.append(element('summary','',t('协作主机和团队策略','Host and team policy')),
        ...hostForm(view,info,()=>open()));
      view.body.append(control(t('打开链接或邀请','Open link or invitation'),openLink,true),settings);
      if (info.host.objects.length) view.body.append(element('h3','',t('本机托管的分享','Hosted shares')),
        rows(element('div','share-list'),info.host.objects,item=>control(kindLabel(item.kind)+' · '+item.title,()=>ownerObject(item.id))));
      if (info.host.members.length) view.body.append(element('h3','',t('团队成员','Team members')),
        rows(element('div','share-list'),info.host.members,member=>{
          const row=element('div','share-member');row.append(person(member.name),control(t('移除成员','Remove member'),()=>{
            if (confirm(t('移除此成员在整个工作区的访问权限？','Remove this member from the entire workspace?')))
              return run(view,async ()=>{await service().host('removeMember',{member:member.id});open();});
          }));return row;
        }));
      if (info.peers.length) view.body.append(element('h3','',t('我加入的工作区','Joined workspaces')),
        rows(element('div','share-list'),info.peers,peer=>{
          const row=element('div','share-line');row.append(peer.joined ? control(peer.name+' · '+peer.address,()=>browse(peer)) :
            element('span','',t('未完成的邀请 · ','Unfinished invitation · ')+peer.address),
            control(t('移除本机身份','Forget local identity'),()=>{
              if (confirm(t('移除本机凭据？再次加入需要新邀请。','Forget this device identity? You will need a new invitation.')))
                return run(view,async ()=>{await service().forget(peer.id);open();});
            }));return row;
        }));
    });
  }

  function browse(peer) {
    const view=screen(peer.name);
    view.body.append(control(t('返回协作','Back to collaboration'),open));
    void run(view,async ()=>{
      const shelf=await service().objects(peer.id);view.heading.textContent=shelf.workspace;
      if (!shelf.objects.length) view.body.append(paragraph('当前没有可访问的分享。','There are no accessible shares.'));
      rows(view.body,shelf.objects,item=>control(kindLabel(item.kind)+' · '+item.title,()=>memberObject(peer.id,item.id)));
    });
  }

  function openLink() {
    const view=screen(t('打开链接或邀请','Open link or invitation'));
    const url=input('','url');url.maxLength=1600;url.required=true;
    const form=element('form','share-form'),result=element('div','share-open-result');
    const submit=control(t('打开链接','Open link'),()=>{},true);submit.type='submit';
    form.append(field(t('完整的 CogniX 链接','Full CogniX link'),url),submit);
    view.body.append(control(t('返回协作','Back to collaboration'),open),form,result);
    form.onsubmit=event=>{
      event.preventDefault();void run(view,async ()=>{
        result.replaceChildren();const raw=url.value.trim(),preview=await service().link(raw);
        if (!preview.invited) {openDetails(preview,{raw});return;}
        const name=input();name.maxLength=80;
        result.append(element('h3','',preview.title),element('p','',preview.workspace+' · '+roleLabel(preview.role)),
          ...(!preview.known ? [field(t('成员显示名称','Member display name'),name)] : []),
          control(t('接受邀请','Accept invitation'),()=>run(view,async ()=>openDetails(await service().join(raw,name.value),{})),true));
      });
    };
    url.focus();
  }

  function share(source) {
    const view=screen(t('分享前预览','Preview before sharing'));
    view.dialog.dataset.view='preview';
    void run(view,async ()=>{
      const info=await service().info();
      if (!info.allowed) throw new Error(t('临时聊天和维护状态下无法发布。','Publishing is unavailable in temporary chat or during maintenance.'));
      if (!info.host.online) {view.body.append(...hostForm(view,info,()=>share(source)));return;}
      if (source.kind==='preset' && !info.host.policy.allowPresets) throw new Error(t('团队策略已限制分享助手预设。','Team policy restricts sharing assistant presets.'));
      if (['answer','chat'].includes(source.kind) && !await save(true)) throw new Error(t('请先保存对话。','Save the conversation first.'));
      const payload=await service().preview(source);
      view.heading.textContent=t('分享前预览','Preview before sharing')+' · '+kindLabel(payload.kind);
      const title=input(payload.title);title.maxLength=180;
      view.body.append(paragraph('选中的内容会成为服务器上的独立副本。请核对标题、正文里的路径和引用。草稿、原生会话、连接凭据与本机工作目录字段不会发布。',
        'Selected content becomes a separate server copy. Review the title, paths in text and quotations. Drafts, native sessions, connection credentials and workspace fields are omitted.'),
        field(t('共享标题','Shared title'),title));
      const projects=info.host.objects.filter(row=>row.kind==='project');
      const parent=select([['',t('独立授权','Independent access')],...projects.map(row=>[row.id,row.title])]);
      const origin=select([['',t('无','None')],...info.host.objects.filter(row=>row.kind!=='preset' || info.host.policy.allowPresets).map(row=>[row.id,row.title])]);
      if (payload.kind!=='project') view.body.append(field(t('从共享项目继承权限','Inherit permissions from shared project'),parent));
      view.body.append(field(t('关联已发布来源（单独判断访问权限）','Link a published source (its own access applies)'),origin));
      const list=element('div','share-preview');
      const boxes=payload.blocks.map((block,index)=>{
        const box=input(String(index),'checkbox');box.checked=block.type==='content' || payload.blocks.length===1;
        box.disabled=block.unavailable || payload.kind==='page' && index===0;
        const row=element('details','share-preview-section');
        const label=(block.type==='attachment' ? t('附件','Attachment')+' · ' :
          block.type==='reference' ? t('引用','Excerpt')+' · ' : '')+block.label;
        const item=element('div','share-preview-item');
        const summary=element('summary','',t('预览','Preview'));
        summary.setAttribute('aria-label',t('预览','Preview')+' · '+label);
        row.append(summary,blockView(block,false));row.open=block.type==='content' || payload.blocks.length===1;
        item.append(field(label,box),row);list.append(item);
        return [box,block];
      });
      if (payload.truncated) view.body.append(paragraph('仅列出前 240 项。','Only the first 240 items are shown.'));
      const selectedBlocks=()=>boxes.flatMap(([box,block],index)=>box.checked && !block.unavailable ? [index] : []);
      const footer=element('div','share-preview-footer'),selection=element('span','share-muted');
      const updateCount=()=>{selection.textContent=t('已选 {count} 项','{count} selected').replace('{count}',String(selectedBlocks().length));};
      list.onchange=updateCount;updateCount();
      footer.append(selection,control(t('发布所选内容','Publish selected content'),()=>run(view,async ()=>{
        const row=await service().publish({token:payload.token,include:selectedBlocks(),title:title.value,parent:parent.value,source:origin.value});
        ownerObject(row.id);
      }),true));
      view.body.append(list,footer);
    });
  }

  async function access(view,row,policy,reload) {
    const actions=element('section','share-access');
    const links=element('div','share-actions');
    const members=element('div','share-members');
    const pausedPreset=row.content.kind==='preset' && !policy.allowPresets;
    if (pausedPreset) actions.append(paragraph('团队策略已暂停该助手预设的对外访问。','Team policy has suspended external access to this assistant preset.'));
    const memberLink=t('成员访问链接','Member-access link'),browserLink=t('浏览器查看链接','Browser view link');
    links.append(
      control(t('生成成员访问链接','Show member-access link'),()=>linkOutput(view,row.link,memberLink)),
      control(row.linked ? t('更换浏览器查看链接','Replace browser link') : t('生成浏览器查看链接','Create browser link'),
        ()=>run(view,async ()=>{const result=await service().host('link',{id:row.id,active:true});await reload();linkOutput(view,result.link,browserLink);})),
      ...(row.linked ? [control(t('撤销浏览器链接','Revoke browser link'),()=>run(view,async ()=>{
        await service().host('link',{id:row.id,active:false});await reload();
        feedback(view,'success',t('浏览器链接已撤销。','Browser link revoked.'));
      }))] : []));
    actions.append(element('h3','',t('共享权限','Share access')),links,element('div','share-link-slot'));
    if (!policy.allowLinks) actions.append(paragraph('团队策略已关闭浏览器查看链接。','Team policy disables browser view links.'));
    if (policy.allowInvites && !pausedPreset) {
      const role=roleSelect(['view','chat','edit'],'view');
      const target=select([['',t('新成员或持邀请的成员','New member or invitation holder')],...row.members.map(member=>[member.id,member.name])]);
      const inviteControls=element('div','share-invite');
      inviteControls.append(field(t('邀请角色','Invitation role'),role),field(t('邀请对象','Invitee'),target),
        control(t('生成一次性邀请','Create one-time invitation'),()=>run(view,async ()=>{
          const invite=await service().host('invite',{id:row.id,role:role.value,member:target.value});
          await reload();linkOutput(view,invite.link,t('一次性成员邀请','One-time member invitation'));
        })));
      actions.append(inviteControls);
      for (const invite of row.invites) actions.append(control(t('撤销未接受邀请','Revoke pending invitation')+' · '+roleLabel(invite.role)+' · '+invite.id.slice(0,7),
        ()=>run(view,async ()=>{await service().host('uninvite',{id:row.id,invite:invite.id});await reload();})));
    } else actions.append(paragraph('团队策略已关闭邀请。','Team policy disables invitations.'));
    if (row.members.length) members.append(element('h3','',t('成员访问','Member access')));
    for (const member of row.members) {
      const item=element('div','share-member');
      const next=roleSelect(['inherit','deny','view','chat','edit'],member.override);
      next.id='share-role-'+member.id;
      const saveRole=control(t('保存','Save'),()=>run(view,async ()=>{
        await service().host('grant',{id:row.id,member:member.id,role:next.value,policyRevision:row.policyRevision});
        await reload();
        view.focusAfter=$(next.id);
        feedback(view,'success',t('已保存成员权限。','Member access saved.'));
      }));
      saveRole.setAttribute('aria-label',t('保存成员权限','Save member access')+' · '+member.name);
      item.append(person(member.name,t('当前权限','Current access')+' · '+roleLabel(member.role)),
        field(t('调整 {name} 的角色','Change {name}’s role').replace('{name}',()=>member.name),next),saveRole);
      members.append(item);
    }
    const revoke=control(t('撤销整个分享','Revoke this share'),()=>{
      const message=row.content.kind==='project' ? t('撤销项目及其所有子分享？','Revoke this project and all child shares?') : t('撤销此分享及其链接？','Revoke this share and its links?');
      if (confirm(message)) return run(view,async ()=>{await service().host('revoke',{id:row.id});open();});
    });
    revoke.classList.add('danger');
    actions.append(members,revoke);
    return actions;
  }

  function ownerObject(id) {openDetails(null,{owner:true,id});}
  function memberObject(peer,id) {openDetails(null,{peer,id});}

  function openDetails(initial,options) {
    const id=options.id || initial.object.id,peer=options.peer || initial?.peer;
    const view=screen(initial?.object?.content.title || t('共享内容','Shared content'));
    const back=control(t('返回协作','Back to collaboration'),open),pane=element('div','share-object');
    const tools=element('div','share-line');view.body.append(tools,pane);
    let current,editDraft,commentDraft='';
    const request=(action,input={})=>options.owner ? service().host(action,{...input,id}) : service().object(peer,id,action,input);
    const refreshed=()=>options.raw ? service().link(options.raw).then(result=>result.object) : request('get');
    async function reload() {
      try {await draw(await refreshed());}
      catch(error) {pane.replaceChildren();view.heading.textContent=t('共享内容','Shared content');throw error;}
    }
    tools.append(back,control(t('刷新共享内容','Refresh shared content'),()=>run(view,reload)));
    async function draw(row) {
      current=row;view.heading.textContent=row.content.title;
      pane.replaceChildren(element('p','share-host-state',row.workspace+' · '+roleLabel(row.role)),...row.content.blocks.map(block=>blockView(block)));
      const mayChat=['chat','edit','owner'].includes(row.role),mayEdit=['edit','owner'].includes(row.role);
      if (row.note) pane.append(blockView({label:t('协作备注','Collaboration note'),text:row.note}));
      for (const item of row.related) pane.append(control((item.source ? t('打开来源','Open source') : kindLabel(item.kind))+' · '+item.title,
        ()=>options.owner ? ownerObject(item.id) : memberObject(peer,item.id)));
      if (mayChat && row.content.blocks.some(block=>block.text.trim())) pane.append(control(t('带入本机聊天','Continue in local chat'),()=>run(view,async ()=>{
        let snapshot;
        try {snapshot=await request('continue');}
        catch(error) {await reload().catch(()=>{});throw error;}
        if (!view.dialog.open) return;
        const chat=createChat(availableModelDefaults(state.modelDefaults.codex));state.chats.unshift(chat);
        attachToDraft(chat,{kind:'text',name:t('共享内容','Shared content')+'.txt',format:'txt',text:snapshot.excerpt});
        returnFocus=null;view.dialog.close();openChat(chat.id);
        notice(t('已将共享文字加入草稿，发送前可检查。','Shared text is in your draft. Review it before sending.'));
      })));
      if (mayEdit) {
        const isPage=row.content.kind==='page';
        const details=element('details','share-settings');details.open=Boolean(editDraft);
        details.append(element('summary','',t('编辑共享副本','Edit shared copy')));
        const title=input(editDraft?.title ?? row.content.title);title.maxLength=180;
        const text=area(editDraft?.text ?? row.content.blocks[0].text,8);text.maxLength=262144;
        const note=area(editDraft?.note ?? row.note,3);note.maxLength=16000;
        const read=()=>({revision:editDraft?.revision ?? row.revision,title:title.value,text:text.value,note:note.value});
        for (const field of [title,text,note]) field.oninput=()=>{editDraft=read();};
        if (isPage) details.append(field(t('共享页面标题','Shared page title'),title),field(t('共享页面正文','Shared page text'),text));
        details.append(field(t('协作备注','Collaboration note'),note),control(t('保存共享编辑','Save shared edit'),()=>run(view,async ()=>{
          editDraft=read();
          try {
            const after=await request('edit',editDraft);editDraft=null;await draw(after);
            feedback(view,'success',t('共享副本已保存。','Shared copy saved.'));
          }
          catch(error) {await reload().catch(()=>{});throw error;}
        }),true));
        if (editDraft && editDraft.revision!==row.revision) details.append(control(t('核对后用当前草稿覆盖新版','Use this draft against the current revision after review'),()=>{
          editDraft={...read(),revision:current.revision};void draw(current);
        }),control(t('放弃草稿并加载新版','Discard draft and load latest'),()=>{editDraft=null;void draw(current);}));
        pane.append(details);
      }
      if (options.owner || peer) {
        pane.append(element('h3','',t('评论','Comments')));
        for (const comment of row.comments) {
          const item=element('div','share-comment');item.append(element('strong','',comment.name),element('p','',comment.text));
          if (comment.canRemove) item.append(control(t('删除评论','Delete comment'),()=>run(view,async ()=>draw(await request('removeComment',{comment:comment.id})))));
          pane.append(item);
        }
        if (mayChat) {
          const comment=area(commentDraft,3);comment.maxLength=2000;comment.oninput=()=>{commentDraft=comment.value;};
          pane.append(field(t('写评论','Write a comment'),comment),control(t('发送评论','Post comment'),()=>run(view,async ()=>{
            try {const result=await request('comment',{text:comment.value});commentDraft='';await draw(result);}
            catch(error) {await reload().catch(()=>{});throw error;}
          })));
        }
      }
      if (options.owner) {
        // Mutation responses omit the administrator's private grants. Reload
        // through the local IPC before redrawing that section.
        const owner=row.members ? row : await request('get');
        const info=await service().info();
        pane.firstElementChild.after(await access(view,owner,info.host.policy,reload));
      }
    }
    void run(view,async ()=>initial ? draw(initial.object) : reload());
  }

  return {open,share};
})();
