'use strict';

window.CognixAccountUsage = (() => {
  const statuses = {
    unknown:['未知','Unknown'], authorized:['已连接','Connected'], 'signed-out':['未登录或已断开','Signed out or disconnected'],
    'api-key':['CLI 使用 API 密钥','CLI uses an API key'], 'saved-key':['已保存密钥','Saved key'],
    keyless:['未保存密钥','No saved key'], 'key-verified':['余额接口已验证密钥','Key verified by balance service'],
  };
  const notes = {
    'native-managed':['当前 CLI 配置由其供应商管理账号与额度。','Account and limits are managed by the provider in this CLI configuration.'],
    'native-unavailable':['暂时无法读取 Codex 原生账号。请检查 CLI 安装和登录状态。','The native Codex account could not be read. Check installation and sign-in.'],
    'limits-unavailable':['Codex 未提供当前限额窗口或点数。','Codex did not provide current quota windows or credits.'],
    'native-gemini':['在当前 Gemini CLI 中使用 /stats 查看该 CLI 报告的用量。','Use /stats in Gemini CLI to see usage reported by that CLI.'],
    'native-qwen':['Qwen Code 的 /stats 可查看本地活动；供应商账单由对应账号管理。','Use /stats in Qwen Code for local activity. Billing belongs to the provider account.'],
    'native-stepcode':['请在 Step Code 的供应商设置中确认账号，再到对应供应商查看账单。','Check the configured account in Step Code, then view billing with its provider.'],
    'siwc-settings':['这个应用授权关联到登录时选择的工作区。请在 ChatGPT 用量设置中核对账号、套餐和额度。','This app registration belongs to the workspace chosen during sign-in. Check the account, plan and limits in ChatGPT usage settings.'],
    'qwen-subscription':['此连接使用 Qwen Code 的订阅授权。请在 Qwen 账号中查看套餐和剩余额度。','This connection uses your Qwen Code subscription. Check your plan and remaining allowance in your Qwen account.'],
    'openai-org':['组织用量由有相应权限的 OpenAI 平台账号查看。打开后请核对组织和项目。','OpenAI organization usage requires suitable account permissions. Check the organization and project in the dashboard.'],
    'missing-key':['尚未配置可用于查询余额的密钥。','A key is needed to read the balance.'],
    'balance-denied':['供应商拒绝了余额查询，请检查密钥及权限。','The provider denied the balance request. Check the key and its permissions.'],
    'balance-unavailable':['暂时无法获取供应商余额。','The provider balance is currently unavailable.'],
    'balance-sufficient':['供应商报告当前余额可用于调用。','The provider reports sufficient balance for requests.'],
    'balance-insufficient':['供应商报告当前余额不足。','The provider reports insufficient balance for requests.'],
    'provider-unavailable':['该连接未提供可核实的账号套餐或余额接口，请在供应商后台查看。','This connection has no supported plan or balance endpoint. Check your provider dashboard.'],
  };
  const formats = value => new Intl.DateTimeFormat(document.documentElement.lang || undefined,
    {dateStyle:'medium',timeStyle:'short'}).format(value);

  function open(selection,{back} = {}) {
    openModal(uiText('账号、套餐与额度','Account, plan and limits'),body => mount(body,selection,{back}),{surface:'settings'});
  }

  function localUsage(providerId) {
    const section = element('section','local-usage');
    const header = element('div','local-usage-header');
    const range = element('select','modal-input');
    range.setAttribute('aria-label',uiText('统计时段','Usage period'));
    for (const [days,zh,en] of [[0,'全部记录','All history'],[1,'今天','Today'],[7,'近 7 天','Last 7 days'],[30,'近 30 天','Last 30 days']])
      range.append(new Option(uiText(zh,en),String(days)));
    header.append(element('h3','',uiText('此连接的 API 用量','API usage for this connection')),range);
    const results = element('div','local-usage-results');
    section.append(header,results,element('p','modal-note',uiText(
      '仅统计本机可读取的已完成回复。未上报用量的轮次、继承的历史和上下文占用不计入。费用与余额以供应商账单为准。',
      'Counts completed replies available on this device. Excludes unreported turns, inherited history and context occupancy. Check the provider for charges and balance.')));
    const format = new Intl.NumberFormat(document.documentElement.lang || undefined);
    const number = n => n == null ? '—' : format.format(n);
    function render() {
      const days = Number(range.value), start = new Date();
      start.setHours(0,0,0,0);
      start.setDate(start.getDate()+1-days);
      const usage = CognixConversationTurn.providerUsage(state.chats,providerId,days ? start.getTime() : 0);
      results.replaceChildren();
      if (!usage) { results.append(uiText('用量超出统计范围','Usage exceeds the supported range'));return; }
      const {reported,missing,total,groups} = usage;
      const summary = element('div','local-usage-summary');
      summary.append(element('strong','',reported ? number(total)+' Token' : uiText('暂无用量数据','No usage data')),
        element('span','',uiText('已统计 {n} 轮 · 未上报 {m} 轮','{n} reported · {m} unreported',{n:number(reported),m:number(missing)})));
      results.append(summary);
      if (!groups.length) return;
      const table = element('table');
      const labels = table.createTHead().insertRow();
      for (const text of [uiText('智能体 / 模型','Agent / model'),uiText('输入','Input'),uiText('输出','Output'),uiText('合计','Total')])
        labels.append(element('th','',text));
      const body = table.createTBody();
      for (const row of groups) {
        const tr = body.insertRow();
        const label = tr.insertCell();
        label.append(element('span','',provider(row.harness)?.name || row.harness || '—'),element('small','',row.model || '—'));
        for (const n of [row.input,row.output,row.total]) tr.insertCell().textContent = number(n);
      }
      results.append(table);
    }
    range.onchange = render;
    render();
    return section;
  }

  function mount(body,selection,{back} = {}) {
    const client = window.cognix?.accountUsage;
    if (!client) return;
    const details = element('div','account-usage');
    const status = element('p','settings-feedback');
    status.setAttribute('role','status');
    const report = (message,state = 'info') => {status.dataset.state=state;status.textContent=message;};
    const refresh = button(uiText('刷新','Refresh'),'dialog-btn',load);
    const actions = element('div','dialog-actions');
    if (back) actions.append(button(uiText('返回','Back'),'dialog-btn',back));
    actions.append(refresh);
    body.append(status,details,actions);
    let busy = false;
    function field(parent, label, value) {
      const p = element('p','provider-detail');
      p.append(element('strong','',label+'　'),document.createTextNode(value ?? uiText('未知','Unknown')));
      parent.append(p);return p;
    }
    async function load() {
      if (busy) return;
      busy = true; refresh.disabled = true;
      report(uiText('正在读取账号与额度…','Reading account and limits…'),'busy');
      try {
        const result = await client.read(selection);
        if (!body.contains(details)) return;
        details.replaceChildren(element('h3','',result.name));
        report('');
        const origin = {native:['CLI 原生配置','Native CLI configuration'],siwc:['ChatGPT 应用授权','ChatGPT app authorization'],
          'qwen-subscription':['Qwen Code 订阅授权','Qwen Code subscription authorization'],provider:['供应商 API 连接','Provider API connection']};
        field(details,uiText('来源','Source'),uiText(...origin[result.source]));
        field(details,uiText('状态','Status'),uiText(...(statuses[result.state] || statuses.unknown)));
        if (result.source === 'provider') details.append(localUsage(selection.providerId));
        else {
          field(details,uiText('账号','Account'),result.account);
          field(details,uiText('工作区','Workspace'),result.workspace);
          field(details,uiText('套餐','Plan'),result.plan);
        }
        if (!result.windows.length && !result.credits.length && !result.balances.length) {
          field(details,uiText('可用额度','Available quota'),null);
        }
        for (const row of result.windows) {
          const period = row.period === 'primary' ? uiText('主要窗口','Primary window') : uiText('次要窗口','Secondary window');
          const scope = [row.bucket,period,row.durationMins && uiText('{n} 分钟','{n} min',{n:row.durationMins})].filter(Boolean).join(' · ');
          const used = uiText('已使用 {n}%','{n}% used',{n:row.usedPercent});
          const window = field(details,scope,row.resetsAt ? used+' · '+uiText('重置时间','Resets')+' '+formats(row.resetsAt) : used);
          const meter = element('meter');
          meter.max = 100;meter.value = row.usedPercent;meter.setAttribute('aria-label',scope);
          window.append(meter);
        }
        for (const row of result.credits) {
          const credit = row.unlimited ? uiText('无限','Unlimited') : row.balance ??
            (row.hasCredits ? uiText('有可用点数，数量未知','Credits available, amount unknown') : uiText('无可用点数','No available credits'));
          field(details,[row.bucket,uiText('点数','Credits')].filter(Boolean).join(' · '),credit);
        }
        for (const row of result.balances) {
          const amounts = [row.total+' '+row.currency];
          if (row.granted !== null) amounts.push(uiText('赠送','Granted')+' '+row.granted);
          if (row.purchased !== null) amounts.push(uiText('充值','Purchased')+' '+row.purchased);
          field(details,uiText('可用余额','Available balance'),amounts.join(' · '));
        }
        for (const code of result.notes) {
          if (notes[code]) details.append(element('p','modal-note',uiText(...notes[code])));
        }
        field(details,uiText('查询时间','Checked'),formats(result.checkedAt));
        if (result.usagePage && client.openPage) {
          details.append(button(uiText('在官方后台查看','Open provider dashboard'),'library-link',async () => {
            try {await client.openPage(result.usagePage);}
            catch (error) {report(providerError(error),'error');}
          }));
        }
      } catch (error) {report(providerError(error),'error');}
      finally {busy = false;refresh.disabled = false;}
    }
    load();
  }
  return {open,mount,button:selection => button(uiText('账号、套餐与额度','Account, plan and limits'),'login-btn',() => open(selection))};
})();
