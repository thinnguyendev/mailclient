import { css, html, LitElement, nothing } from 'lit';
import {
  createForward, deleteForward, listAccounts, listDomains, listForwards, parseRecipients, updateAccount, updateForward,
  type Account, type Domain, type EmailAlias, type Forward,
} from '../admin';
import { go, href, store } from '../store';
import { confirmDialog, icon, shared, toast, toastError } from '../ui';

/** One row of the table: an account alias (delivered to a mailbox) or a forwarding address (delivered to any emails). */
type Row =
  | { kind: 'alias'; address: string; alias: EmailAlias; index: string; account: Account }
  | { kind: 'forward'; address: string; forward: Forward };

class AdminAliases extends LitElement {
  static properties = {
    accounts: { state: true }, domains: { state: true }, forwards: { state: true }, defaultId: { state: true }, loading: { state: true },
    adding: { state: true }, target: { state: true }, editing: { state: true }, filter: { state: true }, saving: { state: true },
  };
  accounts: Account[] = [];
  domains: Domain[] = [];
  forwards: Forward[] = [];
  defaultId: string | null = null;
  loading = true;
  adding = false;
  /** Target of the alias being created: a local mailbox or external email addresses. */
  target: 'mailbox' | 'email' = 'mailbox';
  editing?: Forward;
  filter = '';
  saving = false;

  static styles = [
    shared,
    css`
      .arrow { color: var(--md-sys-color-on-surface-variant); vertical-align: middle; }
      .alias-row { display: flex; gap: 8px; align-items: center; }
      .alias-row > :first-child { flex: 1.2; }
      .alias-row md-outlined-select { flex: 1; min-width: 0; }
      .search { max-width: 320px; margin-bottom: 16px; }
      tr.off td { opacity: 0.55; }
      .dest { display: flex; flex-wrap: wrap; gap: 4px 6px; align-items: center; }
      .ext { display: inline-flex; align-items: center; gap: 4px; height: 24px; padding: 0 8px; border-radius: 12px; font-size: 12.5px;
        background: var(--md-sys-color-surface-container-high); color: var(--md-sys-color-on-surface); }
      .ext .icon { font-size: 14px; color: var(--md-sys-color-on-surface-variant); }
      .kind { font-size: 12px; color: var(--md-sys-color-on-surface-variant); }
      .seg { display: flex; border: 1px solid var(--md-sys-color-outline); border-radius: 20px; overflow: hidden; }
      .seg button { flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 40px; border: 0; background: none;
        color: var(--md-sys-color-on-surface); font: 500 14px var(--md-ref-typeface-brand); cursor: pointer; }
      .seg button + button { border-left: 1px solid var(--md-sys-color-outline); }
      .seg button[on] { background: var(--md-sys-color-secondary-container); color: var(--md-sys-color-on-secondary-container); }
      .seg .icon { font-size: 18px; }
      .note { display: flex; gap: 8px; font-size: 12.5px; line-height: 1.5; padding: 10px 12px; border-radius: 12px;
        background: var(--md-sys-color-surface-container); color: var(--md-sys-color-on-surface-variant); }
      .note .icon { font-size: 18px; flex-shrink: 0; }
      md-outlined-text-field[type='textarea'] { min-height: 96px; }
    `,
  ];

  connectedCallback() {
    super.connectedCallback();
    this.load();
  }

  private async load() {
    this.loading = true;
    try {
      const j = store.jmap!;
      const [{ domains, defaultDomainId }, accounts, forwards] = await Promise.all([listDomains(j), listAccounts(j), listForwards(j)]);
      Object.assign(this, { domains, defaultId: defaultDomainId, accounts, forwards });
    } catch (e) {
      toastError(e);
    } finally {
      this.loading = false;
    }
  }

  private dn = (id: string) => this.domains.find((d) => d.id === id)?.name || '?';

