const { parseStart, shanghaiLocal } = require('./calendar-time.js');
const { positionUrl } = require('./position.js');

const stamp = value => {
  try { return +parseStart(value); } catch (_) { return NaN; }
};
const eventKey = event => event.externalId || event.id;
const titleKey = title => String(title || '').normalize('NFKC').toLowerCase()
  .replace(/\((?:线上|线下|视频面试)\)$/,'').replace(/(?:视频|线上|线下)?面试|[\s|·｜]+/g,'');
const sameTime = (a,b) => a.start === b.start;
function sameAppointment(a,b) {
  if (eventKey(a) && eventKey(a) === eventKey(b)) return true;
  const aJob = positionUrl(a.positionUrl), bJob = positionUrl(b.positionUrl);
  if (aJob && bJob && aJob !== bJob) return false;
  if (!sameTime(a,b) || (a.rowId && b.rowId && a.rowId !== b.rowId)) return false;
  return Boolean((a.rowId && a.rowId === b.rowId) || (titleKey(a.title) && titleKey(a.title) === titleKey(b.title)));
}
function interval(event) {
  const start = stamp(event.start);
  const end = stamp(event.end);
  return [start, end > start ? end : start + 3600000];
}
function overlaps(a,b) {
  const [startA,endA] = interval(a), [startB,endB] = interval(b);
  return startA < endB && startB < endA;
}
const active = event => !event.archivedAt && event.busy !== false;
const describe = e => ({ id:e.id, externalId:e.externalId || '', title:e.title || '忙碌日程', start:e.start, end:e.end || '' });
function conflictsFor(event, events) {
  const hits = new Map();
  for (const other of events) {
    if (active(other) && !sameAppointment(event,other) && overlaps(event,other)) hits.set(eventKey(other),describe(other));
  }
  return [...hits.values()].sort((a,b)=>a.start.localeCompare(b.start) || a.title.localeCompare(b.title));
}
function calendarIssues(events, now = new Date()) {
  const live = events.filter(e=>active(e) && interval(e)[1] > +now);
  const unique = new Map();
  for (const event of live) if (!unique.has(eventKey(event))) unique.set(eventKey(event),event);
  const rows = [...unique.values()];
  const issues = [];
  const recruiterCompany = e => e.title?.match(/^(.+?)\s+面试[｜|]\s*(?:HR\s*人力资源|人事主管|招聘者|HR)$/i)?.[1];
  const startsWithCompany = (e,company) => company && String(e.title || '').startsWith(company + ' ');
  for (const [i,a] of rows.entries()) {
    for (const b of rows.slice(i+1)) {
      if (!overlaps(a,b)) continue;
      const duplicate = sameAppointment(a,b) || (sameTime(a,b) &&
        (startsWithCompany(a,recruiterCompany(b)) || startsWithCompany(b,recruiterCompany(a))));
      if (duplicate) {
        const group = issues.find(x=>x.kind === 'duplicate' && [x.event,...x.with].some(e=>e.id === a.id || e.id === b.id));
        if (group) {
          for (const item of [a,b]) if (![group.event,...group.with].some(e=>e.id === item.id)) group.with.push(describe(item));
          continue;
        }
      }
      issues.push({kind:duplicate ? 'duplicate' : 'overlap',event:describe(a),with:[describe(b)]});
    }
  }
  return issues;
}
function fromFeishu(event) {
  function clock(t) {
    if (!t) return '';
    if (t.date) return t.date + ' 00:00';
    const value = t.datetime || (t.timestamp && new Date(Number(t.timestamp)*1000).toISOString());
    return shanghaiLocal(value).replace('T',' ');
  }
  return { id:event.event_id, externalId:event.event_id, title:event.summary || event.title, start:clock(event.start_time),
    positionUrl:String(event.description || '').match(/https?:\/\/www\.zhipin\.com\/job_detail\/[\w-]+\.html/)?.[0],
    end:clock(event.end_time), busy:event.free_busy_status !== 'free' && !/cancel|delete/i.test(event.status || '') };
}
const editableFeishu = e => !e.recurrence && !e.recurring_event_id && !e.start_time?.date && !e.end_time?.date &&
  Boolean(e.start_time?.timestamp || e.start_time?.datetime) && Boolean(e.end_time?.timestamp || e.end_time?.datetime);
module.exports = { sameAppointment, conflictsFor, calendarIssues, fromFeishu, editableFeishu };
