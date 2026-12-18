import type { Id, Jmap } from './jmap';
import { checkSet } from './jmap';

export interface Address {
  name?: string | null;
  email: string;
}

export interface Mailbox {
  id: Id;
  name: string;
  parentId: Id | null;
  role: string | null;
  sortOrder: number;
  totalEmails: number;
  unreadEmails: number;
  totalThreads: number;
  unreadThreads: number;
}

export interface Identity {
  id: Id;
  name: string;
  email: string;
  replyTo?: Address[] | null;
  mayDelete?: boolean;
}

export interface BodyPart {
  partId?: string;
  blobId?: Id;
  type: string;
  name?: string | null;
  size?: number;
  cid?: string | null;
  disposition?: string | null;
}

export interface Email {
  id: Id;
  threadId: Id;
  mailboxIds: Record<Id, boolean>;
  keywords: Record<string, boolean>;
  from: Address[] | null;
  to: Address[] | null;
  cc?: Address[] | null;
  bcc?: Address[] | null;
  replyTo?: Address[] | null;
  subject: string | null;
  preview?: string;
  receivedAt: string;
  sentAt?: string | null;
  hasAttachment?: boolean;
  messageId?: string[] | null;
  inReplyTo?: string[] | null;
  references?: string[] | null;
  htmlBody?: BodyPart[];
  textBody?: BodyPart[];
  attachments?: BodyPart[];
  bodyValues?: Record<string, { value: string }>;
}

/** One conversation row in the list. */
export interface ThreadRow {
  email: Email;
  emails: Pick<Email, 'id' | 'keywords' | 'mailboxIds' | 'from'>[];
  unread: boolean;
  flagged: boolean;
}

export const ROLE_INFO: Record<string, { label: string; icon: string; order: number }> = {
  inbox: { label: 'Hộp thư đến', icon: 'inbox', order: 0 },
  sent: { label: 'Đã gửi', icon: 'send', order: 2 },
  drafts: { label: 'Thư nháp', icon: 'draft', order: 3 },
  archive: { label: 'Lưu trữ', icon: 'archive', order: 4 },
  junk: { label: 'Thư rác', icon: 'report', order: 5 },
  trash: { label: 'Thùng rác', icon: 'delete', order: 6 },
};

export const mailboxLabel = (m: Mailbox) => (m.role && ROLE_INFO[m.role]?.label) || m.name;
export const mailboxIcon = (m: Mailbox) => (m.role && ROLE_INFO[m.role]?.icon) || 'folder';

export function sortMailboxes(list: Mailbox[]) {
  const ord = (m: Mailbox) => (m.role && ROLE_INFO[m.role] ? ROLE_INFO[m.role].order : 100);
  return [...list].sort((a, b) => ord(a) - ord(b) || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
}

export const byRole = (list: Mailbox[], role: string) => list.find((m) => m.role === role);

const LIST_PROPS = [
  'id', 'threadId', 'mailboxIds', 'keywords', 'from', 'to', 'subject', 'preview', 'receivedAt', 'hasAttachment',
];

const FULL_PROPS = [
  ...LIST_PROPS, 'cc', 'bcc', 'replyTo', 'sentAt', 'messageId', 'inReplyTo', 'references',
  'htmlBody', 'textBody', 'attachments', 'bodyValues',
];

export async function loadMailboxes(j: Jmap): Promise<Mailbox[]> {
  const [r] = await j.request([j.m('Mailbox/get', {}, 'a')]);
  return sortMailboxes(r.list);
}

const submissionAccount = (j: Jmap) => j.session.primaryAccounts['urn:ietf:params:jmap:submission'] ?? j.accountId;

export async function loadIdentities(j: Jmap): Promise<Identity[]> {
  const [r] = await j.request([['Identity/get', { accountId: submissionAccount(j) }, 'a']]);
  return r.list;
}

/** Identity/set (create/update/destroy); Stalwart only accepts addresses owned by the account (primary + aliases). */
export async function setIdentities(j: Jmap, args: { create?: Record<string, Partial<Identity>>; update?: Record<Id, Partial<Identity>>; destroy?: Id[] }) {
  const [r] = await j.request([['Identity/set', { accountId: submissionAccount(j), ...args }, 's']]);
  return checkSet(r);
}

/** Loads one page of conversations (latest email per thread + all thread members). */
export async function listThreads(j: Jmap, filter: object, position: number, limit = 50, scope?: (e: Email) => boolean) {
  const [q, g, t, all] = await j.request([
    j.m('Email/query', { filter, sort: [{ property: 'receivedAt', isAscending: false }], collapseThreads: true, position, limit, calculateTotal: true }, 'q'),
    j.m('Email/get', { '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' }, properties: LIST_PROPS }, 'g'),
    j.m('Thread/get', { '#ids': { resultOf: 'g', name: 'Email/get', path: '/list/*/threadId' } }, 't'),
    j.m('Email/get', { '#ids': { resultOf: 't', name: 'Thread/get', path: '/list/*/emailIds' }, properties: ['id', 'threadId', 'keywords', 'mailboxIds', 'from'] }, 'e'),
  ]);
  const byId = new Map<Id, Email>((all.list as Email[]).map((e) => [e.id, e]));
  const threads = new Map<Id, Id[]>((t.list as { id: Id; emailIds: Id[] }[]).map((x) => [x.id, x.emailIds]));
  const rows: ThreadRow[] = (g.list as Email[]).map((email) => {
    let emails = (threads.get(email.threadId) || [email.id]).map((id) => byId.get(id)!).filter(Boolean);
    if (scope) emails = emails.filter(scope);
    if (!emails.length) emails = [email];
    return {
      email,
      emails,
      unread: emails.some((e) => !e.keywords?.$seen),
      flagged: emails.some((e) => e.keywords?.$flagged),
    };
  });
  return { total: q.total as number, rows };
}

