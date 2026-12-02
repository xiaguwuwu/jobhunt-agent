// 控制台在 Boss 上执行动作：打开对话、发文字、发简历、给等你定的岗位打招呼。
// 不起 claude。JS 直接取自 automation/boss-act-prompt.md（a、c、d 段）和 boss-apply-prompt.md（第 5 步），
// 和每小时任务用的是同一份，提示词改了这里自动跟着变。
const fs = require('node:fs');
const path = require('node:path');
const L = require('./lib.js');
const P = require('./position.js');

const CDP_PORT = Number(process.env.BOSS_CDP_PORT || 9333);
const CHAT_URL = 'https://www.zhipin.com/web/geek/chat';
function chromePath() {
  const defaults = [process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA]
    .filter(Boolean).map(root=>path.join(root,'Google','Chrome','Application','chrome.exe'));
  const file = process.env.JOBHUNT_CHROME_EXE || defaults.find(x=>fs.existsSync(x));
  if (!file || !fs.existsSync(file)) throw new Error('找不到 Chrome，请先安装 Chrome 或设置其路径');
  return file;
}

// ---- 从提示词里取 JS ----
function jsBlockAfter(text, marker) {
  const at = text.indexOf(marker);
  if (at < 0) throw new Error(`提示词里找不到「${marker}」`);
  const m = text.slice(at).match(/```js\r?\n([\s\S]*?)\r?\n\s*```/);
  if (!m) throw new Error(`「${marker}」后面没有 js 代码块`);
  return m[1].split(/\r?\n/).map(l => l.replace(/^ {3}/, '')).join('\n');
}
function replaceDecl(code, re, decl) {
  if (!re.test(code)) throw new Error(`JS 里找不到要替换的声明：${re}`);
  return code.replace(re, decl);
}
function loadScripts(actPrompt = L.P.actPrompt, applyPrompt = L.P.applyPrompt) {
  const portableGreet = path.join(__dirname,'boss-greeting.json');
  if (process.env.JOBHUNT_AGENT_ISOLATED === '1' && fs.existsSync(portableGreet)) {
    return JSON.parse(fs.readFileSync(portableGreet,'utf8'));
  }
  const act = fs.readFileSync(actPrompt, 'utf8');
  const apply = fs.readFileSync(applyPrompt, 'utf8');
  return {
    open: jsBlockAfter(act, 'a. 执行下面的 JS 打开对话'),
    text: jsBlockAfter(act, 'c. 需要发文字时'),
    resume: jsBlockAfter(act, 'd. 需要发简历时'),
    greetClick: jsBlockAfter(apply, '5a. 在'),
    greet: jsBlockAfter(apply, '5b. 用'),
  };
}
const S = (v) => JSON.stringify(String(v));
function buildOpen(s, name, company) { return replaceDecl(s.open, /const NAME = 'NAME', COMPANY = 'COMPANY';/, `const NAME = ${S(name)}, COMPANY = ${S(company)};`); }
function buildText(s, text) { return replaceDecl(s.text, /const TEXT = 'TEXT';/, `const TEXT = ${S(text)};`); }
function buildResume(s, file) { return replaceDecl(s.resume, /const FILE = '[^']*';/, `const FILE = ${S(file)};`); }
function buildGreet(s, text) { return replaceDecl(s.greet, /const TEXT = 'TEXT';/, `const TEXT = ${S(text)};`); }
function jobPageMatches(url, jobId) {
  try {
    const page = new URL(url);
    return page.origin === 'https://www.zhipin.com' && page.pathname === '/job_detail/' + jobId + '.html';
  }
  catch (_) { return false; }
}
function onJobPage(jobId, code) {
  return `if (!(${jobPageMatches.toString()})(location.href, ${S(jobId)})) throw new Error('页面已切换，无法核对原职位');
${code}`;
}

// ---- 发之前核对对话 ----
const norm = s => String(s || '').replace(/\s+/g, '').replace(/…$/, '');
function parseMsgs(msgs) {
  return (msgs || []).map(m => {
    const i = m.indexOf('：');
    return { who: i > 0 ? m.slice(0, i) : '系统', text: i > 0 ? m.slice(i + 1) : m };
  });
}
// 返回 null 表示可以发；否则返回不发的原因
function precheck(msgs, hrMsg, { allowMine = false } = {}) {
  // Boss 自动插的「你与该职位竞争者PK情况」卡片显示在对方那边，不是 HR 说的话（2026-11-16 煊炎、FlyO 补发简历时被它拦下）
  const list = parseMsgs(msgs).filter(m => !/竞争者PK情况|查看详细分析/.test(m.text));
  // 记录里的原话可能是几条用「 / 」拼起来的，取最后一条去比
  const parts = String(hrMsg || '').split(' / ').map(x => x.trim()).filter(Boolean);
  const snippet = norm(parts[parts.length - 1] || '').slice(0, 24);
  if (!snippet) return null;
  let at = -1;
  list.forEach((m, i) => { if (m.who === '对方' && norm(m.text).includes(snippet)) at = i; });
  if (at < 0) return '最近 20 条里找不到记录的那条消息，可能对话对不上';
  const after = list.slice(at + 1);
  if (after.some(m => m.who === '对方')) return 'HR 在那之后又发了新消息';
  // 只补发简历时，「我」之后发过的文字就是上次没带上简历的那句，不算拦截理由
  if (!allowMine && after.some(m => m.who === '我')) return '「我」在那之后已经回过了';
  return null;
}

// ---- CDP ----
async function chromeUp() {
  try {
    const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`, { signal: AbortSignal.timeout(2500) });
    return (await r.json()).filter(t => t.type === 'page');
  } catch (_) { return null; }
}
async function ensureChrome({ visible = false } = {}) {
  if (await chromeUp()) {
    if (visible) await cdp('show');
    return;
  }
  const dir = path.join(L.stateDir(), 'chrome-boss');
  fs.mkdirSync(dir, { recursive: true });
  const { spawn } = require('node:child_process');
  // 和 automation/boss-chrome.ps1 的 Ensure-BossChrome 同样的参数：不最小化、放屏幕外、关掉后台节流（否则简历弹窗点不动）
  let launchError;
  const chrome = spawn(chromePath(), [`--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling',
    visible ? '--window-position=60,60' : '--window-position=-2400,60', '--window-size=1280,880', CHAT_URL],
    { detached: true, stdio: 'ignore', windowsHide: false });
  chrome.once('error',error=>{launchError=error;});
  chrome.unref();
  for (let i = 0; i < 20; i++) {
    await new Promise(r => setTimeout(r,500));
    if (launchError) throw new Error('无法启动 Chrome');
    if (await chromeUp()) return;
  }
  throw new Error('专用 Chrome 没起来（调试端口 9333 连不上）');
}
async function cdp(cmd, arg, timeoutMs = 180000) {
  const r = await L.run(process.execPath, [L.P.cdp, cmd, ...(arg ? [arg] : [])], { timeoutMs });
  const out = r.stdout.trim();
  if (r.code !== 0 || out.startsWith('CDP_ERROR')) throw new Error(out.replace(/^CDP_ERROR:\s*/, '') || r.stderr.trim() || `boss-cdp ${cmd} 失败`);
  return out;
}
let seq = 0;
async function evalJs(code) {
  fs.mkdirSync(L.P.jsDir, { recursive: true });
  const file = path.join(L.P.jsDir, `c${process.pid}-${++seq}.js`);
  fs.writeFileSync(file, code, 'utf8');
  try { return await cdp('eval', file); } finally { try { fs.unlinkSync(file); } catch (_) {} }
}
async function gotoChat() {
  await ensureChrome();
  let url = await cdp('goto', CHAT_URL);
  // Boss 偶尔把聊天页重定向到推荐页（/web/geek/recommend），隔几秒再开一次就好（2026-11-16 15:19），不是掉登录
  for (let i = 0; i < 2 && !url.includes('/web/geek/chat') && !L.BOSS_LOGIN_RE.test(url); i++) {
    await new Promise(r => setTimeout(r, 4000)); url = await cdp('goto', CHAT_URL);
  }
  if (L.BOSS_LOGIN_RE.test(url)) throw new Error(`Boss 掉登录或要安全验证（跳到了 ${url.split(/[?#]/)[0]}），在专用 Chrome 里处理`);
  if (!url.includes('/web/geek/chat')) throw new Error(`聊天页打不开，Boss 一直跳到 ${url.split(/[?#]/)[0]}（不是掉登录，稍后再试）`);
}

