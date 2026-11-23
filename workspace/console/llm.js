#!/usr/bin/env node
// DeepSeek：只做判断和写字，返回 JSON；结果一律过代码校验，不合格的降成「转给你」。
// key 从环境变量 DEEPSEEK_API_KEY 读（菲菲自己设，不进仓库、不进日志）。规则见 ../CLAUDE.md「链路总览」。
// 用法：node console/llm.js --ping            试一次调用（不读 Boss）
//       node console/llm.js --classify <file>  file 是 {"head","job","msgs":[...]}，打印判断结果
const fs = require('node:fs');
const path = require('node:path');
const L = require('./lib.js');

const provider = require('./model-provider.js');
const PROMPTS = path.join(__dirname, 'llm-prompts');
const STATUS_FILE = () => path.join(L.stateDir(), 'llm-status.json');
function apiKey() {
  const { keyVariable } = provider.load();
  const key = provider.secret(keyVariable);
  if (!key) throw new Error('尚未设置 ' + keyVariable);
  return key;
}
function saveStatus(s) { try { L.writeJSONAtomic(STATUS_FILE(), { ...L.readJSON(STATUS_FILE(), {}), ...s }); } catch (_) {} }
function llmStatus() { return L.readJSON(STATUS_FILE(), {}); }

async function chatJSON(system, user, { timeoutMs = 60000, fetchImpl = fetch } = {}) {
  const config = provider.load();
  let last;
  for (let i = 0; i < 2; i++) {
    try {
      const { parsed, tokens } = await provider.call(config, system, user, { timeoutMs, fetchImpl });
      saveStatus({ okAt:L.localIso(), error:'', tokens:(llmStatus().tokens || 0) + tokens });
      return parsed;
    } catch (e) {
      last = e;
      if ([400,401,402,403,404].includes(e.status) || e.message.startsWith('尚未设置')) break;
      if (i === 0) await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
  saveStatus({ failAt:L.localIso(), error:last.message });
  throw last;
}

// ---- 校验：不信 LLM ----
// 简历用词避雷.md 的自查词（去掉「协助、配合、了解」这类回复里常见、不算硬伤的）+ 口径里的禁区
const BANNED = /半年|个月经验|应届|转行|跨行|零基础|被裁|裁员|离职原因|空窗|精通|熟悉|赋能|抓手|闭环|全链路|底层逻辑|颗粒度|附件简历发您|微信号|手机号|\d{11}/;
const CATS = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'B', 'C'];
const ACTIONS = ['reply', 'reply_resume', 'close', 'escalate', 'skip'];
const str = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
// 降成转给你。只是「这一类还没放开」、话本身没毛病的，算「有把握、要你点头」（need: approve），草稿留着；其余算「拿不准」
const down = (o, why, { approve = false } = {}) => ({ ...o, action: 'escalate', text: '', resume: approve ? o.resume : '', closing: approve ? o.closing : '',
  wanted: approve ? o.action : '', need: approve ? 'approve' : 'judge',
  question: approve ? '' : (o.question || `我写的回复没过检查（${why}），这条怎么回？`),
  reason: approve ? `${o.reason || ''}（${why}，所以先给你看）` : `DeepSeek 结果没通过检查：${why}${o.reason ? '。它原本的理由：' + o.reason : ''}`,
  suggest: o.suggest || o.text || '' });
const NEEDS = ['approve', 'judge', 'you'];
// 拿不准时给菲菲的选项：每个都过同样的检查，不合格的丢掉
function checkOptions(raw, closings) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 3).map(x => ({ label: str(x && x.label, 10), action: str(x && x.action, 20), text: str(x && x.text, 300), closing: str(x && x.closing, 20) }))
    .filter(x => x.label && ['reply', 'reply_resume', 'close'].includes(x.action))
    .filter(x => x.action === 'close' ? closings.includes(x.closing) : (x.text && !BANNED.test(x.text) && !/[~～😀-🙏]/u.test(x.text)));
}