  private get rows(): Row[] {
    const aliases: Row[] = this.accounts.flatMap((account) =>
      Object.entries(account.aliases || {}).map(([index, alias]) => ({ kind: 'alias' as const, address: `${alias.name}@${this.dn(alias.domainId)}`, alias, index, account })));
    const forwards: Row[] = this.forwards.map((forward) => ({ kind: 'forward' as const, address: forward.emailAddress, forward }));
    return [...aliases, ...forwards].sort((a, b) => a.address.localeCompare(b.address));
  }

  private async setAliases(account: Account, aliases: EmailAlias[], msg: string) {
    try {
      await updateAccount(store.jmap!, account.id, { aliases });
      toast(msg);
      await this.load();
    } catch (e) {
      toastError(e);
    }
  }

  private async del(r: Row) {
    const dest = r.kind === 'alias' ? r.account.emailAddress : Object.keys(r.forward.recipients).join(', ');
    if (!(await confirmDialog(`Xoá ${r.address}?`, `Thư gửi tới địa chỉ này sẽ không còn được chuyển tới ${dest}.`, 'Xoá', true))) return;
    if (r.kind === 'alias') {
      const rest = Object.entries(r.account.aliases).filter(([k]) => k !== r.index).map(([, v]) => v);
      return this.setAliases(r.account, rest, `Đã xoá ${r.address}`);
    }
    try {
      await deleteForward(store.jmap!, r.forward.id);
      toast(`Đã xoá ${r.address}`);
      await this.load();
    } catch (e) {
      toastError(e);
    }
  }

  private toggle(r: Extract<Row, { kind: 'alias' }>) {
    const list = Object.entries(r.account.aliases).map(([k, v]) => (k === r.index ? { ...v, enable: !(v.enable ?? true) } : v));
    this.setAliases(r.account, list, r.alias.enable === false ? `Đã bật ${r.address}` : `Đã tắt ${r.address}`);
  }

  /** Validated recipients from the textarea, or null (after a toast) when invalid. */
  private recipients(raw: string) {
    const { list, invalid } = parseRecipients(raw);
    if (invalid.length) return toast(`Địa chỉ không hợp lệ: ${invalid.join(', ')}`), null;
    if (!list.length) return toast('Nhập ít nhất một địa chỉ nhận'), null;
    if (list.length > 50) return toast('Tối đa 50 địa chỉ nhận'), null;
    return list;
  }

  private async add(e: SubmitEvent) {
    e.preventDefault();
    const f = new FormData(e.target as HTMLFormElement);
    const name = String(f.get('name') || '').trim().toLowerCase();
    const domainId = String(f.get('domainId'));
    if (!/^[a-z0-9._+-]+$/.test(name)) return toast('Tên bí danh không hợp lệ');
    const address = `${name}@${this.dn(domainId)}`;
    if (this.accounts.some((a) => a.emailAddress === address) || this.rows.some((r) => r.address === address)) return toast(`${address} đã tồn tại`);
    if (this.target === 'mailbox') {
      const account = this.accounts.find((a) => a.id === f.get('target'));
      if (!account) return toast('Vui lòng chọn hộp thư nhận');
      this.adding = false;
      return this.setAliases(account, [...Object.values(account.aliases || {}), { name, domainId, enable: true }], `Đã tạo ${address} → ${account.emailAddress}`);
    }
    const list = this.recipients(String(f.get('recipients') || ''));
    if (!list) return;
    if (list.includes(address)) return toast('Không thể chuyển tiếp một địa chỉ tới chính nó');
    this.saving = true;
    try {
      await createForward(store.jmap!, { name, domainId, recipients: list, description: String(f.get('description') || '').trim() || null }, address);
      this.adding = false;
      toast(`Đã tạo ${address} → ${list.join(', ')}`);
      await this.load();
    } catch (err) {
      toastError(err);
    } finally {
      this.saving = false;
    }
  }

  private async saveEdit(e: SubmitEvent) {
    e.preventDefault();
    const fw = this.editing!;
    const f = new FormData(e.target as HTMLFormElement);
    const list = this.recipients(String(f.get('recipients') || ''));
    if (!list) return;
    if (list.includes(fw.emailAddress)) return toast('Không thể chuyển tiếp một địa chỉ tới chính nó');
    this.saving = true;
    try {
      await updateForward(store.jmap!, fw.id, { recipients: list, description: String(f.get('description') || '').trim() || null });
      this.editing = undefined;
      toast(`Đã cập nhật ${fw.emailAddress}`);
      await this.load();
    } catch (err) {
      toastError(err);
    } finally {
      this.saving = false;
    }
  }

