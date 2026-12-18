import { css, html, LitElement, nothing, type PropertyValues } from 'lit';
import {
  accountAddrs, createAccount, createAppPassword, flowStats, generatePassword, isSmtpOnly, listAccounts, listAppPasswords, listDomains,
  revokeAppPassword, type Account, type AppPassword, type Domain,
} from '../admin';
import type { Jmap } from '../jmap';
import {
  addrFull, addrName, avatarColor, formatSize, listThreads, loadMailboxes, loadThread, longDate, mailboxIcon, mailboxLabel, shortDate,
  type Email, type Mailbox, type ThreadRow,
} from '../mail';
import { go, href, store } from '../store';
import { confirmDialog, copyText, icon, shared, toast, toastError } from '../ui';
import './mail-flow';
import './mail-reader';

const HOST = location.hostname;
const GB = 1024 ** 3;

const smtpEnv = (user: string, secret = '<mật khẩu SMTP>') =>
  `SMTP_HOST=${HOST}\nSMTP_PORT=587\nSMTP_SECURE=false   # STARTTLS (hoặc 465 + SMTP_SECURE=true)\nSMTP_USER=${user}\nSMTP_PASS=${secret}\nSMTP_FROM=${user}`;

/** Shows a newly created SMTP credential once (it cannot be retrieved again). */
async function revealSecret(user: string, secret: string, description: string) {
  await confirmDialog(`Mật khẩu SMTP · ${description}`, html`
    <style>.sec{display:flex;gap:8px;align-items:center;padding:12px 16px;border-radius:12px;background:var(--md-sys-color-surface-container);margin:8px 0 12px}.sec code{flex:1;font-size:15px;word-break:break-all}pre{margin:0;padding:12px 16px;border-radius:12px;background:var(--md-sys-color-surface-container);font-size:12.5px;white-space:pre-wrap;word-break:break-all}.warn{display:flex;gap:8px;color:var(--md-sys-color-error);font-size:13px;margin-bottom:12px}</style>
    <div class="warn">${icon('warning')}<span>Mật khẩu chỉ hiển thị <b>một lần</b>. Hãy sao chép và lưu vào hệ thống sẽ gửi thư ngay bây giờ.</span></div>
    <div class="sec"><code>${secret}</code><md-icon-button title="Sao chép mật khẩu" @click=${() => copyText(secret)}><md-icon>content_copy</md-icon></md-icon-button></div>
    <div class="row" style="margin-bottom:6px"><b style="font-size:13px">Cấu hình mẫu (.env)</b><span class="spacer"></span><md-text-button @click=${() => copyText(smtpEnv(user, secret))}><md-icon slot="icon">content_copy</md-icon>Sao chép</md-text-button></div>
    <pre>${smtpEnv(user, secret)}</pre>`, 'Đã lưu mật khẩu', false);
}

/** Dialog: new SMTP credential (description, scope, allowed IPs, expiry). */
async function credentialDialog(account: Account): Promise<boolean> {
  let input = { description: '', smtpOnly: true, ips: '', days: '' };
  const ok = await confirmDialog(`Tạo mật khẩu SMTP cho ${account.emailAddress}`, html`
    <div class="form" @input=${(e: any) => { const t = e.target; if (t?.name) input = { ...input, [t.name]: t.type === 'checkbox' || t.localName === 'md-switch' ? t.selected ?? t.checked : t.value }; }}>
      <md-outlined-text-field name="description" label="Dùng cho" placeholder="Website, CRM, máy chủ ứng dụng…" required></md-outlined-text-field>
      <label class="row" style="font-size:14px;gap:12px"><md-switch name="smtpOnly" selected @change=${(e: any) => (input.smtpOnly = e.target.selected)}></md-switch>
        <span>Chỉ cho phép gửi thư (SMTP)<br /><span class="muted" style="font-size:12px">Tắt để dùng được cả IMAP/POP3 đọc thư</span></span></label>
      <md-outlined-text-field name="ips" label="Giới hạn IP (tuỳ chọn)" placeholder="203.0.113.10, 198.51.100.0/24" supporting-text="Để trống = cho phép mọi IP"></md-outlined-text-field>
      <md-outlined-text-field name="days" type="number" min="1" label="Hết hạn sau (ngày, tuỳ chọn)" supporting-text="Để trống = không hết hạn"></md-outlined-text-field>
    </div>`, 'Tạo');
  if (!ok) return false;
  const ips = input.ips.split(/[\s,;]+/).filter(Boolean).map((ip) => (ip.includes('/') ? ip : `${ip}/${ip.includes(':') ? 128 : 32}`));
  const bad = ips.filter((ip) => !/^[0-9a-f.:]+\/\d{1,3}$/i.test(ip));
  if (bad.length) return toast(`IP không hợp lệ: ${bad.join(', ')}`), false;
  const days = Number(input.days);
  try {
    const description = input.description.trim() || 'SMTP';
    const r = await createAppPassword(store.jmap!, account.id, {
      description, smtpOnly: input.smtpOnly, allowedIps: ips,
      expiresAt: days > 0 ? new Date(Date.now() + days * 86400e3).toISOString().replace(/\.\d+Z$/, 'Z') : null,
    });
    await revealSecret(account.emailAddress, r.secret, description);
    return true;
  } catch (e) {
    toastError(e);
    return false;
  }
}

