import { checkSet, JmapError, type Id, type Jmap } from './jmap';

export interface Domain {
  id: Id;
  name: string;
  aliases: Record<string, boolean>;
  catchAllAddress: string | null;
  enable: boolean;
  dnsZoneFile?: string;
  dnsManagement?: DnsManagement;
}

export interface EmailAlias {
  name: string;
  domainId: Id;
  enable?: boolean;
  description?: string | null;
}

export interface Account {
  id: Id;
  '@type': string;
  name: string;
  domainId: Id;
  description: string | null;
  emailAddress: string;
  roles: { '@type': string };
  quotas: Record<string, number>;
  usedDiskQuota: number;
  aliases: Record<string, EmailAlias>;
}

const DOMAIN_PROPS = ['name', 'aliases', 'catchAllAddress', 'enable', 'dnsManagement'];
const ACCOUNT_PROPS = ['@type', 'name', 'domainId', 'description', 'emailAddress', 'roles', 'quotas', 'usedDiskQuota', 'aliases'];

export async function listDomains(j: Jmap): Promise<{ domains: Domain[]; defaultDomainId: Id | null }> {
  const [, g, s] = await j.request([
    ['x:Domain/query', {}, 'q'],
    ['x:Domain/get', { '#ids': { resultOf: 'q', name: 'x:Domain/query', path: '/ids' }, properties: DOMAIN_PROPS }, 'g'],
    ['x:SystemSettings/get', { ids: ['singleton'], properties: ['defaultDomainId'] }, 's'],
  ]);
  return {
    domains: (g.list as Domain[]).sort((a, b) => a.name.localeCompare(b.name)),
    defaultDomainId: s.list[0]?.defaultDomainId ?? null,
  };
}

export async function getDomain(j: Jmap, id: Id): Promise<Domain | undefined> {
  const r = await j.call('x:Domain/get', { ids: [id], properties: [...DOMAIN_PROPS, 'dnsZoneFile'] });
  return r.list[0];
}

export async function createDomain(j: Jmap, name: string, dns?: { serverId: Id; origin: string; publish: string[] }): Promise<Id> {
  const r = checkSet(await j.call('x:Domain/set', {
    create: {
      d: {
        name: name.trim().toLowerCase(),
        certificateManagement: { '@type': 'Manual' },
        dkimManagement: { '@type': 'Automatic' },
        dnsManagement: dns
          ? { '@type': 'Automatic', dnsServerId: dns.serverId, origin: dns.origin, publishRecords: Object.fromEntries(dns.publish.map((k) => [k, true])) }
          : { '@type': 'Manual' },
        subAddressing: { '@type': 'Enabled' },
      },
    },
  }));
  return r.created.d.id;
}

export async function updateDomain(j: Jmap, id: Id, patch: Partial<Domain>) {
  checkSet(await j.call('x:Domain/set', { update: { [id]: patch } }));
}

/** DKIM keys owned by the domain must be removed before the domain itself. */
export async function deleteDomain(j: Jmap, id: Id) {
  const [, d, r] = await j.request([
    ['x:DkimSignature/query', { filter: { domainId: id } }, 'q'],
    ['x:DkimSignature/set', { '#destroy': { resultOf: 'q', name: 'x:DkimSignature/query', path: '/ids' } }, 'k'],
    ['x:Domain/set', { destroy: [id] }, 'd'],
  ]);
  checkSet(d);
  checkSet(r);
}

export async function listAccounts(j: Jmap): Promise<Account[]> {
  const [, g] = await j.request([
    ['x:Account/query', {}, 'q'],
    ['x:Account/get', { '#ids': { resultOf: 'q', name: 'x:Account/query', path: '/ids' }, properties: ACCOUNT_PROPS }, 'g'],
  ]);
  return (g.list as Account[]).filter((a) => a['@type'] === 'User').sort((a, b) => a.emailAddress.localeCompare(b.emailAddress));
}

