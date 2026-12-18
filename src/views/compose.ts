import { css, html, LitElement, nothing } from 'lit';
import { store, StoreController } from '../store';
import { senderDialog } from './sender-dialog';
import { confirmDialog, icon, shared, toast, toastError } from '../ui';
import {
  addrFull, destroyEmails, formatSize, longDate, parseAddresses, plainBody, saveDraft, sendEmail,
  type Email, type Identity, type OutgoingAttachment,
} from '../mail';

export interface ComposeInit {
  mode?: 'new' | 'reply' | 'replyAll' | 'forward';
  source?: Email;
  draft?: Email;
  to?: string;
}

let instance: MailCompose | undefined;
export const openCompose = (init: ComposeInit) => instance?.start(init);

const prefix = (p: string, s: string) => (new RegExp(`^${p}:`, 'i').test(s.trim()) ? s : `${p}: ${s}`);
const quote = (t: string) => t.split('\n').map((l) => `> ${l}`).join('\n');

type Att = OutgoingAttachment & { uploading?: boolean };

class MailCompose extends LitElement {
  static properties = {
    open: { state: true }, min: { state: true }, full: { state: true }, showCc: { state: true },
    to: { state: true }, cc: { state: true }, bcc: { state: true }, subject: { state: true }, body: { state: true },
    atts: { state: true }, identityId: { state: true }, sending: { state: true },
  };
  open = false;
  min = false;
  full = false;
  showCc = false;
  to = '';
  cc = '';
  bcc = '';
  subject = '';
  body = '';
  atts: Att[] = [];
  identityId = '';
  sending = false;
  private draftId?: string;
  private inReplyTo?: string[] | null;
  private references?: string[] | null;
  private initial = '';

  static styles = [
    shared,
    css`
      .win {
        position: fixed;
        right: 24px;
        bottom: 0;
        z-index: 30;
        width: 540px;
        height: min(580px, calc(100vh - 80px));
        display: flex;
        flex-direction: column;
        background: var(--md-sys-color-surface-container-lowest);
        border-radius: 12px 12px 0 0;
        box-shadow: 0 8px 10px 1px rgb(0 0 0 / 0.14), 0 3px 14px 2px rgb(0 0 0 / 0.12), 0 5px 5px -3px rgb(0 0 0 / 0.2);
        overflow: hidden;
      }
      .win.min {
        height: 40px;
        width: 280px;
      }
      .win.full {
        inset: 6vh 8vw;
        width: auto;
        height: auto;
        border-radius: 16px;
      }
      .bar {
        display: flex;
        align-items: center;
        height: 40px;
        padding: 0 6px 0 16px;
        background: var(--compose-header-bg);
        font: 500 14px var(--md-ref-typeface-brand);
        cursor: pointer;
        flex-shrink: 0;
      }
      .bar span.t {
        flex: 1;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .bar md-icon-button {
        --md-icon-button-icon-size: 18px;
        width: 32px;
        height: 32px;
      }
      .f {
        display: flex;
        align-items: center;
        gap: 8px;
        margin: 0 16px;
        border-bottom: 1px solid var(--row-border);
        min-height: 40px;
        font-size: 14px;
      }
      .f label {
        color: var(--md-sys-color-on-surface-variant);
      }
      .f input,
      .f select {
        flex: 1;
        min-width: 0;
        border: 0;
        outline: 0;
        background: none;
        color: inherit;
        font: 14px var(--md-ref-typeface-plain);
        padding: 8px 0;
      }
      .f.from select { cursor: pointer; font-weight: 500; }
      .f .rt { font-size: 12px; color: var(--md-sys-color-on-surface-variant); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 40%; }
      .f select option {
        background: var(--md-sys-color-surface-container);
      }
      .lnk {
        border: 0;
        background: none;
        color: var(--md-sys-color-on-surface-variant);
        cursor: pointer;
        font-size: 13px;
        padding: 4px 6px;
        border-radius: 4px;
      }
      .lnk:hover {
        background: var(--nav-hover);
      }
      textarea {
        flex: 1;
        margin: 0;
        padding: 12px 16px;
        border: 0;
        outline: 0;
        resize: none;
        background: none;
        color: inherit;
        font: 14px/1.55 var(--md-ref-typeface-plain);
      }
      .atts {
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding: 0 16px 8px;
        max-height: 120px;
        overflow: auto;
      }
      .att {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 4px 4px 4px 12px;
        font-size: 13px;
        background: var(--md-sys-color-surface-container);
        border-radius: 8px;
      }
      .att .n {
        flex: 1;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-weight: 500;
        color: var(--md-sys-color-primary);
      }
      .foot {
        display: flex;
        align-items: center;
        gap: 4px;
        padding: 12px 16px;
        flex-shrink: 0;
      }
      .foot md-filled-button {
        --md-filled-button-container-shape: 18px;
        --md-filled-button-container-height: 36px;
      }
      input[type='file'] {
        display: none;
      }
      @media (max-width: 700px) {
        .win,
        .win.full {
          inset: 0;
          width: auto;
          height: auto;
          border-radius: 0;
        }
        .win.min {
          inset: auto 0 0 0;
          height: 44px;
          width: auto;
        }
      }
    `,
  ];

