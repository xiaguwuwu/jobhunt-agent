#!/usr/bin/env node
// 求职控制台：http://localhost:8421 （只绑 127.0.0.1）。规则见 ../CLAUDE.md「控制台」。
// node console/server.js --rehearse   用内存样例运行同一界面。
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const AGENT_SAMPLE = process.argv.includes('--agent-sample') || process.argv.includes('--rehearse');
const isolated = true;
if (isolated) {
  const base = process.env.LOCALAPPDATA || require('node:os').homedir();
  process.env.JOBHUNT_STATE_DIR = process.env.JOBHUNT_AGENT_DATA || path.join(base,'JobHuntBot Agent');
  if (path.resolve(process.env.JOBHUNT_STATE_DIR).toLowerCase() === path.resolve(base,'JobHuntBot').toLowerCase()) {
    throw new Error('独立 Agent 需要单独的本机数据目录');
  }
  process.env.JOBHUNT_AGENT_ISOLATED = '1';
  process.env.JOBHUNT_LOCAL_ONLY = '1';
  process.env.JOBHUNT_NO_FEISHU = '1';
  process.env.BOSS_CDP_PORT = process.env.JOBHUNT_AGENT_BOSS_PORT || '9343';
}
const L = require('./lib.js');
const B = require('./boss.js');
const ST = isolated ? null : require('./status.js');
const SY = isolated ? null : require('./sync.js');
const D = isolated ? null : require('./data.js');
const G = isolated ? null : require('./gmail.js');
const I = isolated ? null : require('./inbox.js');
const V = isolated ? null : require('./views.js');
const RC = isolated ? null : require('./reconcile.js');
const P = require('./position.js');
const { workspace: W } = require('./local-workspace.js');
const { createAgentRoutes, sampleAgentRoutes } = require('./agent-routes.js');
const agent = createAgentRoutes({ workspace:W, isolated });

const PORT = Number(isolated ? process.env.JOBHUNT_AGENT_PORT || 18431 : process.env.JOBHUNT_CONSOLE_PORT || 8421);
const REHEARSE = process.argv.includes('--rehearse');