export interface AccountInput {
  name?: string;
  domainId?: Id;
  description?: string | null;
  password?: string;
  quotaBytes?: number | null;
  admin?: boolean;
  aliases?: EmailAlias[];
}

function accountPatch(a: AccountInput) {
  const p: Record<string, unknown> = {};
  if (a.name !== undefined) p.name = a.name.trim().toLowerCase();
  if (a.domainId !== undefined) p.domainId = a.domainId;
  if (a.description !== undefined) p.description = a.description || null;
  if (a.password) p.credentials = { '0': { '@type': 'Password', secret: a.password } };
  if (a.quotaBytes !== undefined) p.quotas = a.quotaBytes ? { maxDiskQuota: a.quotaBytes } : {};
  if (a.admin !== undefined) p.roles = { '@type': a.admin ? 'Admin' : 'User' };
  if (a.aliases !== undefined)
    p.aliases = Object.fromEntries(a.aliases.map((x, i) => [String(i), { name: x.name.trim().toLowerCase(), domainId: x.domainId, enable: x.enable ?? true, description: x.description ?? null }]));
  return p;
}

export async function createAccount(j: Jmap, a: AccountInput): Promise<Id> {
  const r = checkSet(await j.call('x:Account/set', { create: { a: { '@type': 'User', ...accountPatch(a) } } }));
  return r.created.a.id;
}

export async function updateAccount(j: Jmap, id: Id, a: AccountInput) {
  checkSet(await j.call('x:Account/set', { update: { [id]: accountPatch(a) } }));
}

export async function deleteAccount(j: Jmap, id: Id) {
  checkSet(await j.call('x:Account/set', { destroy: [id] }));
}

/** Makes `local@domain` an alias of the signed-in account so it may be used as a sender; fails if another mailbox owns it. */
export async function addSenderAlias(j: Jmap, ownEmail: string, local: string, domainId: Id): Promise<string> {
  const [{ domains }, accounts] = await Promise.all([listDomains(j), listAccounts(j)]);
  const dn = (id: Id) => domains.find((d) => d.id === id)?.name;
  const email = `${local.trim().toLowerCase()}@${dn(domainId)}`;
  const me = accounts.find((a) => a.emailAddress.toLowerCase() === ownEmail.toLowerCase());
  if (!me || !dn(domainId)) throw new Error('Không tìm thấy tài khoản hoặc tên miền');
  const owns = (a: Account) => a.emailAddress.toLowerCase() === email || Object.values(a.aliases || {}).some((x) => `${x.name}@${dn(x.domainId)}`.toLowerCase() === email);
  const owner = accounts.find(owns);
  if (owner && owner.id !== me.id) throw new Error(`${email} đang thuộc hộp thư ${owner.emailAddress}`);
  const aliases = Object.values(me.aliases || {}).map((x) => ({ ...x }));
  const existing = aliases.find((x) => `${x.name}@${dn(x.domainId)}`.toLowerCase() === email);
  if (me.emailAddress.toLowerCase() === email || (existing && existing.enable !== false)) return email;
  if (existing) existing.enable = true;
  else aliases.push({ name: local, domainId, enable: true });
  try {
    await updateAccount(j, me.id, { aliases });
  } catch (e) {
    throw /primaryKey/i.test(String((e as Error).message)) ? new Error(`${email} đã được dùng bởi một hộp thư khác`) : e;
  }
  return email;
}

export function generatePassword(len = 16) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const buf = crypto.getRandomValues(new Uint32Array(len));
  return Array.from(buf, (n) => chars[n % chars.length]).join('');
}

/* ---------- DNS zone ---------- */

export type DnsLevel = 'required' | 'recommended' | 'advanced';

export interface DnsRecord {
  name: string;
  host: string;
  type: string;
  value: string;
  level: DnsLevel;
}

