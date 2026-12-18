import { css, html, LitElement, nothing } from 'lit';
import { checkSet } from '../jmap';
import { store, StoreController, type Theme } from '../store';
import { avatarColor, setIdentities, type Identity } from '../mail';
import { confirmDialog, copyText, icon, shared, toast, toastError } from '../ui';
import { senderDialog } from './sender-dialog';

const HOST = location.hostname;

class MailSettings extends LitElement {
  static properties = { busy: { state: true } };
  busy = false;
  readonly storeCtl = new StoreController(this);

  static styles = [
    shared,
    css`
      .grid { display: grid; grid-template-columns: 170px 1fr auto; gap: 8px 16px; align-items: center; font-size: 14px; }
      .seg { display: flex; gap: 8px; flex-wrap: wrap; }
      .senders { display: flex; flex-direction: column; border: 1px solid var(--border-subtle); border-radius: 12px; overflow: hidden; }
      .sender { display: flex; align-items: center; gap: 14px; padding: 10px 8px 10px 16px; }
      .sender + .sender { border-top: 1px solid var(--border-subtle); }
      .sender .av { width: 36px; height: 36px; border-radius: 50%; display: grid; place-items: center; color: #fff; font: 500 15px var(--md-ref-typeface-brand); flex-shrink: 0; }
      .sender .who { flex: 1; min-width: 0; font-size: 14px; }
      .sender .mail { font-size: 13px; margin-top: 2px; overflow: hidden; text-overflow: ellipsis; }
      .sender .acts { display: flex; align-items: center; flex-shrink: 0; }
      .seg md-filled-tonal-button[selected] { --md-filled-tonal-button-container-color: var(--md-sys-color-secondary-container); }
      .seg md-outlined-button, .seg md-filled-tonal-button { min-width: 110px; }
      @media (max-width: 600px) {
        .grid { grid-template-columns: 1fr auto; gap: 4px 8px; }
        .grid > span.muted { grid-column: 1 / -1; margin-top: 8px; font-size: 12px; }
      }
    `,
  ];

  private async removeSender(i: Identity) {
    if (!(await confirmDialog(`Ngừng gửi từ ${i.email}?`, 'Địa chỉ sẽ không còn trong danh sách "Từ" khi soạn thư. Thư gửi tới địa chỉ này vẫn được nhận (quản lý bí danh ở mục Quản trị → Bí danh).', 'Xoá'))) return;
    try {
      await setIdentities(store.jmap!, { destroy: [i.id] });
      await store.refreshIdentities();
      toast(`Đã xoá địa chỉ gửi ${i.email}`);
    } catch (e) {
      toastError(e);
    }
  }

  private renderSenders() {
    const def = store.defaultIdentity;
    const primary = store.email.toLowerCase();
    return html`<div class="card">
      <div class="row" style="margin-bottom:4px"><h2 style="margin:0">Địa chỉ gửi thư</h2><span class="spacer"></span>
        ${store.isAdmin ? html`<md-filled-tonal-button @click=${() => senderDialog().then((x) => x && toast(`Đã thêm ${x.email}`))}><md-icon slot="icon">add</md-icon>Thêm địa chỉ</md-filled-tonal-button>` : nothing}
      </div>
      <p class="muted" style="font-size:14px;margin:4px 0 12px">Chọn tên hiển thị và địa chỉ (trên bất kỳ tên miền nào của hệ thống) dùng làm “Từ” khi gửi thư. Địa chỉ mặc định được chọn sẵn khi soạn thư mới.</p>
      <div class="senders">${store.identities.map((i) => html`<div class="sender">
        <div class="av" style="background:${avatarColor(i.email)}">${(i.name || i.email)[0]?.toUpperCase()}</div>
        <div class="who">
          <div class="row" style="gap:6px;flex-wrap:wrap"><b>${i.name || '(chưa đặt tên)'}</b>
            ${i.id === def?.id ? html`<span class="chip ok">Mặc định</span>` : nothing}
            ${i.email.toLowerCase() === primary ? html`<span class="chip">Địa chỉ chính</span>` : nothing}</div>
          <div class="muted mail">${i.email}${i.replyTo?.length ? html` · trả lời tới ${i.replyTo.map((a) => a.email).join(', ')}` : nothing}</div>
        </div>
        <div class="acts">
          ${i.id !== def?.id ? html`<md-text-button @click=${() => { store.setDefaultIdentity(i.id); toast(`Mặc định gửi từ ${i.email}`); }}>Đặt mặc định</md-text-button>` : nothing}
          <md-icon-button title="Sửa tên hiển thị / trả lời tới" @click=${() => senderDialog(i).then((x) => x && toast('Đã lưu'))}><md-icon>edit</md-icon></md-icon-button>
          ${i.email.toLowerCase() !== primary && i.mayDelete !== false ? html`<md-icon-button title="Xoá địa chỉ gửi" @click=${() => this.removeSender(i)}><md-icon>delete</md-icon></md-icon-button>` : nothing}
        </div>
      </div>`)}</div>
      ${store.isAdmin ? nothing : html`<p class="muted" style="font-size:13px;margin:12px 0 0">Cần gửi từ địa chỉ khác? Liên hệ quản trị viên để thêm bí danh cho hộp thư của bạn.</p>`}
    </div>`;
  }

