// 控制台共用：路径、jsonl 读写、控制台状态、锁、lark-cli 调用、飞书通知。
// 规则见 ../CLAUDE.md「控制台」。状态文件都在 %LOCALAPPDATA%\JobHuntBot\，不进仓库。
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const locks = require('./write-lock.js');

const WORKSPACE = path.resolve(__dirname, '..');
const AUTOMATION = path.join(WORKSPACE, 'automation');
const DASHBOARD = path.join(WORKSPACE, 'dashboard');

function stateDir() {
  return process.env.JOBHUNT_STATE_DIR || path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'JobHuntBot');
}
const P = {
  get actions() { return path.join(stateDir(), 'boss-actions.jsonl'); },
  get consoleState() { return path.join(stateDir(), 'console-state.json'); },
  get consoleLock() { return path.join(stateDir(), 'console.lock'); },
  get hourlyLog() { return path.join(stateDir(), 'boss-reply-check.log'); },
  get applyLog() { return path.join(stateDir(), 'boss-daily-apply.log'); },
  get inboxLog() { return path.join(stateDir(), 'feishu-inbox.log'); },
  get consoleLog() { return path.join(stateDir(), 'console.log'); },
  get jsDir() { return path.join(stateDir(), 'console-js'); },
  get gmailState() { return process.env.JOBHUNT_GMAIL_STATE || path.join(os.homedir(), '.codex', 'gmail-job-alerts', 'state.json'); },
  policy: path.join(AUTOMATION, 'boss-autoreply-policy.md'),
  actPrompt: path.join(AUTOMATION, 'boss-act-prompt.md'),
  applyPrompt: path.join(AUTOMATION, 'boss-apply-prompt.md'),
  cdp: path.join(AUTOMATION, 'boss-cdp.mjs'),
};

const FEISHU = {};
const CONSOLE_URL = 'http://localhost:8421';
const REJECT_TEXT = '感谢回复，希望贵公司后续能找到合适的人选～';

function log(msg) {
  try {
    fs.mkdirSync(stateDir(), { recursive: true });
    fs.appendFileSync(P.consoleLog, `${stamp(new Date())} ${msg}\n`, 'utf8');
  } catch (_) { /* 日志写不了不影响主流程 */ }
}

const pad = n => String(n).padStart(2, '0');
function stamp(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; }
// 本地时间的 ISO 写法（和 PowerShell 的 Get-Date -Format 's' 一致）
function localIso(d = new Date()) { return stamp(d).replace(' ', 'T'); }

function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch (_) { return fallback; }
}
function writeJSONAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

// boss-actions.jsonl：每行一条；读的时候记下行号，改的时候按行号改（文件只追加，行号稳定）
function readActions(file = P.actions) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8').replace(/^﻿/, ''); } catch (_) { return []; }
  const out = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    try { out.push({ ...JSON.parse(line), _line: i }); } catch (_) { /* 坏行跳过 */ }
  });
  return out;
}
function appendAction(rec, file = P.actions) {
  return locks.withLocalWrite(file + '.lock', () => {
    let prefix = '';
    try { const t = fs.readFileSync(file, 'utf8'); if (t && !/\n$/.test(t)) prefix = '\r\n'; }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
    fs.appendFileSync(file, prefix + JSON.stringify(rec) + '\r\n', 'utf8');
  });
}
// 按行号批量改字段；改之前核对那一行还是同一条记录（time+company+name）
function patchActions(patches, file = P.actions, { allOrNothing = false } = {}) {
  if (!patches.length) return 0;
  return locks.withLocalWrite(file + '.lock', () => patchActionLines(patches, file, allOrNothing));
}

function patchActionLines(patches, file, allOrNothing) {
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.split(/\r?\n/);
  let n = 0;
  for (const { line, expect, set } of patches) {
    let rec;
    try { rec = JSON.parse(lines[line]); } catch (_) { continue; }
    const fields = ['time', 'company', 'name', 'job', 'action', 'hr_msg', 'sent', 'url', 'syncChoice'];
    if (fields.some(k => (Object.hasOwn(expect, '_line') || Object.hasOwn(expect, k)) && rec[k] !== expect[k])) continue;
    lines[line] = JSON.stringify({ ...rec, ...set });
    n++;
  }
  if (allOrNothing && n !== patches.length) return 0;
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, lines.join('\r\n'), 'utf8');
  // 写之前文件变长了（别的任务刚追加）就不覆盖，下次再改
  if (fs.readFileSync(file, 'utf8') !== text) { fs.unlinkSync(tmp); throw new Error('boss-actions.jsonl 刚被别的任务改过，下次再标'); }
  fs.renameSync(tmp, file);
  return n;
}

