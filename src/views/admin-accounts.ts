import { css, html, LitElement, nothing } from 'lit';
import {
  createAccount, deleteAccount, generatePassword, listAccounts, listDomains, updateAccount,
  type Account, type Domain, type EmailAlias,
} from '../admin';
import { formatSize } from '../mail';
import { store } from '../store';
import { confirmDialog, copyText, icon, shared, toast, toastError } from '../ui';

const GB = 1024 ** 3;

class AdminAccounts extends LitElement {
  static properties = {
    accounts: { state: true }, domains: { state: true }, defaultId: { state: true }, loading: { state: true },
    editing: { state: true }, aliases: { state: true }, password: { state: true }, filter: { state: true }, saving: { state: true },
  };
  accounts: Account[] = [];
  domains: Domain[] = [];
  defaultId: string | null = null;
  loading = true;
  /** null = closed, 'new' = create, otherwise the account being edited */
  editing: Account | 'new' | null = null;
  aliases: EmailAlias[] = [];
  password = '';
  filter = '';
  saving = false;

  static styles = [
    shared,
    css`
      .usage { min-width: 120px; font-size: 12px; }
      .usage md-linear-progress { --md-linear-progress-track-height: 4px; --md-linear-progress-active-indicator-height: 4px; margin-top: 4px; }
      .alias-row { display: flex; gap: 8px; align-items: center; }
      .alias-row md-outlined-text-field { flex: 1.2; }
      .alias-row md-outlined-select { flex: 1; min-width: 0; }
      .at { color: var(--md-sys-color-on-surface-variant); }
      .sub { font-size: 12px; color: var(--md-sys-color-on-surface-variant); }
      .search { max-width: 320px; }
      md-dialog { max-width: min(640px, 96vw); }
      .form label.sw > * { flex: none; }
    `,
  ];

  connectedCallback() {
    super.connectedCallback();
    this.load();
  }

  private async load() {
    this.loading = true;
    try {
      const [{ domains, defaultDomainId }, accounts] = await Promise.all([listDomains(store.jmap!), listAccounts(store.jmap!)]);
      Object.assign(this, { domains, defaultId: defaultDomainId, accounts });
    } catch (e) {
      toastError(e);
    } finally {
      this.loading = false;
    }
  }

  private domainName = (id: string) => this.domains.find((d) => d.id === id)?.name || '?';

  private edit(a: Account | 'new') {
    this.editing = a;
    this.aliases = a === 'new' ? [] : Object.values(a.aliases || {}).map((x) => ({ ...x }));
    this.password = a === 'new' ? generatePassword() : '';
  }

  private async save(e: SubmitEvent) {
    e.preventDefault();
    const f = new FormData(e.target as HTMLFormElement);
    const quota = Number(f.get('quota') || 0);
    const input = {
      description: String(f.get('description') || '').trim() || null,
      quotaBytes: quota > 0 ? Math.round(quota * GB) : null,
      admin: f.get('admin') === 'on',
      aliases: this.aliases.filter((a) => a.name.trim()),
      password: this.password || undefined,
    };
    if (this.password && this.password.length < 8) return toast('Mật khẩu phải có ít nhất 8 ký tự');
    if (input.aliases.some((a) => !/^[a-z0-9._+-]+$/i.test(a.name.trim()))) return toast('Tên bí danh không hợp lệ');
    this.saving = true;
    try {
      if (this.editing === 'new') {
        const name = String(f.get('name') || '').trim();
        if (!/^[a-z0-9._-]+$/i.test(name)) throw new Error('Tên đăng nhập chỉ gồm chữ, số, dấu chấm, gạch ngang');
        await createAccount(store.jmap!, { ...input, name, domainId: String(f.get('domainId')) });
        const email = `${name.toLowerCase()}@${this.domainName(String(f.get('domainId')))}`;
        this.lastPassword = this.password;
        toast(`Đã tạo ${email}`, { label: 'Sao chép mật khẩu', run: () => copyText(this.lastPassword) });
      } else if (this.editing) {
        await updateAccount(store.jmap!, this.editing.id, input);
        toast(this.password ? 'Đã cập nhật tài khoản và đặt lại mật khẩu' : 'Đã cập nhật tài khoản');
      }
      this.editing = null;
      await this.load();
      store.refreshIdentities();
    } catch (err) {
      toastError(err);
    } finally {
      this.saving = false;
    }
  }

