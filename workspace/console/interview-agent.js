const P = require('./position.js');
const { parseStart, shanghaiLocal } = require('./calendar-time.js');

const validId = id => typeof id === 'string' && /^[a-zA-Z0-9:_-]{1,180}$/.test(id);
const appointment = m => {
  if (m.tentative === true || /时间待定|时间另行|任选|可选时间|选择时间|预约时段|时间改为|改期|reschedul|tentative|choose a (?:slot|time)/i.test([m.requestedAction,m.subject].join(' '))) return '';
  return shanghaiLocal(m.interviewAt).replace('T', ' ');
};
function choices(rows, mail) {
  const live = rows.filter(r => !r.archivedAt);
  const company = live.filter(r => P.sameCompany(r.company, mail.company));
  const url = P.positionUrl(mail.positionLink);
  if (url) {
    const exact = live.filter(r => P.positionUrl(r.url) === url &&
      (!mail.company || P.sameCompany(r.company, mail.company)));
    if (exact.length) return { candidates:exact, exact:exact.length === 1 ? exact[0] : null };
  }
  if (mail.verifiedRecordId) {
    const exact = company.filter(r => [r.id,r.externalId].includes(mail.verifiedRecordId) &&
      (!url || !P.positionUrl(r.url) || P.positionUrl(r.url) === url));
    if (exact.length === 1) return { candidates:exact, exact:exact[0] };
  }
  const eligible = company.filter(r => !url || !P.positionUrl(r.url) || P.positionUrl(r.url) === url);
  const named = eligible.filter(r => mail.job && P.jobKey(r.job) === P.jobKey(mail.job));
  const unverified = !mail.job || !mail.company || /待确认|待核对|未知|未识别|招聘平台|^BOSS直聘/i.test(mail.company + ' ' + (mail.jobRaw || mail.job));
  const manual = !eligible.length && (!company.length || unverified) ?
    live.filter(r => !url || !P.positionUrl(r.url) || P.positionUrl(r.url) === url) : [];
  return { candidates:named.length ? named : eligible.length ? eligible : manual, exact:!url && !mail.verifiedRecordId && !unverified && named.length === 1 ? named[0] : null };
}
function time(value) {
  try { return parseStart(value).getTime(); } catch (_) { return NaN; }
}
function createInterviewAgent({ workspace, mails, now = () => new Date() }) {
  function scan({ apply = true, availability = {} } = {}) {
    const rows = workspace.table().rows;
    const done = workspace.mailReviews();
    const pending = [], committed = [];
    let ready = 0;
    for (const mail of mails()) {
      if (!mail.interview || mail.ignored || mail.superseded || !validId(mail.id) || Object.hasOwn(done,mail.id)) continue;
      const start = appointment(mail), date = time(start), { exact, candidates } = choices(rows,mail);
      const originalTime = time(shanghaiLocal(mail.interviewAt).replace('T',' '));
      if ((Number.isFinite(date) && date < +now()) || (Number.isFinite(originalTime) && originalTime < +now())) continue;
      if (exact && Number.isFinite(date)) {
        ready++;
        if (!apply) continue;
        const result = commit(mail,start,'save',rows => choices(rows, mail).exact,{ ...availability, automatic:true });
        if (result.conflict) pending.push({ id:mail.id,company:mail.company,job:mail.job,start,reason:result.pending.reason,candidates:[] });
        else if (!result.duplicate) committed.push(result);
      } else pending.push({
        id:mail.id, company:mail.company, job:mail.job, subject:mail.subject, sourceUrl:mail.url, start,
        reason:(!exact ? '需要核对岗位' : '') + (!start || !Number.isFinite(date) ? (exact ? '' : '，') + '需要确认时间' : ''),
        candidates:candidates.map(r => ({ id:r.id, job:r.job, company:r.company, city:r.city, url:r.url })),
      });
    }
    return { pending, committed, ready, history:Object.values(workspace.mailReviews()).filter(x => x.state === 'done').length };
  }
  function commit(mail, start, kind, select, availability = {}) {
    const end = shanghaiLocal(mail.interviewEndAt || '').replace('T',' ');
    return workspace.applyMailInterview({ kind, id:mail.id, start, end:time(end) > time(start) ? end : '',
      place:mail.interviewPlace, link:mail.meetingLink, round:mail.interviewRound,
      sourceUrl:mail.url, externalEventId:mail.calendarEventId, ...availability }, select);
  }
  function resolve(input, availability = {}) {
    const result = scan({ apply:false });
    const task = result.pending.find(m => m.id === input.id);
    const mail = task && mails().find(m => m.id === input.id);
    if (!mail) throw Object.assign(new Error('该邮件已处理，或内容有变化，请刷新'), { httpStatus:409 });
    if (input.kind === 'ignore') return commit(mail,'','ignore',() => null);
    const start = String(input.start || '').replace('T',' ');
    if (input.kind !== 'save' || !(time(start) >= +now()) || (task.start && Number.isFinite(time(task.start)) && start !== task.start)) {
      throw Object.assign(new Error('请根据邮件核对未来的面试时间'), { httpStatus:400 });
    }
    return commit(mail,start,'save',rows => choices(rows,mail).candidates.find(r => r.id === input.rowId),availability);
  }
  return { scan, resolve };
}

module.exports = { createInterviewAgent, choices };
