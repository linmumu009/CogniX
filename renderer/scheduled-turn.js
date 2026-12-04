'use strict';

// The host sends a claimed occurrence to one ready workspace. Keep the user's
// current selection and draft intact while using the ordinary interactive runner.
window.CognixScheduledTurn = (() => {
  async function dispatch({task,run}) {
    const runId = run.id, chatId = 'schedule-'+runId, replyId = 'result-'+runId;
    const historyOn = () => window.CognixPrivacy?.settings.historyEnabled === true;
    if (!historyOn()) {
      await api.schedules.dispatchFailed(runId,'聊天历史已关闭，无法保存此次计划任务的结果。');
      return;
    }
    if (!await queueSync(true)) {
      await api.schedules.dispatchFailed(runId,'未能读取当前对话，请检查本机存储。');return;
    }
    let reason = '计划任务未能启动，请检查连接和工作目录。';
    let available;
    try {
      if (task.providerId) await refreshProviderConnections();
      if (!availability.size) await detect();
      available = availability.get(task.harness)?.available;
      if (!available)
        reason = '无法使用计划任务选定的智能体，请在智能体管理中检查安装状态。';
    } catch { reason = '无法读取计划任务的模型连接，请在智能体管理中检查连接。'; }
    if (!historyOn()) {await api.schedules.dispatchFailed(runId,'聊天历史已关闭。');return;}
    // Repeated delivery must never start a second turn or overwrite a receipt.
    if (state.chats.some(item => item.id === chatId)) return;
    const chat = Object.assign(createChat(task),{id:chatId,title:task.name,draft:task.prompt});
    state.chats.unshift(chat);
    if (available) {
      // No attachments, prior conversations, tab tools or selected research mode
      // are inherited from the window receiving the occurrence.
      try {
        await startTurn(chat,{text:task.prompt.trim(),attachments:[],previousId:null,scheduledRunId:runId,
          researchChoice:{mode:'off'},onError:message => {reason=message;}});
      } catch { reason='无法提交计划任务，请检查本机存储。'; }
      if (chat.messages.some(reply => reply.id === replyId)) return;
    }
    if (historyOn() && state.chats.includes(chat) && !chat.messages.length) {
      const at=Date.now(), question={id:uid(),parentId:null,role:'user',text:task.prompt,files:[]};
      const reply={id:replyId,parentId:question.id,role:'assistant',status:'error',text:'',note:reason,
        timeline:[],startedAt:at,finishedAt:at,harness:task.harness,model:task.model,providerId:task.providerId};
      chat.messages.push(question,reply);chat.headId=replyId;chat.updated=at;
      chat.unread=chat !== selected();
      if (chat.draft === task.prompt) chat.draft='';
      if (chat === selected()) render(); else {renderSidebar();CognixTasks.sync();}
      if (await save(true) && baseline.chats.find(row => row.id === chatId)?.messages.some(message => message.id === replyId)) return;
    }
    await api.schedules.dispatchFailed(runId,reason);
  }

  function wire() {
    api?.schedules?.onDispatch(job => dispatch(job).catch(() => notice(uiText('未能记录计划任务状态，请检查运行记录。',
      'Could not save the scheduled run status. Check its history.'))));
  }
  return {wire};
})();
