const L = require('./lib.js');
const P = require('./position.js');
const B = require('./boss.js');
const provider = require('./model-provider.js');
const mailbox = require('./agent-mailbox.js');
const profileStore = require('./agent-profile.js');
const { createInterviewAgent } = require('./interview-agent.js');
const { createEmailApply, searchVariable } = require('./email-apply.js');
const { createNotifications, interviewNotices } = require('./agent-notifications.js');

function createAgentRoutes({ workspace, sample = false, isolated = false } = {}) {
  let sampleRows = [], storedBatch = null, auto = false, sampleProfile = {}, sampleModel = {
    protocol:'openai', endpoint:'https://api.example.test/v1', model:'sample-model', keyVariable:'SAMPLE_MODEL_KEY',
  };
  const sampleMails = () => {
    if (!sampleRows.length) {
      for (const [role, city] of [['content','杭州'],['platform','上海']]) {
        const url = 'https://careers.example.test/' + role;
        const id = workspace.mutate('rows',{kind:'save',company:'青屿工坊（样例）',job:'AI 产品经理',status:'已回复',city,url}).id;
        sampleRows.push({ id,url });
      }
    }
    const day = L.localIso(new Date(Date.now()+86400000)).slice(0,10);
    const fixed = { id:'demo-fixed',company:'青屿工坊（样例）',job:'AI 产品经理',interview:true, subject:'内容创作岗位一面邀请',
      positionLink:sampleRows[0].url,interviewAt:day + 'T14:00',interviewRound:'一面' };
    return [fixed, { ...fixed,id:'demo-copy',subject:'同一场面试的重复通知' },
      { ...fixed,id:'demo-ambiguous',subject:'上海团队邀请你参加一面，职位链接缺失',positionLink:'',interviewAt:day+'T16:00' }];
  };
  const useAuto = () => sample ? auto : L.loadConsoleState().agentAuto === true;
  const account = () => sample ? { provider:'gmail', email:'candidate@example.test', secretVariable:'SAMPLE_MAIL_KEY' } : mailbox.config();
  const readMails = () => sample ? (sampleRows.length ? sampleMails() : []) : account() ? mailbox.stored() :
    isolated ? [] : require('./gmail.js').recentMails({ days:30 });
  const interview = createInterviewAgent({ workspace,mails:readMails });
  const emailApply = createEmailApply({ workspace,sample,...(sample ? { load:()=>storedBatch,save:s=>{storedBatch=structuredClone(s);} } : {}) });
  const reminders = createNotifications();
  let checking = null, bossBatch = null, bossInbox = [], inboxRefresh = null;
  const currentProfile = () => sample ? sampleProfile : profileStore.load();
  const currentModel = () => sample ? sampleModel : provider.load();
  function messageUpdates() {
    const mails = sample ? [{ subject:'青屿工坊｜上海团队面试邀请', receivedAt:L.localIso() }] :
      account() ? mailbox.updates() : isolated ? [] : require('./gmail.js').recentMails({days:14});
    return {
      boss:sample ? [{ company:'青屿工坊（样例）', role:'AI 产品经理', msg:'想约一次视频面试', time:'今天', status:'' }] : bossInbox,
      mail:mails.map(m=>({ subject:m.subject || m.company || '', time:m.receivedAt || m.time || '', url:m.url || '' })).slice(0,40),
    };
  }
  function refreshMessages() {
    if (sample) return Promise.resolve({ ...messageUpdates(), warnings:[] });
    if (inboxRefresh) return inboxRefresh;
    const boss = async () => {
      if (L.busyBy() || bossBatch?.state === 'running') throw new Error('BOSS 正在运行其他任务，请稍后刷新');
      bossInbox = (await B.readMessageList()).slice(0,40).map(({ company,role,msg,time,unread,status }) =>
        ({ company,role,msg,time,unread,status }));
    };
    inboxRefresh = Promise.allSettled([boss(),account() ? mailbox.refresh() : null])
      .then(results => ({ ...messageUpdates(), warnings:results.map((r,i) =>
        r.status === 'rejected' ? (i === 0 ? 'BOSS：' : '邮箱：') + r.reason.message : '').filter(Boolean) }))
      .finally(()=>{ inboxRefresh = null; });
    return inboxRefresh;
  }
  async function scan({ readMailbox = true } = {}) {
    if (checking) return checking;
    checking = (async () => {
      if (sample) sampleMails();
      if (!sample && readMailbox && account()) await mailbox.refresh();
      const result = interview.scan({ availability:await availability() });
      if (!sample && reminders.status().enabled) {
        await reminders.publish(interviewNotices(result.pending,readMails(),workspace.mailReviews(),workspace.calendar().events));
      }
      return result;
    })().finally(() => { checking = null; });
    return checking;
  }
  async function availability() {
    if (sample || isolated || process.env.JOBHUNT_LOCAL_ONLY === '1') return {};
    const result = await require('./views.js').events({ fresh:true });
    return { busy:result.busy || [], unavailable:result.err ? '暂未核对飞书忙闲，日程未新增' : '' };
  }
  async function boss(input) {
    if (input.confirm !== true) throw new Error('请确认后启动本批 BOSS 投递');
    if (bossBatch?.state === 'running' || inboxRefresh) throw new Error('已有 BOSS 操作正在执行');
    if (sample) {
      const table = workspace.table();
      const sent = [];
      for (let i=1; i<=10; i++) {
        const url = 'https://www.zhipin.com/job_detail/sample-agent-apply-' + i + '.html';
        if ([...table.rows,...table.archived].some(r=>P.positionUrl(r.url)===url)) continue;
        const item = { company:'样例公司 ' + i, title:'AI 产品经理 · ' + i, url };
        workspace.mutate('rows',{kind:'save',company:item.company,job:item.title,url,status:'推进中',notes:'模拟 BOSS 已打招呼'});
        sent.push(item);
      }
      bossBatch = { state:'done', count:sent.length, jobs:sent, sample:true };
      return bossBatch;
    }
    const run = { state:'running', count:0, jobs:[] };
    bossBatch = run;
    require('./apply.js').runBatch({ count:10 }).then(result => {
      Object.assign(run,{ state:'done',count:result.sent.length, jobs:result.sent.map(x=>({ company:x.company,title:x.title,
        url:'https://www.zhipin.com/job_detail/'+x.id+'.html', partial:!x.intro })),
        stop:result.stop || result.recordError || '', held:result.held.length });
    },error=>Object.assign(run,{state:'error',stop:error.message}));
    return run;
  }
  const routes = {
    'GET /api/agent': () => ({ sample, isolated, auto:useAuto(), interview:interview.scan({apply:false}), inbox:messageUpdates(), account:account(), profile:currentProfile(),
      model:currentModel(), modelConfigured:sample || Boolean(provider.keyFor(currentModel())),
      searchConfigured:sample || Boolean(provider.secret(searchVariable())), searchVariable:searchVariable(), boss:bossBatch, emailBatch:emailApply.batch(),
      notifications:sample ? null : reminders.status() }),
    'POST /api/agent/notifications': b => {
      if (sample) throw new Error('样例不会连接真实提醒渠道');
      return reminders.configure(b);
    },
    'POST /api/agent/scan': () => scan(),
    'POST /api/agent/interview': async b => interview.resolve(b,b.kind === 'save' ? await availability() : {}),
    'POST /api/agent/auto': b => {
      if (sample) auto = b.enabled === true;
      else L.updateConsoleState(s=>{s.agentAuto=b.enabled===true;});
      return { ok:true, auto:useAuto() };
    },
    'POST /api/agent/model': b => {
      if (sample) return { model:(sampleModel = provider.clean(b)) };
      const key = provider.suppliedKey(b.apiKey);
      const config = provider.save(b);
      provider.setSessionKey(config,key);
      return { model:config };
    },
    'POST /api/agent/model/test': b => {
      if (sample) return { ok:true,sample:true };
      const config = provider.clean(b), key = provider.suppliedKey(b.apiKey) || provider.keyFor(config);
      return provider.ping(config,{key});
    },
    'POST /api/agent/resume': b => sample ?
      { profile:currentProfile(), text:'样例经历：负责产品分析，整理用户反馈并迭代工作台。' } : profileStore.upload(b),
    'POST /api/agent/resume/analyze': () => sample ?
      { direction:'AI 产品经理', facts:'样例经历：负责产品分析，整理用户反馈并迭代工作台。' } : profileStore.analyze(),
    'GET /api/agent/inbox': () => messageUpdates(),
    'POST /api/agent/inbox/refresh': () => refreshMessages(),
    'POST /api/agent/profile': b => ({ profile:sample ? (sampleProfile = { direction:String(b.direction||'').slice(0,160), facts:'', resume:'' }) : profileStore.save(b) }),
    'POST /api/agent/mailbox': b => sample ? { account:account() } : mailbox.connect(b).then(account=>({ account })),
    'POST /api/agent/boss/login': async () => {
      if (sample) return { ok:true,sample:true };
      if (L.busyBy() || L.lockAge(L.P.consoleLock) < 15 || bossBatch?.state === 'running' || inboxRefresh) throw new Error('BOSS 正在执行其他任务，稍后再登录');
      await B.ensureChrome({ visible:true });
      return { ok:true };
    },
    'POST /api/agent/boss/verify': async () => {
      if (sample) return { ok:true,sample:true };
      if (L.busyBy() || L.lockAge(L.P.consoleLock) < 15 || bossBatch?.state === 'running' || inboxRefresh) throw new Error('BOSS 正在执行其他任务，稍后再检查');
      await B.gotoChat();
      return { ok:true };
    },
    'POST /api/agent/boss': b => boss(b),
    'POST /api/agent/email/discover': b => emailApply.discover(b,currentProfile()),
    'POST /api/agent/email/send': b => emailApply.run(b),
  };
  return { routes, pendingCount:() => interview.scan({apply:false}).pending.length, tick:() => useAuto() ? scan() : null };
}
function sampleAgentRoutes() {
  const { blank, makeWorkspace } = require('./local-workspace.js');
  let data = blank();
  const workspace = makeWorkspace({ load:() => structuredClone(data), save:value => { data = value; },
    lock:fn => fn(), sources:() => ({ rows:[], events:[] }) });
  const agent = createAgentRoutes({ workspace, sample:true, isolated:true });
  return {
    ...agent.routes,
    'GET /api/state': () => ({ rehearse:true, agentIsolated:true, agentPending:agent.pendingCount(), status:{cards:[]},
      decisions:[], older:[], held:[], mails:[], activity:[], queue:[], closings:[], columns:{replied:[],closed:[]} }),
    'GET /api/table': () => workspace.table(),
    'GET /api/calendar': () => workspace.calendar(),
    'POST /api/workspace/application': b => workspace.mutate('rows', b),
    'POST /api/workspace/event': b => workspace.mutate('events', b),
  };
}
module.exports = { createAgentRoutes, sampleAgentRoutes };