// 聊天列表只渲染最近约 40 个对话，往下滚也加载不出更早的（2026-11-15 实测）。
// 列表里有就直接点；没有就用左上角「搜索 30 天内的联系人」按名字搜，在结果里按公司挑，点开后清空搜索框。
function listJobId(li) {
  const props = li.__vue__?.$props || {};
  const ids = [...new Set([props, ...Object.values(props)].map(p => p?.encryptJobId).filter(id => typeof id === 'string' && /^[\w-]+$/.test(id)))];
  return ids.length === 1 ? ids[0] : '';
}

function buildLocate(name, company, job = '', expectedUrl = '') {
  const expectedId = P.bossPostingUrl(expectedUrl).split('/').pop()?.replace(/\.html$/, '') || '';
  return `const NAME = ${S(name)}, COMPANY = ${S(company)}, JOB = ${S(job)}, JOB_ID = ${S(expectedId)};
const listJobId = ${listJobId.toString()};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const key = s => String(s || '').normalize('NFKC').replace(/\\s+/g,'').toLowerCase();
const rows = [...document.querySelectorAll('.user-list li')].filter(l => (l.querySelector('.name-text')?.innerText || '').trim() === NAME && l.innerText.includes(COMPANY));
const roles = rows.filter(l => JOB && key([...l.querySelectorAll('.name-box > span')][2]?.innerText) === key(JOB));
const exact = JOB_ID ? rows.filter(l => listJobId(l) === JOB_ID) : [];
const li = exact.length === 1 ? exact[0] : roles.length === 1 ? roles[0] : rows.length === 1 ? rows[0] : null;
let res, jobId = '';
if (li) {
  jobId = listJobId(li);
  (li.querySelector('.friend-content') || li).click(); res = 'LIST';
}
else {
  const inp = document.querySelector('input.boss-search-input');
  if (!inp) throw new Error('列表里没有这个对话，页面上也没有搜索框');
  const set = v => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(inp, v); inp.dispatchEvent(new Event('input', { bubbles: true })); };
  inp.focus(); set(NAME); await sleep(2500);
  const matches = [...document.querySelectorAll('.search-list')].filter(e => e.offsetParent && e.innerText.includes(NAME) && e.innerText.includes(COMPANY));
  const jobHits = matches.filter(e => JOB && key(e.innerText).includes(key(JOB)));
  const hits = matches.length > 1 && jobHits.length === 1 ? jobHits : matches;
  if (hits.length !== 1) { set(''); inp.blur(); throw new Error(hits.length ? '搜索结果里有 ' + hits.length + ' 个同名同公司的对话，分不清' : '搜索 30 天内的联系人也没找到'); }
  hits[0].click(); await sleep(500);
  set(''); inp.blur();
  res = 'SEARCH';
}
await sleep(3000);
const head = (document.querySelector('.base-info')?.innerText || '').replace(/\\s+/g, ' ');
const position = (document.querySelector('.chat-position-content')?.innerText || '').replace(/\\s+/g, ' ');
// 猎头或招聘顾问的抬头可能不写公司；列表 / 搜索结果已经核对过公司，再用职位卡片复核一次即可。
const companyOk = head.includes(COMPANY) || /猎头/.test(head) || position.includes(COMPANY);
if (!head.includes(NAME) || !companyOk) throw new Error('打开的对话不是 ' + COMPANY + ' 的 ' + NAME + '：' + head.slice(0, 40) + ' / ' + position.slice(0, 40));
const selected = li && (li.matches('.active,.selected,[aria-selected="true"]') ||
  li.querySelector('.friend-content.active,.friend-content.selected,[aria-selected="true"]'));
JSON.stringify({ res, jobId, selected: Boolean(selected) });`;
}
// 只读当前打开的对话（取自 boss-act-prompt.md 的 a 段点开之后的部分）
function buildReadOpen(s) {
  const at = s.open.indexOf('const job =');
  if (at < 0) throw new Error('boss-act-prompt.md 的 a 段结构变了，找不到读对话的部分');
  return s.open.slice(at);
}
function messageListScript() {
  const portable = path.join(__dirname,'boss-greeting.json');
  if (process.env.JOBHUNT_AGENT_ISOLATED === '1' && fs.existsSync(portable)) {
    const { list } = JSON.parse(fs.readFileSync(portable,'utf8'));
    if (list) return list;
  }
  return jsBlockAfter(fs.readFileSync(path.join(L.AUTOMATION,'boss-reply-prompt.md'),'utf8'),'3. 用');
}
async function readMessageList() {
  await gotoChat();
  const data = JSON.parse(await evalJs(messageListScript()));
  if (!data.count) throw new Error('BOSS 消息列表未加载，请在专用 Chrome 核对登录');
  return data.items;
}