function problem(status, message) { const e = new Error(message); e.httpStatus = status; return e; }
function sendJSON(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
function readBody(req, limit = 2e5) {
  return new Promise((resolve, reject) => {
    const chunks = []; let bytes = 0;
    req.on('data', c => { bytes += c.length; if (bytes > limit) { reject(problem(413, '请求太大')); } else chunks.push(c); });
    req.on('end', () => { try { const b = JSON.parse(Buffer.concat(chunks).toString('utf8')); if (!b || typeof b !== 'object' || Array.isArray(b)) throw 0; resolve(b); } catch (_) { reject(problem(400, '请求不是 JSON 对象')); } });
    req.on('error', reject);
  });
}

// ---- Boss 操作队列：一次只做一件；别的任务在用浏览器时排队等 ----
const jobs = new Map();
const queue = [];
let working = false;
let jobSeq = 0;
function enqueue(label, fn) {
  const id = `j${Date.now().toString(36)}${++jobSeq}`;
  const job = { id, label, state: 'queued', note: '', result: null, error: null, created: Date.now() };
  jobs.set(id, job);
  queue.push({ job, fn });
  pump();
  return job;
}
async function pump() {
  if (working || !queue.length) return;
  const busy = L.busyBy();
  if (busy) {
    for (const q of queue) q.job.note = `「${busy}」正在用浏览器，跑完后自动执行`;
    setTimeout(pump, 20000);
    return;
  }
  working = true;
  const { job, fn } = queue.shift();
  job.state = 'running'; job.note = '';
  try {
    fs.mkdirSync(L.stateDir(), { recursive: true });
    fs.writeFileSync(L.P.consoleLock, L.localIso(), 'utf8');
    job.result = await fn();
    job.state = 'done';
  } catch (e) {
    job.state = 'error';
    job.error = ST.explain(e.message) === '脚本自己出错了，在 Claude Code 里看日志修。' ? e.message : `${ST.explain(e.message)}（${e.message.slice(0, 120)}）`;
    L.log(`操作失败（${job.label}）：${e.message}`);
  } finally {
    try { fs.unlinkSync(L.P.consoleLock); } catch (_) {}
    working = false;
    // 只留最近 50 个结果
    if (jobs.size > 50) for (const k of [...jobs.keys()].slice(0, jobs.size - 50)) jobs.delete(k);
    setImmediate(pump);
  }
}

// ---- 动作 ----
function findDecision(id) {
  const actions = L.readActions();
  const action = D.findBossAction(actions, id);
  const d = action && D.decisions({ actions }).all.find(x => x.id === D.decisionId(action));
  if (!d) throw problem(404, '这条已经处理过了，刷新一下');
  return d;
}

function decide(body) {
  const d = findDecision(body.id);
  const kind = body.kind;
  if (kind === 'self') {
    L.updateConsoleState(s => { s.resolved[d.id] = { at: L.localIso(), how: '用户自己处理' }; });
    if (body.rule) D.addPolicyRule(body.rule);
    return { ok: true, done: true };
  }
  if (!['send', 'send_resume', 'reject', 'resume_only'].includes(kind)) throw problem(400, '不认识的操作');
  if (!d.job) throw problem(409, '这条记录缺少岗位，请先在 Boss 核对');
  // 结束语只接受 boss-closings.json 里的 key，不接受自由文本
  const closing = kind === 'reject' ? String(body.closing || 'default') : '';
  const text = kind === 'reject' ? V.closingText(closing) : kind === 'resume_only' ? '' : String(body.text || '').trim();
  if ((kind === 'send' || kind === 'send_resume') && !text) throw problem(400, '要发的话是空的');
  if (text.length > 500) throw problem(400, '要发的话太长了（500 字以内）');
  const resumeFile = (kind === 'send_resume' || kind === 'resume_only') ? D.resumeFile(body.resume) : '';
  const job = enqueue(`${d.company} · ${d.name}`, async () => {
    const scripts = B.loadScripts();
    const r = await B.reply(scripts, { name: d.name, company: d.company, job: d.job, url: d.url, hrMsg: d.hr_msg, text, resumeFile, force: !!body.force, rehearse: REHEARSE });
    if (r.blocked || r.rehearse) return r;
    const sentText = [r.steps.includes('text') ? text : '', r.steps.includes('homepage') ? B.HOMEPAGE_LINE : ''].filter(Boolean).join(' / ');
    if (r.steps.length || r.pending) {
      const action = kind === 'reject' ? 'rejected' : r.steps.includes('resume') ? 'resume_sent' : r.pending ? 'resume_pending' : 'replied';
      L.appendAction({ time: L.localIso(), synced: false, name: d.name, company: d.company, job: d.job, url: r.chat?.url || d.url, category: d.category, action,
        hr_msg: d.hr_msg, sent: sentText, reason: `用户在控制台决定${r.ok ? '' : '。' + r.error}`, suggest: '', source: 'console', ...(closing ? { closing } : {}) });
    }
    if (r.ok) {
      L.updateConsoleState(s => { s.resolved[d.id] = { at: L.localIso(), how: kind }; });
      if (body.rule) D.addPolicyRule(body.rule);
      L.log(`控制台：${d.company}·${d.name} ${kind} 完成`);
    }
    return r;
  });
  return { ok: true, job: job.id };
}

// Gmail：起草回信 / 标记已回 / 加进投递表 / 忽略。写飞书表要几秒，不经过 Boss 队列
let mailSyncQueue = Promise.resolve();
function syncMail(m, options = {}) {
  const run = mailSyncQueue.then(async () => {
    const current = G.recentMails({ days: 30 }).find(x => x.id === m.id) || m;
    try { return await G.addMail(current, options, { dryRun: REHEARSE }); }
    catch (e) {
      if (G.recentMails({ days:30 }).find(x => x.id === m.id)?.localSynced) return { ok:true, local:true, mirrorError:e.message };
      return { ok: false, blocked: e.message };
    }
  });
  mailSyncQueue = run.catch(() => {});
  return run;
}

async function syncTrackedMail() {
  for (const m of G.recentMails({ days: 30 }).filter(x => x.engaged && !x.ignored && !(x.tableDone && x.localSynced))) {
    await syncMail(m);
  }
}

async function mail(body) {
  const m = G.recentMails().find(x => x.id === body.id);
  if (!m) throw problem(404, '这封邮件已经处理过了，刷新一下');
  if (body.kind === 'ignore') { G.ignoreMail(m.id); return { ok: true }; }
  if (body.kind === 'replied' || body.kind === 'track') {
    if (REHEARSE) return { ok: true, rehearse: true };
    if (body.kind === 'replied') G.markReplied(m.id);
    else L.updateConsoleState(s => { s.mailFollowUp = { ...(s.mailFollowUp || {}), [m.id]: L.localIso() }; });
    const sync = await syncMail({ ...m, engaged: true });
    return { ok: true, sync };
  }
  if (body.kind === 'skip') {
    L.updateConsoleState(s => { s.mailSkipped = { ...(s.mailSkipped || {}), [m.id]: L.localIso() }; });
    return { ok: true };
  }
  if (body.kind === 'ack') { G.acknowledgeMail(m.id); return { ok: true }; }
  if (body.kind === 'draft') {
    if (!m.needsReply || !(m.snippet || m.requestedAction)) throw problem(409, '这封邮件当前无需回复，或没有足够的来信内容');
    const draft = await G.draftReply(m);
    return { ok: true, draft, compose: G.composeUrl(m, draft.body) };
  }
  if (body.kind !== 'add') throw problem(400, '不认识的操作');
  const sync = await syncMail(m, body);
  if (!sync.ok) throw problem(409, sync.blocked);
  return { ...sync, rehearse: REHEARSE };
}

function readChat(body) {
  const actions = L.readActions();
  const d = D.findBossAction(actions, body.id);
  if (!d?.job) throw problem(404, '找不到具体岗位对应的 Boss 对话');
  const job = enqueue(`看对话 ${d.company}`, async () => {
    const chat = await B.readChat(B.loadScripts(), d.name, d.company, d.job, d.url);
    const group = SY.progressGroups(actions.filter(a => a.synced === false)).find(g => g.includes(d)) || [];
    const msgs = B.parseMsgs(chat.msgs).filter(m => m.who === '对方').map(m => P.key(m.text));
    const original = SY.threadMessages(d.hr_msg);
    if (!REHEARSE && chat.url && original.some(m => msgs.some(s => s.includes(m))) &&
      group.every(a => !a.url || P.bossPostingUrl(a.url) === chat.url)) {
      const missing = group.filter(a => !a.url);
      L.patchActions(missing.map(a => ({ line: a._line, expect: a, set: { url: chat.url } })), L.P.actions, { allOrNothing: true });
    }
    return chat;
  });
  return { ok: true, job: job.id };
}

function searchBoss(query) {
  const terms = String(query || '').trim().split(/\s+/).filter(Boolean).map(P.key);
  if (!terms.length) return [];
  const actions = L.readActions();
  const getThread = D.bossThreadLookup(actions);
  const hits = new Map();
  for (const a of actions.reverse()) {
    const key = getThread(a);
    if (hits.has(key)) continue;
    const text = P.key([a.company, a.name, a.job, a.hr_msg, a.sent, a.preview].join(' '));
    if (terms.every(term => text.includes(term))) hits.set(key, { kind: 'history', id: D.decisionId(a), label: 'Boss · 对话记录',
      company: a.company, name: a.name, job: D.bossPosition(a.job).job, text: a.hr_msg || a.sent || a.preview || '', time: a.time });
    if (hits.size >= 30) break;
  }
  return [...hits.values()];
}

function bossRecord(id) {
  const actions = L.readActions();
  const a = D.findBossAction(actions, id);
  if (!a) throw problem(404, '找不到这条 Boss 对话记录');
  const record = D.activity([a], 1, L.loadConsoleState(), actions)[0];
  return { ...record, id: D.decisionId(a) };
}

function held(body) {
  const h = D.heldJobs().find(x => x.jobId === body.jobId);
  if (!h) throw problem(404, '这个岗位不在等你定的清单里了，刷新一下');
  if (body.kind === 'skip') {
    L.updateConsoleState(s => { s.heldDone[h.jobId] = { at: L.localIso(), how: 'skip' }; });
    return { ok: true, done: true };
  }
  if (body.kind !== 'greet') throw problem(400, '不认识的操作');
  const text = String(body.text || '').trim();
  if (!text || text.length > 300) throw problem(400, '招呼语要在 1–300 字之间');
  const job = enqueue(`投 ${h.company}`, async () => {
    const r = await B.greet(B.loadScripts(), { jobId: h.jobId, text, rehearse: REHEARSE });
    // partial：默认招呼语已发出、自我介绍没发成。对方已经收到消息了，也算投出去，不再留在「等你定」
    if ((r.ok || r.partial) && !r.rehearse) {
      await D.markGreeted(h, r.ok ? text : '（只发出了 Boss 默认招呼语，自我介绍没发成）');
      L.updateConsoleState(s => { s.heldDone[h.jobId] = { at: L.localIso(), how: 'greet' }; });
      L.log(`控制台：给 ${h.company}·${h.title} 打了招呼`);
    }
    if (r.closed && !r.rehearse) L.updateConsoleState(st => { st.heldDone[h.jobId] = { at: L.localIso(), how: 'closed' }; });
    return r;
  });
  return { ok: true, job: job.id };
}

// 刷新时核对：「要你确认」里哪些你已经在 Boss 上自己回了。进 Boss 队列，只读
let reconcileJob = null;
function reconcile() {
  const cur = reconcileJob && jobs.get(reconcileJob);
  if (cur && (cur.state === 'queued' || cur.state === 'running')) return { ok: true, job: cur.id };
  const list = D.decisions().all;
  if (!list.length) return { ok: true, nothing: true };
  const job = enqueue('核对你在 Boss 上回过的', async () => {
    const r = await RC.reconcile(list, { limit: 30, rehearse: REHEARSE });
    return { checked: r.checked, self: r.self.map(d => `${d.company}·${d.name}`), open: r.open.length, unknown: r.unknown.length, errors: r.errors };
  });
  reconcileJob = job.id;
  return { ok: true, job: job.id };
}

let syncing = null;
function runSync() {
  if (!syncing) syncing = SY.sync().finally(() => { syncing = null; });
  return syncing.then(r => ({ ok: true, result: { local: r.local, feishu: r.feishu, pending: r.pending.length, errors: r.errors } }));
}

async function repairSync(body, { dashboard = L.DASHBOARD, remote } = {}) {
  if (syncing || L.busyBy()) throw problem(409, '后台正在更新记录，请稍后重试');
  const actions = L.readActions(), state = L.loadConsoleState();
  const item = SY.reviewItems(state, actions, dashboard === L.DASHBOARD ? undefined :
    require('../dashboard/csv-store').createCSVStore().readCSVRows(path.join(dashboard, 'application_log.csv'))).find(r => r.id === body.id);
  if (!item) throw problem(409, '这条记录已经处理或发生变化，请刷新核对');
  if (!body.choice) throw problem(400, '请选择要同步到的岗位');
  const bySource = body.choice === 'source' && !item.choice && item.canUseSource;
  const validChoice = item.choice ? body.choice === item.choice :
    bySource || item.candidates.some(c => c.id === body.choice) || body.choice === 'new' && item.canCreate;
  if (!validChoice) {
    throw problem(409, '请选择当前的对应岗位，或刷新重新核对');
  }
  if (REHEARSE) return { ok: true, rehearse: true };
  const ids = new Set(item.ids);
  const records = actions.filter(a => ids.has(SY.reviewId(a)));
  const patches = bySource ? [] : records.filter(a => !a.syncChoice)
    .map(a => ({ line: a._line, expect: a, set: { syncChoice: body.choice } }));
  if (L.patchActions(patches, L.P.actions, { allOrNothing: true }) !== patches.length) throw problem(409, '岗位进展刚刚变化，请刷新后核对');
  syncing = SY.sync({ lines: records.map(a => a._line), dashboard, remote }).finally(() => { syncing = null; });
  const result = await syncing;
  const verified = L.readActions().filter(a => ids.has(SY.reviewId(a)) && a.synced === true).length === ids.size;
  return { ok: true, done: verified, message: result.errors[0] || result.pending[0]?.reason ||
    (verified ? '本地和飞书投递表已核对' : '同步还未完成，可重试') };
}

const calendarRepairs = new Set();
async function repairMailCalendar(body, add = require('./calendar.js').addInterview, now = new Date()) {
  const CAL = require('./calendar.js');
  const item = G.calendarReviews(L.readJSON(L.P.gmailState, {}), L.loadConsoleState()).find(r => r.id === body.id && r.version === body.version);
  if (!item) throw problem(409, '这封邮件的日程已处理或发生变化，请刷新');
  if (!['schedule', 'skip'].includes(body.kind)) throw problem(400, '请选择处理方式');
  let start;
  if (body.kind === 'schedule') {
    if (!item.canSchedule) throw problem(409, '缺少明确公司或岗位，请先核对原邮件');
    try { start = CAL.parseStart(body.start); } catch (_) { throw problem(400, '请输入有效的面试日期和时间'); }
    if (start <= now) throw problem(400, '面试时间应晚于当前时间');
    if (item.fixedStart && item.fixedStart !== body.start.replace(' ', 'T')) throw problem(409, '邮件里已有面试时间，请按原邮件核对');
  }
  if (calendarRepairs.has(item.id)) throw problem(409, '正在处理这场面试');
  if (REHEARSE) return { ok: true, rehearse: true };
  calendarRepairs.add(item.id);
  try {
    const result = start ? await add({ company: item.company, job: item.job, start: body.start, end:item.end, link:item.link, sourceUrl:item.url, source:'gmail',
      note: item.url ? `原邮件：${item.url}` : '' }) : {};
    if (result.conflict) return { ok:true, message:'日程待核对，详情见日历' };
    if (start && !result.id && !result.dup) throw problem(502, '工作台未能保存日程，可以重试');
    if (result.mirrorError) return { ok:true, message:'端内已保存，飞书日历未核验成功，可重试' };
    L.updateConsoleState(s => {
      s.mailCalendarHandled = { ...(s.mailCalendarHandled || {}), [item.id]: {
        version: item.version, at: L.localIso(), how: body.kind, start: body.start || '', eventId: result.id || '',
      } };
    });
    return { ok: true, message: result.dup ? '已有这场面试日程' : start ? '已记入工作台日历' : '已记为无需建日程' };
  } finally { calendarRepairs.delete(item.id); }
}

async function state() {
  const st = L.loadConsoleState();
  const actions = L.readActions();
  const status = await ST.computeStatus({ state: st, actions });
  const calendar = await calendarWithIssues();
  const dec = D.decisions({ actions, state: st });
  const withNeed = d => ({ ...d, need: I.legacyNeed(d) });
  return {
    rehearse: REHEARSE, feishuImport:process.env.JOBHUNT_LOCAL_ONLY !== '1', status, tableRevision: st.sync.tableRevision || '', decisions: dec.recent.map(withNeed), older: dec.older.map(withNeed), held: D.heldJobs(st), mails: G.recentMails({ state:st, optionsHandled:W.mailReviews(), agentOwnsCalendar:st.agentAuto === true }),
    activity: D.activity(actions, 40, st), resumes: D.RESUMES, columns: D.bossColumns({ actions, state: st }), closings: V.closings(), policyRules: D.policyRules(),
    agentPending:agent.pendingCount(), calendarPending:calendar.pending.length + calendar.issues.length,
    queue: [...jobs.values()].filter(j => j.state === 'queued' || j.state === 'running').map(j => ({ id: j.id, label: j.label, state: j.state, note: j.note })),
  };
}

async function calendarWithIssues(fresh) {
  const local = W.calendar();
  if (process.env.JOBHUNT_LOCAL_ONLY === '1') return local;
  const remote = await V.events({ fresh });
  const { calendarIssues, conflictsFor } = require('./calendar-conflicts.js');
  const events = [...local.events,...(remote.busy || [])];
  const pending = local.pending.map(item => {
    if (remote.err || item.reason !== '与已有日程重叠') return item;
    const withEvents = conflictsFor(item.event,events);
    return { ...item, with:withEvents, reason:withEvents.length ? item.reason : '原时间冲突已解除，等待重新核对邀请' };
  });
  return { ...local, pending, issues:calendarIssues(events), feishuConnected:true, feishuEditable:remote.err ? [] : remote.editable,
    availabilityError:remote.err || '' };
}

async function changeLocalEvent(body) {
  if (process.env.JOBHUNT_LOCAL_ONLY === '1') return W.mutate('events',body);
  const prior = W.calendar().events.find(e=>e.id === body.id);
  if (prior?.externalId) throw problem(409,'这条日程已关联飞书，请使用飞书日程的操作');
  const start = String(body.start || '').replace('T',' '), end = String(body.end || '').replace('T',' ');
  if (body.kind !== 'save' || (prior?.start === start && prior.end === end)) return W.mutate('events',body);
  const C = require('./calendar.js');
  return C.withCalendarWrite(async () => {
    const t = C.parseStart(start);
    const { busy } = await C.readAgenda(t,end ? C.parseStart(end) : new Date(+t+3600000));
    return W.mutate('events',{ ...body,busy, localOnly:true });
  });
}

function feishuCalendar() {
  if (process.env.JOBHUNT_LOCAL_ONLY === '1') throw problem(409,'当前工作台仅使用本机日历');
  return require('./calendar.js');
}

// 投递表写了面试时间、日历里没有：加进飞书日历（用户在弹窗里确认后才调）
async function addToCalendar(body) {
  const cal = await V.calendar();
  const m = cal.missing.find(x => x.id === body.id && x.round === body.round);
  if (!m) throw problem(404, '这场已经在日历里了，刷新一下');
  if (!m.hasClock) throw problem(400, '投递表里这场只写了日期没写几点，先去飞书表里补上时间');
  const CAL = require('./calendar.js');
  const iv = { company: m.company, job: m.job, hr: '', start: m.time, place: '', link: '', note: `从投递表「${m.round}时间」加的（控制台）` };
  if (REHEARSE) return { ok: true, rehearse: true, iv };
  const r = await CAL.addInterview(iv);
  V.calendar({ fresh: true }).catch(() => {});
  return { ok: true, result: r };
}

// ---- 看门狗：每 10 分钟查一次，变红发飞书，恢复发「已恢复」 ----
function reasonKey(card) { return `${card.level}:${card.summary.replace(/(今天|昨天|\d+-\d+) \d\d:\d\d/g, '').replace(/上次.*$/, '')}`; }
async function watchdog(now = new Date()) {
  const minutes = now.getHours() * 60 + now.getMinutes();
  if (minutes < 8 * 60 + 30 || minutes > 22 * 60 + 30) return;   // 夜里不打扰，早上再说
  const st = L.loadConsoleState();
  const { cards } = await ST.computeStatus({ now, state: st });
  const bad = [], recovered = [];
  const watch = { ...(st.watch || {}) };
  for (const c of cards) {
    const isBad = c.level === 'bad' && !c.selfReported;
    if (isBad) {
      const k = reasonKey(c);
      if (watch[c.key] !== k) { bad.push(c); watch[c.key] = k; }
    } else if (watch[c.key] && c.level !== 'bad') {
      recovered.push(c); delete watch[c.key];
    }
  }
  if (!bad.length && !recovered.length) return;
  const head = `控制台提醒 · ${L.stamp(now).slice(5, 16)}`;
  const lines = [head, ...bad.map(c => `【${c.title}】${c.summary}`), ...recovered.map(c => `【${c.title}】已恢复：${c.summary}`), '', `去控制台看：${L.CONSOLE_URL}`];
  const r = await L.notifyFeishu(lines.join('\n'));
  if (r.ok) L.updateConsoleState(s => { s.watch = watch; });
}

// ---- HTTP ----
const routes = {
  ...agent.routes,
  'GET /api/state': () => state(),
  'GET /api/inbox': (_, url) => I.inbox({ fresh: url.searchParams.has('fresh') }),
  'GET /api/conversation': (_, url) => bossRecord(url.searchParams.get('id')),
  'GET /api/search': (_, url) => ({ rows: searchBoss(url.searchParams.get('q')) }),
  'GET /api/job': (_, url) => { const j = jobs.get(url.searchParams.get('id')); if (!j) throw problem(404, '找不到这个操作'); return j; },
  'POST /api/decide': b => decide(b),
  'POST /api/chat': b => readChat(b),
  'POST /api/held': b => held(b),
  'POST /api/mail': b => mail(b),
  'POST /api/sync': () => runSync(),
  'POST /api/status/sync': b => repairSync(b),
  'POST /api/status/mail-calendar': b => repairMailCalendar(b),
  'POST /api/refresh': () => { ST.resetLarkCache(); return reconcile(); },
  'GET /api/table': () => W.table(),
  'GET /api/calendar': (_, url) => calendarWithIssues(url.searchParams.has('fresh')),
  'GET /api/calendar/feishu-event': (_, url) => feishuCalendar().feishuEvent(url.searchParams.get('id')),
  'POST /api/calendar/feishu-event': async b => {
    const result = await feishuCalendar().changeFeishuEvent(b,W);
    await V.events({ fresh:true });
    return result;
  },
  'POST /api/workspace/application': b => W.mutate('rows', b),
  'POST /api/workspace/event': b => changeLocalEvent(b),
  'POST /api/workspace/import-feishu': async () => {
    if (process.env.JOBHUNT_LOCAL_ONLY === '1') throw problem(409, '当前工作台仅使用本机记录');
    const [tb, cal] = await Promise.all([V.table({ fresh:true }), V.events({ fresh:true })]);
    if (tb.err || cal.err) throw problem(502, tb.err || cal.err);
    const links = L.loadConsoleState().calendarLinks || {};
    const events = cal.events.map(e => ({ ...e, row:V.matchEvent(e, tb.rows, links[e.id]) }));
    return W.importFeishu(tb.rows, events);
  },
  'GET /api/closings': () => ({ items: V.closings() }),
  'POST /api/closings': b => ({ ok: true, items: V.saveClosings(b.items) }),
  'POST /api/calendar/add': b => addToCalendar(b),
  'GET /api/calsync': () => V.calendarSyncPlan(),
  'POST /api/calsync': b => REHEARSE ? { ok: true, rehearse: true } : V.calendarSyncApply(b),
};

const isolatedRoutes = {
  ...agent.routes,
  'GET /api/state': () => ({ agentIsolated:true,agentPending:agent.pendingCount(),status:{cards:[]},decisions:[],older:[],held:[],mails:[],activity:[],queue:[],
    closings:[],columns:{replied:[],closed:[]} }),
  'GET /api/inbox': () => ({ todo:[],mails:[],mailHistory:[],applications:[],done:[], doneSummary:{}, at:L.localIso() }),
  'GET /api/search': () => ({ rows:[] }),
  'GET /api/table': () => W.table(),
  'GET /api/calendar': () => W.calendar(),
  'POST /api/workspace/application': b => W.mutate('rows',b),
  'POST /api/workspace/event': b => W.mutate('events',b),
};

function createServer({ sample = REHEARSE, agentSample = AGENT_SAMPLE } = {}) {
  const demo = sample || agentSample;
  const handlers = agentSample ? sampleAgentRoutes() : sample ? require('./rehearsal.js').sampleRoutes() : isolated ? isolatedRoutes : routes;
  return http.createServer(async (req, res) => {
    try {
      const host = req.headers.host || '';
      let url;
      try { url = new URL(req.url, 'http://' + host); } catch (_) { throw problem(400, 'Invalid Host'); }
      if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw problem(403, 'Only localhost');
      const key = `${req.method} ${url.pathname}`;
      if (Object.hasOwn(handlers, key)) {
        let body = {};
        if (req.method === 'POST') {
          if (req.headers.origin && req.headers.origin !== 'http://' + host) throw problem(403, 'Cross-origin writes are not allowed');
          if (!/^application\/json/i.test(req.headers['content-type'] || '')) throw problem(415, 'Content-Type must be application/json');
          body = await readBody(req,url.pathname === '/api/agent/resume' ? 12*1024*1024 : undefined);
        }
        return sendJSON(res, 200, await handlers[key](body, url));
      }
      // 字体直接用个人主页的子集（思源黑体 600、JetBrains Mono），不另外拷一份
      const font = url.pathname.match(/^\/fonts\/(noto-sans-sc-600|jetbrains-mono)\.woff2$/);
      if (req.method === 'GET' && font) {
        const bundled = path.join(__dirname,'fonts',font[1] + '.woff2');
        const f = fs.existsSync(bundled) ? bundled : path.join(L.WORKSPACE, '..', '..', 'site', 'assets', 'fonts', font[1] + '.woff2');
        res.writeHead(200, { 'Content-Type': 'font/woff2', 'Cache-Control': 'max-age=86400' });
        return res.end(fs.readFileSync(f));
      }
      if (req.method === 'GET' && url.pathname === '/agent-ui.js') {
        res.writeHead(200, { 'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff' });
        return res.end(fs.readFileSync(path.join(__dirname,'agent-ui.js')));
      }
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
        if (demo || isolated) headers['Content-Security-Policy'] = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'";
        res.writeHead(200, headers);
        const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
        return res.end(demo || isolated ? html.replace('href="http://localhost:8420/dashboard.html"', 'href="/#/table"') : html);
      }
      if (demo && req.method === 'POST') throw problem(405, '演练不执行此操作');
      throw problem(404, 'Not found');
    } catch (e) {
      if (!e.httpStatus && !demo) L.log(`接口出错：${e.stack || e.message}`);
      if (!res.headersSent) sendJSON(res, e.httpStatus || 500, { ok: false, error: e.message });
    }
  });
}