/** Read-only view of another account's mailboxes (opening a message does not mark it read). */
class MailboxViewer extends LitElement {
  static properties = { accountId: {}, boxes: { state: true }, box: { state: true }, rows: { state: true }, total: { state: true }, page: { state: true }, thread: { state: true }, loading: { state: true } };
  accountId = '';
  boxes: Mailbox[] = [];
  box = '';
  rows: ThreadRow[] = [];
  total = 0;
  page = 0;
  thread?: Email[];
  loading = false;
  private j?: Jmap;

  static styles = [
    shared,
    css`
      .boxes { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
      .boxes button { display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 12px; border-radius: 8px; border: 1px solid var(--border-subtle); background: none; color: var(--md-sys-color-on-surface-variant); font: 500 13px var(--md-ref-typeface-brand); cursor: pointer; }
      .boxes button[on] { background: var(--md-sys-color-secondary-container); color: var(--md-sys-color-on-secondary-container); border-color: transparent; }
      .boxes .icon { font-size: 18px; }
      .r { display: flex; align-items: center; gap: 12px; padding: 10px 12px; border-top: 1px solid var(--border-subtle); cursor: pointer; font-size: 14px; }
      .r:hover { background: var(--md-sys-color-surface-container-low); }
      .r.unread { font-weight: 700; }
      .r .from { width: 200px; flex-shrink: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .r .subj { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .r .pv { font-weight: 400; color: var(--md-sys-color-on-surface-variant); }
      .r .d { font-size: 12px; color: var(--md-sys-color-on-surface-variant); white-space: nowrap; }
      .pager { display: flex; align-items: center; justify-content: flex-end; gap: 4px; font-size: 12px; color: var(--md-sys-color-on-surface-variant); padding-top: 8px; }
      .msg { border-top: 1px solid var(--border-subtle); padding: 12px 0; }
      .head { display: flex; gap: 12px; align-items: flex-start; margin-bottom: 8px; }
      .av { width: 36px; height: 36px; border-radius: 50%; display: grid; place-items: center; color: #fff; font: 500 15px var(--md-ref-typeface-brand); flex-shrink: 0; }
      .meta { font-size: 12px; color: var(--md-sys-color-on-surface-variant); }
      .atts { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
      .att { display: inline-flex; align-items: center; gap: 6px; padding: 6px 10px; border-radius: 8px; border: 1px solid var(--border-subtle); background: none; color: inherit; font: 13px var(--md-ref-typeface-plain); cursor: pointer; }
      @media (max-width: 700px) { .r .from { width: 110px; } }
    `,
  ];

  protected willUpdate(ch: PropertyValues) {
    if (ch.has('accountId') && this.accountId) {
      this.j = store.jmap!.forAccount(this.accountId);
      this.thread = undefined;
      loadMailboxes(this.j).then((b) => {
        this.boxes = b;
        this.box = b.find((x) => x.role === 'inbox')?.id || b[0]?.id || '';
        this.load();
      }, toastError);
    }
  }