  private dest(r: Row) {
    if (r.kind === 'alias') return html`<div class="dest">${r.account.emailAddress}</div><div class="kind">Hộp thư trong hệ thống</div>`;
    const own = new Set(this.accounts.map((a) => a.emailAddress.toLowerCase()));
    return html`<div class="dest">${Object.keys(r.forward.recipients).map((a) =>
        html`<span class="ext" title=${own.has(a) ? 'Hộp thư trong hệ thống' : 'Địa chỉ bên ngoài'}>${icon(own.has(a) ? 'inbox' : 'forward_to_inbox')}${a}</span>`)}</div>
      <div class="kind">Chuyển tiếp${r.forward.description ? ` · ${r.forward.description}` : ''}</div>`;
  }

  private readonly spfNote = html`<div class="note">${icon('info')}<span>Thư được chuyển tiếp nguyên vẹn, giữ người gửi gốc. Nếu tên miền người gửi đặt DMARC nghiêm ngặt và thư không có chữ ký DKIM hợp lệ, hộp thư nhận bên ngoài (Gmail, Outlook…) có thể đưa vào thư rác hoặc từ chối.</span></div>`;

  private renderAdd() {
    if (!this.adding) return nothing;
    return html`<form slot="content" id="alf" class="form" @submit=${this.add}>
      <div class="alias-row">
        <md-outlined-text-field name="name" label="Bí danh" placeholder="info" required></md-outlined-text-field>
        <span class="muted">@</span>
        <md-outlined-select name="domainId" label="Tên miền" required>
          ${this.domains.map((d) => html`<md-select-option value=${d.id} ?selected=${d.id === this.defaultId}><div slot="headline">${d.name}</div></md-select-option>`)}
        </md-outlined-select>
      </div>
      <div class="seg" role="radiogroup" aria-label="Chuyển tới">
        <button type="button" role="radio" aria-checked=${this.target === 'mailbox'} ?on=${this.target === 'mailbox'} @click=${() => (this.target = 'mailbox')}>${icon('inbox')}Hộp thư trong hệ thống</button>
        <button type="button" role="radio" aria-checked=${this.target === 'email'} ?on=${this.target === 'email'} @click=${() => (this.target = 'email')}>${icon('forward_to_inbox')}Email khác</button>
      </div>
      ${this.target === 'mailbox'
        ? html`<md-outlined-select name="target" label="Chuyển tới hộp thư" required>
            ${this.accounts.map((a) => html`<md-select-option value=${a.id}><div slot="headline">${a.emailAddress}</div></md-select-option>`)}
          </md-outlined-select>`
        : html`<md-outlined-text-field name="recipients" type="textarea" rows="3" label="Chuyển tới email" required
              placeholder="ban@gmail.com, nhanvien@congty.vn" supporting-text="Một hoặc nhiều địa chỉ, cách nhau bằng dấu phẩy hoặc xuống dòng"></md-outlined-text-field>
            <md-outlined-text-field name="description" label="Ghi chú (tuỳ chọn)" placeholder="Liên hệ chung"></md-outlined-text-field>
            ${this.spfNote}`}
    </form>`;
  }

  private renderEdit() {
    const fw = this.editing;
    if (!fw) return nothing;
    return html`<md-dialog open @closed=${(e: Event) => e.target === e.currentTarget && (this.editing = undefined)}>
      <div slot="headline">Sửa chuyển tiếp ${fw.emailAddress}</div>
      <form slot="content" id="fwf" class="form" @submit=${this.saveEdit}>
        <md-outlined-text-field name="recipients" type="textarea" rows="3" label="Chuyển tới email" required .value=${Object.keys(fw.recipients).join('\n')}
          supporting-text="Một hoặc nhiều địa chỉ, cách nhau bằng dấu phẩy hoặc xuống dòng"></md-outlined-text-field>
        <md-outlined-text-field name="description" label="Ghi chú (tuỳ chọn)" .value=${fw.description || ''}></md-outlined-text-field>
        ${this.spfNote}
      </form>
      <div slot="actions">
        <md-text-button @click=${() => (this.editing = undefined)}>Huỷ</md-text-button>
        <md-filled-button form="fwf" type="submit" ?disabled=${this.saving}>Lưu</md-filled-button>
      </div>
    </md-dialog>`;
  }

