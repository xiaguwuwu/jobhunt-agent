#!/usr/bin/env node
// 每天主动投递（2026-11-16 起取代 boss-daily-apply.ps1 里的 claude）：
// 固定 JS 搜岗位 → 代码按规则过滤 → 一次开一个职位页读 JD → 薪资低的记「等你定」→ DeepSeek 判断方向、写招呼语 → boss.greet 投 → 写 CSV。
// 用法：node console/apply.js [--rehearse] [--count 10]   演练只打印样例，不连接外部服务。
// 规则见 ../CLAUDE.md「链路总览」，挑岗位的规则在 automation/boss-apply-prompt.md「挑岗位的规则」一节（DeepSeek 也读这一节）。
const fs = require('node:fs');
const path = require('node:path');
const L = require('./lib.js');
const B = require('./boss.js');
const LLM = require('./llm.js');
const { bossPostingUrl } = require('./position.js');
const { withTableWrite } = require('./write-lock.js');
const { createCSVStore } = require(path.join(L.DASHBOARD, 'csv-store.js'));

const args = process.argv.slice(2);
const REHEARSE = args.includes('--rehearse');
const COUNT = args.includes('--count') ? Number(args[args.indexOf('--count') + 1]) : 10;
const LOG = () => L.P.applyLog;
const alog = m => { fs.appendFileSync(LOG(), `${L.stamp(new Date())} ${m}\n`, 'utf8'); if (REHEARSE) console.log(m); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const CITY = { 成都: '101270100', 上海: '101020100', 全国: '100010000' };
const KEYWORDS = ['AI产品经理', 'AIGC产品经理', 'Agent产品经理', '大模型产品经理'];

// ---- 规则过滤（代码，不用 LLM） ----
const BAD_TITLE = /实习|运营|销售|客服|推广|老师|教练|讲师|主播|直播|带货|前端|后端|开发|算法|测试|交付|导演|设计师/;
const BAD_COMPANY = /人力|人瑞|德科|猎头|企服|外包|劳务|派遣/;
const norm = s => String(s || '').replace(/\s+/g, '').replace(/(有限公司|股份|集团|科技|\.\.\.|…)/g, '');
function ruleSkip(card, exclude) {
  if (!/产品/.test(card.title)) return '岗位名没有「产品」';
  if (BAD_TITLE.test(card.title)) return `岗位名含「${card.title.match(BAD_TITLE)[0]}」`;
  if (BAD_COMPANY.test(card.company)) return '人力 / 外包公司';
  if (/5-10年|10年以上/.test(card.tags)) return '年限 5 年以上';
  const k = norm(card.company);
  if (k && exclude.some(e => { const x = norm(e); return x && (x.includes(k) || k.includes(x)); })) return '已投过这家公司';
  return '';
}
const maxK = s => { const m = String(s || '').match(/(\d+)-(\d+)K/); return m ? Number(m[2]) : null; };

// ---- 页面上的 JS ----
const SEARCH_JS = `await new Promise(r => setTimeout(r, 5000));
JSON.stringify([...document.querySelectorAll('.job-card-box')].map(c => ({
  id: ((c.querySelector('a.job-name')?.getAttribute('href') || '').match(/job_detail\\/([^.]+)\\.html/) || [])[1] || '',
  title: (c.querySelector('.job-name')?.innerText || '').trim(),
  company: (c.querySelector('.boss-name')?.innerText || '').trim(),
  city: (c.querySelector('.company-location')?.innerText || '').trim().split('·')[0],
  tags: [...c.querySelectorAll('.tag-list li')].map(x => x.innerText.trim()).join(' '),
})).filter(x => x.id));`;
// 推荐页（/web/geek/jobs 不带 query）：顶上是「推荐」和用户在 Boss 里设的求职期望（如「AI产品经理(上海)」），点一下换列表，不跳页（2026-11-17 实测）
const TABS_JS = `await new Promise(r => setTimeout(r, 4000));
JSON.stringify([...document.querySelectorAll('a.expect-item')].map(e => e.innerText.trim()).filter(Boolean));`;
const recoJs = label => `const sleep = ms => new Promise(r => setTimeout(r, ms));
await sleep(3000);
const LABEL = ${JSON.stringify(label)};
if (LABEL !== '推荐') {
  const tab = [...document.querySelectorAll('a.expect-item')].find(e => e.innerText.trim() === LABEL);
  if (!tab) throw new Error('推荐页上没有「' + LABEL + '」');
  tab.click(); await sleep(5000);
}
for (let i = 0; i < 3; i++) { window.scrollTo(0, document.body.scrollHeight); await sleep(2000 + Math.random() * 1500); }
${SEARCH_JS.split(String.fromCharCode(10)).slice(1).join(String.fromCharCode(10))}`;
const DETAIL_JS = `await new Promise(r => setTimeout(r, 15000 + Math.random() * 15000));
const id = location.origin === 'https://www.zhipin.com' && location.pathname.match(/^\\/job_detail\\/([\\w-]+)\\.html$/)?.[1];
if (!id) throw new Error('不是职位页：' + location.pathname);
const body = document.body.innerText;
JSON.stringify({ id,
  risk: /环境存在异常|访问频繁|安全验证|verifysms/.test(body) ? 'RISK' : '',
  closed: /职位已关闭|停止招聘/.test(body),
  title: document.querySelector('.name h1')?.innerText.trim() || '',
  company: (document.title.match(/」_(.+?)招聘-BOSS直聘/) || [])[1] || '',
  salary: document.querySelector('.salary')?.innerText.trim() || '',
  city: (document.querySelector('.text-city')?.innerText || '').trim(),
  boss: (document.querySelector('.job-boss-info .name')?.innerText || '').split('\\n')[0].trim(),
  button: [...document.querySelectorAll('a.btn-startchat')].filter(e => e.offsetParent).map(e => e.innerText.trim())[0] || '',
  jd: (document.querySelector('.job-sec-text')?.innerText || '').slice(0, 3000) });`;
function excludeList() {
  const t = createCSVStore().readCSVRows(path.join(L.DASHBOARD, 'job_pool.csv'));
  const i = t.header.indexOf('company');
  return [...new Set(t.dataRows.map(r => r[i]).filter(Boolean))];
}
function experience() {
  const bank = fs.readFileSync(path.join(L.WORKSPACE, 'experience_bank.md'), 'utf8');
  const m = bank.match(/## 经历清单([\s\S]*?)## 方向/);
  return (m ? m[1] : bank).replace(/### 家教[\s\S]*?(?=### )/, '').trim();
}
function rulesText() {
  const t = fs.readFileSync(L.P.applyPrompt, 'utf8');
  const a = t.indexOf('## 挑岗位的规则'), b = t.indexOf('已投公司（不要再投）');
  return t.slice(a, b > a ? b : a + 3000).trim();
}

// 城市配额：成都 3–4、上海 3–4、北京最多 2，其余补满（boss-apply-prompt.md「数量」）
function quotaOk(city, sent) {
  const n = c => sent.filter(s => (s.city || '').includes(c)).length;
  if (/北京/.test(city)) return n('北京') < 2;
  if (/成都/.test(city)) return n('成都') < 4;
  if (/上海/.test(city)) return n('上海') < 7;   // 推荐页的求职期望都在上海，给成都留 3 个
  return true;
}

async function run({ count, profile }) {
  if (L.lockAge(path.join(L.stateDir(), 'hourly.lock')) < 50) { for (let i = 0; i < 20 && L.lockAge(path.join(L.stateDir(), 'hourly.lock')) < 50; i++) await sleep(30000); }
  for (let i = 0; i < 20 && L.lockAge(L.P.consoleLock) < 15; i++) await sleep(30000);
  const lock = path.join(L.stateDir(), 'apply.lock');
  const personal = process.env.JOBHUNT_AGENT_ISOLATED !== '1';
  const table = personal ? null : require('./local-workspace.js').workspace.table();
  const appliedLinks = new Set(table ? [...table.rows,...table.archived].map(r=>bossPostingUrl(r.url)).filter(Boolean) : []);
  const exclude = personal ? excludeList() : [];
  const exp = personal ? experience() : profile.facts;
  const rules = personal ? rulesText() : '只投适合这些真实经历和方向的岗位：' + profile.direction;
  const scripts = B.loadScripts();
  const sent = [], held = [], seen = new Set();
  let checked = 0, stop = '', bounced = 0;
  try {
    fs.mkdirSync(L.stateDir(),{recursive:true});
    fs.writeFileSync(lock,L.localIso(),'utf8');
    await B.ensureChrome();
    // 先从推荐页的求职期望里投；成都不在求职期望里，不够 3 个再搜成都补
    await B.cdp('goto', 'https://www.zhipin.com/web/geek/jobs');
    const tabs = personal ? JSON.parse(await B.evalJs(TABS_JS)).filter(t => /产品/.test(t)) : [];
    const sources = personal ? [...tabs.map(t => ({ label: t, reco: t })), { label: '推荐', reco: '推荐' },
      ...KEYWORDS.map(kw => ({ label: `搜索成都「${kw}」`, kw, city: '成都' }))] : [{ label:profile.direction, kw:profile.direction, city:'全国' }];
    alog(`投递来源：${sources.map(x => x.label).join('、')}`);
    outer:
    for (const src of sources) {
      {
        if (sent.length >= count) break outer;
        if (src.city === '成都' && sent.filter(s => /成都/.test(s.city)).length >= 3) continue;
        const url = await B.cdp('goto', src.reco ? 'https://www.zhipin.com/web/geek/jobs' : `https://www.zhipin.com/web/geek/jobs?query=${encodeURIComponent(src.kw)}&city=${CITY[src.city]}${personal ? '&experience=104' : ''}`);
        if (L.BOSS_LOGIN_RE.test(url)) { stop = 'Boss 掉登录或要安全验证'; break outer; }
        let cards;
        try { cards = JSON.parse(await B.evalJs(src.reco ? recoJs(src.reco) : SEARCH_JS)); }
        catch (e) { alog(`读「${src.label}」没成：${e.message.slice(0, 80)}`); continue; }
        for (const card of cards) {
          if (sent.length >= count || checked >= 40) break outer;
          if (seen.has(card.id)) continue; seen.add(card.id);
          const why = personal ? ruleSkip(card, [...exclude, ...sent.map(s => s.company)]) :
            appliedLinks.has('https://www.zhipin.com/job_detail/' + card.id + '.html');
          if (why) continue;
          if (personal && !quotaOk(card.city, sent)) continue;
          checked++;
          const u = await B.cdp('goto', `https://www.zhipin.com/job_detail/${card.id}.html`);
          if (L.BOSS_LOGIN_RE.test(u)) { stop = 'Boss 掉登录或要安全验证'; break outer; }
          // 职位页被跳到别处（11-17 旧流程遇到反复跳到空的聊天页，可能是轻度限流）：跳过；连续 3 次就停
          if (!B.jobPageMatches(u,card.id)) { if (++bounced >= 3) { stop = '连续 3 次无法打开对应的原职位，先停'; break outer; } continue; }
          let info;
          try { info = JSON.parse(await B.evalJs(DETAIL_JS)); }
          catch (e) { if (/navigated|closed|不是职位页/.test(e.message) && ++bounced < 3) continue; stop = `职位页打不开：${e.message.slice(0, 60)}`; break outer; }
          if (info.id !== card.id) { if (++bounced >= 3) { stop = '连续 3 次无法核对原职位，先停'; break outer; } continue; }
          bounced = 0;
                    if (info.risk) { stop = 'Boss 提示环境异常 / 访问频繁'; break outer; }
          if (info.closed || info.button !== '立即沟通') continue;
          const item = { id: info.id, company: info.company || card.company, title: info.title || card.title, city: info.city || card.city, salary: info.salary, boss: info.boss, jd: info.jd };
          const k = maxK(info.salary);
          if (personal && k !== null && k < 20) { if (held.length < 3) held.push({ ...item, sent: false, skip_reason: `薪资 ${info.salary}，低于筛选条件，待用户复核` }); continue; }
          let d;
          try { d = await LLM.pickJob({ info: { 岗位: item.title, 公司: item.company, 薪资: item.salary, 城市: item.city, JD: item.jd.slice(0, 2000) }, rules, experience: exp }); }
          catch (e) { stop = `模型不可用：${e.message.slice(0, 80)}`; break outer; }
          if (!d.ok) { alog(`跳过 ${item.company}·${item.title}：${d.skip_reason}`); continue; }
          const full = { ...item, family: d.family, gap: d.gap, intro: d.intro, category: d.category, category_reason: d.category_reason };
          if (REHEARSE) { sent.push({ ...full, sent: false, skip_reason: '演练未发' }); alog(`[会投] ${item.city} ${item.company}·${item.title} ${item.salary}\n  招呼语：${d.intro}`); continue; }
          let r;
          try { r = await B.greet(scripts, { jobId: item.id, text: d.intro }); } catch (e) { r = { ok: false, error: e.message }; }
          if (r.ok) sent.push({ ...full, sent: true });
          else if (r.partial) sent.push({ ...full, sent: true, intro: '', skip_reason: `自我介绍没发出：${r.error}` });
          else held.push({ ...full, sent: false, skip_reason: `没投成：${String(r.error).slice(0, 60)}` });
          await sleep(5000 + Math.random() * 10000);
        }
      }
    }
  } finally { if (!REHEARSE) try { fs.unlinkSync(lock); } catch (_) {} }
  return { sent: sent.filter(s => s.sent || REHEARSE), held, stop, checked };
}
// 写 CSV（沿用 add-boss-greetings.js）和公司分组；飞书只在有「等你定」或出问题时说一句
async function finish(res) {
  const stamp = L.localIso().slice(5, 16).replace('T', ' ');
  const cityStat = ['成都', '上海', '北京'].map(c => `${c} ${res.sent.filter(s => (s.city || '').includes(c)).length}`).join('，');
  alog(`完成：发出 ${res.sent.length}（${cityStat}），没发 ${res.held.length}，看了 ${res.checked} 个职位页${res.stop ? '。停下原因：' + res.stop : ''}`);
  if (REHEARSE) return;
  if (process.env.JOBHUNT_AGENT_ISOLATED === '1') {
    const { workspace } = require('./local-workspace.js');
    for (const item of res.sent) workspace.mutate('rows', { kind:'save', company:item.company, job:item.title, city:item.city,
      url:'https://www.zhipin.com/job_detail/' + item.id + '.html', status:'推进中', applied:L.localIso().slice(0,10),
      notes:item.intro ? 'BOSS 已发招呼和自我介绍' : 'BOSS 已发默认招呼' });
    return;
  }
  const items = [...res.sent, ...res.held];
  if (items.length) {
    const file = path.join(L.stateDir(), 'apply-items.json');
    fs.writeFileSync(file, JSON.stringify(items, null, 2), 'utf8');
    const r = await L.run(process.execPath, [path.join(L.DASHBOARD, 'scripts', 'add-boss-greetings.js'), file, '--date', L.localIso().slice(0, 10)]);
    if (r.code !== 0) { alog(`写 CSV 失败：${(r.stdout + r.stderr).slice(0, 200)}`); res.recordError = '已发送的记录暂未写入投递表'; }
    for (const it of res.sent.filter(s => s.category)) {
      const cat = path.join(L.stateDir(), 'apply-cat.json');
      fs.writeFileSync(cat, JSON.stringify({ company: it.company, category: it.category, reason: it.category_reason, updated_on: L.localIso().slice(0, 10), evidence: [`Boss直聘职位页 ${L.localIso().slice(0, 10)}`], basis: 'recommended' }), 'utf8');
      await L.run(process.execPath, [path.join(L.DASHBOARD, 'scripts', 'company-categories.js'), '--set', cat]);
    }
    // 新投的马上进飞书投递表（以前只写本地，11-13 起漏了 31 条）
    if (res.sent.length) {
      try { const o = await require('./backfill.js').backfill({ dryRun: true }); alog(`飞书投递表待补齐 ${o.plan.create.length} 行（功能施工中，暂未写）`); }
      catch (e) { alog(`飞书投递表补齐演练没成：${e.message}`); }
    }
  }
  const lines = [];
  if (res.stop) lines.push(`【投递停了】${res.stop}，今天发出 ${res.sent.length} 个。${/登录|验证|异常/.test(res.stop) ? '去专用 Chrome 里处理一下。' : ''}`);
  if (res.held.length) lines.push(`【等你定】${res.held.length} 个岗位没发：${res.held.map(h => h.company).join('、')}`);
  if (lines.length) await L.notifyFeishu([`Boss 今日投递 · ${stamp}`, ...lines, `去控制台：${L.CONSOLE_URL}/#/held`].join('\n'));
}

async function runBatch({ count = 10, profile = require('./agent-profile.js').load() } = {}) {
  if (!Number.isInteger(count) || count < 1 || count > 10) throw new Error('每批只能投递 1 至 10 个岗位');
  if (process.env.JOBHUNT_AGENT_ISOLATED === '1' && (!profile.direction || !profile.facts)) throw new Error('独立工作台需要先保存自己的求职方向和经历');
  LLM.apiKey();
  return withTableWrite(path.join(L.stateDir(),'boss-apply-run.lock'), async () => {
    const result = await run({ count, profile });
    await finish(result);
    return result;
  }, 0);
}

module.exports = { ruleSkip, maxK, quotaOk, runBatch };

if (require.main === module && REHEARSE) {
  require('./rehearsal.js').printSample('apply');
} else if (require.main === module) {
  runBatch({ count:COUNT }).catch(async e => {
    alog(`失败：${e.message}`);
    if (!REHEARSE) await L.notifyFeishu(`Boss 今日投递没跑完：${require('./status.js').explain(e.message)}\n已经发出去的招呼不受影响。\n${L.CONSOLE_URL}`);
    process.exitCode = 1;
  });
}