  private async load() {
    if (!this.j || !this.box) return;
    this.loading = true;
    try {
      const r = await listThreads(this.j, { inMailbox: this.box }, this.page * 25, 25, (e) => !!e.mailboxIds[this.box]);
      Object.assign(this, { rows: r.rows, total: r.total });
    } catch (e) {
      toastError(e);
    } finally {
      this.loading = false;
    }
  }

  private async open(r: ThreadRow) {
    try {
      this.thread = (await loadThread(this.j!, r.email.threadId)).sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
    } catch (e) {
      toastError(e);
    }
  }

  private async download(blobId: string, name: string, type: string) {
    try {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await this.j!.download(blobId, name, type));
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    } catch (e) {
      toastError(e);
    }
  }

  render() {
    if (this.thread) {
      return html`<div class="row" style="margin-bottom:8px"><md-icon-button title="Quay lại" @click=${() => (this.thread = undefined)}><md-icon>arrow_back</md-icon></md-icon-button>
          <h2 style="margin:0;font-size:18px">${this.thread[0]?.subject || '(không có tiêu đề)'}</h2></div>
        ${this.thread.map((e) => {
          const from = e.from?.[0];
          const atts = (e.attachments || []).filter((p) => p.blobId && !(p.cid && p.disposition === 'inline'));
          return html`<div class="msg">
            <div class="head"><div class="av" style="background:${avatarColor(addrName(from) || '?')}">${(addrName(from) || '?')[0].toUpperCase()}</div>
              <div style="flex:1;min-width:0"><b>${from ? addrFull(from) : '(không rõ)'}</b>
                <div class="meta">tới ${(e.to || []).map(addrFull).join(', ') || '—'}${e.cc?.length ? ` · cc ${e.cc.map(addrFull).join(', ')}` : ''}</div></div>
              <span class="meta">${longDate(e.receivedAt)}</span></div>
            <mail-body .email=${e} .jmap=${this.j}></mail-body>
            ${atts.length ? html`<div class="atts">${atts.map((p) => html`<button class="att" @click=${() => this.download(p.blobId!, p.name || 'file', p.type)}>${icon('attach_file')}${p.name || 'tệp'} · ${formatSize(p.size)}</button>`)}</div>` : nothing}
          </div>`;
        })}`;
    }
    const from = this.page * 25;
    return html`<div class="boxes">${this.boxes.map((b) => html`<button ?on=${b.id === this.box} @click=${() => { this.box = b.id; this.page = 0; this.load(); }}>
        ${icon(mailboxIcon(b))}${mailboxLabel(b)}${b.totalEmails ? html` <span>${b.totalEmails}</span>` : nothing}</button>`)}</div>
      ${this.loading && !this.rows.length ? html`<md-linear-progress indeterminate></md-linear-progress>` : nothing}
      ${!this.loading && !this.rows.length ? html`<div class="empty">${icon('inbox')}Thư mục trống</div>` : nothing}
      ${this.rows.map((r) => html`<div class="r ${r.unread ? 'unread' : ''}" @click=${() => this.open(r)}>
        <span class="from">${addrName(r.email.from?.[0]) || '(không rõ)'}${r.emails.length > 1 ? html` <span class="pv">${r.emails.length}</span>` : nothing}</span>
        <span class="subj">${r.email.subject || '(không có tiêu đề)'} <span class="pv">– ${r.email.preview || ''}</span></span>
        ${r.email.hasAttachment ? icon('attach_file') : nothing}<span class="d">${shortDate(r.email.receivedAt)}</span></div>`)}
      ${this.total > 25
        ? html`<div class="pager">${from + 1}–${Math.min(from + 25, this.total)} trong ${this.total}
            <md-icon-button ?disabled=${!this.page} @click=${() => { this.page--; this.load(); }}><md-icon>chevron_left</md-icon></md-icon-button>
            <md-icon-button ?disabled=${from + 25 >= this.total} @click=${() => { this.page++; this.load(); }}><md-icon>chevron_right</md-icon></md-icon-button></div>`
        : nothing}`;
  }
}
customElements.define('mailbox-viewer', MailboxViewer);

