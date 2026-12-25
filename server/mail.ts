import { fileURLToPath } from 'node:url'
import { createTransport } from 'nodemailer'
import type { Task } from '../shared/model.ts'

type Settings = { host: string; port: number; user: string; pass: string; from: { name: string; address: string } }

/** The mail settings as they were meant, and what keeps them from working, if anything. */
export function mailSettings(env: Record<string, string | undefined>): Settings & { problem: string | null } {
  const get = (k: string) => env[k]?.trim() || ''
  const host = get('RIFT_SMTP_HOST')
  const gmail = /^smtp\.(gmail|googlemail)\.com$/i.test(host)
  const user = get('RIFT_SMTP_USER')
  const s = {
    host, user,
    port: Number(get('RIFT_SMTP_PORT')) || 587,
    // Google shows app passwords in groups of four; the spaces aren't part of them.
    pass: gmail ? get('RIFT_SMTP_PASSWORD').replace(/\s+/g, '') : get('RIFT_SMTP_PASSWORD'),
    from: sender(get('RIFT_MAIL_FROM'), user),
  }
  const problem = !host ? null
    : !user && (gmail || s.pass) ? `RIFT_SMTP_USER is empty, so Rift can’t log in to ${host}.`
    : gmail && !user.includes('@') ? 'RIFT_SMTP_USER has to be the full address, such as support@example.com.'
    : user && !s.pass ? 'RIFT_SMTP_PASSWORD is empty.'
    : !s.from.address ? 'There is no address to send from. Set RIFT_MAIL_FROM, like Rift <support@example.com>.'
    : !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(s.from.address) ? 'RIFT_MAIL_FROM has no proper email address in it. Write it like Rift <support@example.com>.'
    : null
  return { ...s, problem }
}
/** `Name <address>`, the same without the brackets, only an address, or only a name: then the account that logs in is the address. */
function sender(from: string, user: string) {
  const both = /^(.*?)\s*<([^<>]*)>$/.exec(from) ?? /^([^@<>]+)\s+([^\s@<>]+@[^\s@<>]+)$/.exec(from)
  if (both) return { name: both[1].replace(/^"(.*)"$/, '$1') || 'Rift', address: both[2].trim() }
  if (/[@<>]/.test(from)) return { name: 'Rift', address: from }
  return { name: from || 'Rift', address: user.includes('@') ? user : '' }
}

const { host, port, user, pass, from, problem } = mailSettings(process.env)
/** Email is on once Rift knows a mail server, how to log in there, and an address to write from. */
export const MAIL = !!host && !problem
export const MAIL_PROBLEM = problem
if (MAIL) console.log(`  Email goes out through ${host}:${port}, from ${from.address}${user ? `, logged in as ${user}` : ', without logging in'}`)
else if (problem) console.warn(`  Email stays off. ${problem}`)

const post = MAIL
  ? createTransport({
      host, port, secure: port === 465,
      // A password never travels unencrypted.
      requireTLS: !!user,
      auth: user ? { user, pass } : undefined,
      pool: true, maxConnections: 3,
      connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000, dnsTimeout: 10_000,
    })
  : null

/** What went wrong, in words an admin can act on, with the mail server's own answer. */
function explain(e: any, to: string): string {
  // Long answers repeat their code on every line.
  const said = String(e.response || '').replace(/^\d{3}[- ]?/gm, '').replace(/\s+/g, ' ').trim().slice(0, 400)
  const answer = said && ` ${host} said: “${e.responseCode ? `${e.responseCode} ` : ''}${said}”`
  const login = user ? '' : ' Rift isn’t logged in there, because RIFT_SMTP_USER is empty.'
  if (e.code === 'EAUTH') return `${host} didn’t accept the login for ${user}.${/gmail/i.test(host) ? ' It needs a 16-letter app password, not the normal one.' : ''}${answer}`
  if (e.code === 'ETLS') return 'The mail server doesn’t offer an encrypted connection, so the password wasn’t sent.'
  if (e.command === 'MAIL FROM') return `The sender ${from.address} was refused.${login}${answer}`
  if (e.command === 'RCPT TO') return `The recipient ${to} was refused.${login}${answer}`
  if (e.command === 'DATA') return `The message was refused.${login}${answer}`
  if (['ESOCKET', 'ECONNECTION', 'ETIMEDOUT', 'EDNS'].includes(e.code)) return `Can’t reach the mail server ${host}:${port}. ${answer || e.message}`
  return `The email didn’t go through.${answer || ` ${e.message}`}`
}

