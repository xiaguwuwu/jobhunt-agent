const tz = '+08:00';
function parseStart(s) {
  const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/);
  if (!m) throw new Error('start 要写成 yyyy-MM-dd HH:mm');
  const d = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00${tz}`);
  if (!Number.isFinite(d.getTime()) || iso(d).slice(0, 16) !== s.replace(' ', 'T')) throw new Error('面试日期或时间无效');
  return d;
}
const iso = d => new Date(d.getTime() + 8 * 3600000).toISOString().slice(0, 19) + tz;
function shanghaiLocal(value) {
  const raw = String(value || '').trim().replace(' ', 'T');
  if (/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(raw)) return raw;
  if (!/[+-]\d\d:\d\d$|Z$/i.test(raw)) return '';
  const d = new Date(raw);
  return Number.isFinite(d.getTime()) ? iso(d).slice(0, 16) : '';
}

module.exports = { parseStart, shanghaiLocal, iso };