  readonly storeCtl = new StoreController(this);

  connectedCallback() {
    super.connectedCallback();
    instance = this;
  }

  private get identity(): Identity {
    return store.identities.find((i) => i.id === this.identityId) || store.defaultIdentity || { id: '', name: '', email: store.email };
  }

  private async pickSender(e: Event) {
    const sel = e.target as HTMLSelectElement;
    if (sel.value !== '__add') return (this.identityId = sel.value);
    sel.value = this.identity.id;
    const created = await senderDialog();
    if (created) this.identityId = created.id;
  }

  private snapshot() {
    return JSON.stringify([this.to, this.cc, this.bcc, this.subject, this.body, this.atts.map((a) => a.blobId)]);
  }

  private get dirty() {
    return this.snapshot() !== this.initial;
  }

  async start(init: ComposeInit) {
    if (this.open && this.dirty) await this.close();
    const me = store.email.toLowerCase();
    const ids = store.identities;
    const own = (a: { email: string }) => a.email.toLowerCase() === me || ids.some((i) => i.email.toLowerCase() === a.email.toLowerCase());
    Object.assign(this, { to: init.to || '', cc: '', bcc: '', subject: '', body: '', atts: [], showCc: false, draftId: undefined, inReplyTo: null, references: null, min: false, sending: false });
    this.identityId = store.defaultIdentity?.id || ids[0]?.id || '';
    const src = init.source;
    const d = init.draft;
    if (d) {
      this.to = (d.to || []).map(addrFull).join(', ');
      this.cc = (d.cc || []).map(addrFull).join(', ');
      this.bcc = (d.bcc || []).map(addrFull).join(', ');
      this.showCc = !!(this.cc || this.bcc);
      this.subject = d.subject || '';
      this.body = plainBody(d);
      this.atts = (d.attachments || []).filter((p) => p.blobId).map((p) => ({ blobId: p.blobId!, name: p.name || 'file', type: p.type, size: p.size || 0 }));
      this.draftId = d.id;
      this.inReplyTo = d.inReplyTo;
      this.references = d.references;
      const fromId = ids.find((i) => i.email === d.from?.[0]?.email);
      if (fromId) this.identityId = fromId.id;
    } else if (src) {
      const from = src.from?.[0];
      const header = `Vào ${longDate(src.sentAt || src.receivedAt)}, ${from ? addrFull(from) : ''} đã viết:`;
      // reply from the identity the message was addressed to
      const addressed = ids.find((i) => [...(src.to || []), ...(src.cc || [])].some((a) => a.email.toLowerCase() === i.email.toLowerCase()));
      if (addressed) this.identityId = addressed.id;
      if (init.mode === 'forward') {
        this.subject = prefix('Fwd', src.subject || '');
        this.body = `\n\n---------- Thư được chuyển tiếp ----------\nTừ: ${from ? addrFull(from) : ''}\nNgày: ${longDate(src.sentAt || src.receivedAt)}\nTiêu đề: ${src.subject || ''}\nTới: ${(src.to || []).map(addrFull).join(', ')}\n${src.cc?.length ? `Cc: ${src.cc.map(addrFull).join(', ')}\n` : ''}\n${plainBody(src)}`;
        this.atts = (src.attachments || []).filter((p) => p.blobId && !p.cid).map((p) => ({ blobId: p.blobId!, name: p.name || 'file', type: p.type, size: p.size || 0 }));
      } else {
        const sentByMe = from && own(from);
        const primary = sentByMe ? src.to || [] : src.replyTo?.length ? src.replyTo : src.from || [];
        this.to = primary.map(addrFull).join(', ');
        if (init.mode === 'replyAll') {
          const seen = new Set(primary.map((a) => a.email.toLowerCase()));
          const rest = [...(sentByMe ? [] : src.to || []), ...(src.cc || [])].filter((a) => !own(a) && !seen.has(a.email.toLowerCase()) && seen.add(a.email.toLowerCase()));
          this.cc = rest.map(addrFull).join(', ');
          this.showCc = !!this.cc;
        }
        this.subject = prefix('Re', src.subject || '');
        this.body = `\n\n${header}\n${quote(plainBody(src))}`;
        this.inReplyTo = src.messageId;
        this.references = [...(src.references || []), ...(src.messageId || [])];
      }
    }
    this.initial = d ? this.snapshot() : JSON.stringify(['', '', '', '', '', []]);
    this.open = true;
    await this.updateComplete;
    const ta = this.renderRoot.querySelector('textarea');
    const target = !this.to ? this.renderRoot.querySelector<HTMLInputElement>('input[name=to]') : ta;
    target?.focus();
    if (target === ta && ta && !d) ta.setSelectionRange(0, 0);
  }

