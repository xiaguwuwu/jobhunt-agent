const key = value => String(value || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();

function bossPosition(raw) {
  const value = String(raw || '').trim().replace(/\s+查看职位$/,'');
  const parts = value.match(/^(.+?)\s+(\d+(?:\.\d+)?\s*[-–—]\s*\d+(?:\.\d+)?\s*K(?:\s*[·×x*]\s*\d+\s*薪)?|面议)(?:\s+.*)?$/i);
  return parts ? { job: parts[1].trim(), chatSalary: parts[2] } : { job: value, chatSalary: '' };
}

const jobKey = value => key(bossPosition(value).job);
const companyKey = value => key(String(value || '').replace(/[（(](?:邮件署名|来信署名)[）)]$/, ''));
const recruiter = notes => String(notes || '').match(/招聘者\s*[:：]\s*([^；;，,。\n]+)/)?.[1].trim() || '';

function sameCompany(a, b) {
  const x = companyKey(a), y = companyKey(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const legal = /(?:有限责任公司|有限公司)$/;
  if (legal.test(x) !== legal.test(y) && x.replace(legal, '') === y.replace(legal, '')) return true;
  const short = /(?:\.\.\.|…)$/.test(x) ? x : /(?:\.\.\.|…)$/.test(y) ? y : '';
  const prefix = short.replace(/(?:\.\.\.|…)$/, '');
  return prefix.length >= 4 && (short === x ? y : x).startsWith(prefix);
}

function positionUrl(value) {
  try {
    const url = new URL(String(value || '').match(/^\[[^\]]*\]\((https?:\/\/[^\s)]+)\)$/i)?.[1] || value);
    if (!/^https?:$/.test(url.protocol) || url.hostname === 'mail.google.com') return '';
    if (/(^|\.)zhipin\.com$/.test(url.hostname)) {
      const id = url.pathname.match(/^\/job_detail\/([\w-]+)\.html$/)?.[1];
      return id ? `https://www.zhipin.com/job_detail/${id}.html` : '';
    }
    return url.pathname === '/' && !url.search && !url.hash ? '' : url.href;
  } catch (_) { return ''; }
}
const bossPostingUrl = value => {
  const url = positionUrl(value);
  return /^https:\/\/www\.zhipin\.com\/job_detail\/[\w-]+\.html$/.test(url) ? url : '';
};

function matchPosition(rows, ref) {
  const job = jobKey(ref.job), url = positionUrl(ref.url);
  const companyRows = rows.filter(r => sameCompany(r.company, ref.company));
  if (url) {
    const hits = companyRows.filter(r => positionUrl(r.url) === url);
    if (hits.length) return hits.length === 1 ? { row: hits[0] } : { ambiguous: true, count: hits.length };
  }
  const byTitle = job ? companyRows.filter(r => jobKey(r.job) === job) : [];
  if (!byTitle.length) return { none: true, count: companyRows.length };
  const eligible = byTitle.filter(r => (!url || !positionUrl(r.url) || positionUrl(r.url) === url) &&
    (!ref.name || !r.name || key(ref.name) === key(r.name)) &&
    (!ref.city || !r.city || key(ref.city) === key(r.city)));
  const named = ref.name && eligible.filter(r => key(ref.name) === key(r.name));
  const hits = named?.length ? named : eligible;
  return hits.length === 1 ? { row: hits[0] } : { ambiguous: true, count: byTitle.length };
}

module.exports = { key, bossPosition, jobKey, companyKey, sameCompany, positionUrl, bossPostingUrl, matchPosition, recruiter };
