function roomUrl(value) {
  if (!value) return '';
  try {
    const u = new URL(String(value).trim().replace(/&amp;/gi,'&'));
    if (u.protocol !== 'https:' || u.username || u.password || /^(?:mail\.|applink\.|calendar\.)/i.test(u.hostname) ||
      /(^|\.)zhipin\.com$/i.test(u.hostname) || /\/calendar\/|\/job_detail\/|\/unsubscribe(?:\/|$)/i.test(u.pathname)) return '';
    if (u.pathname === '/' && !u.search && !u.hash) return '';
    return u.href;
  } catch (_) { return ''; }
}

const urls = value => (String(value || '').match(/https:\/\/[^\s<>"'，。；、）】／｜]+/gi) || [])
  .map(x => x.replace(/[.,;!?)]*$/,'')).map(roomUrl).filter(Boolean);
const unique = values => {
  const links = [...new Set(values.filter(Boolean))];
  return links.length === 1 ? links[0] : '';
};
const knownRoom = value => /^(?:https:\/\/(?:meeting\.tencent\.com\/(?:dm|s)\/|(?:vc|meetings)\.(?:feishu\.cn|larksuite\.com)\/(?:j|s)\/|meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}(?:[/?#]|$)|(?:[\w-]+\.)?zoom\.(?:us|com)\/(?:j\/|my\/|wc\/join\/)|teams\.microsoft\.com\/(?:l\/meetup-join\/|meet\/)|job\.10jqka\.com\.cn\/#\/meeting(?:[/?]|$)))/i.test(value);
function invitationLink(text) {
  const links = urls(text);
  const named = String(text || '').split(/\r?\n/).flatMap(line =>
    /(?:原邀请入会链接|[会议视频]*(?:会议|面试|入会)链接)\s*[:：]/.test(line) ?
      urls(line.replace(/^.*?(?:原邀请入会链接|(?:会议|面试|入会)链接)\s*[:：]/,'')) : []);
  return unique([...links.filter(knownRoom), ...named]);
}
function eventMeeting(event) {
  const description = event.description || '';
  const explicit = unique(description.split(/\r?\n/).filter(l=>/^原邀请入会链接\s*[:：]/.test(l)).flatMap(urls));
  if (explicit) return explicit;
  const vchat = event.vchat || {};
  const configured = roomUrl(vchat.meeting_url);
  if (['third_party','third_party_meeting'].includes(vchat.vc_type) && configured) return configured;
  const original = invitationLink(description);
  if (original && (vchat.vc_type !== 'vc' || original !== configured)) return original;
  return '';
}
function feishuMeeting(value) {
  const link = roomUrl(value);
  return link ? { vc_type:'third_party', icon_type:'vc', meeting_url:link } : { vc_type:'no_meeting' };
}

module.exports = { roomUrl, invitationLink, eventMeeting, feishuMeeting };
