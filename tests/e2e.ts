import { execFileSync } from 'node:child_process';
import { Jmap } from '../src/jmap';
import * as M from '../src/mail';
import * as A from '../src/admin';

// The public web is behind Google OAuth, so tests talk to Stalwart directly on localhost.
// Configuration comes from the environment: E2E_ADMIN="user:password" (required), E2E_ORIGIN, E2E_FLOW_API, E2E_PUBLIC_URL.
const ORIGIN = process.env.E2E_ORIGIN || 'http://127.0.0.1:8080';
const FLOW_API = process.env.E2E_FLOW_API || 'http://127.0.0.1:8091/api/';
const PUBLIC_URL = (process.env.E2E_PUBLIC_URL || '').replace(/\/$/, '');
const realFetch = globalThis.fetch;
globalThis.fetch = ((u: any, o?: any) =>
  realFetch(typeof u === 'string' ? (PUBLIC_URL && u.startsWith(PUBLIC_URL) ? ORIGIN + u.slice(PUBLIC_URL.length) : u).replace(/^\/flowapi\//, FLOW_API).replace(/^\//, ORIGIN + '/') : u, o)) as any;

const adminCred = process.env.E2E_ADMIN || process.argv[2] || '';
if (!adminCred.includes(':')) throw new Error('Set E2E_ADMIN="admin@example.com:password"');
const split = (c: string) => [c.slice(0, c.indexOf(':')), c.slice(c.indexOf(':') + 1)];
let fails = 0;
const ok = (cond: unknown, msg: string) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) fails++; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// --- login
const admin = await Jmap.login(...(split(adminCred) as [string, string]));
// temporary mailbox for this run (deleted at the end)
const { defaultDomainId, domains } = await A.listDomains(admin);
const ME = `e2e-${Date.now()}@${domains.find((d) => d.id === defaultDomainId)!.name}`;
const mePass = A.generatePassword();
const meId = await A.createAccount(admin, { name: ME.split('@')[0], domainId: defaultDomainId!, password: mePass, description: 'E2E temp' });
try { await Jmap.login(ME, 'wrong-password'); ok(false, 'wrong password rejected'); }
catch (e: any) { ok(e.type === 'unauthorized', `wrong password rejected (${e.message})`); }
const user = await Jmap.login(ME, mePass);
ok(user.username === ME, 'user login + session');

// --- admin detection
ok(await admin.call('x:Domain/query', { limit: 1 }).then(() => true, () => false), 'admin detected as admin');
ok(!(await user.call('x:Domain/query', { limit: 1 }).then(() => true, () => false)), 'normal user NOT admin');

// --- mailboxes & identities
const boxes = await M.loadMailboxes(user);
const role = (r: string) => M.byRole(boxes, r)!;
ok(['inbox', 'drafts', 'sent', 'trash', 'junk'].every((r) => M.byRole(boxes, r)), `mailboxes: ${boxes.map(M.mailboxLabel).join(', ')}`);
const ids = await M.loadIdentities(user);
ok(ids.length > 0, `identities: ${ids.map((i) => i.email).join(', ')}`);

// --- push listener
const ac = new AbortController();
let pushed = 0;
user.listen(() => pushed++, ac.signal);
await sleep(1000);

// --- upload + send with attachment to self
const blob = await user.upload(new Blob(['hello attachment'], { type: 'text/plain' }));
ok(!!blob.blobId, 'upload attachment');
const subject = `E2E ${Date.now()}`;
await M.sendEmail(user, { identity: ids[0], to: [{ email: ME }], cc: [], bcc: [], subject, body: 'Xin chào\nhttps://example.com', attachments: [{ blobId: blob.blobId, name: 'a.txt', type: 'text/plain', size: blob.size }] }, role('drafts').id, role('sent').id);
await sleep(2500);
ok(pushed > 0, `push notification received (${pushed})`);

const inbox = await M.listThreads(user, { inMailbox: role('inbox').id }, 0, 50);
const row = inbox.rows.find((r) => r.email.subject === subject);
ok(row && row.unread && row.email.hasAttachment, 'message delivered to inbox, unread, with attachment');
const sent = await M.listThreads(user, { inMailbox: role('sent').id }, 0, 50);
ok(sent.rows.some((r) => r.email.subject === subject), 'copy in Sent');
const drafts = await M.listThreads(user, { inMailbox: role('drafts').id }, 0, 50);
ok(!drafts.rows.some((r) => r.email.subject === subject), 'not left in Drafts');

// --- read thread
const thread = await M.loadThread(user, row!.email.threadId);
const msg = thread.find((e) => e.mailboxIds[role('inbox').id])!;
ok(M.plainBody(msg).includes('Xin chào'), 'body text');
ok(M.displayBody(msg).html.includes('<a href="https://example.com">'), 'linkified body');
const att = msg.attachments?.[0];
ok(att && (await (await user.download(att.blobId!, att.name!, att.type)).text()) === 'hello attachment', 'download attachment');

// --- reply (threading)
await M.sendEmail(user, { identity: ids[0], to: [{ email: ME }], cc: [], bcc: [], subject: 'Re: ' + subject, body: 'reply', attachments: [], inReplyTo: msg.messageId, references: msg.messageId }, role('drafts').id, role('sent').id);
await sleep(2500);
const t2 = await M.loadThread(user, row!.email.threadId);
ok(t2.length >= 3, `reply joins the same thread (${t2.length} msgs)`);

// --- flags, search, move, undo, delete
await M.setKeyword(user, t2.map((e) => e.id), '$seen', true);
await M.setKeyword(user, [msg.id], '$flagged', true);
const starred = await M.listThreads(user, { hasKeyword: '$flagged' }, 0, 50);
ok(starred.rows.some((r) => r.email.threadId === row!.email.threadId), 'starred view');
await sleep(1500);
const found = await M.listThreads(user, { text: subject }, 0, 50);
ok(found.total > 0, `full-text search (${found.total})`);
await M.moveEmails(user, [msg], role('trash').id, role('inbox').id);
let [m2] = (await M.loadThread(user, msg.threadId)).filter((e) => e.id === msg.id);
ok(m2.mailboxIds[role('trash').id] && !m2.mailboxIds[role('inbox').id], 'move to trash');
await M.updateEmails(user, { mailboxIds: msg.mailboxIds }, [msg.id]);
[m2] = (await M.loadThread(user, msg.threadId)).filter((e) => e.id === msg.id);
ok(m2.mailboxIds[role('inbox').id], 'undo move');

// --- draft save/replace/discard
const d1 = await M.saveDraft(user, { identity: ids[0], to: [], cc: [], bcc: [], subject: 'draft', body: 'x', attachments: [] }, role('drafts').id);
const d2 = await M.saveDraft(user, { identity: ids[0], to: [], cc: [], bcc: [], subject: 'draft2', body: 'y', attachments: [] }, role('drafts').id, d1);
const dr = await M.listThreads(user, { inMailbox: role('drafts').id }, 0, 50);
ok(!dr.rows.some((r) => r.email.id === d1) && dr.rows.some((r) => r.email.id === d2), 'draft replaced');
await M.destroyEmails(user, [d2]);

// cleanup test mails
await M.destroyEmails(user, (await M.loadThread(user, row!.email.threadId)).map((e) => e.id));

// --- address parsing
const p = M.parseAddresses('A B <a@b.com>, c@d.vn; bad, "X" <x@y.org>');
ok(p.list.length === 3 && p.invalid[0] === 'bad', 'address parser');

// --- sender addresses (From): alias on any domain -> identity -> send with display name + Reply-To
{
  const local = `snd${Date.now()}`;
  const email = await A.addSenderAlias(admin, ME, local, defaultDomainId!);
  let sids = await M.loadIdentities(user);
  let sid = sids.find((i) => i.email === email);
  ok(!!sid, `sender alias creates identity (${email})`);
  try { await A.addSenderAlias(admin, ME, 'admin', defaultDomainId!); ok(false, 'address of another mailbox rejected'); }
  catch (e: any) { ok(/thuộc hộp thư|hộp thư khác/.test(e.message), `address of another mailbox rejected (${e.message})`); }
  ok((await A.addSenderAlias(admin, ME, local, defaultDomainId!)) === email, 'adding an existing sender address is idempotent');
  await M.setIdentities(user, { update: { [sid!.id]: { name: 'Phòng Kinh doanh', replyTo: [{ name: null, email: ME }] } } });
  sid = (await M.loadIdentities(user)).find((i) => i.email === email)!;
  const subj = `From-alias ${Date.now()}`;
  await M.sendEmail(user, { identity: sid, to: [{ email: ME }], cc: [], bcc: [], subject: subj, body: 'x', attachments: [] }, role('drafts').id, role('sent').id);
  await sleep(2500);
  const got = (await M.listThreads(user, { inMailbox: role('inbox').id }, 0, 20)).rows.find((r) => r.email.subject === subj);
  const full = got && (await M.loadEmail(user, got.email.id));
  ok(full?.from?.[0]?.email === email && full?.from?.[0]?.name === 'Phòng Kinh doanh', `sent with chosen From (${full?.from?.[0]?.name} <${full?.from?.[0]?.email}>)`);
  ok(full?.replyTo?.[0]?.email === ME, 'identity Reply-To applied');
  if (got) await M.destroyEmails(user, (await M.loadThread(user, got.email.threadId)).map((e) => e.id));
  await M.setIdentities(user, { destroy: [sid.id] });
  sids = await M.loadIdentities(user);
  ok(!sids.some((i) => i.email === email), 'sender identity removed');
  await A.addSenderAlias(admin, ME, local, defaultDomainId!);
  await M.setIdentities(user, { create: { n: { name: 'Lại', email } } });
  ok((await M.loadIdentities(user)).some((i) => i.email === email), 'sender identity re-created for existing alias');
}

// --- SMTP mailbox: SMTP-only app password -> submit via 587 -> mail-flow log -> admin reads mailbox -> revoke
{
  const cred = await A.createAppPassword(admin, meId, { description: 'E2E app', smtpOnly: true });
  ok(cred.secret.startsWith('app_'), 'SMTP app password created (secret returned once)');
  const listed = await A.listAppPasswords(admin, meId);
  ok(listed.some((p) => p.id === cred.id && A.isSmtpOnly(p) && p.secret !== cred.secret), 'app password listed as SMTP-only, secret masked');
  const subj = `SMTP-app ${Date.now()}`;
  const smtp = (pw: string, imap = false) => execFileSync('python3', ['-c', `
import smtplib, imaplib, ssl, sys
u, p, subj, imap = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4] == '1'
ctx = ssl._create_unverified_context()
try:
    if imap:
        i = imaplib.IMAP4_SSL("127.0.0.1", 993, ssl_context=ctx); i.login(u, p); i.select("INBOX"); print("OK"); i.logout()
    else:
        s = smtplib.SMTP("127.0.0.1", 587, timeout=15); s.starttls(context=ctx); s.login(u, p)
        s.sendmail(u, [u], f"From: {u}\\r\\nTo: {u}\\r\\nSubject: {subj}\\r\\n\\r\\nfrom an external system"); s.quit(); print("OK")
except Exception as e: print("ERR", type(e).__name__)`, ME, pw, subj, imap ? '1' : '0']).toString().trim();
  ok(smtp(cred.secret) === 'OK', 'external system sends via SMTP 587 with app password');
  ok(smtp(cred.secret, true) !== 'OK', 'SMTP-only password cannot read mail over IMAP');
  await sleep(3000);
  const flowOut = await A.flowMessages({ addr: [ME], direction: 'out' }).catch(() => []);
  const fm = flowOut.find((m) => m.listener === 'submission' && m.from === ME.toLowerCase());
  ok(fm && fm.status === 'delivered' && fm.rcpts[0]?.status === 'delivered', `mail-flow logged outbound SMTP message (${fm?.status})`);
  const detail = fm && (await A.flowMessage(fm.id));
  ok(!!detail?.events?.some((e) => e.type === 'queue.authenticated-message-queued'), 'mail-flow detail has event timeline');
  const other = admin.forAccount(user.accountId);
  const inbox2 = M.byRole(await M.loadMailboxes(other), 'inbox')!;
  const seen = (await M.listThreads(other, { inMailbox: inbox2.id }, 0, 20)).rows.find((r) => r.email.subject === subj);
  ok(!!seen, 'admin reads the mailbox of another account (read-only view)');
  ok(admin.accountId !== other.accountId, 'per-account view does not change the admin session');
  if (seen) await M.destroyEmails(user, [seen.email.id]);
  await A.revokeAppPassword(admin, meId, cred.id);
  ok(smtp(cred.secret) !== 'OK', 'revoked app password is refused');
}

// --- alias forwarding to arbitrary email addresses (x:MailingList)
{
  const name = `fwd${Date.now()}`;
  const domain = domains.find((d) => d.id === defaultDomainId)!.name;
  const address = `${name}@${domain}`;
  const ext = 'sink@192-0-2-1.nip.io';
  ok(A.parseRecipients('a@b.vn, bad;c@d.com\nc@d.com').list.length === 2 && A.parseRecipients('a@b.vn, bad').invalid[0] === 'bad', 'recipient list parser');
  const fid = await A.createForward(admin, { name, domainId: defaultDomainId!, recipients: [ME.toLowerCase(), ext], description: 'E2E' }, address);
  const fw = (await A.listForwards(admin)).find((f) => f.id === fid);
  ok(fw?.emailAddress === address && !!fw.recipients[ext], `forward created: ${address} → ${Object.keys(fw?.recipients || {}).join(', ')}`);
  try { await A.createForward(admin, { name: ME.split('@')[0], domainId: defaultDomainId!, recipients: [ext] }, ME); ok(false, 'forward on an existing mailbox address rejected'); }
  catch (e: any) { ok(/đã được dùng/.test(e.message), 'forward on an existing mailbox address rejected'); }
  const subj = `Forward ${Date.now()}`;
  execFileSync('python3', ['-c', `
import smtplib, sys
from email.message import EmailMessage
m = EmailMessage(); m["From"] = "Partner <partner@example.org>"; m["To"] = sys.argv[1]; m["Subject"] = sys.argv[2]; m.set_content("Hello, please forward.")
s = smtplib.SMTP("127.0.0.1", 25, timeout=15); s.ehlo("partner.example.org"); s.send_message(m, from_addr="partner@example.org", to_addrs=[sys.argv[1]]); s.quit()`, address, subj]);
  await sleep(3000);
  const bx = await M.loadMailboxes(user);
  const got = [...(await M.listThreads(user, { inMailbox: role('inbox').id }, 0, 20)).rows, ...(await M.listThreads(user, { inMailbox: M.byRole(bx, 'junk')!.id }, 0, 20)).rows].find((r) => r.email.subject === subj);
  ok(!!got, 'forward delivers to the local recipient');
  const q = await A.listQueue(admin, { to: ext });
  ok(q.some((m) => m.returnPath === 'partner@example.org'), 'forward queues a copy for the external recipient (original sender kept)');
  for (const m of q) for (let i = 0; i < 40; i++) { try { await A.cancelQueued(admin, m.id); break; } catch { await sleep(5000); } }
  if (got) await M.destroyEmails(user, [got.email.id]);
  await A.updateForward(admin, fid, { recipients: [ME.toLowerCase()] });
  ok(Object.keys((await A.listForwards(admin)).find((f) => f.id === fid)!.recipients).join() === ME.toLowerCase(), 'forward recipients updated');
  await A.deleteForward(admin, fid);
  ok(!(await A.listForwards(admin)).some((f) => f.id === fid), 'forward deleted');
}

// --- admin: domain lifecycle
const dom = 'e2e-test-domain-xyz.com';
const did = await A.createDomain(admin, dom);
let dd = await A.getDomain(admin, did);
console.log('       DKIM records right after create:', A.parseZone(dd!.dnsZoneFile!, dom).filter((r) => r.host.includes('_domainkey')).length);
for (let i = 0; i < 20 && (dd!.dnsZoneFile!.match(/_domainkey/g) || []).length < 2; i++) { await sleep(1000); dd = await A.getDomain(admin, did); }
const recs = A.parseZone(dd!.dnsZoneFile!, dom);
ok(recs.some((r) => r.type === 'MX' && r.level === 'required') && recs.filter((r) => r.host.includes('_domainkey')).length === 2, `DNS zone parsed (${recs.length} records, DKIM x2)`);
console.log('      ', recs.filter((r) => r.level === 'required').map((r) => `${r.type} ${r.host}`).join(' | '));
await A.updateDomain(admin, did, { aliases: { 'e2e-alias-xyz.net': true } });

// --- admin: account + alias + catch-all
const pw = A.generatePassword();
const aid = await A.createAccount(admin, { name: 'e2euser', domainId: did, description: 'E2E User', password: pw, quotaBytes: 1024 ** 3, admin: false, aliases: [{ name: 'info', domainId: did }] });
const acc = (await A.listAccounts(admin)).find((a) => a.id === aid)!;
ok(acc.emailAddress === `e2euser@${dom}` && acc.quotas.maxDiskQuota === 1024 ** 3 && Object.values(acc.aliases)[0]?.name === 'info', 'account created w/ quota + alias');
await A.updateDomain(admin, did, { catchAllAddress: acc.emailAddress });
const e2e = await Jmap.login(acc.emailAddress, pw);
ok(!!e2e.accountId, 'new account can log in');
// deliver through SMTP to alias, domain alias and catch-all via our own MTA
const net = await import('node:net');
const smtp = (rcpt: string) => new Promise<string>((res) => {
  const s = net.connect(25, '127.0.0.1');
  const steps = ['EHLO e2e.local', 'MAIL FROM:<e2e@example.org>', `RCPT TO:<${rcpt}>`, 'QUIT'];
  let out = '';
  s.on('data', (d) => { out += d; const n = steps.shift(); if (n) s.write(n + '\r\n'); });
  s.on('close', () => res(out));
});
ok(/250 2\.1\.5|250 .*[Oo][Kk]/.test((await smtp(`info@${dom}`)).split('\n').filter((l) => /^\d{3} /.test(l))[3] || ''), 'alias accepted at RCPT');
ok(/^250/m.test((await smtp(`e2euser@e2e-alias-xyz.net`)).split('\n').filter((l) => /^\d{3} /.test(l))[3] || ''), 'domain alias accepted at RCPT');
ok(/^250/m.test((await smtp(`random-nobody@${dom}`)).split('\n').filter((l) => /^\d{3} /.test(l))[3] || ''), 'catch-all accepted at RCPT');
await A.updateDomain(admin, did, { catchAllAddress: null });
const rej = (await smtp(`random-nobody@${dom}`)).split('\n').filter((l) => /^\d{3} /.test(l))[3] || '';
ok(/^5/.test(rej), `unknown rcpt rejected after catch-all off (${rej.trim()})`);

// password reset by admin
const pw2 = A.generatePassword();
await A.updateAccount(admin, aid, { password: pw2 });
ok(await Jmap.login(acc.emailAddress, pw2).then(() => true, () => false), 'admin password reset');
// self password change
const pw3 = A.generatePassword();
const e2b = await Jmap.login(acc.emailAddress, pw2);
await e2b.call('x:AccountPassword/set', { update: { singleton: { currentSecret: pw2, secret: pw3 } } });
ok(await Jmap.login(acc.emailAddress, pw3).then(() => true, () => false), 'self password change');

// --- automatic DNS (Cloudflare) with a bogus token: task must surface the provider error
const sid = await A.createCloudflareServer(admin, 'bogus-token-e2e', 'E2E Cloudflare');
ok((await A.listDnsServers(admin)).some((x) => x.id === sid && x['@type'] === 'Cloudflare'), 'Cloudflare DnsServer created');
await A.setDnsAutomatic(admin, did, sid, dom, ['tlsRpt']);
ok((await A.getDnsManagement(admin, did))['@type'] === 'Automatic', 'domain switched to automatic DNS');
let tasks: A.DnsTask[] = [];
for (let i = 0; i < 15; i++) { await sleep(1000); tasks = await A.listDnsTasks(admin, did); if (tasks.some((t) => t.status.failureReason)) break; }
ok(tasks.some((t) => /Failed to set DNS RRSet|API error|zone/i.test(t.status.failureReason || '')), `DNS task reports provider error (${(tasks[0]?.status.failureReason || 'none').slice(0, 60)}…)`);
await A.deleteTasks(admin, tasks.map((t) => t.id));
await A.setDnsManual(admin, did);
await A.deleteDnsServer(admin, sid);
ok((await A.getDnsManagement(admin, did))['@type'] === 'Manual' && !(await A.listDnsServers(admin)).some((x) => x.id === sid) && !(await A.listDnsTasks(admin, did)).length, 'back to manual, token + tasks removed');
// record key mapping
const keyed = recs.map((r) => A.recordKey(r));
ok(['mx', 'spf', 'dkim', 'dmarc', 'tlsRpt', 'srv'].every((k) => keyed.includes(k as A.PublishKey)), 'zone records map to publish keys');

// deleting domain with account must fail, then succeed
try { await A.deleteDomain(admin, did); ok(false, 'domain delete blocked while linked'); } catch (e: any) { ok(e.type === 'objectIsLinked', 'domain delete blocked while linked'); }
await A.deleteAccount(admin, aid);
await A.deleteDomain(admin, did);
ok(!(await A.listDomains(admin)).domains.some((d) => d.id === did), 'domain + DKIM deleted');

ac.abort();
await A.deleteAccount(admin, meId);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