  private outgoing() {
    const to = parseAddresses(this.to);
    const cc = parseAddresses(this.cc);
    const bcc = parseAddresses(this.bcc);
    return {
      invalid: [...to.invalid, ...cc.invalid, ...bcc.invalid],
      msg: {
        identity: this.identity, to: to.list, cc: cc.list, bcc: bcc.list, subject: this.subject, body: this.body,
        attachments: this.atts.filter((a) => !a.uploading), inReplyTo: this.inReplyTo, references: this.references,
      },
    };
  }

  private async send() {
    const { invalid, msg } = this.outgoing();
    if (invalid.length) return toast(`Địa chỉ không hợp lệ: ${invalid.join(', ')}`);
    if (!msg.to.length && !msg.cc.length && !msg.bcc.length) return toast('Vui lòng chỉ định ít nhất một người nhận');
    if (this.atts.some((a) => a.uploading)) return toast('Đang tải tệp đính kèm lên, vui lòng đợi');
    if (!msg.subject.trim() && !(await confirmDialog('Gửi thư không có tiêu đề?', 'Thư này không có tiêu đề.', 'Gửi'))) return;
    const drafts = store.role('drafts');
    const sent = store.role('sent');
    if (!drafts || !sent) return toast('Không tìm thấy thư mục Thư nháp/Đã gửi');
    this.sending = true;
    try {
      await sendEmail(store.jmap!, msg, drafts.id, sent.id, this.draftId);
      this.open = false;
      toast('Đã gửi thư');
      store.refresh();
    } catch (e) {
      toastError(e);
    } finally {
      this.sending = false;
    }
  }

  async close() {
    if (this.dirty && this.open) {
      const drafts = store.role('drafts');
      if (drafts) {
        try {
          this.draftId = await saveDraft(store.jmap!, this.outgoing().msg, drafts.id, this.draftId);
          toast('Đã lưu thư nháp');
          store.refresh();
        } catch (e) {
          toastError(e);
        }
      }
    }
    this.open = false;
  }

  private async discard() {
    if (this.draftId) await destroyEmails(store.jmap!, [this.draftId]).catch(toastError);
    this.open = false;
    toast('Đã huỷ thư nháp');
    store.refresh();
  }

  private async attach(files: FileList | null) {
    for (const file of Array.from(files || [])) {
      const att: Att = { blobId: '', name: file.name, type: file.type || 'application/octet-stream', size: file.size, uploading: true };
      this.atts = [...this.atts, att];
      try {
        const r = await store.jmap!.upload(file);
        att.blobId = r.blobId;
        att.uploading = false;
        this.atts = [...this.atts];
      } catch (e) {
        this.atts = this.atts.filter((a) => a !== att);
        toastError(e);
      }
    }
  }