class AdminSmtp extends LitElement {
  static properties = {
    accountId: {}, accounts: { state: true }, domains: { state: true }, defaultId: { state: true }, creds: { state: true },
    stats: { state: true }, loading: { state: true }, creating: { state: true }, tab: { state: true }, logDir: { state: true }, queued: { state: true },
  };
  accountId?: string;
  accounts: Account[] = [];
  domains: Domain[] = [];
  defaultId: string | null = null;
  creds: Record<string, AppPassword[]> = {};
  stats: Record<string, { out: number; in: number; bad: number }> = {};
  loading = true;
  creating = false;
  tab: 'smtp' | 'mail' | 'log' | 'queue' = 'smtp';
  logDir = '';
  queued = 0;

  static styles = [
    shared,
    css`
      tr.link { cursor: pointer; }
      tr.link:hover td { background: var(--md-sys-color-surface-container); }
      .sub { font-size: 12px; color: var(--md-sys-color-on-surface-variant); }
      .num { font: 400 15px var(--md-ref-typeface-brand); }
      .num.bad { color: var(--md-sys-color-error); }
      .conn { display: grid; grid-template-columns: 150px 1fr auto; gap: 6px 16px; align-items: center; font-size: 14px; }
      .conn code { font-size: 13.5px; }
      .tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--border-subtle); margin: -4px 0 16px; overflow-x: auto; }
      .tabs button { border: 0; background: none; padding: 12px 16px; font: 500 14px var(--md-ref-typeface-brand); color: var(--md-sys-color-on-surface-variant); cursor: pointer; border-bottom: 3px solid transparent; white-space: nowrap; display: inline-flex; gap: 8px; align-items: center; }
      .tabs button[on] { color: var(--md-sys-color-primary); border-bottom-color: var(--md-sys-color-primary); }
      .tabs .icon { font-size: 18px; }
      .seg { display: flex; gap: 8px; margin-bottom: 12px; flex-wrap: wrap; }
      .seg button { height: 32px; padding: 0 14px; border-radius: 8px; border: 1px solid var(--border-subtle); background: none; color: var(--md-sys-color-on-surface-variant); font: 500 13px var(--md-ref-typeface-brand); cursor: pointer; }
      .seg button[on] { background: var(--md-sys-color-secondary-container); color: var(--md-sys-color-on-secondary-container); border-color: transparent; }
      .addr-row { display: flex; gap: 8px; align-items: center; }
      .addr-row md-outlined-text-field { flex: 1.2; }
      .addr-row md-outlined-select { flex: 1; min-width: 0; }
      .hero { display: flex; gap: 16px; align-items: center; }
      .hero .av { width: 48px; height: 48px; border-radius: 50%; display: grid; place-items: center; color: #fff; font: 500 20px var(--md-ref-typeface-brand); }
      @media (max-width: 700px) { .conn { grid-template-columns: 1fr auto; } .conn > .muted { grid-column: 1 / -1; margin-top: 6px; } }
    `,
  ];

  protected willUpdate(ch: PropertyValues) {
    if (ch.has('accountId') || !this.hasUpdated) {
      this.tab = 'smtp';
      this.load();
    }
  }

  private get account() {
    return this.accounts.find((a) => a.id === this.accountId);
  }

  private async load() {
    this.loading = true;
    try {
      const j = store.jmap!;
      const [{ domains, defaultDomainId }, accounts] = await Promise.all([listDomains(j), listAccounts(j)]);
      Object.assign(this, { domains, defaultId: defaultDomainId, accounts });
      const ids = this.accountId ? [this.accountId] : accounts.map((a) => a.id);
      const creds = await Promise.all(ids.map((id) => listAppPasswords(j, id).catch(() => [])));
      this.creds = { ...this.creds, ...Object.fromEntries(ids.map((id, i) => [id, creds[i]])) };
      const list = this.accountId ? accounts.filter((a) => a.id === this.accountId) : accounts;
      const stats = await Promise.all(list.map((a) => flowStats(accountAddrs(a, domains), 7).catch(() => null)));
      this.stats = Object.fromEntries(list.map((a, i) => {
        const s = stats[i];
        return [a.id, { out: s?.byDirection.out ?? 0, in: s?.byDirection.in ?? 0, bad: (s?.byStatus.failed ?? 0) + (s?.byStatus.partial ?? 0) + (s?.byStatus.deferred ?? 0) }];
      }));
    } catch (e) {
      toastError(e);
    } finally {
      this.loading = false;
    }
  }