  private lastPassword = '';

  private async del(a: Account) {
    if (a.emailAddress === store.email) return toast('Không thể xoá tài khoản đang đăng nhập');
    if (!(await confirmDialog(`Xoá ${a.emailAddress}?`, html`Toàn bộ thư, danh bạ và lịch của tài khoản sẽ bị <b>xoá vĩnh viễn</b>. Không thể hoàn tác.`, 'Xoá vĩnh viễn', true))) return;
    try {
      await deleteAccount(store.jmap!, a.id);
      toast(`Đã xoá ${a.emailAddress}`);
      this.load();
    } catch (e) {
      toastError(e);
    }
  }

  private renderDialog() {
    const a = this.editing;
    if (!a) return nothing;
    const isNew = a === 'new';
    const quota = !isNew && a.quotas?.maxDiskQuota ? +(a.quotas.maxDiskQuota / GB).toFixed(2) : '';
    return html`<md-dialog open @closed=${(e: Event) => e.target === e.currentTarget && (this.editing = null)}>
      <div slot="headline">${isNew ? 'Tạo tài khoản' : a.emailAddress}</div>
      <form slot="content" id="accf" method="dialog" class="form" @submit=${this.save}>
        ${isNew
          ? html`<div class="alias-row">
              <md-outlined-text-field name="name" label="Tên đăng nhập" required placeholder="nguyenvana"></md-outlined-text-field>
              <span class="at">@</span>
              <md-outlined-select name="domainId" label="Tên miền" required>
                ${this.domains.map((d) => html`<md-select-option value=${d.id} ?selected=${d.id === this.defaultId}><div slot="headline">${d.name}</div></md-select-option>`)}
              </md-outlined-select>
            </div>`
          : nothing}
        <md-outlined-text-field name="description" label="Họ tên hiển thị" .value=${isNew ? '' : a.description || ''}></md-outlined-text-field>
        <div class="alias-row">
          <md-outlined-text-field label=${isNew ? 'Mật khẩu' : 'Đặt lại mật khẩu (để trống nếu không đổi)'} .value=${this.password}
            @input=${(e: any) => (this.password = e.target.value)} ?required=${isNew} minlength="8"></md-outlined-text-field>
          <md-icon-button type="button" title="Tạo mật khẩu ngẫu nhiên" @click=${() => (this.password = generatePassword())}><md-icon>refresh</md-icon></md-icon-button>
          <md-icon-button type="button" title="Sao chép" ?disabled=${!this.password} @click=${() => copyText(this.password)}><md-icon>content_copy</md-icon></md-icon-button>
        </div>
        <md-outlined-text-field name="quota" type="number" min="0" step="0.5" label="Dung lượng tối đa (GB)" suffix-text="GB" .value=${String(quota)} supporting-text="Để trống = không giới hạn"></md-outlined-text-field>
        <label class="row sw" style="font-size:14px"><md-switch name="admin" ?selected=${!isNew && a.roles?.['@type'] === 'Admin'}></md-switch> Quyền quản trị hệ thống</label>

        <div>
          <div class="row" style="margin-bottom:8px"><b style="font-size:14px">Bí danh (alias)</b><span class="spacer"></span>
            <md-text-button type="button" @click=${() => (this.aliases = [...this.aliases, { name: '', domainId: (isNew ? this.defaultId : a.domainId) || this.domains[0]?.id, enable: true }])}><md-icon slot="icon">add</md-icon>Thêm bí danh</md-text-button>
          </div>
          ${this.aliases.length ? nothing : html`<div class="sub">Địa chỉ phụ cùng nhận thư vào hộp thư này, ví dụ info@, sales@.</div>`}
          <div style="display:flex;flex-direction:column;gap:8px">
            ${this.aliases.map((al, i) => html`<div class="alias-row">
              <md-outlined-text-field label="Bí danh" .value=${al.name} @input=${(e: any) => { this.aliases[i] = { ...al, name: e.target.value }; }}></md-outlined-text-field>
              <span class="at">@</span>
              <md-outlined-select label="Tên miền" @change=${(e: any) => { this.aliases[i] = { ...this.aliases[i], domainId: e.target.value }; }}>
                ${this.domains.map((d) => html`<md-select-option value=${d.id} ?selected=${d.id === al.domainId}><div slot="headline">${d.name}</div></md-select-option>`)}
              </md-outlined-select>
              <md-icon-button type="button" title="Xoá" @click=${() => (this.aliases = this.aliases.filter((_, k) => k !== i))}><md-icon>close</md-icon></md-icon-button>
            </div>`)}
          </div>
        </div>
      </form>
      <div slot="actions">
        <md-text-button @click=${() => (this.editing = null)}>Huỷ</md-text-button>
        <md-filled-button form="accf" type="submit" ?disabled=${this.saving}>${isNew ? 'Tạo' : 'Lưu'}</md-filled-button>
      </div>
    </md-dialog>`;
  }

