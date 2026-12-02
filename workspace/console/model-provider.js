const path = require('node:path');
const L = require('./lib.js');

const file = () => path.join(L.stateDir(), 'model-provider.json');
let sessionKey = null;
const defaultModel = () => ({
  protocol:'openai', endpoint:(process.env.JOBHUNT_AGENT_ISOLATED !== '1' && process.env.DEEPSEEK_BASE_URL) || 'https://api.deepseek.com',
  model:process.env.JOBHUNT_AGENT_ISOLATED === '1' ? 'deepseek-flash' : process.env.DEEPSEEK_MODEL || 'deepseek-chat',
  keyVariable:process.env.JOBHUNT_AGENT_ISOLATED === '1' ? 'JOBHUNT_AGENT_MODEL_KEY' : 'DEEPSEEK_API_KEY', legacy:true,
});
const load = () => L.readJSON(file(), null) || defaultModel();
function clean(input) {
  const protocol = String(input.protocol || ''), model = String(input.model || '').trim();
  const keyVariable = String(input.keyVariable || '').trim();
  if (!['openai','anthropic','gemini'].includes(protocol) || !/^[a-zA-Z0-9_.:/-]{1,120}$/.test(model) ||
      !/^[A-Z][A-Z0-9_]{2,79}$/.test(keyVariable)) throw new Error('请填写协议、模型名称和密钥的环境变量名');
  let url;
  try { url = new URL(input.endpoint); } catch (_) { throw new Error('请输入完整的模型 API 地址'); }
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname))) ||
      url.username || url.password || url.search || url.hash) throw new Error('模型 API 使用 HTTPS，本机模型可用 HTTP');
  return { protocol, endpoint:url.href.replace(/\/+$/, ''), model, keyVariable };
}
function save(input) {
  const config = clean(input);
  L.writeJSONAtomic(file(), config);
  return config;
}
function secret(name) {
  const value = process.env[name];
  if (value) return value;
  if (process.platform !== 'win32') return '';
  try {
    const out = require('node:child_process').execFileSync('reg', ['query','HKCU\\Environment','/v',name],
      { encoding:'utf8', windowsHide:true, stdio:['ignore','pipe','ignore'] });
    return out.match(new RegExp('^\\s*' + name + '\\s+REG_\\w+\\s+(.+)$','m'))?.[1].trim() || '';
  } catch (_) { return ''; }
}
function suppliedKey(value) {
  if (!value) return '';
  if (typeof value !== 'string' || value.length > 4096 || /[\r\n]/.test(value)) throw new Error('请核对模型密钥');
  return value.trim();
}
function keyFor(config) {
  return sessionKey?.endpoint === config.endpoint && sessionKey.keyVariable === config.keyVariable ?
    sessionKey.value : secret(config.keyVariable);
}
function setSessionKey(config, key) {
  if (key) sessionKey = { endpoint:config.endpoint, keyVariable:config.keyVariable, value:key };
}
function request(config, system, user, key) {
  const { protocol, endpoint, model } = config;
  const headers = { 'Content-Type':'application/json' };
  const address = (suffix, fallback) => endpoint.endsWith(suffix) ? endpoint : new URL(endpoint).pathname === '/' && fallback ?
    endpoint + fallback : endpoint + suffix;
  if (protocol === 'anthropic') {
    return { url:address('/messages','/v1/messages'), headers:{ ...headers, 'x-api-key':key, 'anthropic-version':'2023-06-01' },
      body:{ model, max_tokens:1800, system, messages:[{role:'user',content:user}] } };
  }
  if (protocol === 'gemini') {
    const name = model.replace(/^models\//,'');
    return { url:endpoint.endsWith(':generateContent') ? endpoint : endpoint + (new URL(endpoint).pathname === '/' ? '/v1beta' : '') + '/models/' + encodeURIComponent(name) + ':generateContent',
      headers:{ ...headers, 'x-goog-api-key':key },
      body:{ systemInstruction:{parts:[{text:system}]}, contents:[{role:'user',parts:[{text:user}]}], generationConfig:{responseMimeType:'application/json'} } };
  }
  const officialOpenAI = new URL(endpoint).hostname === 'api.openai.com';
  return { url:address('/chat/completions',officialOpenAI ? '/v1/chat/completions' : ''), headers:{ ...headers, Authorization:'Bearer ' + key },
    body:{ model, ...(config.legacy ? { temperature:0.2, response_format:{type:'json_object'} } : {}),
      messages:[{role:'system',content:system},{role:'user',content:user}] } };
}
async function call(config, system, user, { timeoutMs = 60000, fetchImpl = fetch, key = keyFor(config) } = {}) {
  if (!key) throw new Error('尚未设置 ' + config.keyVariable);
  const req = request(config, system + '\n只输出一个 JSON 对象，不要用 Markdown。', user, key);
  let result;
  try {
    result = await fetchImpl(req.url, { method:'POST',headers:req.headers,body:JSON.stringify(req.body),
      signal:AbortSignal.timeout(timeoutMs),redirect:'error' });
  } catch (_) { throw new Error('模型接口无法连接'); }
  if (!result.ok) throw Object.assign(new Error('模型接口返回 HTTP ' + result.status), { status:result.status });
  const value = await result.json();
  const output = config.protocol === 'anthropic' ? value.content?.filter(p => p.type === 'text').map(p => p.text).join('') :
    config.protocol === 'gemini' ? value.candidates?.[0]?.content?.parts?.filter(p => !p.thought).map(p => p.text).join('') :
      value.choices?.[0]?.message?.content;
  let parsed;
  try { parsed = JSON.parse(String(output || '').trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi,'')); }
  catch (_) { throw new Error('模型未返回 JSON 对象'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('模型未返回 JSON 对象');
  return { parsed, tokens:value.usage?.total_tokens || value.usageMetadata?.totalTokenCount || 0 };
}
async function ping(config = load(), options) {
  const r = await call(config, '连接自检。返回 {"ok":true}。', '连接自检', options);
  if (r.parsed.ok !== true) throw new Error('模型有响应，但未通过格式自检');
  return { ok:true };
}

module.exports = { load, clean, save, secret, suppliedKey, keyFor, setSessionKey, request, call, ping };