export function parseZone(zone: string, domain: string): DnsRecord[] {
  const lines: string[] = [];
  let acc = '';
  for (const raw of zone.split('\n')) {
    const l = raw.trim();
    if (!l) continue;
    acc = acc ? `${acc} ${l}` : l;
    if ((acc.match(/\(/g) || []).length > (acc.match(/\)/g) || []).length) continue;
    lines.push(acc.replace(/[()]/g, ' '));
    acc = '';
  }
  const out: DnsRecord[] = [];
  for (const l of lines) {
    const m = l.match(/^(\S+)\s+IN\s+(\S+)\s+([\s\S]*)$/);
    if (!m) continue;
    const name = m[1].replace(/\.$/, '');
    const type = m[2].toUpperCase();
    let value = m[3].trim().replace(/\s+/g, ' ');
    if (type === 'TXT') value = [...value.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => x[1]).join('');
    value = value.replace(/\.$/, '');
    const host = name === domain ? '@' : name.endsWith('.' + domain) ? name.slice(0, -domain.length - 1) : name;
    let level: DnsLevel = 'recommended';
    if (type === 'MX' || name.includes('._domainkey.') || name.startsWith('_dmarc.') || (type === 'TXT' && name === domain && value.startsWith('v=spf1'))) level = 'required';
    else if (type === 'TLSA' || /(^|\.)_?mta-sts\./.test(name) || /(^|\.)_?ua-auto-config\./.test(name)) level = 'advanced';
    out.push({ name, host, type, value, level });
  }
  const order: DnsLevel[] = ['required', 'recommended', 'advanced'];
  return out.sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level));
}

const DNS_TYPES: Record<string, number> = { A: 1, CNAME: 5, MX: 15, TXT: 16, SRV: 33, TLSA: 52, CAA: 257 };

export type RecordStatus = 'ok' | 'missing' | 'different';

/** Looks up the public value of a record via DNS-over-HTTPS (Cloudflare resolver). */
const RESOLVERS = [
  (n: string, t: string) => `https://cloudflare-dns.com/dns-query?name=${n}&type=${t}`,
  (n: string, t: string) => `https://dns.google/resolve?name=${n}&type=${t}`,
];