export async function loadThread(j: Jmap, threadId: Id): Promise<Email[]> {
  const [, e] = await j.request([
    j.m('Thread/get', { ids: [threadId] }, 't'),
    j.m('Email/get', { '#ids': { resultOf: 't', name: 'Thread/get', path: '/list/*/emailIds' }, properties: FULL_PROPS, fetchAllBodyValues: true, maxBodyValueBytes: 2_000_000 }, 'e'),
  ]);
  return e.list;
}

export async function loadEmail(j: Jmap, id: Id): Promise<Email | undefined> {
  const [e] = await j.request([j.m('Email/get', { ids: [id], properties: FULL_PROPS, fetchAllBodyValues: true }, 'e')]);
  return e.list[0];
}

export async function updateEmails(j: Jmap, patch: Record<string, unknown>, ids: Id[]) {
  if (!ids.length) return;
  const update = Object.fromEntries(ids.map((id) => [id, patch]));
  const [r] = await j.request([j.m('Email/set', { update }, 'u')]);
  checkSet(r);
}

export const setKeyword = (j: Jmap, ids: Id[], kw: string, on: boolean) =>
  updateEmails(j, { [`keywords/${kw}`]: on || null }, ids);

export async function moveEmails(j: Jmap, emails: Pick<Email, 'id' | 'mailboxIds'>[], to: Id, from?: Id) {
  const update: Record<Id, object> = {};
  for (const e of emails) {
    update[e.id] = from && e.mailboxIds[from] ? { [`mailboxIds/${from}`]: null, [`mailboxIds/${to}`]: true } : { mailboxIds: { [to]: true } };
  }
  const [r] = await j.request([j.m('Email/set', { update }, 'u')]);
  checkSet(r);
}

export async function destroyEmails(j: Jmap, ids: Id[]) {
  const [r] = await j.request([j.m('Email/set', { destroy: ids }, 'd')]);
  checkSet(r);
}

export interface OutgoingAttachment {
  blobId: Id;
  name: string;
  type: string;
  size: number;
}

export interface Outgoing {
  identity: Identity;
  to: Address[];
  cc: Address[];
  bcc: Address[];
  subject: string;
  body: string;
  attachments: OutgoingAttachment[];
  inReplyTo?: string[] | null;
  references?: string[] | null;
}

