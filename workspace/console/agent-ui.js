let agentData = null, agentBusy = false, agentLoading = null, agentStopping = null;
let resumePreview = '', agentInboxWarnings = [];
const agentOption = (value,label,current) => '<option value="' + esc(value) + '"' + (current === value ? ' selected' : '') + '>' + esc(label) + '</option>';
const agentInput = (name,label,value,type = 'text',required = false) => '<label>' + label + '<input name="' + name + '" type="' + type +
  '" value="' + esc(value) + '"' + (required ? ' required' : '') + '></label>';
const agentButton = (label,act,solid = false) => '<button class="btn ' + (solid ? 'solid' : '') + '" type="button" data-agent="' + act + '">' + label + '</button>';
const agentSubmit = (label, disabled = false) => '<button class="btn solid" type="submit"' + (disabled ? ' disabled' : '') + '>' + label + '</button>';
const agentLink = (url,label) => /^https?:\/\//i.test(String(url||'')) ?
  '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + label + ' ↗</a>' : '';
const agentText = (name,label,value) => '<label>' + label + '<textarea name="' + name + '" rows="3">' + esc(value) + '</textarea></label>';
const agentSection = (title,content) => '<section class="agent-box"><h2>' + title + '</h2>' + content + '</section>';
const profileMemoryFormat = 'jobhunt-profile';
function encodeProfileMemory(profile) {
  return JSON.stringify({ format:profileMemoryFormat, version:1, direction:profile.direction || '', facts:profile.facts || '' },null,2) + '\n';
}
function decodeProfileMemory(text) {
  const value = JSON.parse(text.replace(/^\uFEFF/,''));
  if (value?.format !== profileMemoryFormat || value.version !== 1 ||
      typeof value.direction !== 'string' || value.direction.length > 160 || typeof value.facts !== 'string' || value.facts.length > 5000) {
    throw new Error('请选择工作台导出的求职记忆文件');
  }
  return { direction:value.direction, facts:value.facts };
}
function agentPage(sub) {
  const tab = ['inbox','apply','setup'].includes(sub) ? sub : 'interviews';
  const tabs = '<div class="tabs">' + [['interviews','面试邮件'],['inbox','消息汇总'],['apply','批量投递'],['setup','账号和模型']].map(([id,label]) =>
    '<a href="#/agent' + (id === 'interviews' ? '' : '/' + id) + '" class="' + (tab === id ? 'on' : '') + '"' +
    (tab === id ? ' aria-current="page"' : '') + '>' + label + '</a>').join('') + '</div>';
  return ph('求职 Agent') + tabs + (!agentData ? '<p class="empty">正在读取 Agent…</p>' :
    tab === 'apply' ? agentApply() : tab === 'setup' ? agentSetup() : tab === 'inbox' ? agentInbox() : agentInterviews());
}
function agentInbox() {
  const { boss, mail } = agentData.inbox || { boss:[], mail:[] };
  const bossRows = boss.map(item => '<li><b>' + esc([item.company,item.role].filter(Boolean).join(' · ')) + '</b> ' +
    esc(item.time || '') + '<p>' + esc(item.msg || '') + '</p></li>').join('');
  const mailRows = mail.map(item => '<li><b>' + esc(item.subject) + '</b> ' + esc(t5(item.time)) +
    (item.url ? ' · ' + agentLink(item.url,'原邮件') : '') + '</li>').join('');
  return '<div class="acts">' + agentButton('刷新 BOSS 和邮箱','inbox',true) + '</div>' +
    agentInboxWarnings.map(message => '<p class="banner">' + esc(message) + '</p>').join('') +
    '<div class="agent-layout">' + agentSection('BOSS 最近消息',bossRows ? '<ul>' + bossRows + '</ul>' :
      '<p class="mute">点击刷新后读取已登录账号的消息列表。</p>') +
    agentSection('近期招聘来信',mailRows ? '<ul>' + mailRows + '</ul>' :
      '<p class="mute">暂无招聘来信。可在<a href="#/agent/setup">账号和模型</a>连接邮箱。</p>') + '</div>';
}
function agentInterviews() {
  const { interview, auto, sample, account, isolated } = agentData;
  const title = (sample ? '运行样例邮件' : '检查面试邮件');
  const status = '已处理 ' + interview.history + ' 封邮件' + (interview.ready ? ' · ' + interview.ready + ' 封可自动处理' : '');
  return '<div class="agent-results">' +
    agentSection('面试邮件', '<p class="mute">' + esc(status) + '</p>' +
      (isolated && !account ? '<p><a href="#/agent/setup">连接自己的邮箱和模型</a>后就可以检查面试邮件。想先体验投递，可双击解压目录里的 Start-Sample.cmd。</p>' : '') +
      (sample ? '<p>用虚构来信试试面试登记，或直接进入<a href="#/agent/apply">批量投递</a>，模拟 BOSS 和邮件投递。</p>' : '') +
      '<div class="acts">' + agentButton(title,'scan',true) +
      (sample ? '' : agentButton(auto ? '关闭自动整理' : '开启自动整理','auto')) + '</div>') +
    (interview.pending.length ? '<h3>需要你确认 · ' + interview.pending.length + '</h3>' : '') +
    interview.pending.map(item => {
      const options = agentOption('','请选择对应岗位','') + item.candidates.map(r=>agentOption(r.id,
        [r.company,r.job,r.city,r.url ? r.url.split('/').pop() : ''].filter(Boolean).join(' · '),'')).join('');
      return '<article class="agent-box"><h3>' + esc(item.subject || item.company || '面试邀请') + '</h3><p class="mute">' + esc(item.reason) + ' · ' +
        esc([item.company,item.job].filter(Boolean).join(' / ')) + '</p>' + agentLink(item.sourceUrl,'原邮件') +
        '<form class="agent-fields" data-agent-form="interview" data-agent-id="' + esc(item.id) + '">' +
        (item.candidates.length ? '<label>关联岗位<select name="rowId" required>' + options + '</select></label>' +
          agentInput('start','面试时间',item.start.replace(' ','T'),'datetime-local',true) : '<p>投递表里还没有可选岗位。<a href="#/table">打开投递表</a></p>') +
        '<div class="acts">' + (item.candidates.length ? agentSubmit('确认并登记') : '') +
        '<button class="btn ghost" type="button" data-agent="ignore" data-agent-id="' + esc(item.id) + '">不登记这封</button></div></form></article>';
    }).join('') + '</div>';
}
function agentApply() {
  const { account, searchConfigured, modelConfigured, boss, emailBatch, profile, sample, isolated } = agentData;
  const missing = sample ? [] : [
    !account && '发件邮箱', !searchConfigured && '岗位搜索密钥', !profile.resume && '简历 PDF', !modelConfigured && '模型连接',
  ].filter(Boolean);
  const daily = !sample && !isolated && S?.status?.cards?.find(card=>card.key === 'apply');
  const stages = { ready:'待发送', sent:sample ? '模拟发送成功' : '已交给发信服务器', skipped:'已有记录，已跳过', sending:'发送状态待核实',
    uncertain:'发送状态待核实', failed:'发送失败' };
  const emailRows = (emailBatch?.jobs || []).map(job => '<details class="agent-box"><summary>' +
    esc(job.company + ' · ' + job.job + ' · ' + (stages[job.status] || job.status)) + '</summary><p>收件人 ' + esc(job.email) +
    '</p>' + (sample ? '' : '<p>' + agentLink(job.url,'招聘原文') + (job.evidence ? ' · ' + esc(job.evidence) : '') + '</p>') + '<pre>' +
    esc(job.subject + '\n\n' + job.body) + '</pre>' +
    (job.status === 'ready' ? '<label><input type="checkbox" name="selected" value="' + esc(job.id) + '" checked> 本批发送</label>' : '') + '</details>').join('');
  const haveReady = emailBatch?.jobs.some(j => j.status === 'ready');
  const sent = emailBatch?.jobs.filter(j => j.status === 'sent').length || 0;
  const bossResult = !boss ? '' : '<p class="mute">' + esc(boss.state === 'running' ? 'BOSS 正在筛选和投递…' :
    (sample ? '模拟发送 ' : '已联系 ') + boss.count + ' 个岗位' + (boss.held ? ' · ' + boss.held + ' 个留待核对' : '') + (boss.stop ? ' · '+boss.stop : '')) +
    '</p>' + (boss.jobs.length ? '<ul>' + boss.jobs.map(j => '<li>' + esc(j.company + ' · ' + j.title) + (j.partial ? '（仅默认招呼）' : '') + '</li>').join('') + '</ul>' : '');
  return '<div class="agent-layout">' +
    agentSection('BOSS 直聘', '<p class="mute">' + (sample ? '用虚构岗位演练一批站内投递。' :
      '按求职方向和已确认经历匹配职位，每批最多发 10 个站内招呼。附件在 BOSS 聊天里发送。') + '</p>' +
      (sample && boss ? '<a class="btn" href="#/table">查看投递回执</a>' : agentButton(sample ? '模拟投递 10 个' : '启动 BOSS 找岗与沟通', 'boss',true)) +
      (daily ? '<p class="mute"><a href="#/status">每日自动投递</a> · ' + esc(daily.summary) + '</p>' : '') +
      bossResult) +
    agentSection('邮件投递', '<form class="agent-fields" data-agent-form="discover">' +
      (sample && emailBatch ? '<p class="mute">样例岗位已生成。展开下方列表可预览邮件。</p>' :
        agentInput('query','岗位方向和城市',profile.direction || (sample ? 'AI 产品经理 杭州' : ''),'text',true) +
      '<div class="acts">' + agentSubmit(sample ? '生成 10 个样例岗位' : '搜索并预览',missing.length > 0) + '</div>') + '</form>' +
      (!sample && profile.resume ? '<p>附件 ' + esc(profile.resumeName || profile.resume.split(/[\\/]/).pop()) + '</p>' : '') +
      (missing.length ? '<p class="mute">还需配置 ' + esc(missing.join('、')) + '。 <a href="#/agent/setup">打开设置</a></p>' : '')) +
    '</div>' + (!emailBatch ? '' : '<form class="agent-results" data-agent-form="send" data-agent-id="' + esc(emailBatch.id) + '">' +
      '<h3>邮件批次 · ' + emailBatch.jobs.length + ' 个岗位</h3>' + (emailBatch.jobs.length ? '<p class="mute">附件 ' +
        esc(emailBatch.resumeName) + '</p>' : '<p class="empty">没有找到能核实邮件投递方式的合适岗位。</p>') +
      (sample && sent ? '<p>已模拟发送 ' + sent + ' 封 · <a href="#/table">查看投递回执</a></p>' : '') +
      (sample && haveReady ? '<p class="mute">默认选中待发岗位。展开任意一条可预览正文、取消选择。</p>' : '') + emailRows +
      (haveReady ? agentSubmit(sample ? '模拟发送所选邮件' : '发送所选投递邮件') : '') + '</form>');
}
function agentSetup() {
  const { isolated, sample, account, model, modelConfigured, profile, notifications } = agentData;
  if (sample && isolated) return agentSection('配置自己的账号',
    '<p>这里是离线样例。要连接 BOSS、邮箱或模型，请在解压目录双击 Start-Agent.cmd，再点「账号和模型」。</p>' +
    '<a class="btn" href="#/agent/apply">继续体验样例投递</a>');
  const help = isolated ? '<details class="agent-box"><summary>在 Windows 哪里设置授权码和模型密钥？</summary>' +
    '<p>按 Win 键，搜索「编辑帐户的环境变量」。在「用户变量」点「新建」，变量名填下方显示的名称，变量值填服务商给你的授权码或密钥。' +
    '保存后回到这里试连接。页面只填变量名。</p></details>' : '';
  return help + '<div class="agent-layout">' + agentSection('BOSS 直聘', '<p class="mute">' +
    (isolated ? '在弹出的专用 Chrome 里自行登录。看到 BOSS 消息页后，回到这里点「检查登录」。' : '使用当前工作台关联的 BOSS 浏览器。') + '</p><div class="acts">' +
    agentButton('打开 BOSS 登录','login',true) + agentButton('检查登录','verify-boss') + '</div>') +
    agentSection('邮箱账号', '<p class="mute">' + (account ? '当前连接 ' + esc(account.email) :
      isolated ? '支持 Gmail 和 QQ 邮箱。' : '可以继续读取现有 Gmail 检查记录，或连接邮箱直接收发。') +
      '</p><form class="agent-fields" data-agent-form="mailbox"><label>服务<select name="provider">' +
      agentOption('gmail','Gmail',account?.provider) + agentOption('qq','QQ 邮箱',account?.provider) + '</select></label>' +
      agentInput('email','邮箱地址',account?.email,'email',true) +
      agentInput('secretVariable','授权码的环境变量名',account?.secretVariable || 'JOBHUNT_MAIL_APP_PASSWORD','text',true) +
      '<p class="mute">Gmail 使用两步验证后生成的应用专用密码。QQ 邮箱使用开启 IMAP/SMTP 后生成的授权码。</p><div class="acts">' + agentSubmit('验证并连接邮箱') + '</div></form>') +
    agentSection('模型接口', '<form class="agent-fields" data-agent-form="model"><label>接口协议<select name="protocol">' +
      agentOption('openai','OpenAI 兼容 / DeepSeek',model.protocol) + agentOption('anthropic','Claude Messages',model.protocol) +
      agentOption('gemini','Gemini GenerateContent',model.protocol) + '</select></label>' +
      agentInput('endpoint','API 地址',model.endpoint,'url',true) + agentInput('model','模型名称',model.model,'text',true) +
      agentInput('keyVariable','密钥的环境变量名',model.keyVariable,'text',true) +
      (isolated ? '<label>模型 Key（可选）<input name="apiKey" type="password" autocomplete="off"></label>' +
        '<p class="mute">这里填入的 Key 只在本次运行期间有效。长期使用可配置上面的 Windows 用户变量。</p>' : '') +
      '<p class="mute">' + (modelConfigured ? '已找到模型密钥' : '还没有找到模型密钥') +
      ' · 邮件找岗读取 ' + esc(agentData.searchVariable) + '</p><div class="acts">' + agentSubmit('保存模型设置') + agentButton('测试模型连接','model-test') + '</div></form>') +
    agentSection('求职档案', '<form class="agent-fields" data-agent-form="resume">' +
      (profile.resume ? '<p>已选择 ' + esc(profile.resumeName || profile.resume.split(/[\\/]/).pop()) + '</p>' : '') +
      '<label>上传文字版简历 PDF（8 MB 以内）<input name="file" type="file" accept=".pdf,application/pdf" required></label>' +
      '<div class="acts">' + agentSubmit('导入简历') + (profile.resume ? agentButton('用模型分析简历','analyze-resume') : '') +
      '</div></form>' + (resumePreview ? '<details><summary>查看提取的简历文字</summary><pre>' + esc(resumePreview) + '</pre></details>' : '') +
      '<p class="mute">核对经历和求职方向后保存，之后才会用于岗位匹配和写投递内容。</p><form class="agent-fields" data-agent-form="profile">' +
      agentInput('direction','求职方向',profile.direction) + agentText('facts','可用于投递的本人经历',profile.facts) +
      '<div class="acts">' + agentSubmit('保存求职档案') + '</div></form>' +
      '<details class="agent-box"><summary>迁移求职记忆</summary><p class="mute">只带走已保存的求职方向和经历。导入后可核对，再点「保存求职档案」。</p><div class="acts">' +
      (profile.direction || profile.facts ? agentButton('导出求职记忆','export-profile-memory') : '') +
      agentButton('导入求职记忆','import-profile-memory') + '<input id="profileMemoryFile" type="file" accept=".json,application/json" hidden></div></details>') +
    (notifications ? agentSection('消息提醒 · Telegram', '<p class="mute">' +
      (notifications.enabled ? '已启用私聊提醒' : '配置后可接收新面试和待确认提醒') +
      (notifications.last ? ' · ' + esc(notifications.last) : '') + '</p>' +
      '<form class="agent-fields" data-agent-form="notifications">' +
      agentInput('chatId','Telegram 私聊 ID',notifications.chatId,'text',true) +
      '<p class="mute">先向你的机器人发 /start，再把 Bot Token 设为用户变量 ' + esc(notifications.secretVariable) + '。<a href="#/agent">面试邮件</a>可开启自动整理。</p>' +
      '<div class="acts">' + agentSubmit('发送测试并启用') + (notifications.enabled ? agentButton('关闭提醒','disable-notifications') : '') + '</div></form>') : '') +
    '</div>' + (sample ? '<p class="mute">此页使用虚构连接，不会连接外部账户。</p>' : '');
}
async function loadAgent(force = false) {
  if (agentLoading) return agentLoading;
  if (!force && agentData) return;
  agentLoading = (async () => {
    try {
      agentData = await api('GET','/api/agent');
      const n = $('#n-agent');
      if (n) {
        n.textContent = agentData.interview.pending.length || '';
        n.classList.toggle('hot', !!agentData.interview.pending.length);
      }
      if (route()[0] === 'agent') render();
      clearTimeout(agentStopping);
      if (agentData.boss?.state === 'running') agentStopping = setTimeout(()=>loadAgent(true),5000);
    } catch (err) { if (route()[0] === 'agent') toast('err',err.message); }
    finally { agentLoading = null; }
  })();
  return agentLoading;
}
async function agentAction(button, endpoint, body, message, { refresh = true } = {}) {
  if (agentBusy) return;
  button.disabled = true;
  agentBusy = true;
  try {
    const result = await api('POST','/api/agent/' + endpoint,body);
    toast('ok',typeof message === 'function' ? message(result) : message);
    if (refresh) {
      TABLE = null; CAL = null; INBOX = null;
      await loadAgent(true);
    }
  } catch (err) { toast('err',err.message); }
  finally { agentBusy = false; button.disabled = false; }
}
document.addEventListener('click',async event=>{
  const b = event.target.closest('[data-agent]');
  if (!b || agentBusy) return;
  const act = b.dataset.agent;
  if (act === 'export-profile-memory') {
    const url = URL.createObjectURL(new Blob([encodeProfileMemory(agentData.profile)],{ type:'application/json' }));
    const link = document.createElement('a');
    link.href = url; link.download = 'jobhunt-profile.json'; link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
    return;
  }
  if (act === 'import-profile-memory') { $('#profileMemoryFile').click(); return; }
  if (act === 'disable-notifications') return agentAction(b,'notifications',{kind:'disable'},'已关闭 Telegram 提醒');
  if (act === 'inbox') return agentAction(b,'inbox/refresh',{},r=>{
    agentInboxWarnings = r.warnings || [];
    return agentInboxWarnings.length ? '已更新可读取的渠道，其他渠道请看提示' : '消息已更新';
  });
  if (act === 'analyze-resume') {
    if (!await ask({ k:'简历分析',title:'把简历文字交给已配置的模型分析？',
      msg:'分析会在下方生成可编辑草稿。核对无误后再保存求职档案。',ok:'开始分析' })) return;
    return agentAction(b,'resume/analyze',{},draft=>{
      const form = document.querySelector('[data-agent-form="profile"]');
      if (form) { form.elements.facts.value = draft.facts; form.elements.direction.value = draft.direction || form.elements.direction.value; }
      return '已生成草稿，请核对后保存';
    },{refresh:false});
  }
  if (act === 'scan') return agentAction(b,'scan',{},r=>'已处理 ' + r.committed.length + ' 封 · 待确认 ' + r.pending.length + ' 封');
  if (act === 'auto') {
    const enabled = !agentData.auto;
    if (enabled && !await ask({ k:'面试邮件',title:'开启自动整理？',msg:'Agent 会定期检查已连接邮箱，核对岗位和面试时间后写入工作台。',ok:'开启' })) return;
    return agentAction(b,'auto',{enabled},r=>r.auto ? '已开启自动整理' : '已关闭自动整理');
  }
  if (act === 'ignore') return agentAction(b,'interview',{kind:'ignore',id:b.dataset.agentId},'这封邮件已从待确认移走');
  if (act === 'login') return agentAction(b,'boss/login',{},agentData.sample ? '样例未打开真实账号' : '请在 BOSS 浏览器完成登录，再点击检查登录');
  if (act === 'verify-boss') return agentAction(b,'boss/verify',{},'登录检查通过');
  if (act === 'model-test') {
    const form = b.closest('form');
    if (form.reportValidity()) return agentAction(b,'model/test',Object.fromEntries(new FormData(form)),'模型连接通过，可以保存这组设置', { refresh:false });
    return;
  }
  if (act === 'boss') {
    if (agentData.boss?.state === 'running') return toast('err','已有一批正在运行');
    if (!await ask({k:'BOSS 直聘',title:agentData.sample ? '模拟启动一批？' : '启动这一批 BOSS 投递？',
      msg:agentData.sample ? '演练只更新样例投递表。' : '按照求职方向筛选岗位并发送招呼语，每批最多 10 个。',
      ok:agentData.sample ? '模拟投递' : '启动'})) return;
    return agentAction(b,'boss',{confirm:true},r=>r.sample ? '模拟完成 ' + r.count + ' 个' : '已启动，可在此查看结果');
  }
});
document.addEventListener('change',async event=>{
  const input = event.target;
  if (input.id !== 'profileMemoryFile' || !input.files.length) return;
  const file = input.files[0];
  input.value = '';
  try {
    if (file.size > 65536) throw new Error('文件太大');
    const imported = decodeProfileMemory(await file.text());
    const form = document.querySelector('[data-agent-form="profile"]');
    if (!form) return;
    form.elements.direction.value = imported.direction;
    form.elements.facts.value = imported.facts;
    form.elements.direction.focus();
    toast('ok','已载入草稿，核对后保存求职档案');
  } catch (_) { toast('err','无法读取，请选择工作台导出的求职记忆文件'); }
});
document.addEventListener('submit',async event=>{
  const form = event.target;
  const kind = form.dataset.agentForm;
  if (!kind) return;
  event.preventDefault();
  if (agentBusy) return;
  const data = new FormData(form), body = Object.fromEntries(data), button = event.submitter || form.querySelector('button[type=submit]');
  if (kind === 'resume') {
    const file = data.get('file');
    if (!file || file.size > 8*1024*1024) return toast('err','请选择 8 MB 以内的简历 PDF');
    const reader = new FileReader();
    reader.onload = () => agentAction(button,'resume',{name:file.name,base64:String(reader.result).split(',')[1]},r=>{
      resumePreview = r.text;
      return '简历已导入，可核对提取文字或用模型分析';
    });
    reader.onerror = () => toast('err','读取简历失败，请重新选择文件');
    reader.readAsDataURL(file);
    return;
  }
  if (kind === 'interview') return agentAction(button,'interview',{...body,kind:'save',id:form.dataset.agentId},
    result=>result.conflict ? '日程待核对，详情见日历' : '已更新投递表并登记日程');
  if (kind === 'discover') return agentAction(button,'email/discover',body,r=>'找到 ' + r.jobs.length + ' 个可预览岗位');
  if (kind === 'notifications') {
    const chatId = String(body.chatId || '').trim();
    if (!/^[1-9]\d{0,15}$/.test(chatId)) return toast('err','请输入数字形式的 Telegram 私聊 ID');
    if (!await ask({k:'Telegram',title:'发送测试提醒并启用？',to:'私聊 ID ' + chatId,
      msg:'启用后，工作台检查到新面试或待确认事项时会发到这个私聊。',ok:'发送测试'})) return;
    return agentAction(button,'notifications',{kind:'enable',chatId,confirm:true},'Telegram 测试已发出，提醒已启用');
  }
  if (kind === 'send') {
    const selected = data.getAll('selected');
    if (!selected.length) return toast('err','请选择至少一个岗位');
    if (!await ask({k:'邮件投递',title:agentData.sample ? '模拟发送邮件？' : '发送这 ' + selected.length + ' 封求职邮件？',
      msg:agentData.sample ? '使用虚构邮箱和样例简历，结果会出现在样例投递表。' : '将使用已连接的发件邮箱、预览中的正文和简历附件。',
      ok:agentData.sample ? '模拟发送' : '确认发送'})) return;
    return agentAction(button,'email/send',{id:form.dataset.agentId,selected,confirm:true},r=>
      (r.sample ? '模拟发送 ' : '邮件服务器已接受 ') + r.jobs.filter(j=>j.status === 'sent').length + ' 封');
  }
  const labels = { model:'模型设置已保存', profile:'求职档案已保存', mailbox:'邮箱收发连接通过' };
  if (labels[kind]) return agentAction(button,kind,body,labels[kind]);
});
if (route()[0] === 'agent') loadAgent();
