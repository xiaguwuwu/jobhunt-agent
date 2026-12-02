// Owns editable application and calendar records. External sources supply defaults.
const path = require('node:path');
const fs = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const L = require('./lib.js');
const P = require('./position.js');
const { roomUrl } = require('./meeting-link.js');
const { conflictsFor, sameAppointment, calendarIssues } = require('./calendar-conflicts.js');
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
      const imported = e.source === '飞书导入' && !e.meetingVerified && !Object.hasOwn(e.edits || {},'meet');
      return { ...e, link:safeLink(e.link), meet:imported ? '' : roomUrl(e.meet), invitationUrl:safeLink(e.invitationUrl),
        row: r ? { id:r.id, company:r.company, job:r.job, status:r.status } : null };
    });
    return { events: all.filter(e => !e.archivedAt).sort((a,b) => a.start.localeCompare(b.start)),
      issues:calendarIssues(all), pending:Object.values(s.calendarPending || {}).filter(x=>x.event.start >= L.localIso().slice(0,16).replace('T',' ')),
      archived: all.filter(e => e.archivedAt && !e.remoteDeleted), applications: active.map(r => ({ id:r.id, company:r.company, job:r.job, city:r.city, url:safeLink(r.url) })),
      err, at:Date.now() };
  }
  function hold(s,id,event,withEvents,reason = '与已有日程重叠') {
    s.calendarPending ||= {};
    const pending = { id, event, with:withEvents, reason };
    const changed = JSON.stringify(s.calendarPending[id]) !== JSON.stringify(pending);
    if (changed) { s.calendarPending[id] = pending; save(s); }
    return { conflict:true, changed, pending };
  }
  function deferInterview(input,event,busy) {
    const id = key('interview',JSON.stringify([appKey({ ...input,name:input.hr }),event.start]));
    return lock(()=>hold(load(),id,event,busy));
  }
  function mutate(type, input) {
    return lock(() => {
      const s = load(), all = combined(s);
      const items = all[type], existing = items.find(x => x.id === input.id);
      if ((input.id || input.kind !== 'save') && !existing) fail('这条记录已变化，请刷新页面', 404);
      const prior = s[type].find(x => x.id === input.id);
      if (existing?.remoteDeleted) fail('这条日程已从飞书删除', 404);
      if (type === 'events' && input.localOnly && existing?.externalId && !existing.archivedAt) fail('这条日程已关联飞书，请刷新', 409);
      let updated;
      if (input.kind === 'remove' || input.kind === 'restore') {
        updated = { ...(prior || existing), archivedAt: input.kind === 'remove' ? L.localIso() : '' };
      } else if (input.kind === 'save') {
        const fields = type === 'rows' ? applicationFields(input) : eventFields(input, all.rows, existing);
        if (type === 'rows' && fields.url && items.some(r => r.id !== input.id && P.positionUrl(r.url) === P.positionUrl(fields.url))) {
          fail('该职位链接已有记录，请在投递表或回收站中打开它', 409);
        }
        if (existing?.archivedAt) fail('请先从回收站恢复这条记录', 409);
        if (type === 'events' && (!existing || existing.start !== fields.start || existing.end !== fields.end)) {
          const event = { ...fields, id:existing?.id, externalId:existing?.externalId };
          const conflict = conflictsFor(event, [...items,...(input.busy || [])])[0];
          if (conflict) fail(`与「${conflict.title}」${conflict.start}${conflict.end ? ' 至 ' + conflict.end : ''} 重叠，请先核对`,409);
          if (items.some(e=>e.id !== event.id && sameAppointment(event,e) && !e.archivedAt)) fail('日历已有这场日程',409);
        }
        const edits = Object.fromEntries(Object.entries(fields).filter(([k, v]) => existing?.[k] !== v));
        updated = { ...(prior || existing || { id:randomUUID(), source:'端内创建', rounds:[] }), ...fields, edits:{ ...prior?.edits, ...edits } };
      } else fail('未知操作');
      s[type] = [...s[type].filter(x => x.id !== updated.id), updated];
      save(s);
      return { ok:true, id:updated.id };
    });
  }
  function applyFeishuChange(id, fields) {
    return lock(() => {
      const s = load();
      const linked = combined(s).events.filter(e => e.externalId === id && !e.archivedAt);
      if (!linked.length) return { id };
      const changes = fields || { archivedAt:L.localIso(), remoteDeleted:true };
      const ids = new Set(linked.map(e => e.id));
      s.events = [...s.events.filter(e => !ids.has(e.id)),
        ...linked.map(e => ({ ...e, ...changes, edits:fields ? { ...e.edits, ...fields } : e.edits }))];
      save(s);
      return { id:linked[0].id };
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
        if (prior?.externalId === e.id && !e.meetingVerified) continue;
        const links = e.meetingVerified ? { meetingVerified:true, link:e.link,
          meet:prior?.edits?.meet ?? (roomUrl(e.meet) || roomUrl(prior?.meetingVerified && prior.meet)),
          invitationUrl:prior?.invitationUrl || e.invitationUrl } : {};
        const copy = { ...e, rowId, ...existing, ...prior, ...links, id, externalId:e.id, source:'飞书导入' };
        if (JSON.stringify(copy) === JSON.stringify(prior)) continue;
        s.events = [...s.events.filter(x => x.id !== id), copy];
        all.events = [...all.events.filter(x => x.id !== id), copy];
        events++;
      }
      s.importedAt = now;
      save(s);
      return { ok:true, rows, events };
    });
  }
  function recordInterview(input, { busy = [], unavailable = '' } = {}) {
    return lock(() => {
      const s = load(), all = combined(s);
      const row = P.matchPosition(all.rows, { ...input, name:input.hr }).row;
      const start = date(input.start, true);
      const title = input.title || `${input.company} 面试｜${input.job}`;
      const id = key('interview', JSON.stringify([appKey({ ...input, name:input.hr }), start]));
      const event = { id,title,rowId:row?.id || '',start,end:input.end || '',externalId:input.externalEventId,positionUrl:input.url || row?.url };
      const prior = all.events.find(e => sameAppointment(event,e));
      if (prior?.archivedAt) return { id:prior.id, dup:prior.title, local:true, removed:true };
      if (prior && prior.start !== start) return hold(s,id,event,[prior],'原日程时间不同，请核对是否改期');
      const meet = roomUrl(input.link);
      const reference = { ...(input.externalEventId ? { externalId:input.externalEventId } : {}),
        ...(input.calendarUrl ? { link:safeLink(input.calendarUrl) } : {}),
        ...(input.sourceUrl ? { invitationUrl:safeLink(input.sourceUrl) } : {}) };
      if (prior) {
        const event = { ...prior, ...reference, ...(meet ? {meet,meetingVerified:true} : {}) };
        if (s.calendarPending?.[id] || JSON.stringify(prior) !== JSON.stringify(event)) {
          if (s.calendarPending) delete s.calendarPending[id];
          s.events = [...s.events.filter(e => e.id !== prior.id), event]; save(s);
        }
        return { id:prior.id, dup:prior.title, local:true, externalId:event.externalId };
      }
      const collisions = conflictsFor(event,[...all.events,...busy]);
      if (collisions.length || unavailable) return hold(s,id,event,collisions,unavailable || undefined);
      if (s.calendarPending) delete s.calendarPending[id];
      s.events.push({ id, title, rowId:row?.id || '', start, end:input.end || '', positionUrl:event.positionUrl, place:input.place || '', desc:input.note || '',
        meet, meetingVerified:Boolean(meet), ...reference, source:input.source === 'gmail' ? '邮件' : 'Boss' });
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
        const incoming = { title,start,end,rowId:row.id,externalId:input.externalEventId,positionUrl:row.url };
        const existingRemote = input.externalEventId && all.events.find(e=>e.externalId === input.externalEventId);
        if (existingRemote && existingRemote.start !== start) return hold(s,input.id,incoming,[existingRemote],'原日程时间不同，请核对是否改期');
        const already = all.events.find(e => sameAppointment(incoming,e) && e.rowId === row.id);
        const mirrored = all.events.find(e => input.externalEventId &&
          e.externalId === input.externalEventId && !e.rowId && e.start === start);
        const current = already || mirrored;
        if (!current) {
          const collisions = conflictsFor(incoming,[...all.events,...(input.busy || [])]);
          if (collisions.length || input.unavailable) return hold(s,input.id,incoming,collisions,input.unavailable || undefined);
        }
        const id = current?.id || key('mail-interview', JSON.stringify([row.id, start]));
        const meet = roomUrl(input.link);
        if (!current || mirrored || (!current.archivedAt && meet && !roomUrl(current.meet))) {
          const event = { ...(current || { id, title, start, end, place:clean(input.place), source:'邮件' }),
            ...(meet ? { meet, meetingVerified:true } : {}), ...(input.sourceUrl ? { invitationUrl:safeLink(input.sourceUrl) } : {}), rowId:row.id };
          s.events = [...s.events.filter(e => e.id !== id), event];
        }
        const previous = s.rows.find(r => r.id === row.id) || row;
        const note = '面试已登记 · ' + start;
        s.rows = [...s.rows.filter(r => r.id !== row.id), { ...previous, lastInterview:note }];
        s.interviewMail[input.id] = { state:'done', at:L.localIso(), rowId:row.id, eventId:id, start,
          ...(!current && input.automatic ? { autoAdded:true } : {}),
          ...(current?.archivedAt ? { removed:true } : {}) };
      }
      if (s.calendarPending) delete s.calendarPending[input.id];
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
  return { table, calendar, mutate, applyFeishuChange, importFeishu, recordInterview, deferInterview, mailReviews, applyMailInterview, recordMailApplication };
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
  const meet = roomUrl(clean(b.meet, 1500));
  if (b.meet && !meet) fail('请填写招聘方提供的 HTTPS 入会链接');
  return { title, rowId, start, end, place:clean(b.place), desc:clean(b.desc, 4000), meet };
}

module.exports = { makeWorkspace, workspace:makeWorkspace(), localSources, blank };