  private key(e: KeyboardEvent) {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      this.send();
    } else if (e.key === 'Escape') this.close();
  }

  private field(name: 'to' | 'cc' | 'bcc', label: string) {
    return html`<div class="f"><label>${label}</label>
      <input name=${name} .value=${this[name]} @input=${(e: any) => (this[name] = e.target.value)} autocomplete="email" multiple />
      ${name === 'to' && !this.showCc ? html`<button class="lnk" @click=${() => (this.showCc = true)}>Cc Bcc</button>` : nothing}
    </div>`;
  }

  render() {
    if (!this.open) return nothing;
    const title = this.subject.trim() || 'Thư mới';
    return html`<div class="win ${this.min ? 'min' : ''} ${this.full ? 'full' : ''}" @keydown=${this.key}>
      <div class="bar" @click=${() => (this.min = !this.min)}>
        <span class="t">${title}</span>
        <md-icon-button title=${this.min ? 'Mở rộng' : 'Thu nhỏ'} @click=${(e: Event) => { e.stopPropagation(); this.min = !this.min; }}><md-icon>${this.min ? 'expand_less' : 'remove'}</md-icon></md-icon-button>
        <md-icon-button class="hide-sm" title=${this.full ? 'Thu vừa' : 'Toàn màn hình'} @click=${(e: Event) => { e.stopPropagation(); this.full = !this.full; this.min = false; }}><md-icon>${this.full ? 'close_fullscreen' : 'open_in_full'}</md-icon></md-icon-button>
        <md-icon-button title="Lưu & đóng" @click=${(e: Event) => { e.stopPropagation(); this.close(); }}><md-icon>close</md-icon></md-icon-button>
      </div>
      ${this.min
        ? nothing
        : html`
            <div class="f from"><label>Từ</label>
              <select aria-label="Người gửi" .value=${this.identity.id} @change=${this.pickSender}>
                ${store.identities.map((i) => html`<option value=${i.id} ?selected=${i.id === this.identity.id}>${i.name ? `${i.name} <${i.email}>` : i.email}</option>`)}
                ${store.isAdmin ? html`<option value="__add">＋ Thêm địa chỉ gửi…</option>` : nothing}
              </select>
              ${this.identity.replyTo?.length ? html`<span class="rt" title="Trả lời tới">↩ ${this.identity.replyTo.map((a) => a.email).join(', ')}</span>` : nothing}
            </div>
            ${this.field('to', 'Tới')}
            ${this.showCc ? html`${this.field('cc', 'Cc')}${this.field('bcc', 'Bcc')}` : nothing}
            <div class="f"><input name="subject" placeholder="Tiêu đề" .value=${this.subject} @input=${(e: any) => (this.subject = e.target.value)} /></div>
            <textarea .value=${this.body} @input=${(e: any) => (this.body = e.target.value)} aria-label="Nội dung"></textarea>
            ${this.atts.length
              ? html`<div class="atts">${this.atts.map((a) => html`<div class="att">
                  <span class="n">${a.name}</span><span class="muted">${a.uploading ? 'Đang tải lên…' : formatSize(a.size)}</span>
                  <md-icon-button title="Xoá tệp" @click=${() => (this.atts = this.atts.filter((x) => x !== a))}><md-icon>close</md-icon></md-icon-button>
                </div>`)}</div>`
              : nothing}
            ${this.sending ? html`<md-linear-progress indeterminate></md-linear-progress>` : nothing}
            <div class="foot">
              <md-filled-button ?disabled=${this.sending} @click=${this.send}>Gửi</md-filled-button>
              <md-icon-button title="Đính kèm tệp" @click=${() => this.renderRoot.querySelector<HTMLInputElement>('input[type=file]')!.click()}><md-icon>attach_file</md-icon></md-icon-button>
              <input type="file" multiple @change=${(e: any) => { this.attach(e.target.files); e.target.value = ''; }} />
              <span class="spacer"></span>
              <md-icon-button title="Huỷ thư nháp" @click=${this.discard}>${icon('delete')}</md-icon-button>
            </div>
          `}
    </div>`;
  }
}
customElements.define('mail-compose', MailCompose);
