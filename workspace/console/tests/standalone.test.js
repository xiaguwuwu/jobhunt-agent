const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

async function start(t, mode) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(),'jobhunt-public-test-'));
  const consoleFile = path.join(__dirname,'..','server.js');
  const processHandle = spawn(process.execPath,[consoleFile,...(mode ? [mode] : [])],{
    env:{ ...process.env, JOBHUNT_AGENT_DATA:data, JOBHUNT_AGENT_PORT:'0', JOBHUNT_AGENT_SAMPLE_PORT:'0' },
    stdio:['ignore','pipe','pipe'],
  });
  t.after(async()=>{
    if (processHandle.exitCode === null && processHandle.signalCode === null) {
      const exited = once(processHandle,'exit');
      processHandle.kill();
      await exited;
    }
    fs.rmSync(data,{recursive:true,force:true});
  });
  const reported = [];
  processHandle.stderr.on('data',chunk=>reported.push(chunk));
  const base = await new Promise((resolve,reject)=>{
    let out = '';
    const timeout = setTimeout(()=>reject(new Error('Workbench did not start')),12000);
    processHandle.once('error',e=>{ clearTimeout(timeout); reject(e); });
    processHandle.once('exit',code=>{ clearTimeout(timeout); reject(new Error('Workbench exited '+code+' '+Buffer.concat(reported))); });
    processHandle.stdout.on('data',chunk=>{
      out += chunk;
      const port = out.match(/http:\/\/localhost:(\d+)/)?.[1];
      if (port) { clearTimeout(timeout); resolve('http://localhost:'+port); }
    });
  });
  return async (url, body) => {
    const response = await fetch(base+url,body === undefined ? {} : {
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),
    });
    assert.ok(response.ok,await response.clone().text());
    return url.startsWith('/api/') ? response.json() : response.text();
  };
}

test('public offline sample records interviews and applications',async t=>{
  const request = await start(t,'--agent-sample');
  assert.match(await request('/'),/求职 Agent/);
  assert.equal((await request('/api/agent')).sample,true);
  const scan = await request('/api/agent/scan',{});
  assert.equal(scan.committed.length,2);
  assert.equal(new Set(scan.committed.map(receipt=>receipt.eventId)).size,1);
  assert.equal((await request('/api/calendar')).events.length,1);
  assert.equal(scan.pending.length,1);
  assert.equal((await request('/api/agent/scan',{})).committed.length,0);
  const batch = await request('/api/agent/boss',{confirm:true});
  assert.equal(batch.count,10);
  const draft = await request('/api/agent/email/discover',{query:'AI 产品经理'});
  assert.equal(draft.jobs.length,10);
  const sent = await request('/api/agent/email/send',{id:draft.id,selected:draft.jobs.map(j=>j.id),confirm:true});
  assert.ok(sent.jobs.every(job=>job.status==='sent'));
  assert.equal((await request('/api/table')).rows.length,22);
});

test('public local workbench starts with its own empty data and disabled notifications',async t=>{
  const request = await start(t);
  const settings = await request('/api/agent');
  assert.equal(settings.isolated,true);
  assert.equal(settings.account,null);
  assert.equal(settings.notifications.enabled,false);
  assert.match(await request('/agent-ui.js'),/迁移求职记忆/);
  assert.deepEqual((await request('/api/table')).rows,[]);
  assert.deepEqual((await request('/api/calendar')).events,[]);
});
