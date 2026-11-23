const path = require('node:path');
const L = require('./lib.js');
const file = () => path.join(L.stateDir(),'agent-profile.json');
function load() { return L.readJSON(file(),{ direction:'', facts:'', resume:'' }); }
function save(value) {
  const limit = (key,size) => typeof value[key] === 'string' ? value[key].trim().slice(0,size) : '';
  const profile = { direction:limit('direction',160), facts:limit('facts',5000), resume:limit('resume',1600) };
  if (profile.resume && !path.isAbsolute(profile.resume)) throw new Error('简历请填写本机 PDF 的完整路径');
  L.writeJSONAtomic(file(),profile);
  return profile;
}
module.exports = { load, save };
