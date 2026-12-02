// The look of every email Signhire sends: a branded HTML message built from the
// plain text (which is still sent alongside, for mail programs that prefer it)
// and, when given, action buttons.
//
// Written for mail programs, not browsers: tables, inline styles, no images to
// load and no scripts. Text supplied by people (names, reasons, titles) is
// always escaped.
const BLUE = '#0055FF', GREEN = '#0AA77D', RED = '#D6455A', NAVY = '#06042E', GREY = '#5B6478', LINE = '#E3E8F2';
const STYLES = {
  primary: `background:${BLUE};color:#ffffff;border:1px solid ${BLUE};`,
  approve: `background:${GREEN};color:#ffffff;border:1px solid ${GREEN};`,
  decline: `background:#ffffff;color:${RED};border:1px solid ${RED};`,
  plain: `background:#ffffff;color:${NAVY};border:1px solid #C9D2E3;`,
};
export const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const safeUrl = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : '#');
// Plain text to paragraphs; web addresses become links
function paragraphs(text) {
  return String(text || '').trim().split(/\n{2,}/).map((p) => {
    const html = esc(p).replace(/(https?:\/\/[^\s<]+)/g, (u) => `<a href="${u}" style="color:${BLUE};word-break:break-all;">${u}</a>`).replace(/\n/g, '<br>');
    return `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:${NAVY};">${html}</p>`;
  }).join('');
}
const button = (b) => `<td style="padding:0 8px 8px 0;"><a href="${esc(safeUrl(b.url))}" style="display:inline-block;padding:11px 20px;border-radius:9px;font-size:15px;font-weight:700;text-decoration:none;${STYLES[b.kind] || STYLES.primary}">${esc(b.label)}</a></td>`;

// buttons: [{ label, url, kind: 'primary' | 'approve' | 'decline' | 'plain' }]
const FIXED = {
  en: { copy: 'If a button does not work, copy this address into your browser:', sent: 'Sent by Signhire', forOrg: ' for ', auto: 'This is an automatic message: please do not reply to it.' },
  fr: { copy: 'Si un bouton ne fonctionne pas, copiez cette adresse dans votre navigateur :', sent: 'Envoyé par Signhire', forOrg: ' pour ', auto: 'Ceci est un message automatique : merci de ne pas y répondre.' },
};
export function renderEmail({ subject = '', body = '', buttons = [], organization = '', lang = 'en' }) {
  const F = FIXED[lang] || FIXED.en;
  const list = (buttons || []).filter((b) => b && b.label && b.url);
  return `<!doctype html><html lang="${lang === 'fr' ? 'fr' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#F3F6FB;font-family:Segoe UI,Roboto,Helvetica,Arial,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F3F6FB;padding:24px 12px;"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border:1px solid ${LINE};border-radius:14px;">
<tr><td style="padding:20px 28px;border-bottom:1px solid ${LINE};">
  <span style="font-size:20px;font-weight:800;color:${NAVY};letter-spacing:-0.3px;"><span style="color:${BLUE};">Sign</span>hire</span>
  ${organization ? `<span style="font-size:13px;color:${GREY};padding-left:10px;">${esc(organization)}</span>` : ''}
</td></tr>
<tr><td style="padding:26px 28px 12px;">
  ${paragraphs(body)}
  ${list.length ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 6px;"><tr>${list.map(button).join('')}</tr></table>` : ''}
</td></tr>
${list.length ? `<tr><td style="padding:0 28px 18px;"><p style="margin:0;font-size:12.5px;line-height:1.5;color:${GREY};">${F.copy}<br><span style="word-break:break-all;">${esc(safeUrl(list[0].url))}</span></p></td></tr>` : ''}
<tr><td style="padding:16px 28px;border-top:1px solid ${LINE};"><p style="margin:0;font-size:12.5px;color:${GREY};">${F.sent}${organization ? `${F.forOrg}${esc(organization)}` : ''}. ${F.auto}</p></td></tr>
</table></td></tr></table></body></html>`;
}
// The same buttons for a mail program that shows plain text only
export const buttonsAsText = (buttons = []) => (buttons || []).filter((b) => b && b.label && b.url).map((b) => `${b.label}: ${b.url}`).join('\n');