// allowed：本阶段放开自动做的类别（其余一律转给你），closings：结束语 key 列表
function checkClassify(raw, { allowed = ['A1', 'A4'], closings = ['default'] } = {}) {
  if (!raw || typeof raw !== 'object') return down({}, '不是 JSON 对象');
  const o = {
    category: str(raw.category, 4).toUpperCase(), action: str(raw.action, 20), text: str(raw.text, 400),
    resume: str(raw.resume, 10), closing: str(raw.closing, 20), reason: str(raw.reason, 200), suggest: str(raw.suggest, 400),
    interviews: Array.isArray(raw.interviews) ? raw.interviews.slice(0, 3).map(i => ({ time: str(i && i.time, 16), mode: str(i && i.mode, 10), link: str(i && i.link, 200), place: str(i && i.place, 80), evidence: str(i && i.evidence, 80) }))
      .filter(i => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(i.time)) : [],
    need: NEEDS.includes(str(raw.need, 10)) ? str(raw.need, 10) : '', question: str(raw.question, 120),
    options: checkOptions(raw.options, closings), ruleHint: str(raw.rule_hint, 80),
  };
  if (!CATS.includes(o.category)) return down(o, `类别「${o.category}」不认识`);
  if (!ACTIONS.includes(o.action)) return down(o, `动作「${o.action}」不认识`);
  if (o.action === 'skip') return { ...o, text: '', resume: '', need: '', options: [] };
  if (o.action === 'escalate') return { ...o, text: '', resume: '', need: o.need || 'judge' };
  // 话本身先过检查；过了、只是这一类没放开的，算「要你点头」
  if (o.action === 'close') {
    if (!closings.includes(o.closing)) return down(o, `结束语「${o.closing}」不在清单里`);
    if (!allowed.includes(o.category)) return down({ ...o, text: '', resume: '' }, `${o.category} 类这阶段还没放开自动回`, { approve: true });
    return { ...o, text: '', resume: '', need: '', options: [] };
  }
  if (!o.text) return down(o, '要发的话是空的');
  if (o.text.length > 300) return down(o, '要发的话超过 300 字');
  if (BANNED.test(o.text)) return down(o, `话里有不该出现的词「${o.text.match(BANNED)[0]}」`);
  if (/[~～😀-🙏]/u.test(o.text)) return down(o, '话里有表情或「～」');
  if (o.action === 'reply_resume' && !['ai', 'teacher'].includes(o.resume)) o.resume = 'ai';
  if (o.action === 'reply') o.resume = '';
  if (!allowed.includes(o.category)) return down(o, `${o.category} 类这阶段还没放开自动回`, { approve: true });
  return { ...o, need: '', options: [] };
}
function checkPickJob(raw) {
  if (!raw || typeof raw !== 'object') return { ok: false, skip_reason: 'DeepSeek 返回的不是 JSON' };
  const o = { ok: raw.ok === true, skip_reason: str(raw.skip_reason, 80), family: str(raw.family, 30), gap: str(raw.gap, 80), intro: str(raw.intro, 200),
    category: /第二类/.test(raw.category) ? '第二类' : '第三类', category_reason: str(raw.category_reason, 80) };
  if (!o.ok) return o;
  if (o.intro.length < 40 || o.intro.length > 130) return { ...o, ok: false, skip_reason: `招呼语 ${o.intro.length} 字，不在 40–130 字之间，等你看` };
  if (BANNED.test(o.intro)) return { ...o, ok: false, skip_reason: `招呼语里有「${o.intro.match(BANNED)[0]}」，等你看` };
  return o;
}

// ---- 两个任务 ----
const readPrompt = n => fs.readFileSync(path.join(PROMPTS, n), 'utf8');
async function classify({ chat, policy, closings, today, allowed }, opts = {}) {
  // 用 split/join 替换：口径里有「$」时 String.replace 会把它当特殊符号
  const cl = closings.map(c => `- ${c.key}（${c.label}）：${c.text}`).join('\n');
  const system = readPrompt('classify.md').split('{{POLICY}}').join(policy).split('{{CLOSINGS}}').join(cl).split('{{TODAY}}').join(today);
  const user = JSON.stringify({ 对话顶部: chat.head, 职位卡片: chat.job, 最近消息: chat.msgs });
  const raw = await chatJSON(system, user, opts);
  return checkClassify(raw, { allowed, closings: closings.map(c => c.key) });
}
// 「只看」的对话只找约好的面试：短提示词，不带口径（带口径一次要 6000 多 token）
async function findInterviews({ chat, today }, opts = {}) {
  const system = readPrompt('interviews.md').split('{{TODAY}}').join(today);
  const raw = await chatJSON(system, JSON.stringify({ 对话顶部: chat.head, 职位卡片: chat.job, 最近消息: chat.msgs }), opts);
  return checkClassify({ category: 'C', action: 'skip', interviews: raw && raw.interviews }).interviews;
}
async function pickJob({ info, rules, experience }, opts = {}) {
  const system = readPrompt('pick-job.md').split('{{RULES}}').join(rules).split('{{EXPERIENCE}}').join(experience);
  let raw = await chatJSON(system, JSON.stringify(info), opts);
  // 招呼语写长了（常见 150 字上下）就让它压一次
  const len = raw && raw.ok === true ? String(raw.intro || '').replace(/\s+/g, '').length : 0;
  if (len > 120) raw = await chatJSON(system, JSON.stringify(info) + `

上一版招呼语 ${len} 字，太长了。保持同样的判断，只把 intro 压到 100 字以内（只留 1–2 个最对口的经历事实），其余字段照旧，重新输出 JSON。上一版：${raw.intro}`, opts);
  return checkPickJob(raw);
}

module.exports = { apiKey, chatJSON, classify, findInterviews, pickJob, checkClassify, checkPickJob, llmStatus, BANNED };

if (require.main === module) {
  (async () => {
    const a = process.argv.slice(2);
    if (a[0] === '--ping') { const r = await chatJSON('只输出 JSON。', '返回 {"ok":true}'); console.log('DEEPSEEK_OK', JSON.stringify(r)); return; }
    if (a[0] === '--classify') {
      const V = require('./views.js');
      const chat = JSON.parse(fs.readFileSync(a[1], 'utf8'));
      const r = await classify({ chat, policy: fs.readFileSync(L.P.policy, 'utf8'), closings: V.closings(), today: L.localIso().slice(0, 10) });
      console.log(JSON.stringify(r, null, 2)); return;
    }
    console.log('用法：node console/llm.js --ping | --classify <对话.json>');
  })().catch(e => { console.error('DEEPSEEK_ERROR:', e.message); process.exitCode = 1; });
}