// ---- 动作 ----
// 读对话：返回 {head, job, msgs}
async function readChat(scripts, name, company, job = '', expectedUrl = '') {
  await gotoChat();
  await new Promise(r => setTimeout(r, 3000));
  return readCurrentChat(scripts, name, company, job, expectedUrl);
}

async function readCurrentChat(scripts, name, company, job = '', expectedUrl = '') {
  const located = JSON.parse(await evalJs(buildLocate(name, company, P.bossPosition(job).job, expectedUrl)));
  const raw = await evalJs(buildReadOpen(scripts));
  return checkChatPosition(JSON.parse(raw), job, expectedUrl, located);
}

function checkChatPosition(chat, job, expectedUrl = '', located = {}) {
  const expected = P.bossPostingUrl(expectedUrl);
  const card = P.bossPostingUrl(chat.url);
  const list = (job || expected) && located.jobId ? P.bossPostingUrl(`https://www.zhipin.com/job_detail/${located.jobId}.html`) : '';
  if ((card && list && card !== list) || (expected && (card || list) !== expected)) {
    throw new Error('当前对话的原职位链接无法核对');
  }
  const exact = expected && (card === expected || (located.selected && list === expected));
  if (!exact && job && P.jobKey(chat.job) !== P.jobKey(job)) {
    throw new Error('打开的 Boss 对话岗位与记录不一致，请先核对原职位');
  }
  return { ...chat, url:card || list };
}

