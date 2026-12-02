// 专用 Chrome（调试端口 9333）的最小操作工具，2026-11-12 起取代 chrome-devtools MCP。
// 为什么不用 MCP：MCP 连页面时会发 Runtime.enable，Boss 检测到就把聊天页每秒跳回 /web/geek/jobs。
// 这里只用 Page.navigate / Runtime.evaluate / Page.captureScreenshot，不发 Runtime.enable、不开新标签页。
//
// 选哪个标签页：goto 用网址同域名的标签页（没有就用 Boss 页），并记下它；
// url / eval / shot 用上次 goto 记下的标签页（已关就用 Boss 页）。这样飞书和 Boss 各占一个标签页，互不覆盖。
// 用法：
//   node boss-cdp.mjs url                    打印当前网址
//   node boss-cdp.mjs goto <网址>            跳转并等加载完，打印最终网址
//   node boss-cdp.mjs eval [<文件>]          执行 JS（REPL 写法：顶层 await，最后一个表达式是返回值），
//                                            代码从文件读，不给文件就从标准输入读（可用 heredoc）
//   node boss-cdp.mjs shot <png 路径>        截图
//   node boss-cdp.mjs wake                   确保页面可见（最小化就恢复并挪到屏幕外）；发简历等弹窗操作前必须先跑
//   node boss-cdp.mjs click <文件>           真实鼠标点击：文件里的 JS 最后一行返回要点的元素
// 出错时打印 CDP_ERROR: 原因，退出码 1。

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const PORT = process.env.BOSS_CDP_PORT || 9333;
const [cmd, arg] = process.argv.slice(2);
const STATE_DIR = process.env.JOBHUNT_STATE_DIR || join(process.env.LOCALAPPDATA || '.', 'JobHuntBot');
const STATE = join(STATE_DIR, 'cdp-target.txt');
const hostOf = u => { try { return new URL(u).hostname.split('.').slice(-2).join('.'); } catch { return ''; } };

function fail(msg) { console.log(`CDP_ERROR: ${msg}`); process.exit(1); }

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

async function connect() {
  let list;
  try { list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); }
  catch { fail(`专用 Chrome 没连上（调试端口 ${PORT}）`); }
  const pages = list.filter(t => t.type === 'page');
  const boss = pages.find(t => t.url.includes('zhipin.com'));
  let page;
  if (cmd === 'goto') page = pages.find(t => hostOf(t.url) === hostOf(arg)) || boss || pages[0];
  else { let last = ''; try { last = readFileSync(STATE, 'utf8').trim(); } catch {} page = pages.find(t => t.id === last) || boss || pages[0]; }
  if (page && cmd === 'goto') { try { mkdirSync(STATE_DIR, { recursive: true }); writeFileSync(STATE, page.id); } catch {} }
  if (!page) fail('专用 Chrome 里没有页面');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0; const pending = new Map();
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  };
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error('WebSocket 连不上')); });
  const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  return { ws, send };
}

