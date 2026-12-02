const path = require('node:path');
const L = require('./lib.js');
const { secret } = require('./model-provider.js');
const { parseStart } = require('./calendar-time.js');

const TOKEN_VARIABLE = 'JOBHUNT_TELEGRAM_BOT_TOKEN';
const file = () => path.join(L.stateDir(),'agent-notifications.json');
const oneLine = value => String(value || '').replace(/[\r\n]+/g,' ').trim().slice(0,100);
const instant = value => Date.parse(String(value || ''));
const reviewTime = value => instant(/Z$|[+-]\d\d:\d\d$/.test(value || '') ? value : value + '+08:00');

async function sendTelegram(chatId,text,{ request = fetch, token = secret(TOKEN_VARIABLE) } = {}) {
  if (!/^\d+:[a-zA-Z0-9_-]+$/.test(token || '')) throw new Error('请先设置 ' + TOKEN_VARIABLE);
  try {
    const response = await request('https://api.telegram.org/bot' + token + '/sendMessage', {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(10000),
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({ chat_id:chatId, text, protect_content:true }),
    });
    const result = await response.json();
    if (response.ok && result?.ok === true && result.result?.chat?.type === 'private' &&
        String(result.result.chat.id) === chatId) return { ok:true };
    if (result?.ok === false) return { ok:false, error:'Telegram 拒绝了发送。请先给机器人发 /start，再核对私聊 ID 和 Bot Token。' };
  } catch (_) {}
  return { ok:false, unknown:true, error:'Telegram 送达状态待确认，请在私聊里核对。' };
}

function interviewNotices(pending, mail, reviews, events, now = Date.now()) {
  const arrivals = new Map(mail.map(m=>[m.id,m]));
  const jobs = pending.map(item=>{
    const source = arrivals.get(item.id);
    return { id:'review:' + item.id, at:instant(source?.receivedAt), text:'面试待确认' +
      (item.company ? ' · ' + oneLine(item.company) : '') + (item.job ? ' · ' + oneLine(item.job) : '') };
  });
  const byId = new Map(events.map(e=>[e.id,e]));
  for (const review of Object.values(reviews)) {
    if (!review.autoAdded || review.state !== 'done') continue;
    const event = byId.get(review.eventId);
    if (!event || event.archivedAt) continue;
    let start;
    try { start = +parseStart(event.start); } catch (_) { continue; }
    if (start <= now) continue;
    jobs.push({ id:'calendar:' + event.id, at:reviewTime(review.at),
      text:'面试已登记 · ' + oneLine(event.title) + ' · ' + event.start + '（北京时间）' });
  }
  return jobs;
}

function createNotifications({ load = () => L.readJSON(file(),{}), save = s=>L.writeJSONAtomic(file(),s),
  send = sendTelegram, now = Date.now } = {}) {
  let busy = false;
  function status() {
    const { enabled, chatId, last } = load();
    return { enabled:Boolean(enabled), chatId:chatId || '', last:last || '', secretVariable:TOKEN_VARIABLE };
  }
  async function configure(input) {
    if (busy) throw new Error('提醒正在发送，稍后再改设置');
    const previous = load();
    if (input.kind === 'disable') { save({ ...previous, enabled:false }); return status(); }
    const chatId = String(input.chatId || '').trim();
    if (input.kind !== 'enable' || input.confirm !== true || !/^[1-9]\d{0,15}$/.test(chatId)) {
      throw new Error('请输入 Telegram 私聊 ID，并确认发送测试提醒');
    }
    busy = true;
    try {
      const since = Math.floor(now()/1000)*1000;
      const sent = await send(chatId,'求职 Agent · 测试提醒。收到这条就表示连接成功。');
      if (!sent.ok) throw new Error(sent.error);
      save({ enabled:true, chatId, since, sent:previous.sent || {}, last:'测试提醒已发送' });
      return status();
    } finally { busy = false; }
  }
  async function publish(items) {
    const state = load();
    if (busy || !state.enabled) return;
    const seen = state.sent || {};
    const fresh = [...new Map(items.filter(item=>item.at >= state.since && !Object.hasOwn(seen,item.id))
      .map(item=>[item.id,item])).values()].slice(0,8);
    if (!fresh.length) return;
    busy = true;
    try {
      const sentAt = now();
      const sent = { ...seen };
      for (const item of fresh) sent[item.id] = sentAt;
      save({ ...state,sent,last:'提醒正在发送' });
      let result;
      try { result = await send(state.chatId,'求职 Agent\n' + fresh.map(item=>item.text).join('\n') + '\n请到求职工作台查看。'); }
      catch (error) { result = { ok:false,error:error.message }; }
      if (!result.ok && !result.unknown) for (const item of fresh) delete sent[item.id];
      save({ ...state,sent,last:result.ok ? '已发送 ' + fresh.length + ' 条面试动态' : result.error });
    } finally { busy = false; }
  }
  return { status, configure, publish };
}
module.exports = { createNotifications, interviewNotices, sendTelegram };