// 回复一个对话。plan: {name, company, hrMsg, text, resumeFile, force, rehearse}
// 返回 {ok, steps:[...], chat, blocked?}
async function reply(scripts, plan) {
  const steps = [];
  const chat = await readChat(scripts, plan.name, plan.company, plan.job, plan.url);
  const why = plan.force ? null : precheck(chat.msgs, plan.hrMsg, { allowMine: !plan.text });
  if (why) return { ok: false, blocked: why, chat, steps };
  if (plan.rehearse) {
    return { ok: true, rehearse: true, chat, steps: [plan.text ? `将发送：${plan.text}` : '', plan.resumeFile ? `将发简历：${plan.resumeFile}` : ''].filter(Boolean) };
  }
  if (plan.text) {
    const r = await evalJs(buildText(scripts, plan.text));
    if (r !== 'SENT') return { ok: false, error: '文字没发出去（发送按钮不可用或没核对到）', chat, steps };
    steps.push('text');
  }
  if (plan.resumeFile) {
    const r = await sendResume(scripts, plan.resumeFile);
    if (r !== 'RESUME_SENT') {
      // 兜底：不能让 HR 只收到一句话。文字发出了、简历没发成，就补一句个人主页
      if (steps.includes('text') && plan.fallback !== false) {
        try { if (await evalJs(buildText(scripts, HOMEPAGE_LINE)) === 'SENT') steps.push('homepage'); } catch (_) {}
      }
      return { ok: false, partial: steps.length > 0, pending: true, error: `简历没发成：${String(r).slice(0, 120)}`, chat, steps };
    }
    steps.push('resume');
  }
  return { ok: true, chat, steps };
}

