import { test } from 'node:test';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('MCP 仅返回约定的记录和配置状态',async t=>{
  const position = {id:'role-1',company:'青屿工坊',job:'产品经理',city:'杭州',notes:'private note'};
  const routes = {
    '/api/table':{rows:[position]},
    '/api/calendar':{events:[{id:'event-1',title:'一面',start:'2026-12-01 14:00',meet:'private meeting',row:position}]},
    '/api/agent':{modelConfigured:true,profile:{resume:'private path',facts:'private facts'},account:{email:'private email'},
      inbox:{boss:[{msg:'private content'}],mail:[]},
      interview:{pending:[{company:position.company,job:position.job,reason:'需要确认时间',subject:'private subject',candidates:[position]}]}},
  };
  const http = createServer((req,res)=>res.end(JSON.stringify(routes[req.url])));
  await new Promise(resolve=>http.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>http.close(resolve)));
  const transport = new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('./server.mjs',import.meta.url))],
    env:{ ...process.env,JOBHUNT_MCP_PORT:String(http.address().port) }});
  const client = new Client({name:'local-test',version:'1.0.0'});
  await client.connect(transport);
  t.after(()=>client.close());
  const { tools } = await client.listTools();
  assert.equal(tools.length,4);
  for (const tool of tools) {
    assert.equal(tool.annotations.readOnlyHint,true);
    const setup = tool.name === 'get_setup_status';
    const result = await client.callTool({name:tool.name,arguments:setup ? {} : {limit:1}});
    assert.equal(result.isError,undefined);
    assert.doesNotMatch(result.content[0].text,/private/);
    const data = JSON.parse(result.content[0].text);
    if (setup) {
      assert.equal(data.resumeReady,true);
      assert.equal(data.modelReady,true);
      assert.equal(data.bossUpdates,1);
    } else assert.equal(data.length,1);
  }
});