  private async create(e: SubmitEvent) {
    e.preventDefault();
    const f = new FormData(e.target as HTMLFormElement);
    const name = String(f.get('name') || '').trim().toLowerCase();
    const domainId = String(f.get('domainId'));
    if (!/^[a-z0-9._-]+$/.test(name)) return toast('Tên hộp thư chỉ gồm chữ, số, dấu chấm, gạch ngang');
    const quota = Number(f.get('quota') || 0);
    try {
      const id = await createAccount(store.jmap!, {
        name, domainId, password: generatePassword(24), description: String(f.get('description') || '').trim() || null,
        quotaBytes: quota > 0 ? Math.round(quota * GB) : null,
      });
      this.creating = false;
      const email = `${name}@${this.domains.find((d) => d.id === domainId)?.name}`;
      const desc = String(f.get('app') || '').trim() || 'SMTP';
      const r = await createAppPassword(store.jmap!, id, { description: desc, smtpOnly: true });
      go(href({ view: 'admin', section: 'smtp', id }));
      await revealSecret(email, r.secret, desc);
    } catch (err) {
      toastError(err);
    }
  }

  private async revoke(a: Account, p: AppPassword) {
    if (!(await confirmDialog(`Thu hồi mật khẩu "${p.description}"?`, 'Hệ thống đang dùng mật khẩu này sẽ không gửi được thư nữa. Không thể hoàn tác.', 'Thu hồi', true))) return;
    try {
      await revokeAppPassword(store.jmap!, a.id, p.id);
      toast('Đã thu hồi mật khẩu');
      this.load();
    } catch (e) {
      toastError(e);
    }
  }

  private renderList() {
    return html`<div class="page">
      <div class="page-head"><h1>Hộp thư SMTP</h1><span class="spacer"></span>
        <md-filled-button @click=${() => (this.creating = true)}><md-icon slot="icon">add</md-icon>Tạo hộp thư SMTP</md-filled-button>
      </div>
      <p class="muted" style="font-size:14px;margin:-8px 0 16px">Hộp thư kèm mật khẩu SMTP riêng để website, ứng dụng hoặc hệ thống khác gửi thư qua máy chủ ${HOST}. Thư đến, thư đi và hàng đợi của từng hộp thư được theo dõi tại đây.</p>
      ${this.loading && !this.accounts.length ? html`<md-linear-progress indeterminate></md-linear-progress>` : nothing}
      <div class="card" style="padding:0;overflow:hidden"><table>
        <thead><tr><th>Hộp thư</th><th>Mật khẩu SMTP</th><th class="hide-sm">Gửi đi (7 ngày)</th><th class="hide-sm">Nhận vào</th><th class="hide-sm">Lỗi</th><th></th></tr></thead>
        <tbody>${this.accounts.map((a) => {
          const c = this.creds[a.id] || [];
          const s = this.stats[a.id];
          return html`<tr class="link" @click=${() => go(href({ view: 'admin', section: 'smtp', id: a.id }))}>
            <td><b>${a.emailAddress}</b><div class="sub">${a.description || ''}</div></td>
            <td>${c.length ? html`<span class="chip ok">${c.length} đang hoạt động</span>` : html`<span class="muted" style="font-size:13px">Chưa có</span>`}</td>
            <td class="hide-sm num">${s?.out ?? '…'}</td>
            <td class="hide-sm num">${s?.in ?? '…'}</td>
            <td class="hide-sm num ${s?.bad ? 'bad' : ''}">${s?.bad ?? '…'}</td>
            <td style="text-align:right">${icon('chevron_right')}</td>
          </tr>`;
        })}</tbody></table></div>
      <md-dialog ?open=${this.creating} @closed=${(e: Event) => e.target === e.currentTarget && (this.creating = false)}>
        <div slot="headline">Tạo hộp thư SMTP</div>
        ${this.creating ? html`<form slot="content" id="smtpf" method="dialog" class="form" @submit=${this.create}>
          <div class="addr-row">
            <md-outlined-text-field name="name" label="Địa chỉ" placeholder="noreply" required autocomplete="off"></md-outlined-text-field>
            <span class="muted">@</span>
            <md-outlined-select name="domainId" label="Tên miền" required>
              ${this.domains.map((d) => html`<md-select-option value=${d.id} ?selected=${d.id === this.defaultId}><div slot="headline">${d.name}</div></md-select-option>`)}
            </md-outlined-select>
          </div>
          <md-outlined-text-field name="description" label="Tên hiển thị / mô tả" placeholder="Thông báo hệ thống"></md-outlined-text-field>
          <md-outlined-text-field name="app" label="Hệ thống sẽ dùng" placeholder="Website, CRM…" supporting-text="Tạo kèm một mật khẩu SMTP chỉ dùng để gửi thư"></md-outlined-text-field>
          <md-outlined-text-field name="quota" type="number" min="0" step="0.5" label="Dung lượng tối đa (GB)" supporting-text="Để trống = không giới hạn"></md-outlined-text-field>
        </form>` : nothing}
        <div slot="actions">
          <md-text-button @click=${() => (this.creating = false)}>Huỷ</md-text-button>
          <md-filled-button form="smtpf" type="submit">Tạo</md-filled-button>
        </div>
      </md-dialog>
    </div>`;
  }