const HOMEPAGE_LINE = "";
// 发简历：先确保页面可见（最小化时 Boss 的简历弹窗点不动，2026-11-16 查到的根因），失败重试一次。
// d 段 JS 开头会先查对话里是不是已经有这份简历，重试不会重复发。
async function sendResume(scripts, file) {
  let r = '';
  for (let i = 0; i < 2; i++) {
    try { await cdp('wake', null, 30000); r = await evalJs(buildResume(scripts, file)); } catch (e) { r = e.message; }
    if (r === 'RESUME_SENT') return r;
    await new Promise(res => setTimeout(res, 2000));
  }
  return r;
}

// 只补发简历（用于「简历待补发」）：打开对话，已经有这份简历就算成功，不重复发
async function resendResume(scripts, { name, company, job, url, file }) {
  const chat = await readChat(scripts, name, company, job, url);
  const r = await sendResume(scripts, file);
  return { ok: r === 'RESUME_SENT', chat, error: r === 'RESUME_SENT' ? '' : `简历没发成：${String(r).slice(0, 120)}` };
}

// 给「等你定」的岗位打招呼
async function greet(scripts, { jobId, text, rehearse }) {
  if (!/^[\w-]+$/.test(jobId)) throw new Error('职位 id 不对');
  await ensureChrome();
  const url = await cdp('goto', `https://www.zhipin.com/job_detail/${jobId}.html`);
  if (L.BOSS_LOGIN_RE.test(url)) throw new Error('Boss 跳到了登录或安全验证页');
  if (!jobPageMatches(url,jobId)) throw new Error('打开的页面不是原职位，已停止沟通');
  await new Promise(r => setTimeout(r, 4000 + Math.random() * 4000));
  if (rehearse) return { ok: true, rehearse: true, steps: [`将在 ${url} 点「立即沟通」，再到聊天页发：${text}`] };
  // 先取聊天页地址（按钮上的 redirect-url），再点。有的岗位点完页面直接跳走，点击那段 JS 会报「target navigated」（2026-11-16 三十三网络），这时招呼语已经发出
  if ((await evalJs(`/职位已关闭|停止招聘/.test(document.body.innerText) ? 'CLOSED' : ''`)) === 'CLOSED') return { ok: false, closed: true, error: '这个职位已经关闭了，投不了' };
  const pre = await evalJs(onJobPage(jobId,`[...document.querySelectorAll('a.btn-startchat')].find(e=>e.offsetParent && /立即沟通|继续沟通/.test(e.innerText))?.getAttribute('redirect-url')?.split('&securityId')[0] || ''`));
  let c;
  try { c = await evalJs(onJobPage(jobId,scripts.greetClick)); }
  catch (e) {
    if (!/navigated|closed/.test(e.message) || !pre.startsWith('/web/geek/chat')) throw e;
    c = 'CHAT ' + pre;
  }
  if (!c.startsWith('CHAT /web/geek/chat')) throw new Error(`点「立即沟通」没拿到聊天页：${c.slice(0, 80)}`);
  await new Promise(r => setTimeout(r, 2000));
  const chatUrl = await cdp('goto', 'https://www.zhipin.com' + c.slice(5));
  if (!chatUrl.includes('/web/geek/chat')) throw new Error(`聊天页打不开，跳到了 ${chatUrl}`);
  const r = await evalJs(buildGreet(scripts, text));
  if (r !== 'SENT') return { ok: false, partial: true, error: '默认招呼语已发出，自我介绍没发出去' };
  return { ok: true };
}

module.exports = { cdp, gotoChat, evalJs, listJobId, buildLocate, buildReadOpen, loadScripts, messageListScript, readMessageList, buildOpen, buildText, buildResume, buildGreet, jobPageMatches, onJobPage, precheck, parseMsgs, chromeUp, ensureChrome, readChat, readCurrentChat, checkChatPosition, reply, greet, sendResume, resendResume, HOMEPAGE_LINE, CDP_PORT };
