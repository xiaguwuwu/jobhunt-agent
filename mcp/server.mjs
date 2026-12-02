import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const port = Number(process.env.JOBHUNT_MCP_PORT || 18431);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('JOBHUNT_MCP_PORT is not a valid port');
const root = 'http://127.0.0.1:' + port;
const server = new McpServer({ name:'jobhunt-agent', version:'0.1.0' });
async function read(path) {
  const response = await fetch(root + path,{signal:AbortSignal.timeout(8000),redirect:'error'});
  if (!response.ok) throw new Error('工作台接口返回 HTTP ' + response.status);
  return response.json();
}
const limit = z.number().int().min(1).max(30).default(10);
const query = z.string().trim().max(120).default('');
const safe = (...keys) => row => Object.fromEntries(keys.filter(k=>row[k] !== undefined).map(k=>[k,row[k]]));
const application = safe('id','company','job','city','status','url','applied');
const matches = (term, values) => !term || values.join(' ').toLowerCase().includes(term.toLowerCase());
function tool(name, description, inputSchema, action) {
  server.registerTool(name,{description,inputSchema,annotations:{readOnlyHint:true,openWorldHint:false}},async input => {
    try { return {content:[{type:'text',text:JSON.stringify(await action(input))}]}; }
    catch (_) { return {isError:true,content:[{type:'text',text:'请确认本机 JobHuntBot 已启动，并核对 MCP 配置的端口。'}]}; }
  });
}
tool('list_applications','在本机投递表中按公司、岗位或城市查找记录。返回不含备注的精简结果。',{query,limit},async args => {
  const {rows} = await read('/api/table');
  return rows.filter(r=>matches(args.query,[r.company,r.job,r.city])).slice(0,args.limit).map(application);
});
tool('list_interviews','查看本机日历中的面试和岗位，不读取会议链接或邀请正文。',{query,limit},async args => {
  const {events} = await read('/api/calendar');
  return events.filter(e=>matches(args.query,[e.title,e.row?.company,e.row?.job])).slice(0,args.limit).map(e=>({
    ...safe('id','title','start','end')(e), application:e.row ? application(e.row) : null,
  }));
});
tool('list_interview_reviews','查看需要使用者到工作台核对的面试，仅返回核对原因和候选岗位。',{limit},async args => {
  const {interview} = await read('/api/agent');
  return interview.pending.slice(0,args.limit).map(r=>({
    ...safe('company','job','start','reason')(r),candidates:r.candidates.map(application),
  }));
});
tool('get_setup_status','检查求职工作台是否已准备好简历、模型和邮箱。只返回状态，不读取密钥或简历内容。',{},async () => {
  const { sample, profile, account, modelConfigured, searchConfigured, inbox } = await read('/api/agent');
  return {
    sample:sample === true, resumeReady:Boolean(profile?.resume), profileReady:Boolean(profile?.direction && profile?.facts),
    mailboxReady:Boolean(account), modelReady:modelConfigured === true, searchReady:searchConfigured === true,
    bossUpdates:inbox?.boss?.length || 0, mailUpdates:inbox?.mail?.length || 0,
  };
});
await server.connect(new StdioServerTransport());