  render() {
    const q = this.filter.toLowerCase();
    const rows = this.rows.filter((r) => !q || r.address.includes(q) ||
      (r.kind === 'alias' ? r.account.emailAddress.includes(q) : Object.keys(r.forward.recipients).some((a) => a.includes(q))));
    return html`<div class="page">
      <div class="page-head"><h1>Bí danh & chuyển hướng</h1><span class="spacer"></span>
        <md-filled-button @click=${() => { this.target = 'mailbox'; this.adding = true; }}><md-icon slot="icon">add</md-icon>Tạo bí danh</md-filled-button>
      </div>
      <md-outlined-text-field class="search" placeholder="Tìm bí danh hoặc địa chỉ nhận" @input=${(e: any) => (this.filter = e.target.value)}><md-icon slot="leading-icon">search</md-icon></md-outlined-text-field>
      ${this.loading ? html`<md-linear-progress indeterminate></md-linear-progress>` : nothing}

      <div class="card" style="padding:0;overflow:hidden">
        <table>
          <thead><tr><th>Bí danh</th><th></th><th>Chuyển tới</th><th class="hide-sm">Trạng thái</th><th></th></tr></thead>
          <tbody>${rows.map((r) => html`<tr class=${r.kind === 'alias' && r.alias.enable === false ? 'off' : ''}>
            <td><b>${r.address}</b></td>
            <td class="arrow">${icon('forward')}</td>
            <td>${this.dest(r)}</td>
            <td class="hide-sm">${r.kind === 'alias'
              ? html`<md-switch ?selected=${r.alias.enable !== false} @change=${() => this.toggle(r)} aria-label="Bật/tắt"></md-switch>`
              : html`<span class="chip ok">Đang chuyển tiếp</span>`}</td>
            <td style="text-align:right;white-space:nowrap">
              ${r.kind === 'forward' ? html`<md-icon-button title="Sửa địa chỉ nhận" @click=${() => (this.editing = r.forward)}><md-icon>edit</md-icon></md-icon-button>` : nothing}
              <md-icon-button title="Xoá" @click=${() => this.del(r)}><md-icon>delete</md-icon></md-icon-button>
            </td>
          </tr>`)}</tbody>
        </table>
        ${!this.loading && !rows.length ? html`<div class="empty">${icon('alternate_email')}Chưa có bí danh nào</div>` : nothing}
      </div>

      <div class="card">
        <h2>Catch-all theo tên miền</h2>
        ${this.domains.map((d) => html`<div class="row" style="font-size:14px;padding:6px 0">
          <b style="min-width:180px">*@${d.name}</b>${icon('forward')}
          <span class=${d.catchAllAddress ? '' : 'muted'}>${d.catchAllAddress || 'Tắt (từ chối địa chỉ không tồn tại)'}</span>
          <span class="spacer"></span>
          <md-text-button @click=${() => go(href({ view: 'admin', section: 'domains', id: d.id }))}>Cấu hình</md-text-button>
        </div>`)}
      </div>

      <md-dialog ?open=${this.adding} @closed=${(e: Event) => e.target === e.currentTarget && (this.adding = false)}>
        <div slot="headline">Tạo bí danh</div>
        ${this.renderAdd()}
        <div slot="actions">
          <md-text-button @click=${() => (this.adding = false)}>Huỷ</md-text-button>
          <md-filled-button form="alf" type="submit" ?disabled=${this.saving}>Tạo</md-filled-button>
        </div>
      </md-dialog>
      ${this.renderEdit()}
    </div>`;
  }
}
customElements.define('admin-aliases', AdminAliases);