function draftObject(o: Outgoing, draftsId: Id) {
  return {
    mailboxIds: { [draftsId]: true },
    keywords: { $draft: true, $seen: true },
    from: [{ name: o.identity.name || null, email: o.identity.email }],
    ...(o.identity.replyTo?.length ? { replyTo: o.identity.replyTo } : {}),
    to: o.to,
    cc: o.cc,
    bcc: o.bcc,
    subject: o.subject,
    inReplyTo: o.inReplyTo?.length ? o.inReplyTo : null,
    references: o.references?.length ? o.references : null,
    bodyValues: { t: { value: o.body } },
    textBody: [{ partId: 't', type: 'text/plain' }],
    attachments: o.attachments.map((a) => ({ blobId: a.blobId, type: a.type, name: a.name, disposition: 'attachment' })),
  };
}

export async function saveDraft(j: Jmap, o: Outgoing, draftsId: Id, replaceId?: Id): Promise<Id> {
  const [r] = await j.request([
    j.m('Email/set', { create: { d: draftObject(o, draftsId) }, destroy: replaceId ? [replaceId] : undefined }, 's'),
  ]);
  checkSet(r);
  return r.created.d.id;
}

export async function sendEmail(j: Jmap, o: Outgoing, draftsId: Id, sentId: Id, replaceId?: Id) {
  const [e, s] = await j.request([
    j.m('Email/set', { create: { d: draftObject(o, draftsId) }, destroy: replaceId ? [replaceId] : undefined }, 'c'),
    j.m('EmailSubmission/set', {
      create: { s: { identityId: o.identity.id, emailId: '#d' } },
      onSuccessUpdateEmail: { '#s': { [`mailboxIds/${draftsId}`]: null, [`mailboxIds/${sentId}`]: true, 'keywords/$draft': null } },
    }, 'x'),
  ]);
  checkSet(e);
  checkSet(s);
}

/* ---------- formatting helpers ---------- */

export const addrName = (a?: Address | null) => (a ? a.name || a.email.split('@')[0] : '');
export const addrFull = (a: Address) => (a.name ? `${a.name} <${a.email}>` : a.email);

const EMAIL_RE = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]+$/;

export function parseAddresses(input: string): { list: Address[]; invalid: string[] } {
  const list: Address[] = [];
  const invalid: string[] = [];
  for (const raw of input.split(/[,;\n]/)) {
    const s = raw.trim();
    if (!s) continue;
    const m = s.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
    const email = (m ? m[2] : s).trim();
    const name = m ? m[1].trim() : '';
    if (EMAIL_RE.test(email)) list.push({ name: name || null, email });
    else invalid.push(s);
  }
  return { list, invalid };
}

const pad = (n: number) => String(n).padStart(2, '0');

export function shortDate(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.getFullYear() === now.getFullYear()) return `${d.getDate()} thg ${d.getMonth() + 1}`;
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}

export function longDate(iso: string) {
  const d = new Date(iso);
  return d.toLocaleString('vi-VN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function formatSize(n = 0) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function textToHtml(text: string) {
  const html = escapeHtml(text).replace(/\bhttps?:\/\/[^\s<>"']+/g, (u) => `<a href="${u}">${u}</a>`);
  return `<div style="white-space:pre-wrap">${html}</div>`;
}

export function htmlToText(html: string) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('style,script,head').forEach((n) => n.remove());
  doc.querySelectorAll('br').forEach((n) => n.replaceWith('\n'));
  doc.querySelectorAll('p,div,tr,li,h1,h2,h3,h4,blockquote').forEach((n) => n.append('\n'));
  return (doc.body.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
}

/** Plain-text body of an email (used for quoting in replies). */
export function plainBody(e: Email) {
  const val = (p: BodyPart) => (p.partId && e.bodyValues?.[p.partId]?.value) || '';
  const text = (e.textBody || []).filter((p) => p.type === 'text/plain').map(val).join('\n');
  if (text.trim()) return text;
  return htmlToText((e.htmlBody || []).map(val).join('\n'));
}

/** HTML body (or converted text) and whether it is real HTML. */
export function displayBody(e: Email): { html: string; isHtml: boolean } {
  const parts = e.htmlBody || [];
  const val = (p: BodyPart) => (p.partId && e.bodyValues?.[p.partId]?.value) || '';
  if (parts.some((p) => p.type === 'text/html')) {
    return { html: parts.map((p) => (p.type === 'text/html' ? val(p) : textToHtml(val(p)))).join(''), isHtml: true };
  }
  return { html: textToHtml((e.textBody || []).map(val).join('\n')), isHtml: false };
}

export function avatarColor(s: string) {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `hsl(${h} 45% 45%)`;
}
