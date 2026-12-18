import { css, html, LitElement, nothing } from 'lit';
import { addSenderAlias, listDomains, type Domain } from '../admin';
import { parseAddresses, setIdentities, type Identity } from '../mail';
import { store } from '../store';
import { shared, toastError } from '../ui';

/** Dialog to add (or edit) a sending address: local part + domain + display name + reply-to. */
class SenderDialog extends LitElement {
  static properties = { open: { state: true }, ready: { state: true }, domains: { state: true }, busy: { state: true }, error: { state: true } };
  ready = false;
  open = false;
  domains: Domain[] = [];
  busy = false;
  error = '';
  edit?: Identity;
  resolve?: (v: Identity | null) => void;
  private result: Identity | null = null;

  static styles = [
    shared,
    css`
      md-dialog { max-width: min(560px, 94vw); }
      .addr { display: flex; gap: 8px; align-items: center; }
      .addr md-outlined-text-field { flex: 1.1; }
      .addr md-outlined-select { flex: 1; min-width: 0; }
      .at { color: var(--md-sys-color-on-surface-variant); }
      .hint { font-size: 12px; color: var(--md-sys-color-on-surface-variant); margin: -4px 0 0; line-height: 1.5; }
      .err { color: var(--md-sys-color-error); font-size: 13px; }
    `,
  ];

  async connectedCallback() {
    super.connectedCallback();
    if (!this.edit && store.isAdmin) this.domains = (await listDomains(store.jmap!).catch(() => ({ domains: [] as Domain[] }))).domains;
    this.ready = true;
    requestAnimationFrame(() => (this.open = true));
  }

  private async submit(e: SubmitEvent) {
    e.preventDefault();
    const f = new FormData(e.target as HTMLFormElement);
    const name = String(f.get('name') || '').trim();
    const replyRaw = String(f.get('replyTo') || '').trim();
    const reply = parseAddresses(replyRaw);
    if (reply.invalid.length) return (this.error = `Địa chỉ trả lời không hợp lệ: ${reply.invalid.join(', ')}`);
    const replyTo = reply.list.length ? reply.list : null;
    this.busy = true;
    this.error = '';
    try {
      if (this.edit) {
        await setIdentities(store.jmap!, { update: { [this.edit.id]: { name, replyTo } } });
        await store.refreshIdentities();
        this.result = store.identities.find((i) => i.id === this.edit!.id) || null;
      } else {
        const local = String(f.get('local') || '').trim().toLowerCase();
        if (!/^[a-z0-9._+-]+$/.test(local)) throw new Error('Tên địa chỉ chỉ gồm chữ, số và . _ + -');
        const email = await addSenderAlias(store.jmap!, store.email, local, String(f.get('domainId')));
        await store.refreshIdentities();
        const same = (i: Identity) => i.email.toLowerCase() === email;
        // Stalwart creates an identity when the alias is added; create one ourselves if it was removed earlier.
        let id = store.identities.find(same)?.id;
        if (id) await setIdentities(store.jmap!, { update: { [id]: { name, replyTo } } });
        else id = (await setIdentities(store.jmap!, { create: { n: { name, email, replyTo } } })).created.n.id;
        await store.refreshIdentities();
        this.result = store.identities.find((i) => i.id === id) || null;
      }
      this.open = false;
    } catch (err) {
      this.error = (err as Error).message;
    } finally {
      this.busy = false;
    }
  }

  private closed(e: Event) {
    if (e.target !== e.currentTarget) return;
    this.resolve?.(this.result);
    this.remove();
  }

  render() {
    if (!this.ready) return nothing;
    const e = this.edit;
    const primaryDomain = store.email.split('@')[1];
    return html`<md-dialog ?open=${this.open} @closed=${this.closed}>
      <div slot="headline">${e ? `Sửa ${e.email}` : 'Thêm địa chỉ gửi thư'}</div>
      <form slot="content" id="sf" method="dialog" class="form" @submit=${this.submit}>
        ${e
          ? nothing
          : html`<div class="addr">
                <md-outlined-text-field name="local" label="Địa chỉ" placeholder="lienhe" required autocomplete="off"></md-outlined-text-field>
                <span class="at">@</span>
                <md-outlined-select name="domainId" label="Tên miền" required>
                  ${this.domains.map((d) => html`<md-select-option value=${d.id} ?selected=${d.name === primaryDomain}><div slot="headline">${d.name}</div></md-select-option>`)}
                </md-outlined-select>
              </div>
              <p class="hint">Địa chỉ sẽ được thêm làm bí danh của ${store.email}: thư gửi tới cũng vào hộp thư này. Địa chỉ đang thuộc hộp thư khác không thể dùng.</p>`}
        <md-outlined-text-field name="name" label="Tên hiển thị" .value=${e?.name || store.defaultIdentity?.name || ''} supporting-text="Người nhận thấy: Tên <địa chỉ>"></md-outlined-text-field>
        <md-outlined-text-field name="replyTo" label="Trả lời tới (tuỳ chọn)" .value=${(e?.replyTo || []).map((a) => a.email).join(', ')} placeholder="hotro@vidu.com" supporting-text="Thư trả lời sẽ được gửi tới địa chỉ này"></md-outlined-text-field>
        ${this.error ? html`<div class="err">${this.error}</div>` : nothing}
      </form>
      <div slot="actions">
        <md-text-button @click=${() => (this.open = false)}>Huỷ</md-text-button>
        <md-filled-button form="sf" type="submit" ?disabled=${this.busy}>${this.busy ? 'Đang lưu…' : e ? 'Lưu' : 'Thêm'}</md-filled-button>
      </div>
    </md-dialog>`;
  }
}
customElements.define('sender-dialog', SenderDialog);

/** Opens the dialog; resolves with the created/updated identity, or null when cancelled. */
export function senderDialog(edit?: Identity): Promise<Identity | null> {
  const d = document.createElement('sender-dialog') as SenderDialog;
  d.edit = edit;
  document.body.appendChild(d);
  return new Promise((resolve) => (d.resolve = resolve)).catch((e) => (toastError(e), null)) as Promise<Identity | null>;
}