  private renderConnection(a: Account) {
    const creds = this.creds[a.id] || [];
    const row = (label: string, value: string) => html`<span class="muted">${label}</span><code>${value}</code>
      <md-icon-button title="Sao chép" @click=${() => copyText(value)}><md-icon>content_copy</md-icon></md-icon-button>`;
    return html`<div class="card">
        <div class="row" style="margin-bottom:12px"><h2 style="margin:0">Thông tin kết nối SMTP</h2><span class="spacer"></span>
          <md-text-button @click=${() => copyText(smtpEnv(a.emailAddress))}><md-icon slot="icon">content_copy</md-icon>Sao chép cấu hình</md-text-button></div>
        <div class="conn">
          ${row('Máy chủ', HOST)}
          ${row('Cổng', '587 (STARTTLS) · 465 (SSL/TLS)')}
          ${row('Tên đăng nhập', a.emailAddress)}
          <span class="muted">Mật khẩu</span><span style="font-size:13.5px">Mật khẩu SMTP bên dưới (không dùng mật khẩu hộp thư)</span><span></span>
          ${row('Xác thực', 'PLAIN / LOGIN, bắt buộc TLS')}
        </div>
        <p class="muted" style="font-size:12.5px;margin:12px 0 0">Địa chỉ người gửi (MAIL FROM) phải là ${a.emailAddress} hoặc bí danh của hộp thư này. Thư được ký DKIM theo tên miền.</p>
      </div>
      <div class="card" style="padding:0;overflow:hidden">
        <div class="row" style="padding:16px 20px 8px"><h2 style="margin:0">Mật khẩu SMTP</h2><span class="spacer"></span>
          <md-filled-tonal-button @click=${() => credentialDialog(a).then((ok) => { if (ok) this.load(); })}><md-icon slot="icon">add</md-icon>Tạo mật khẩu</md-filled-tonal-button></div>
        ${creds.length
          ? html`<table><thead><tr><th>Dùng cho</th><th>Quyền</th><th class="hide-sm">Giới hạn IP</th><th class="hide-sm">Tạo / hết hạn</th><th></th></tr></thead>
              <tbody>${creds.map((p) => {
                const expired = p.expiresAt && p.expiresAt < new Date().toISOString();
                return html`<tr>
                  <td><b>${p.description}</b></td>
                  <td>${isSmtpOnly(p) ? html`<span class="chip">Chỉ gửi (SMTP)</span>` : html`<span class="chip warn">Toàn quyền</span>`}</td>
                  <td class="hide-sm sub">${Object.keys(p.allowedIps || {}).join(', ') || 'Mọi IP'}</td>
                  <td class="hide-sm sub">${shortDate(p.createdAt)} · ${p.expiresAt ? html`<span style=${expired ? 'color:var(--md-sys-color-error)' : ''}>${expired ? 'đã hết hạn' : `hết hạn ${shortDate(p.expiresAt)}`}</span>` : 'không hết hạn'}</td>
                  <td style="text-align:right"><md-icon-button title="Thu hồi" @click=${() => this.revoke(a, p)}><md-icon>delete</md-icon></md-icon-button></td>
                </tr>`;
              })}</tbody></table>`
          : html`<div class="empty" style="min-height:140px">${icon('key')}Chưa có mật khẩu SMTP — tạo một mật khẩu cho mỗi hệ thống gửi thư</div>`}
      </div>`;
  }