type Mail = { subject: string; text: string; html: string }
/** Send one email. Returns what went wrong, or null. */
export async function send(to: string, m: Mail): Promise<string | null> {
  if (!post) return problem ?? 'Email is not set up.'
  try {
    await post.sendMail({ from, to, ...m, attachments: ART.filter((a) => m.html.includes(`cid:${a.cid}`)) })
    return null
  } catch (e: any) {
    console.error('mail:', e.code, e.command, e.response || e.message)
    return explain(e, to)
  }
}
export const closeMail = () => post?.close()

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

/**
 * Mail apps drop web fonts and SVG, and can't reach pictures on a private address. So the logo and
 * everything in Rift's own lettering travels inside the email. Made by scripts/mail-art.ts.
 */
const ART = ['logo', 'invited', 'works', 'come-in', 'password', 'choose', 'today', 'open-rift'].map((name) => ({
  filename: `${name}.png`, cid: `${name}@rift`, path: fileURLToPath(new URL(`./mail/${name}.png`, import.meta.url)), contentDisposition: 'inline' as const,
}))
const SANS = `Onest,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif`
const art = (name: string, alt: string, w: number, h: number, style = '') =>
  `<img src="cid:${name}@rift" width="${w}" height="${h}" alt="${alt}" style="display:block;border:0;font:700 24px/1.2 ${SANS};color:#1a1a1e;${style}">`