module.exports = { createServer, watchdog, reasonKey, repairSync, repairMailCalendar };

if (require.main === module) {
  const server = createServer();
  server.requestTimeout = 0;
  const demo = REHEARSE || AGENT_SAMPLE;
  const port = AGENT_SAMPLE ? Number(process.env.JOBHUNT_AGENT_SAMPLE_PORT || 18432) :
    REHEARSE ? Number(process.env.JOBHUNT_REHEARSAL_PORT || 18421) : PORT;
  server.listen(port, '127.0.0.1', () => {
    console.log(`${demo ? '样例演练' : '求职控制台'}已启动：http://localhost:${server.address().port}${isolated ? '/#/agent' : ''}`);
    if (process.argv.includes('--open') && process.platform === 'win32') {
      require('node:child_process').execFile('explorer.exe', ['http://localhost:' + server.address().port + '/#/agent'], () => {});
    }
    if (!demo) L.log('控制台启动');
  });
  server.on('error', e => { console.error(`控制台启动失败：${e.message}`); process.exitCode = 1; });
  // 投递看板（8420）跟着控制台一起起，不用再单独开窗口。8420 已经被占（手动开了一份）就跳过
  if (!demo) server.once('listening', () => {
    const refreshAgent = async () => {
      try { await agent.tick(); } catch (e) { L.log('Agent 处理邮件失败：' + e.message); }
    };
    setTimeout(refreshAgent,10000);
    setInterval(refreshAgent,5*60000);
    if (isolated) return;
    try {
      const { createDashboardServer } = require(path.join(L.DASHBOARD, 'server.js'));
      const dash = createDashboardServer();
      dash.on('error', e => L.log(`投递看板 8420 没起来：${e.code === 'EADDRINUSE' ? '端口已被占用（可能已经单独开着）' : e.message}`));
      dash.listen(8420, '127.0.0.1');
    } catch (e) { L.log(`投递看板加载失败：${e.message}`); }
    setTimeout(() => watchdog().catch(e => L.log(`看门狗出错：${e.message}`)), 60000);
    setInterval(() => watchdog().catch(e => L.log(`看门狗出错：${e.message}`)), 10 * 60000);
    const syncMailInBackground = () => syncTrackedMail().catch(e => L.log(`邮件同步出错：${e.message}`));
    setTimeout(syncMailInBackground, 15000);
    setInterval(syncMailInBackground, 5 * 60000);
  });
}
