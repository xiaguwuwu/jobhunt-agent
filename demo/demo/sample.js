'use strict';
// In-browser fixture for GitHub Pages. Requests never leave this page.
(() => {
  const date = new Date();
  const day = [date.getFullYear(), String(date.getMonth() + 1).padStart(2,'0'), String(date.getDate()).padStart(2,'0')].join('-');
  const row = (id, company, job, city, url) => ({
    id, company, job, city, url, status:'推进中', applied:day, rounds:[], notes:'', progress:'',
  });
  const applications = [
    row('content','青屿工坊（示例）','AI 产品经理','杭州','https://careers.example.test/content'),
    row('platform','青屿工坊（示例）','AI 产品经理','上海','https://careers.example.test/platform'),
  ];
  const events = [];
  let pending = [], boss = null, emailBatch = null, scanned = false, interviewsScheduled = 0;
  function schedule(id, job, start) {
    if (events.some(e => e.rowId === job.id && e.start === start)) return;
    events.push({ id:'event-' + id, rowId:job.id, title:job.company + ' 一面｜' + job.city + ' · ' + job.job, start,
      end:'', place:'线上', desc:'示例来信已核对', row:job });
    job.status = '已回复';
    job.rounds.push({ name:'一面', time:start });
    job.progress = '面试已登记 · ' + start;
    interviewsScheduled++;
  }
  const snapshot = () => ({
    sample:true, isolated:true, auto:false,
    interview:{ pending, history:interviewsScheduled, scanned },
    profile:{ direction:'AI 产品经理 · 上海' },
    account:{ provider:'gmail',email:'candidate@example.test',secretVariable:'SAMPLE_MAIL_KEY' },
    model:{ protocol:'openai',endpoint:'https://api.example.test/v1',model:'sample-model',keyVariable:'SAMPLE_MODEL_KEY' },
    modelConfigured:true, searchConfigured:true, searchVariable:'SAMPLE_SEARCH_KEY', boss, emailBatch,
  });
  const routes = {
    'GET /api/state': () => ({ rehearse:true,agentIsolated:true,status:{cards:[]},decisions:[],older:[],held:[],
      mails:[],activity:[],queue:[],closings:[],columns:{replied:[],closed:[]} }),
    'GET /api/agent': snapshot,
    'GET /api/table': () => ({ rows:applications.filter(r=>!r.archivedAt), archived:applications.filter(r=>r.archivedAt) }),
    'GET /api/calendar': () => ({ events:events.filter(r=>!r.archivedAt).map(e=>({...e,row:applications.find(r=>r.id === e.rowId && !r.archivedAt)})),
      archived:events.filter(r=>r.archivedAt),
      applications:applications.filter(r=>!r.archivedAt) }),
    'POST /api/workspace/application': b => change(applications,b, input=>({
      ...row(crypto.randomUUID(),input.company,input.job,input.city,input.url),
      applied:input.applied,status:input.status,notes:input.notes, progress:input.notes,
    })),
    'POST /api/workspace/event': b => change(events,b,input=>({
      id:crypto.randomUUID(),title:input.title,rowId:input.rowId,place:input.place,desc:input.desc,
      start:input.start.replace('T',' '),end:input.end.replace('T',' '),
    })),
    'POST /api/agent/scan': () => {
      const committed = [];
      if (!scanned) {
        schedule('fixed', applications[0], day + ' 14:00');
        schedule('duplicate', applications[0], day + ' 14:00');
        committed.push('fixed');
        scanned = true;
        pending = [{ id:'uncertain', subject:'面试邀请缺少职位链接',
          excerpt:'你好，邀请你参加上海团队的 AI 产品经理一面，今天 16:00 线上沟通。',
          reason:'青屿工坊的杭州和上海团队都在招 AI 产品经理。请根据来信中的城市选择岗位。',
          start:day+' 16:00', candidates:applications.slice(0,2).filter(job => !job.archivedAt) }];
      }
      return { committed,pending };
    },
    'POST /api/agent/interview': b => {
      if (!pending.some(x=>x.id === b.id)) throw new Error('该来信已处理');
      if (b.kind === 'save') {
        const job = pending[0].candidates.find(r=>r.id === b.rowId);
        if (!job || b.start.replace('T',' ') !== pending[0].start) throw new Error('请核对岗位与邮件里的时间');
        schedule(b.id,job,pending[0].start);
      }
      pending = [];
      return { ok:true };
    },
    'POST /api/agent/boss': b => {
      if (b.confirm !== true) throw new Error('需确认启动模拟');
      if (boss) return { sample:true,count:0 };
      const jobs = Array.from({length:10},(_,i)=>({ company:'示例招聘方 ' + (i + 1),title:'产品经理 · BOSS 样例 ' + (i + 1) }));
      jobs.forEach((j,i)=>applications.push({ ...row('boss-'+i,j.company,j.title,'杭州',''), progress:'BOSS 模拟投递完成' }));
      boss = { state:'done',count:jobs.length,jobs,sample:true };
      return boss;
    },
    'POST /api/agent/email/discover': b => {
      if (emailBatch) return emailBatch;
      const jobs = Array.from({length:10},(_,i)=>({ id:'mail-'+i,company:'邮件样例招聘方 ' + (i + 1),
        job:String(b.query || '产品经理').slice(0,120), email:'apply-'+(i + 1)+'@example.test',
        subject:'示例应聘邮件',body:'您好，我希望应聘贵公司的岗位。随信附上样例简历。',status:'ready' }));
      emailBatch = { id:'sample-batch',sample:true,resumeName:'样例简历.pdf',jobs };
      return emailBatch;
    },
    'POST /api/agent/email/send': b => {
      if (!emailBatch || b.id !== emailBatch.id || b.confirm !== true) throw new Error('请先预览并确认');
      for (const j of emailBatch.jobs) if (j.status === 'ready' && b.selected.includes(j.id)) {
        j.status = 'sent';
        applications.push({ ...row(j.id,j.company,j.job,'',''), progress:'邮件模拟发送成功' });
      }
      return emailBatch;
    },
  };
  function change(list,b,make) {
    const entry = list.find(r=>r.id === b.id);
    if (b.kind === 'save') {
      const next = make(b);
      if (entry) {
        const { id, rounds, ...patch } = next;
        Object.assign(entry,patch);
        return { id:entry.id };
      }
      list.push(next);
      return { id:next.id };
    }
    if (!entry || !['remove','restore'].includes(b.kind)) throw new Error('样例记录不存在');
    entry.archivedAt = b.kind === 'remove' ? day : '';
    return { ok:true };
  }
  for (const endpoint of ['model/test','model','profile','mailbox','boss/login','boss/verify']) {
    routes['POST /api/agent/' + endpoint] = () => ({ ok:true,sample:true });
  }
  window.fetch = async (input,options={}) => {
    const path = new URL(input,location.href).pathname;
    const action = routes[(options.method || 'GET') + ' ' + path];
    try {
      if (!action) throw new Error('网页版样例只运行演示动作');
      return new Response(JSON.stringify(action(options.body ? JSON.parse(options.body) : {})),{headers:{'Content-Type':'application/json'}});
    } catch (e) { return new Response(JSON.stringify({ ok:false,error:e.message }),{status:400}); }
  };
})();