export async function lookupRecord(name: string, type: string, resolver = 0): Promise<string[]> {
  const res = await fetch(RESOLVERS[resolver](encodeURIComponent(name), type), {
    headers: { Accept: 'application/dns-json' },
    cache: 'no-store',
  });
  const data = await res.json();
  return (data.Answer || [])
    .filter((a: any) => a.type === DNS_TYPES[type])
    .map((a: any) => String(a.data).replace(/"\s*"/g, '').replace(/"/g, '').replace(/\.$/, '').trim());
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').replace(/\.(\s|$)/g, '$1').trim();

export function compareRecord(r: DnsRecord, answers: string[]): RecordStatus {
  if (!answers.length) return 'missing';
  const want = norm(r.value);
  if (answers.some((a) => norm(a) === want)) return 'ok';
  if (r.name.includes('._domainkey.')) {
    const key = r.value.replace(/\s/g, '').split('p=')[1];
    return key && answers.some((a) => a.replace(/\s/g, '').includes(key)) ? 'ok' : 'different';
  }
  if (r.type === 'TXT') {
    const kind = want.split(/[;\s]/)[0];
    return answers.some((a) => norm(a).startsWith(kind)) ? 'different' : 'missing';
  }
  return 'different';
}

const RANK: Record<RecordStatus, number> = { missing: 0, different: 1, ok: 2 };

/** Checks a record against public DNS; a second resolver is consulted when the first one disagrees (stale cache). */
export async function inspectRecord(r: DnsRecord): Promise<{ status: RecordStatus; answers: string[] }> {
  let best: { status: RecordStatus; answers: string[] } | undefined;
  for (let i = 0; i < RESOLVERS.length && best?.status !== 'ok'; i++) {
    const answers = await lookupRecord(r.name, r.type, i).catch(() => null);
    if (!answers) continue;
    const status = compareRecord(r, answers);
    if (!best || RANK[status] > RANK[best.status]) best = { status, answers };
  }
  if (!best) throw new Error('Không truy vấn được DNS');
  return best;
}

export async function checkRecord(r: DnsRecord): Promise<RecordStatus> {
  return (await inspectRecord(r)).status;
}

/* ---------- Automatic DNS management (Cloudflare) ---------- */

export type PublishKey =
  | 'mx' | 'spf' | 'dkim' | 'dmarc' | 'tlsRpt' | 'srv' | 'mtaSts' | 'autoConfig' | 'autoConfigLegacy' | 'autoDiscover' | 'tlsa' | 'caa';

/** Which publishRecords key produces a record from the zone file. */
export function recordKey(r: DnsRecord): PublishKey | null {
  if (r.type === 'MX') return 'mx';
  if (r.type === 'TLSA') return 'tlsa';
  if (r.type === 'SRV') return 'srv';
  if (r.type === 'CAA') return 'caa';
  if (r.name.includes('._domainkey.')) return 'dkim';
  if (r.name.startsWith('_dmarc.')) return 'dmarc';
  if (r.name.startsWith('_smtp._tls.')) return 'tlsRpt';
  if (/^_?mta-sts\./.test(r.name)) return 'mtaSts';
  if (/^_?ua-auto-config\./.test(r.name)) return 'autoConfig';
  if (r.name.startsWith('autoconfig.')) return 'autoConfigLegacy';
  if (r.name.startsWith('autodiscover.')) return 'autoDiscover';
  if (r.type === 'TXT' && r.value.startsWith('v=spf1')) return 'spf';
  return null;
}

export interface DnsServer {
  id: Id;
  '@type': string;
  description: string;
}

export interface DnsManagement {
  '@type': 'Manual' | 'Automatic';
  dnsServerId?: Id;
  origin?: string | null;
  publishRecords?: Partial<Record<PublishKey, boolean>>;
}

export interface DnsTask {
  id: Id;
  domainId: Id;
  updateRecords: Partial<Record<PublishKey, boolean>>;
  status: { '@type': 'Pending' | 'Retry' | 'Failed' | 'Stalled'; failureReason?: string; attemptNumber?: number; due?: string };
}

export async function listDnsServers(j: Jmap): Promise<DnsServer[]> {
  const [, g] = await j.request([
    ['x:DnsServer/query', {}, 'q'],
    ['x:DnsServer/get', { '#ids': { resultOf: 'q', name: 'x:DnsServer/query', path: '/ids' }, properties: ['@type', 'description'] }, 'g'],
  ]);
  return g.list;
}

export async function getDnsManagement(j: Jmap, domainId: Id): Promise<DnsManagement> {
  const r = await j.call('x:Domain/get', { ids: [domainId], properties: ['dnsManagement'] });
  return r.list[0]?.dnsManagement || { '@type': 'Manual' };
}

export async function createCloudflareServer(j: Jmap, token: string, description: string): Promise<Id> {
  const r = checkSet(await j.call('x:DnsServer/set', {
    create: { s: { '@type': 'Cloudflare', description, secret: { '@type': 'Value', secret: token.trim() } } },
  }));
  return r.created.s.id;
}

export async function deleteDnsServer(j: Jmap, id: Id) {
  checkSet(await j.call('x:DnsServer/set', { destroy: [id] }));
}

export async function setDnsAutomatic(j: Jmap, domainId: Id, dnsServerId: Id, origin: string, publish: PublishKey[]) {
  await updateDomain(j, domainId, {
    dnsManagement: { '@type': 'Automatic', dnsServerId, origin, publishRecords: Object.fromEntries(publish.map((k) => [k, true])) },
  });
}

export async function setDnsManual(j: Jmap, domainId: Id) {
  await updateDomain(j, domainId, { dnsManagement: { '@type': 'Manual' } });
}

export async function listDnsTasks(j: Jmap, domainId?: Id): Promise<DnsTask[]> {
  const [, g] = await j.request([
    ['x:Task/query', {}, 'q'],
    ['x:Task/get', { '#ids': { resultOf: 'q', name: 'x:Task/query', path: '/ids' } }, 'g'],
  ]);
  return (g.list as any[]).filter((t) => t['@type'] === 'DnsManagement' && (!domainId || t.domainId === domainId));
}

export async function runDnsTask(j: Jmap, domainId: Id, keys: PublishKey[]) {
  checkSet(await j.call('x:Task/set', {
    create: { t: { '@type': 'DnsManagement', domainId, updateRecords: Object.fromEntries(keys.map((k) => [k, true])) } },
  }));
}

/** Asks Stalwart to publish `keys` and waits for the resulting task; returns the provider error, if any. */
export async function syncDnsAndWait(j: Jmap, domainId: Id, keys: PublishKey[], timeoutMs = 90_000): Promise<string | null> {
  const before = new Set((await listDnsTasks(j, domainId)).map((t) => t.id));
  await runDnsTask(j, domainId, keys);
  for (const end = Date.now() + timeoutMs; Date.now() < end; ) {
    await new Promise((r) => setTimeout(r, 2500));
    const tasks = (await listDnsTasks(j, domainId)).filter((t) => !before.has(t.id));
    const failed = tasks.find((t) => t.status['@type'] === 'Failed' || t.status.failureReason);
    if (failed) return failed.status.failureReason || 'Cloudflare từ chối yêu cầu';
    if (!tasks.length) return null;
  }
  return 'Quá thời gian chờ Stalwart đồng bộ DNS';
}

export async function deleteTasks(j: Jmap, ids: Id[]) {
  if (ids.length) checkSet(await j.call('x:Task/set', { destroy: ids }));
}

/** Verifies a Cloudflare API token and finds the zone that contains `domain` (via the gateway's read-only proxy). */
export async function verifyCloudflare(token: string, domain: string): Promise<{ zone: string; zoneId: string }> {
  const h = { Authorization: `Bearer ${token.trim()}`, 'X-MC': '1' };
  const get = async (path: string) => (await fetch(`/cfapi/${path}`, { headers: h })).json().catch(() => null);
  const msg = (r: any) => r?.errors?.[0]?.message as string | undefined;
  let zone: { id: string; name: string; account?: { id: string } } | undefined;
  const labels = domain.split('.');
  for (let i = 0; i < labels.length - 1 && !zone; i++) {
    const z = await get(`zones?name=${encodeURIComponent(labels.slice(i).join('.'))}`);
    if (!z?.success) {
      const u = await get('user/tokens/verify');
      throw new Error(u?.success ? 'Token thiếu quyền Zone → Zone → Read' : `Token không hợp lệ: ${msg(z) || msg(u) || 'đã bị thu hồi'}`);
    }
    zone = z.result?.[0];
  }
  if (!zone) throw new Error(`Token không có quyền với zone chứa ${domain} (hoặc zone chưa có trên Cloudflare)`);
  // User tokens verify at /user/tokens/verify; account-owned tokens (cfat_…) only at /accounts/{id}/tokens/verify.
  let v = await get('user/tokens/verify');
  if (!v?.success && zone.account?.id) v = await get(`accounts/${zone.account.id}/tokens/verify`);
  if (!v?.success || v.result?.status !== 'active') throw new Error(`Token không hợp lệ: ${msg(v) || 'đã bị thu hồi'}`);
  return { zone: zone.name, zoneId: zone.id };
}

/* ---------- SMTP mailboxes: app passwords, outbound queue, mail-flow log ---------- */

export interface AppPassword {
  id: Id;
  description: string;
  createdAt: string;
  expiresAt: string | null;
  permissions: { '@type': 'Inherit' | 'Replace' | 'Merge' | 'Disable'; permissions?: Record<string, boolean> };
  allowedIps: Record<string, boolean>;
}

/** Permissions of an SMTP-only credential: sign in + submit mail (IMAP/POP3/JMAP are refused). */
export const SMTP_ONLY = { authenticate: true, emailSend: true };
export const isSmtpOnly = (p: AppPassword) => p.permissions['@type'] === 'Replace' && !!p.permissions.permissions?.emailSend && !p.permissions.permissions?.imapAuthenticate;

export async function listAppPasswords(j: Jmap, accountId: Id): Promise<AppPassword[]> {
  const [, g] = await j.request([
    ['x:AppPassword/query', { accountId }, 'q'],
    ['x:AppPassword/get', { accountId, '#ids': { resultOf: 'q', name: 'x:AppPassword/query', path: '/ids' } }, 'g'],
  ]);
  return (g.list as AppPassword[]).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export interface AppPasswordInput {
  description: string;
  smtpOnly: boolean;
  expiresAt?: string | null;
  allowedIps?: string[];
}

/** Creates an app password for `accountId`; the secret is returned only once. */
export async function createAppPassword(j: Jmap, accountId: Id, a: AppPasswordInput): Promise<{ id: Id; secret: string }> {
  const r = checkSet(await j.call('x:AppPassword/set', {
    accountId,
    create: { n: {
      description: a.description.trim() || 'SMTP',
      permissions: a.smtpOnly ? { '@type': 'Replace', permissions: SMTP_ONLY } : { '@type': 'Inherit' },
      expiresAt: a.expiresAt || null,
      allowedIps: Object.fromEntries((a.allowedIps || []).map((ip) => [ip, true])),
    } },
  }));
  return r.created.n;
}

export async function revokeAppPassword(j: Jmap, accountId: Id, id: Id) {
  checkSet(await j.call('x:AppPassword/set', { accountId, destroy: [id] }));
}

export type RecipientStatus =
  | { '@type': 'Scheduled' }
  | { '@type': 'Completed'; responseHostname?: string; responseMessage?: string }
  | { '@type': 'TemporaryFailure' | 'PermanentFailure'; errorType?: string; errorMessage?: string | null; responseHostname?: string | null; responseCode?: number | null; responseMessage?: string | null };

export interface QueuedMessage {
  id: Id;
  createdAt: string;
  nextRetry: string | null;
  returnPath: string;
  size: number;
  receivedFromIp?: string;
  receivedViaPort?: number;
  recipients: Record<string, { retryCount: number; retryDue: string; queueName: string; status: RecipientStatus; expires?: { expiresAt?: string } }>;
}

export async function listQueue(j: Jmap, filter: Record<string, unknown> = {}): Promise<QueuedMessage[]> {
  const [, g] = await j.request([
    ['x:QueuedMessage/query', { filter, limit: 200 }, 'q'],
    ['x:QueuedMessage/get', { '#ids': { resultOf: 'q', name: 'x:QueuedMessage/query', path: '/ids' } }, 'g'],
  ]);
  return (g.list as QueuedMessage[]).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Retries every recipient now; permanently failed recipients are reset to Scheduled first (two updates, as Stalwart requires). */
export async function retryQueued(j: Jmap, m: QueuedMessage) {
  const failed = Object.entries(m.recipients).filter(([, r]) => r.status['@type'] === 'PermanentFailure').map(([a]) => a);
  if (failed.length)
    await queueSet(j, { update: { [m.id]: Object.fromEntries(failed.map((a) => [`recipients/${a}/status`, { '@type': 'Scheduled' }])) } });
  await queueSet(j, { update: { [m.id]: { nextRetry: new Date().toISOString().replace(/\.\d+Z$/, 'Z') } } });
}

/** Cancels delivery to one recipient, or the whole message when `rcpt` is omitted. */
export async function cancelQueued(j: Jmap, id: Id, rcpt?: string) {
  await queueSet(j, rcpt ? { update: { [id]: { [`recipients/${rcpt}`]: null } } } : { destroy: [id] });
}

/** QueuedMessage/set; a message locked by an in-flight delivery attempt gets a clear, retryable error. */
async function queueSet(j: Jmap, args: Record<string, unknown>) {
  try {
    checkSet(await j.call('x:QueuedMessage/set', args));
  } catch (e) {
    if (/being delivered/i.test((e as Error).message)) throw new Error('Thư đang trong lượt gửi, hãy thử lại sau ít giây');
    throw e;
  }
}

export type FlowStatus = 'queued' | 'deferred' | 'delivered' | 'partial' | 'failed' | 'rejected';
export interface FlowMessage {
  id: string;
  created: string;
  updated: string;
  direction: 'in' | 'out' | 'dsn' | 'auto' | 'report';
  from: string | null;
  account: string | null;
  remoteIp: string | null;
  listener: string | null;
  size: number | null;
  messageId: string | null;
  status: FlowStatus;
  rcpts: { rcpt: string; status: string; detail: string | null; updated: string }[];
  events?: { ts: string; type: string; data: Record<string, unknown> }[];
}
export interface FlowQuery {
  direction?: string;
  addr?: string[];
  q?: string;
  status?: string;
  before?: string;
  limit?: number;
}

async function flow(path: string) {
  const r = await fetch(`/flowapi/${path}`, { headers: { 'X-MC': '1' }, cache: 'no-store' });
  if (!r.ok) throw new Error(`Nhật ký thư không khả dụng (${r.status})`);
  return r.json();
}

const flowQs = (q: FlowQuery & { days?: number }) =>
  new URLSearchParams(Object.entries({ ...q, addr: q.addr?.join(',') }).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)])).toString();

export const flowMessages = async (q: FlowQuery): Promise<FlowMessage[]> => (await flow(`messages?${flowQs(q)}`)).list;
export const flowMessage = (id: string): Promise<FlowMessage> => flow(`messages/${encodeURIComponent(id)}`);
export const flowStats = (addr?: string[], days = 7): Promise<{ total: number; byDirection: Record<string, number>; byStatus: Record<string, number> }> =>
  flow(`stats?${flowQs({ addr, days })}`);

/** Every address that identifies an account in the mail-flow log: login name, primary address and enabled aliases. */
export function accountAddrs(a: Account, domains: Domain[]): string[] {
  const dn = (id: Id) => domains.find((d) => d.id === id)?.name;
  return [a.name, a.emailAddress, ...Object.values(a.aliases || {}).filter((x) => x.enable !== false).map((x) => `${x.name}@${dn(x.domainId)}`)]
    .filter((x): x is string => !!x && !x.endsWith('@undefined')).map((x) => x.toLowerCase());
}


/* ---------- Server monitor (sysmon) ---------- */

export interface SysOverview {
  hostname: string;
  uptime: number;
  processes: number;
  interval: number;
  cpu: { percent: number; cores: number; load: number[] };
  memory: { total: number; used: number; available: number; cached: number; swapTotal: number; swapUsed: number };
  disks: { mount: string; fs: string; total: number; used: number; free: number }[];
  history: { t: number; cpu: number; mem: number }[];
  services: { unit: string; label: string; active: boolean; memory: number; cpuSeconds: number }[];
}
export interface SysProcess {
  pid: number;
  ppid: number;
  name: string;
  cmd: string;
  user: string;
  state: string;
  threads: number;
  rss: number;
  unit: string;
  start: number;
  cpu: number;
  memPct: number;
  kernel: boolean;
  /** Why the process cannot be signalled (mail system, monitor, OS core), or null. */
  protected: string | null;
}

async function sys(path: string, init?: RequestInit) {
  const r = await fetch(`/sysapi/${path}`, { ...init, redirect: 'manual', headers: { 'X-MC': '1', ...(init?.body ? { 'Content-Type': 'application/json' } : {}) }, cache: 'no-store' });
  // An expired Google session answers with a redirect / login page instead of JSON.
  if (r.type === 'opaqueredirect' || r.status === 401) throw new JmapError('unauthorized', 'Phiên đăng nhập đã hết hạn');
  const body = (r.headers.get('content-type') || '').includes('json') ? await r.json().catch(() => null) : null;
  if (!r.ok || !body) throw new Error(body?.error || `Giám sát máy chủ không khả dụng (${r.status})`);
  return body;
}

export const sysOverview = (): Promise<SysOverview> => sys('overview');
export const sysProcesses = async (): Promise<SysProcess[]> => (await sys('processes')).list;
/** Sends SIGTERM/SIGKILL; `start` (process start time) guards against PID reuse. */
export const sysSignal = (p: Pick<SysProcess, 'pid' | 'start'>, signal: 'TERM' | 'KILL'): Promise<{ ok: boolean; alive: boolean }> =>
  sys(`processes/${p.pid}/signal`, { method: 'POST', body: JSON.stringify({ signal, start: p.start }) });

/* ---------- Forwarding addresses (x:MailingList): an address on our domains delivered to any email addresses ---------- */

export interface Forward {
  id: Id;
  name: string;
  domainId: Id;
  emailAddress: string;
  description: string | null;
  recipients: Record<string, boolean>;
  aliases: Record<string, EmailAlias>;
}

const FWD_EMAIL = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[a-z]{2,}$/i;

/** Splits and validates a recipient list (comma / semicolon / newline separated); Stalwart itself accepts any string. */
export function parseRecipients(input: string): { list: string[]; invalid: string[] } {
  const items = input.split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  return { list: [...new Set(items.filter((s) => FWD_EMAIL.test(s)))], invalid: items.filter((s) => !FWD_EMAIL.test(s)) };
}

export async function listForwards(j: Jmap): Promise<Forward[]> {
  const [, g] = await j.request([
    ['x:MailingList/query', {}, 'q'],
    ['x:MailingList/get', { '#ids': { resultOf: 'q', name: 'x:MailingList/query', path: '/ids' } }, 'g'],
  ]);
  return (g.list as Forward[]).sort((a, b) => a.emailAddress.localeCompare(b.emailAddress));
}

function forwardError(e: unknown, address: string): Error {
  const err = e as JmapError;
  return err?.type === 'primaryKeyViolation' || /primaryKey/i.test(err?.message || '')
    ? new Error(`${address} đã được dùng cho một hộp thư, bí danh hoặc chuyển tiếp khác`)
    : (e as Error);
}

export async function createForward(j: Jmap, f: { name: string; domainId: Id; recipients: string[]; description?: string | null }, address: string): Promise<Id> {
  try {
    const r = checkSet(await j.call('x:MailingList/set', { create: { f: {
      name: f.name.trim().toLowerCase(), domainId: f.domainId, description: f.description || null, aliases: {},
      recipients: Object.fromEntries(f.recipients.map((x) => [x, true])),
    } } }));
    return r.created.f.id;
  } catch (e) {
    throw forwardError(e, address);
  }
}

export async function updateForward(j: Jmap, id: Id, patch: { recipients?: string[]; description?: string | null }) {
  const p: Record<string, unknown> = {};
  if (patch.recipients) p.recipients = Object.fromEntries(patch.recipients.map((x) => [x, true]));
  if (patch.description !== undefined) p.description = patch.description || null;
  checkSet(await j.call('x:MailingList/set', { update: { [id]: p } }));
}

export async function deleteForward(j: Jmap, id: Id) {
  checkSet(await j.call('x:MailingList/set', { destroy: [id] }));
}