  private renderDetail(a: Account) {
    const s = this.stats[a.id];
    const addrs = accountAddrs(a, this.domains);
    const emails = addrs.filter((x) => x.includes('@'));
    const tab = (id: typeof this.tab, ic: string, label: string) => html`<button ?on=${this.tab === id} @click=${() => (this.tab = id)}>${icon(ic)}${label}</button>`;
    return html`<div class="page">
      <div class="page-head">
        <md-icon-button title="Quay lại" @click=${() => go(href({ view: 'admin', section: 'smtp' }))}><md-icon>arrow_back</md-icon></md-icon-button>
        <div class="hero"><div class="av" style="background:${avatarColor(a.emailAddress)}">${a.emailAddress[0].toUpperCase()}</div>
          <div><h1 style="font-size:22px">${a.emailAddress}</h1><div class="sub">${a.description || ''}${s ? ` · 7 ngày: ${s.out} gửi đi · ${s.in} nhận vào${s.bad ? ` · ${s.bad} lỗi` : ''}` : ''}</div></div></div>
      </div>
      <div class="tabs">
        ${tab('smtp', 'key', 'Kết nối SMTP')}${tab('mail', 'inbox', 'Hộp thư')}${tab('log', 'history', 'Nhật ký gửi / nhận')}${tab('queue', 'schedule', `Hàng đợi${this.queued ? ` (${this.queued})` : ''}`)}
      </div>
      ${this.tab === 'smtp' ? this.renderConnection(a) : nothing}
      ${this.tab === 'mail' ? html`<div class="card"><mailbox-viewer .accountId=${a.id}></mailbox-viewer></div>` : nothing}
      ${this.tab === 'log'
        ? html`<div class="card"><div class="seg">${[['', 'Tất cả'], ['out', 'Gửi đi'], ['in', 'Nhận vào'], ['dsn', 'Thư báo lỗi']].map(([v, l]) => html`<button ?on=${this.logDir === v} @click=${() => (this.logDir = v)}>${l}</button>`)}</div>
            <flow-table .query=${{ addr: addrs, direction: this.logDir || undefined }}></flow-table></div>`
        : nothing}
      ${this.tab === 'queue'
        ? html`<div class="card"><p class="muted" style="font-size:13px;margin-top:0">Thư do ${a.emailAddress} gửi đang chờ hoặc đang thử gửi lại. Thư đã gửi xong không còn ở đây (xem Nhật ký).</p>
            <queue-table .senders=${emails} @count=${(e: CustomEvent) => (this.queued = e.detail)}></queue-table></div>`
        : nothing}
    </div>`;
  }

  render() {
    if (!this.accountId) return this.renderList();
    if (this.loading && !this.account) return html`<md-linear-progress indeterminate></md-linear-progress>`;
    const a = this.account;
    return a ? this.renderDetail(a) : html`<div class="empty">${icon('person')}Không tìm thấy hộp thư</div>`;
  }
}
customElements.define('admin-smtp', AdminSmtp);