  private async changePassword(e: SubmitEvent) {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const f = new FormData(form);
    const cur = String(f.get('cur') || '');
    const next = String(f.get('next') || '');
    if (next.length < 8) return toast('Mật khẩu mới phải có ít nhất 8 ký tự');
    if (next !== f.get('again')) return toast('Mật khẩu nhập lại không khớp');
    this.busy = true;
    try {
      const r = await store.jmap!.call('x:AccountPassword/set', { update: { singleton: { currentSecret: cur, secret: next } } });
      checkSet(r);
      toast('Đã đổi mật khẩu IMAP/SMTP');
      form.reset();
    } catch (err) {
      toastError(err);
    } finally {
      this.busy = false;
    }
  }

  private theme(t: Theme, label: string, ic: string) {
    const B = store.theme === t ? 'md-filled-tonal-button' : 'md-outlined-button';
    return B === 'md-filled-tonal-button'
      ? html`<md-filled-tonal-button selected @click=${() => store.setTheme(t)}><md-icon slot="icon">${ic}</md-icon>${label}</md-filled-tonal-button>`
      : html`<md-outlined-button @click=${() => store.setTheme(t)}><md-icon slot="icon">${ic}</md-icon>${label}</md-outlined-button>`;
  }

  private cfg(label: string, value: string) {
    return html`<span class="muted">${label}</span><code>${value}</code>
      <md-icon-button title="Sao chép" @click=${() => copyText(value)}><md-icon>content_copy</md-icon></md-icon-button>`;
  }

  render() {
    return html`<div class="page">
      <div class="page-head"><h1>Cài đặt</h1></div>

      ${this.renderSenders()}

      <div class="card">
        <h2>Giao diện</h2>
        <div class="seg">${this.theme('system', 'Hệ thống', 'settings')}${this.theme('light', 'Sáng', 'light_mode')}${this.theme('dark', 'Tối', 'dark_mode')}</div>
      </div>

      <div class="card">
        <h2>Mật khẩu IMAP/SMTP</h2>
        <p class="muted" style="font-size:14px;margin-top:0">Web dùng đăng nhập Google; mật khẩu này dành cho ứng dụng email (Outlook, điện thoại).</p>
        <form class="form" style="max-width:420px" @submit=${this.changePassword}>
          <md-outlined-text-field name="cur" type="password" label="Mật khẩu hiện tại" autocomplete="current-password" required></md-outlined-text-field>
          <md-outlined-text-field name="next" type="password" label="Mật khẩu mới" autocomplete="new-password" minlength="8" required supporting-text="Tối thiểu 8 ký tự"></md-outlined-text-field>
          <md-outlined-text-field name="again" type="password" label="Nhập lại mật khẩu mới" autocomplete="new-password" required></md-outlined-text-field>
          <div><md-filled-button type="submit" ?disabled=${this.busy}><md-icon slot="icon">key</md-icon>Đổi mật khẩu</md-filled-button></div>
        </form>
      </div>

      <div class="card">
        <h2>Cấu hình ứng dụng email (Outlook, Thunderbird, điện thoại)</h2>
        <p class="muted" style="font-size:14px;margin-top:0">${icon('info')} Hầu hết ứng dụng tự nhận cấu hình khi nhập email và mật khẩu. Nếu cần nhập tay:</p>
        <div class="grid">
          ${this.cfg('Tên đăng nhập', store.email)}
          ${this.cfg('IMAP (nhận thư)', `${HOST} : 993 · SSL/TLS`)}
          ${this.cfg('POP3', `${HOST} : 995 · SSL/TLS`)}
          ${this.cfg('SMTP (gửi thư)', `${HOST} : 465 · SSL/TLS`)}
          ${this.cfg('SMTP (thay thế)', `${HOST} : 587 · STARTTLS`)}
        </div>
      </div>
    </div>`;
  }
}
customElements.define('mail-settings', MailSettings);
