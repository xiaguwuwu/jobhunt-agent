// Owns editable application and calendar records. External sources supply defaults.
const path = require('node:path');
const fs = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const L = require('./lib.js');
const P = require('./position.js');
const { withLocalWrite } = require('./write-lock.js');
const { createCSVStore } = require('../dashboard/csv-store.js');

const key = (kind, value) => kind + '-' + createHash('sha256').update(String(value)).digest('hex').slice(0, 24);
const clean = (value, size = 240) => typeof value === 'string' ? value.trim().slice(0, size) : '';
const fail = (message, httpStatus = 400) => { throw Object.assign(new Error(message), { httpStatus }); };
const appKey = r => P.positionUrl(r.url) || JSON.stringify([P.companyKey(r.company), P.jobKey(r.job), P.key(r.name)]);
const statusFor = (status, stage, notes) => {
  if (/offer|accepted/i.test(stage || status)) return 'Offer';
  if (/reject|withdraw|淘汰/i.test(stage || status)) return '淘汰';
  if (/【(?:Boss|Gmail)/.test(notes) || /contacted/i.test(stage)) return '已回复';
  return '推进中';
};
function localSources(dashboard = L.DASHBOARD) {
  const csv = createCSVStore();
  const errors = [];
  const read = name => {
    try {
      const t = csv.readCSVRows(path.join(dashboard, name));
      return t.dataRows.map(row => Object.fromEntries(t.header.map((h, i) => [h, row[i] || ''])));
    } catch (e) {
      if (e.code !== 'ENOENT') errors.push(name);
      return [];
    }
  };
  const pool = read('job_pool.csv').filter(r => r.record_type !== 'company_summary');
  const source = (r, p = {}) => {
    const notes = r.notes || p.notes || '';
    const row = { company: r.company, job: r.job_title, url: r.job_url, name: P.recruiter(notes), city: p.location || '',
      applied: r.attempt_date || '', status: statusFor(r.status, p.current_stage, notes), notes, rounds: [], source: '本机记录' };
    return { ...row, id: key('source', appKey(row)) };
  };
  const posted = pool.filter(r => /^(?:submitted|pending)$/i.test(r.status));
  const positions = posted.map(p => ({ company:p.company, job:p.job_title, url:p.job_url, raw:p }));
  const rows = read('application_log.csv').filter(r => r.company && r.job_title && r.status !== 'Skipped').map(r => {
    const hit = P.matchPosition(positions,
      { company:r.company, job:r.job_title, url:r.job_url }).row;
    return source(r, hit?.raw);
  });
  for (const p of posted) {
    const r = source(p, p);
    if (!rows.some(row => row.id === r.id || (r.url && P.positionUrl(row.url) === P.positionUrl(r.url)))) rows.push(r);
  }
  const events = read('follow_up.csv').filter(e => /面试|[一二三终]面|笔试|测评|面谈/.test(e.event_type) && e.date && /^\d\d:\d\d/.test(e.time))
    .map(e => {
      const start = e.date + ' ' + e.time.slice(0, 5);
      const matches = rows.filter(r => P.sameCompany(r.company, e.company) && P.jobKey(r.job) === P.jobKey(e.job_title));
      const rowId = matches.length === 1 ? matches[0].id : '';
      const title = [e.company, e.event_type, e.job_title].filter(Boolean).join(' · ');
      return { id: key('source-event', JSON.stringify([title, start])), rowId, title, start, end: '', place: '', desc: e.notes,
        meet: '', source: '本机记录' };
    });
  return { rows, events, err:errors.length ? '部分历史记录暂时无法读取：' + errors.join('、') : '' };
}
const blank = () => ({ rows: [], events: [], importedAt: '' });
const safeLink = value => {
  if (!value) return '';
  try { const u = new URL(value); if (/^https?:$/.test(u.protocol) && !u.username && !u.password) return u.href; } catch (_) {}
  return '';
};
const date = (value, clock = false) => {
  const s = clean(value, 32).replace('T', ' ');
  if (!s && !clock) return '';
  if (!(clock ? /^\d{4}-\d\d-\d\d \d\d:\d\d$/ : /^\d{4}-\d\d-\d\d$/).test(s)) fail('请填写有效的日期和时间');
  const d = new Date(s.replace(' ', 'T') + (clock ? ':00Z' : 'T00:00:00Z'));
  if (!Number.isFinite(+d) || d.toISOString().slice(0, s.length).replace('T', ' ') !== s) fail('请填写有效的日期和时间');
  return s;
};
function makeWorkspace({ load = () => {
  const file = path.join(L.stateDir(), 'local-workspace.json');
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return blank(); throw e; }
}, save = value => L.writeJSONAtomic(path.join(L.stateDir(), 'local-workspace.json'), value),
lock = action => withLocalWrite(path.join(L.stateDir(), 'local-workspace.json.lock'), action),
sources = () => process.env.JOBHUNT_AGENT_ISOLATED === '1' ? { rows:[],events:[] } : localSources() } = {}) {
  function combined(s) {
    const x = sources();
    const combine = (seed, stored) => {
      const values = new Map(seed.map(x => [x.id, x]));
      for (const row of stored) {
        const base = values.get(row.id);
        values.set(row.id, base ? { ...row, ...base, ...(row.imported || {}), ...(row.edits || {}), archivedAt: row.archivedAt } : row);
      }
      return [...values.values()];
    };
    return { rows: combine(x.rows, s.rows), events: combine(x.events, s.events), err:x.err || '' };
  }
  function table() {
    const s = load();
    const { rows, events, err } = combined(s);
    const render = r => ({ ...r, url: safeLink(r.url),
      rounds: [...(r.rounds || []), ...events.filter(e => e.rowId === r.id && !e.archivedAt && !(r.rounds || []).some(x => x.time === e.start))
        .map(e => ({ name:e.title.match(/一面|二面|三面|终面|笔试/)?.[0] || '日程', time:e.start, result:'' }))],
      progress: r.lastInterview || r.mailReceipt || String(r.notes || r.progress || '').split(/\n(?=【JD)/)[0].trim().split('\n').filter(Boolean).at(-1)?.slice(0, 140) || '' });
    return { rows: rows.filter(r => !r.archivedAt).map(render).sort((a, b) => b.applied.localeCompare(a.applied)),
      archived: rows.filter(r => r.archivedAt).map(render), importedAt: s.importedAt, err, at:Date.now() };
  }
  function calendar() {
    const s = load();
    const { rows, events, err } = combined(s);
    const active = rows.filter(r => !r.archivedAt);
    const all = events.map(e => {
      const r = active.find(r => r.id === e.rowId);
      return { ...e, link: safeLink(e.link), meet: safeLink(e.meet), row: r ? { id:r.id, company:r.company, job:r.job, status:r.status } : null };
    });
    return { events: all.filter(e => !e.archivedAt).sort((a,b) => a.start.localeCompare(b.start)),
      archived: all.filter(e => e.archivedAt), applications: active.map(r => ({ id:r.id, company:r.company, job:r.job, city:r.city, url:safeLink(r.url) })),
      err, at:Date.now() };
  }
  function mutate(type, input) {
    return lock(() => {
      const s = load(), all = combined(s);
      const items = all[type], existing = items.find(x => x.id === input.id);
      if ((input.id || input.kind !== 'save') && !existing) fail('这条记录已变化，请刷新页面', 404);
      const prior = s[type].find(x => x.id === input.id);
      let updated;
      if (input.kind === 'remove' || input.kind === 'restore') {
        updated = { ...(prior || existing), archivedAt: input.kind === 'remove' ? L.localIso() : '' };
      } else if (input.kind === 'save') {
        const fields = type === 'rows' ? applicationFields(input) : eventFields(input, all.rows, existing);
        if (type === 'rows' && fields.url && items.some(r => r.id !== input.id && P.positionUrl(r.url) === P.positionUrl(fields.url))) {
          fail('该职位链接已有记录，请在投递表或回收站中打开它', 409);
        }
        if (existing?.archivedAt) fail('请先从回收站恢复这条记录', 409);
        const edits = Object.fromEntries(Object.entries(fields).filter(([k, v]) => existing?.[k] !== v));
        updated = { ...(prior || existing || { id:randomUUID(), source:'端内创建', rounds:[] }), ...fields, edits:{ ...prior?.edits, ...edits } };
      } else fail('未知操作');
      s[type] = [...s[type].filter(x => x.id !== updated.id), updated];
      save(s);
      return { ok:true, id:updated.id };
    });
  }
  function importFeishu(remoteRows, remoteEvents, { now = L.localIso() } = {}) {
    return lock(() => {
      const s = load(), all = combined(s), remap = new Map();
      let rows = 0, events = 0;
      for (const r of remoteRows) {
        let entry = all.rows.find(x => x.externalId === r.id);
        if (!entry) {
          const hit = P.matchPosition(all.rows, r).row;
          if (hit && (!P.positionUrl(r.url) || P.positionUrl(hit.url) === P.positionUrl(r.url))) entry = hit;
        }
        const id = entry?.id || key('feishu', r.id);
        remap.set(r.id, id);
        const prior = s.rows.find(x => x.id === id);
        if (prior?.externalId === r.id) continue;
        const imported = { rounds:r.rounds || [], ...(!entry?.city && r.city ? { city:r.city } : {}) };
        const copy = { ...r, ...entry, ...imported, ...prior, imported, id, externalId:r.id, source:'飞书导入' };
        s.rows = [...s.rows.filter(x => x.id !== id), copy];
        all.rows = [...all.rows.filter(x => x.id !== id), copy];
        rows++;
      }
      for (const e of remoteEvents) {
        const rowId = remap.get(e.row?.id) || '';
        const matched = all.events.filter(x => rowId && x.rowId === rowId && x.start === e.start);
        const existing = all.events.find(x => x.externalId === e.id) || (matched.length === 1 ? matched[0] : null);
        const id = existing?.id || key('feishu-event', e.id);
        const prior = s.events.find(x => x.id === id);
        if (prior?.externalId === e.id) continue;
        const copy = { ...e, rowId, ...existing, ...prior, id, externalId:e.id, source:'飞书导入' };
        s.events = [...s.events.filter(x => x.id !== id), copy];
        all.events = [...all.events.filter(x => x.id !== id), copy];
        events++;
      }
      s.importedAt = now;
      save(s);
      return { ok:true, rows, events };
    });
  }
  function recordInterview(input) {
    return lock(() => {
      const s = load(), all = combined(s);
      const row = P.matchPosition(all.rows, { ...input, name:input.hr }).row;
      const start = date(input.start, true);
      const title = `${input.company} 面试｜${input.job}`;
      const id = key('interview', JSON.stringify([appKey({ ...input, name:input.hr }), start]));
      const prior = all.events.find(e => e.id === id || (row && e.rowId === row.id && e.start === start));
      if (prior) return { id:prior.id, dup:prior.title, local:true, removed:!!prior.archivedAt };
      s.events.push({ id, title, rowId:row?.id || '', start, end:input.end || '', place:input.place || '', desc:input.note || '',
        meet:safeLink(input.link), source:input.source === 'gmail' ? '邮件' : 'Boss' });
      save(s);
      return { id, local:true };
    });
  }
  function mailReviews() { return load().interviewMail || {}; }
  function applyMailInterview(input, select) {
    return lock(() => {
      const s = load(), all = combined(s);
      s.interviewMail ||= {};
      if (Object.hasOwn(s.interviewMail, input.id)) return { ...s.interviewMail[input.id], duplicate:true };
      const row = select(all.rows);
      if (input.kind === 'ignore') {
        s.interviewMail[input.id] = { state:'ignored', at:L.localIso() };
      } else {
        if (!row || row.archivedAt) fail('岗位已变化，请重新核对', 409);
        const start = date(input.start, true);
        const end = input.end ? date(input.end, true) : '';
        if (end && end <= start) fail('结束时间须晚于开始时间');
        const title = row.company + ' ' + (input.round || '面试') + '｜' + row.job;
        const already = all.events.find(e => e.rowId === row.id && e.start === start);
        const mirrored = all.events.find(e => input.externalEventId &&
          e.externalId === input.externalEventId && !e.rowId && e.start === start);
        const current = already || mirrored;
        const id = current?.id || key('mail-interview', JSON.stringify([row.id, start]));
        if (!current || mirrored) {
          const event = { ...(current || { id, title, start, end, place:clean(input.place), meet:safeLink(input.link),
            desc:clean(input.sourceUrl, 1500), source:'邮件' }), rowId:row.id };
          s.events = [...s.events.filter(e => e.id !== id), event];
        }
        const previous = s.rows.find(r => r.id === row.id) || row;
        const note = '面试已登记 · ' + start;
        s.rows = [...s.rows.filter(r => r.id !== row.id), { ...previous, lastInterview:note }];
        s.interviewMail[input.id] = { state:'done', at:L.localIso(), rowId:row.id, eventId:id, start,
          ...(current?.archivedAt ? { removed:true } : {}) };
      }
      save(s);
      return s.interviewMail[input.id];
    });
  }
  function recordMailApplication(job, receipt) {
    return lock(() => {
      const s = load(), all = combined(s);
      const prior = all.rows.find(r => safeLink(r.url) === safeLink(job.url));
      const id = prior?.id || key('mail-application', job.url);
      const notes = '邮件投递已交给发信服务器 · ' + receipt;
      const row = prior ? { ...(s.rows.find(r => r.id === id) || prior), mailReceipt:notes } :
        { id, company:job.company, job:job.job, city:job.city || '', url:job.url, name:'',
          status:'推进中', applied:L.localIso().slice(0,10), notes, mailReceipt:notes, rounds:[], source:'邮件投递' };
      s.rows = [...s.rows.filter(r => r.id !== id), row];
      save(s);
      return id;
    });
  }
  return { table, calendar, mutate, importFeishu, recordInterview, mailReviews, applyMailInterview, recordMailApplication };
}
function applicationFields(b) {
  const company = clean(b.company), job = clean(b.job), url = safeLink(clean(b.url, 1500));
  const status = clean(b.status, 40);
  if (!company || !job || !status) fail('请填写公司、岗位和状态');
  if (b.url && !url) fail('职位链接须为有效的 http 或 https 地址');
  return { company, job, url, city:clean(b.city, 80), status, applied:date(b.applied), notes:clean(b.notes, 4000) };
}
function eventFields(b, rows, prior) {
  const title = clean(b.title), rowId = clean(b.rowId);
  if (!title) fail('请填写日程名称');
  if (rowId && !rows.some(r => r.id === rowId && (!r.archivedAt || r.id === prior?.rowId))) fail('关联的岗位已移到回收站');
  const start = date(b.start, true), end = b.end ? date(b.end, true) : '';
  if (end && end <= start) fail('结束时间须晚于开始时间');
  const meet = safeLink(clean(b.meet, 1500));
  if (b.meet && !meet) fail('会议链接须为有效的 http 或 https 地址');
  return { title, rowId, start, end, place:clean(b.place), desc:clean(b.desc, 4000), meet };
}

module.exports = { makeWorkspace, workspace:makeWorkspace(), localSources, blank };