  render() {
    const q = this.filter.toLowerCase();
    const list = this.accounts.filter((a) => !q || a.emailAddress.includes(q) || (a.description || '').toLowerCase().includes(q));
    return html`<div class="page">
      <div class="page-head"><h1>Tài khoản</h1><span class="spacer"></span>
        <md-filled-button @click=${() => this.edit('new')}><md-icon slot="icon">person_add</md-icon>Tạo tài khoản</md-filled-button>
      </div>
      <md-outlined-text-field class="search" placeholder="Tìm tài khoản" @input=${(e: any) => (this.filter = e.target.value)} style="margin-bottom:16px">
        <md-icon slot="leading-icon">search</md-icon>
      </md-outlined-text-field>
      ${this.loading ? html`<md-linear-progress indeterminate></md-linear-progress>` : nothing}
      <div class="card" style="padding:0;overflow:hidden">
        <table>
          <thead><tr><th>Tài khoản</th><th class="hide-sm">Bí danh</th><th>Dung lượng</th><th></th></tr></thead>
          <tbody>
            ${list.map((a) => {
              const max = a.quotas?.maxDiskQuota;
              const al = Object.values(a.aliases || {});
              return html`<tr>
                <td>
                  <div class="row"><b>${a.emailAddress}</b>${a.roles?.['@type'] === 'Admin' ? html`<span class="chip">Quản trị</span>` : nothing}</div>
                  <div class="sub">${a.description || ''}</div>
                </td>
                <td class="hide-sm sub">${al.map((x) => `${x.name}@${this.domainName(x.domainId)}`).join(', ') || '—'}</td>
                <td class="usage">${formatSize(a.usedDiskQuota)} ${max ? `/ ${formatSize(max)}` : ''}
                  ${max ? html`<md-linear-progress value=${Math.min(1, a.usedDiskQuota / max)}></md-linear-progress>` : nothing}</td>
                <td style="text-align:right;white-space:nowrap">
                  <md-icon-button title="Sửa" @click=${() => this.edit(a)}><md-icon>edit</md-icon></md-icon-button>
                  <md-icon-button title="Xoá" ?disabled=${a.emailAddress === store.email} @click=${() => this.del(a)}><md-icon>delete</md-icon></md-icon-button>
                </td>
              </tr>`;
            })}
          </tbody>
        </table>
        ${!this.loading && !list.length ? html`<div class="empty">${icon('person')}Không có tài khoản</div>` : nothing}
      </div>
      ${this.renderDialog()}
    </div>`;
  }
}
customElements.define('admin-accounts', AdminAccounts);