/** The page every email from Rift is written on. */
const sheet = (title: string, inside: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light only"><title>${title}</title></head>
<body style="margin:0;background:#f3f3f1;color:#1a1a1e">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#f3f3f1"><tr><td align="center" style="padding:36px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#ffffff" style="max-width:480px;background:#ffffff;border:1px solid #dcdcda;border-radius:18px 14px 19px 13px"><tr><td style="padding:32px 34px 30px;font:16px/1.55 ${SANS};color:#1a1a1e">
${art('logo', 'Rift', 98, 40)}
${inside}
</td></tr></table>
</td></tr></table></body></html>`

export function inviteMail(by: string, link: string, days: number): Mail {
  const until = `The link is yours alone, works once, and lasts ${days} days.`
  const what = 'would like you to join them on Rift, a shared canvas for drawing and thinking together.'
  return {
    subject: `${by} invited you to Rift`,
    text: `Hi,\n\n${by} ${what}\n\nCome on in: ${link}\n\n${until}\nNot expecting this? You can ignore it, nothing happens.\n`,
    html: sheet('You’re invited to Rift', `${art('invited', 'You’re invited', 218, 40, 'margin:30px 0 10px')}
<p style="margin:0 0 24px"><b>${esc(by)}</b> ${what}</p>
<a href="${esc(link)}" style="display:inline-block;text-decoration:none;background:#1f5eea;border-radius:13px 10px 14px 9px">${art('come-in', 'Come on in', 158, 50, 'font-size:19px;line-height:50px;text-align:center;color:#ffffff')}</a>
<p style="margin:26px 0 0;padding-top:18px;border-top:1px solid #e6e6e4;font-size:13px;color:#66666e">${until} If the button does nothing, open this address:<br><a href="${esc(link)}" style="color:#1f5eea;word-break:break-all">${esc(link)}</a></p>
<p style="margin:12px 0 0;font-size:13px;color:#66666e">Not expecting this? You can ignore it, nothing happens.</p>`),
  }
}

export function resetMail(name: string, link: string, hours: number): Mail {
  const until = `The link works once, and lasts ${hours} hours. Until you use it, your old password keeps working.`
  const not = 'Didn’t ask for this? You can ignore it, nothing changes. Nobody else has seen this link.'
  return {
    subject: 'Choose a new password for Rift',
    text: `Hi ${name},\n\nAn admin was asked to help you back into Rift. Choose a new password here: ${link}\n\n${until}\n${not}\n`,
    html: sheet('Choose a new password for Rift', `${art('password', 'A new password', 262, 40, 'margin:30px 0 10px')}
<p style="margin:0 0 24px">Hi ${esc(name)}, an admin was asked to help you back into Rift. Pick a new password and you’re in.</p>
<a href="${esc(link)}" style="display:inline-block;text-decoration:none;background:#1f5eea;border-radius:13px 10px 14px 9px">${art('choose', 'Choose it now', 176, 50, 'font-size:19px;line-height:50px;text-align:center;color:#ffffff')}</a>
<p style="margin:26px 0 0;padding-top:18px;border-top:1px solid #e6e6e4;font-size:13px;color:#66666e">${until} If the button does nothing, open this address:<br><a href="${esc(link)}" style="color:#1f5eea;word-break:break-all">${esc(link)}</a></p>
<p style="margin:12px 0 0;font-size:13px;color:#66666e">${not}</p>`),
  }
}

/** The optional morning email: only what is late, what is for today, and what is new. */
export function dayMail(name: string, site: string, parts: { late: Task[]; today: Task[]; fresh: Task[] }): Mail {
  const groups: [string, Task[]][] = [['Overdue', parts.late], ['For today', parts.today], ['New from others', parts.fresh]]
  const full = groups.filter(([, l]) => l.length)
  const link = `${site}/t/queue`
  const off = `You asked for this email in Rift, under Settings. Turn it off there any time.`
  const more = (l: Task[]) => (l.length > 10 ? `and ${l.length - 10} more` : '')
  return {
    subject: `Your day in Rift: ${full.map(([t, l]) => `${l.length} ${t === 'For today' ? 'for today' : t === 'Overdue' ? 'overdue' : 'new'}`).join(', ')}`,
    text: `Hi ${name},\n\n${full.map(([t, l]) => `${t}\n${[...l.slice(0, 10).map((x) => `- ${x.title || 'Your part of a task'}`), more(l)].filter(Boolean).join('\n')}`).join('\n\n')}\n\n${link}\n\n${off}\n`,
    html: sheet('Your day in Rift', `${art('today', 'Your day', 150, 40, 'margin:30px 0 10px')}
${full.map(([t, l]) => `<p style="margin:18px 0 6px;font-size:13px;color:#66666e">${t}</p>${l.slice(0, 10).map((x) => `<p style="margin:0 0 6px"><a href="${esc(`${site}/t/${x.id}`)}" style="color:#1a1a1e">${esc(x.title || 'Your part of a task')}</a></p>`).join('')}${more(l) && `<p style="margin:0 0 6px;color:#66666e">${more(l)}</p>`}`).join('')}
<a href="${esc(link)}" style="display:inline-block;margin-top:18px;text-decoration:none;background:#1f5eea;border-radius:13px 10px 14px 9px">${art('open-rift', 'Open Rift', 146, 50, 'font-size:19px;line-height:50px;text-align:center;color:#ffffff')}</a>
<p style="margin:26px 0 0;padding-top:18px;border-top:1px solid #e6e6e4;font-size:13px;color:#66666e">${off}</p>`),
  }
}

export function testMail(by: string): Mail {
  return {
    subject: 'Rift can send email',
    text: `Hi,\n\n${by} sent this from Rift to see if email works. It does.\n`,
    html: sheet('Rift can send email', `${art('works', 'It works', 144, 40, 'margin:30px 0 10px')}
<p style="margin:0">${esc(by)} sent this from Rift to see if email works. Invites arrive looking like this one.</p>`),
  }
}