// 执行 REPL 写法的 JS；返回字符串（非字符串的结果转成 JSON）
async function evaluate(send, code, timeoutMs = 120000) {
  // 包一层块：replMode 下顶层 const/let 会留在页面里，同一页面第二次跑同名声明会报「已声明」
  const r = await send('Runtime.evaluate', { expression: `{
${code}
}`, replMode: true, awaitPromise: true, returnByValue: true, userGesture: true, timeout: timeoutMs });
  if (r.error) throw new Error(r.error.message);
  const res = r.result;
  if (res.exceptionDetails) {
    const d = res.exceptionDetails;
    throw new Error((d.exception && (d.exception.description || d.exception.value)) || d.text);
  }
  const v = res.result.value;
  return typeof v === 'string' ? v : JSON.stringify(v);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

const { ws, send } = await connect();
try {
  if (cmd === 'url') {
    console.log(await evaluate(send, 'location.href'));
  } else if (cmd === 'goto') {
    if (!arg) fail('goto 要给网址');
    const r = await send('Page.navigate', { url: arg });
    if (r.error || r.result?.errorText) fail(`打开失败：${r.error?.message || r.result.errorText}`);
    await sleep(1500);
    for (let i = 0; i < 30; i++) {
      try { if ((await evaluate(send, 'document.readyState')) === 'complete') break; } catch {}
      await sleep(500);
    }
    await sleep(1500);
    console.log(await evaluate(send, 'location.href'));
  } else if (cmd === 'eval') {
    const code = arg ? readFileSync(arg, 'utf8') : await readStdin();
    if (!code.trim()) fail('没有要执行的代码');
    console.log(await evaluate(send, code));
  } else if (cmd === 'click') {
    // 真实鼠标点击（2026-11-16 加）：Boss 简历弹窗里的「发送」不认 JS 的 element.click()（isTrusted=false，点了没反应），
    // 要用 Input.dispatchMouseEvent。给的文件是一段 JS，最后一个表达式返回要点的元素，或 {x, y}；这里取元素中心点，按下再松开。
    // 只用 Input 域，不发 Runtime.enable。
    if (!arg) fail('click 要给 JS 文件（返回要点的元素）');
    // 文件的最后一行是返回要点元素的表达式（和 eval 的 REPL 写法一致），这里把它改成 return 放进函数里
    const lines = readFileSync(arg, 'utf8').replace(/\s+$/, '').split(/\r?\n/);
    lines[lines.length - 1] = 'return ' + lines[lines.length - 1].replace(/;\s*$/, '') + ';';
    const code = lines.join('\n');
    const pos = JSON.parse(await evaluate(send, `const __t = await (async () => {\n${code}\n})();
const __el = __t && __t.nodeType ? __t : null;
if (!__t) throw new Error('要点的元素没找到');
if (__el) { __el.scrollIntoView({ block: 'center' }); const r = __el.getBoundingClientRect(); if (!r.width || !r.height) throw new Error('要点的元素看不见'); JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 }); }
else JSON.stringify({ x: __t.x, y: __t.y });`));
    const at = { x: Math.round(pos.x), y: Math.round(pos.y) };
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
    await sleep(80 + Math.random() * 120);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at, button: 'left', buttons: 1, clickCount: 1 });
    await sleep(60 + Math.random() * 80);
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at, button: 'left', buttons: 0, clickCount: 1 });
    console.log(`CLICKED ${at.x},${at.y}`);
  } else if (cmd === 'wake' || cmd === 'show') {
    // 让页面处于「可见」状态（2026-11-16 查到的发简历失败根因）：窗口最小化时页面是 hidden，requestAnimationFrame 不跑，
    // Boss 的简历弹窗停在 v-enter 动画里，点「发送」没反应；发文字不受影响。窗口最小化就恢复成普通大小并挪到屏幕外（不挡用户），
    // 再看 visibilityState。专用 Chrome 要带 --disable-backgrounding-occluded-windows 启动，否则挪到屏幕外也还是 hidden。
    let vis = await evaluate(send, 'document.visibilityState');
    if (cmd === 'show' || vis !== 'visible') {
      const ver = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
      const bws = new WebSocket(ver.webSocketDebuggerUrl);
      let bid = 0; const bp = new Map();
      bws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && bp.has(m.id)) { bp.get(m.id)(m); bp.delete(m.id); } };
      await new Promise((ok, no) => { bws.onopen = ok; bws.onerror = () => no(new Error('浏览器 WebSocket 连不上')); });
      const bsend = (method, params = {}) => new Promise(r => { const i = ++bid; bp.set(i, r); bws.send(JSON.stringify({ id: i, method, params })); });
      const targetId = new URL(ws.url).pathname.split('/').pop();
      const w = await bsend('Browser.getWindowForTarget', { targetId });
      if (w.result) {
        await bsend('Browser.setWindowBounds', { windowId: w.result.windowId, bounds: { windowState: 'normal' } });
        await sleep(400);
        await bsend('Browser.setWindowBounds', { windowId: w.result.windowId, bounds: { left: cmd === 'show' ? 60 : -2400, top: 60, width: 1280, height: 880 } });
        if (cmd === 'show') await send('Page.bringToFront');
      }
      bws.close();
      await sleep(1500);
      vis = await evaluate(send, 'document.visibilityState');
    }
    if (vis !== 'visible') fail('页面在后台（hidden），Boss 的弹窗不会响应。专用 Chrome 要重启：关掉它，下次任务会带新参数重开');
    console.log('VISIBLE');
  } else if (cmd === 'shot') {
    if (!arg) fail('shot 要给保存路径');
    const r = await send('Page.captureScreenshot', { format: 'png' });
    if (r.error) fail(r.error.message);
    writeFileSync(arg, Buffer.from(r.result.data, 'base64'));
    console.log(`saved ${arg}`);
  } else {
    fail('用法：url | goto <网址> | eval [<文件>] | click <JS 文件> | wake | shot <png>');
  }
} catch (e) {
  fail(String(e.message || e).slice(0, 300));
} finally {
  ws.close();
}
process.exit(0);
