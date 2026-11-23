let agentData = null, agentBusy = false, agentLoading = null, agentStopping = null;
const agentOption = (value,label,current) => '<option value="' + esc(value) + '"' + (current === value ? ' selected' : '') + '>' + esc(label) + '</option>';
const agentInput = (name,label,value,type = 'text',required = false) => '<label>' + label + '<input name="' + name + '" type="' + type +
  '" value="' + esc(value) + '"' + (required ? ' required' : '') + '></label>';
const agentButton = (label,act,solid = false) => '<button class="btn ' + (solid ? 'solid' : '') + '" type="button" data-agent="' + act + '">' + label + '</button>';
const agentSubmit = label => '<button class="btn solid" type="submit">' + label + '</button>';
const agentLink = (url,label) => /^https?:\/\//i.test(String(url||'')) ?
  '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + label + ' ↗</a>' : '';
const agentText = (name,label,value) => '<label>' + label + '<textarea name="' + name + '" rows="3">' + esc(value) + '</textarea></label>';
const agentSection = (title,content) => '<section class="agent-box"><h2>' + title + '</h2>' + content + '</section>';
function agentPage(sub) {
  const tab = ['apply','setup'].includes(sub) ? sub : 'interviews';
  const tabs = '<div class="tabs">' + [['interviews','面试邮件'],['apply','批量投递'],['setup','账号和模型']].map(([id,label]) =>
    '<a href="#/agent' + (id === 'interviews' ? '' : '/' + id) + '" class="' + (tab === id ? 'on' : '') + '"' +
    (tab === id ? ' aria-current="page"' : '') + '>' + label + '</a>').join('') + '</div>';
  return ph('求职 Agent') + tabs + (!agentData ? '<p class="empty">正在读取 Agent…</p>' :
    tab === 'apply' ? agentApply() : tab === 'setup' ? agentSetup() : agentInterviews());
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
  const { account, searchConfigured, boss, emailBatch, profile, sample } = agentData;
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
    agentSection('BOSS 直聘', '<p class="mute">' + (sample ? '用虚构岗位演练一批站内投递。' : '沿用已配置的求职方向，每批最多联系 10 个合适岗位。') + '</p>' +
      (sample && boss ? '<a class="btn" href="#/table">查看投递回执</a>' : agentButton(sample ? '模拟投递 10 个' : '启动 BOSS 投递', 'boss',true)) +
      bossResult) +
    agentSection('邮件投递', '<form class="agent-fields" data-agent-form="discover">' +
      (sample && emailBatch ? '<p class="mute">样例岗位已生成。展开下方列表可预览邮件。</p>' :
        agentInput('query','岗位方向和城市',profile.direction || (sample ? 'AI 产品经理 杭州' : ''),'text',true) +
        '<div class="acts">' + agentSubmit(sample ? '生成 10 个样例岗位' : '搜索并预览') + '</div>') + '</form>' +
      (!sample && (!account || !searchConfigured || !profile.resume) ? '<p class="mute">准备好邮箱、搜索密钥和自己的 PDF 简历后即可搜索。 <a href="#/agent/setup">账号和模型</a></p>' : '')) +
    '</div>' + (!emailBatch ? '' : '<form class="agent-results" data-agent-form="send" data-agent-id="' + esc(emailBatch.id) + '">' +
      '<h3>邮件批次 · ' + emailBatch.jobs.length + ' 个岗位</h3>' + (emailBatch.jobs.length ? '<p class="mute">附件 ' +
        esc(emailBatch.resumeName) + '</p>' : '<p class="empty">没有找到能核实邮件投递方式的合适岗位。</p>') +
      (sample && sent ? '<p>已模拟发送 ' + sent + ' 封 · <a href="#/table">查看投递回执</a></p>' : '') +
      (sample && haveReady ? '<p class="mute">默认选中待发岗位。展开任意一条可预览正文、取消选择。</p>' : '') + emailRows +
      (haveReady ? agentSubmit(sample ? '模拟发送所选邮件' : '发送所选投递邮件') : '') + '</form>');
}
function agentSetup() {
  const { isolated, sample, account, model, modelConfigured, profile } = agentData;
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
      '<p class="mute">' + (modelConfigured ? '已找到模型密钥' : '还没有找到模型密钥') +
      ' · 邮件找岗读取 ' + esc(agentData.searchVariable) + '</p><div class="acts">' + agentSubmit('保存模型设置') + agentButton('测试模型连接','model-test') + '</div></form>') +
    agentSection('求职档案', '<form class="agent-fields" data-agent-form="profile">' +
      agentInput('direction','求职方向',profile.direction) + agentInput('resume','本机简历 PDF 路径',profile.resume) +
      agentText('facts','可用于投递的本人经历',profile.facts) + '<div class="acts">' + agentSubmit('保存求职档案') + '</div></form>') +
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
document.addEventListener('submit',async event=>{
  const form = event.target;
  const kind = form.dataset.agentForm;
  if (!kind) return;
  event.preventDefault();
  if (agentBusy) return;
  const data = new FormData(form), body = Object.fromEntries(data), button = event.submitter || form.querySelector('button[type=submit]');
  if (kind === 'interview') return agentAction(button,'interview',{...body,kind:'save',id:form.dataset.agentId},'已更新投递表并登记日程');
  if (kind === 'discover') return agentAction(button,'email/discover',body,r=>'找到 ' + r.jobs.length + ' 个可预览岗位');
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