function loadConsoleState() {
  const s = readJSON(P.consoleState, {});
  return { resolved: {}, heldDone: {}, watch: {}, sync: {}, ...s };
}
function saveConsoleState(s) { return locks.withLocalWrite(P.consoleState + '.lock', () => writeJSONAtomic(P.consoleState, s)); }
function updateConsoleState(fn) {
  return locks.withLocalWrite(P.consoleState + '.lock', () => {
    const s = loadConsoleState();
    fn(s);
    writeJSONAtomic(P.consoleState, s);
    return s;
  });
}
const withTableWrite = (fn, waitMs) => locks.withTableWrite(path.join(stateDir(), 'table-sync.lock'), fn, waitMs);

// 锁：文件存在且在有效期内算占用（有效期和 PowerShell 脚本里的一致）
function lockAge(file) { try { return (Date.now() - fs.statSync(file).mtimeMs) / 60000; } catch (_) { return Infinity; } }
const OTHER_LOCKS = [['apply.lock', 70, '每天投递'], ['hourly.lock', 50, '每小时回复检查'], ['inbox.lock', 40, '飞书指令']];
function busyBy() {
  for (const [name, maxMin, label] of OTHER_LOCKS) {
    if (lockAge(path.join(stateDir(), name)) < maxMin) return label;
  }
  return null;
}

// 跑一个命令；返回 {code, stdout, stderr}，不抛错
function run(cmd, args, { timeoutMs = 60000, env = {}, input } = {}) {
  return new Promise(resolve => {
    const child = execFile(cmd, args, {
      timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true,
      env: { ...process.env, ...env },
    }, (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || ''), killed: !!(err && err.killed) }));
    if (input != null) { child.stdin.end(input); }
  });
}

// lark-cli：Windows 上 PATH 里的是 .cmd 包装，直接调它旁边 node_modules 里的 lark-cli.exe，免得经过 cmd.exe 转义中文和 JSON
let larkExe;
function larkBin() {
  if (larkExe) return larkExe;
  if (process.env.JOBHUNT_LARK_EXE) return (larkExe = process.env.JOBHUNT_LARK_EXE);
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    const exe = path.join(dir, 'node_modules', '@larksuite', 'cli', 'bin', process.platform === 'win32' ? 'lark-cli.exe' : 'lark-cli');
    if (dir && fs.existsSync(exe)) return (larkExe = exe);
  }
  return (larkExe = 'lark-cli');
}
async function lark(args, opts = {}) {
  const r = await run(larkBin(), args, { timeoutMs: 90000, ...opts, env: { LARK_CLI_NO_PROXY: '1', ...(opts.env || {}) } });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch (_) {
    const m = r.stdout.match(/\{[\s\S]*\}\s*$/); if (m) { try { json = JSON.parse(m[0]); } catch (_) {} }
  }
  return { ...r, json };
}

// 机器人私信菲菲
async function notifyFeishu(text) {
  if (process.env.JOBHUNT_NO_FEISHU) { log(`[不发飞书] ${text.replace(/\n/g, ' / ')}`); return { ok: true, skipped: true }; }
  const r = await lark(['--profile', FEISHU.botProfile, 'im', '+messages-send', '--as', 'bot', '--chat-id', FEISHU.chatId, '--text', text]);
  if (r.code !== 0) { log(`飞书发送失败：${(r.stdout + r.stderr).slice(0, 300)}`); return { ok: false, error: '飞书机器人发消息失败' }; }
  return { ok: true };
}

// Boss 的登录页有两种地址：/web/user/（扫码登录，2026-11-17 15:00 起出现）和 passport；security 是安全验证
const BOSS_LOGIN_RE = /^https?:\/\/passport\.zhipin\.com(?:[/?#]|$)|^https?:\/\/[^/?#]+\/(?:[^/?#]+\/)*(?:passport|security|login)(?:[/?#]|$)|^https?:\/\/[^/?#]+\/web\/user(?:[/?#]|$)/i;

module.exports = {
  BOSS_LOGIN_RE,
  WORKSPACE, AUTOMATION, DASHBOARD, P, FEISHU, CONSOLE_URL, REJECT_TEXT, stateDir,
  log, stamp, localIso, readJSON, writeJSONAtomic, readActions, appendAction, patchActions,
  loadConsoleState, saveConsoleState, updateConsoleState, withTableWrite, lockAge, busyBy, run, lark, larkBin, notifyFeishu,
};

if (require.main === module && process.argv.includes('--append-boss-action')) {
  const rec = JSON.parse(fs.readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
  if (!rec || typeof rec.company !== 'string' || typeof rec.action !== 'string') throw new Error('无效的 Boss 进展');
  appendAction(rec);
}
