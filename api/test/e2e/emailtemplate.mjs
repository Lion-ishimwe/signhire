// The look of every email: a branded HTML message with buttons, alongside the plain text.
import { renderEmail, buttonsAsText, esc } from '../../src/emailTemplate.js';
let out = [];
const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'} ${n}${x && !c ? ' — ' + String(x).slice(0, 300) : ''}`); if (!c) process.exitCode = 1; };
const buttons = [{ label: 'Approve', url: 'https://app.example/leave/decide/abc?do=approve', kind: 'approve' }, { label: 'Decline', url: 'https://app.example/leave/decide/abc?do=decline', kind: 'decline' }, { label: 'View details', url: 'https://app.example/x', kind: 'plain' }];
const html = renderEmail({ subject: 'Leave', body: 'Hello Ann,\n\nEmma asked for leave.\nSee https://app.example/my/leave', buttons, organization: 'Acme <Ltd>' });
ok('an email is a full HTML page with the brand and the organisation', html.startsWith('<!doctype html>') && html.includes('hire</span>') && html.includes('Acme &lt;Ltd&gt;') && !html.includes('Acme <Ltd>'));
ok('each button is a link with its label and address', buttons.every((b) => html.includes(`href="${b.url.replace(/&/g, '&amp;')}"`) && html.includes(`>${b.label}</a>`)));
ok('text becomes paragraphs and addresses become links', html.includes('<p style') && html.includes('Emma asked for leave.<br>See <a href="https://app.example/my/leave"'));
const evil = renderEmail({ subject: 's', body: 'Note: <script>alert(1)</script> "quoted"', buttons: [{ label: '<b>Go</b>', url: 'javascript:alert(1)' }] });
ok('what people typed is escaped, and only web addresses become buttons', !evil.includes('<script>') && evil.includes('&lt;script&gt;') && !evil.includes('javascript:') && evil.includes('&lt;b&gt;Go&lt;/b&gt;'));
ok('no buttons, no button block', !renderEmail({ subject: 's', body: 'Plain' }).includes('If a button does not work'));
ok('the plain text lists the same buttons', buttonsAsText(buttons) === 'Approve: https://app.example/leave/decide/abc?do=approve\nDecline: https://app.example/leave/decide/abc?do=decline\nView details: https://app.example/x' && buttonsAsText([]) === '' && esc('<&>"') === '&lt;&amp;&gt;&quot;');
console.log(out.join('\n'));
