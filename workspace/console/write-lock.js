const fs = require('node:fs');
const path = require('node:path');

function claim(file) {
  try { fs.writeFileSync(file, String(process.pid), { flag: 'wx' }); return true; }
  catch (e) { if (e.code !== 'EEXIST') throw e; return false; }
}

function ownerOf(file) {
  try { return fs.readFileSync(file, 'utf8'); }
  catch (e) { if (e.code !== 'ENOENT') throw e; return null; }
}

function isDead(owner) {
  const pid = Number(owner);
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return false; }
  catch (e) { return e.code === 'ESRCH'; }
}

function acquire(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (claim(file)) return true;
  const owner = ownerOf(file);
  if (owner === null) return claim(file);
  if (!isDead(owner)) return false;
  // 只有一个竞争者能清理死进程的锁，避免清掉别人刚拿到的锁。
  const recovery = file + '.recovery';
  if (!claim(recovery)) return false;
  try {
    if (ownerOf(file) !== owner) return false;
    fs.unlinkSync(file);
    return claim(file);
  } finally { fs.unlinkSync(recovery); }
}

const busy = message => Object.assign(new Error(message), { httpStatus: 409 });
const waitBuffer = new Int32Array(new SharedArrayBuffer(4));

function withLocalWrite(file, fn) {
  const until = Date.now() + 5000;
  while (!acquire(file)) {
    if (Date.now() >= until) throw busy('工作台记录正在更新，请稍后重试');
    Atomics.wait(waitBuffer, 0, 0, 10);
  }
  try { return fn(); }
  finally { fs.unlinkSync(file); }
}

async function withTableWrite(file, fn, waitMs = 45000) {
  const until = Date.now() + waitMs;
  while (!acquire(file)) {
    if (Date.now() >= until) throw busy('投递表正在同步，稍后可重试');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  try { return await fn(); }
  finally { fs.unlinkSync(file); }
}

module.exports = { withLocalWrite, withTableWrite };
