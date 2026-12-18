import { css, html, LitElement, nothing, type PropertyValues } from 'lit';
import { go, href, store, StoreController } from '../store';
import { icon, shared, toast, toastError } from '../ui';
import {
  addrFull, addrName, avatarColor, destroyEmails, displayBody, formatSize, loadThread, longDate, mailboxIcon, mailboxLabel,
  moveEmails, setKeyword, shortDate, type BodyPart, type Email,
} from '../mail';
import { openCompose } from './compose';
import type { Jmap } from '../jmap';

/* ---------- Sandboxed message body ---------- */

const REMOTE_RE = /(<img[^>]+src\s*=\s*["']?\s*https?:|url\(\s*["']?\s*https?:|<img[^>]+srcset)/i;

class MailBody extends LitElement {
  static properties = { email: { attribute: false }, jmap: { attribute: false }, remote: { state: true }, doc: { state: true } };
  email!: Email;
  /** Account to load inline images from (defaults to the signed-in mailbox). */
  jmap?: Jmap;
  remote = false;
  doc = '';
  private ro?: ResizeObserver;
  private hasRemote = false;

  static styles = [
    shared,
    css`
      :host { display: block; }
      iframe { display: block; width: 100%; border: 0; height: 60px; border-radius: 8px; }
      .banner { display: flex; align-items: center; gap: 8px; padding: 6px 8px 6px 16px; margin-bottom: 12px; font-size: 13px; border-radius: 12px; background: var(--md-sys-color-surface-container); color: var(--md-sys-color-on-surface-variant); }
    `,
  ];

  protected willUpdate(ch: PropertyValues) {
    if (ch.has('email') || ch.has('remote')) this.build();
  }

  private async build() {
    const e = this.email;
    let { html: body, isHtml } = displayBody(e);
    this.hasRemote = isHtml && REMOTE_RE.test(body);
    const inline = [...(e.attachments || []), ...(e.htmlBody || [])].filter((p) => p.cid && p.blobId);
    for (const p of inline) {
      const cid = p.cid!.replace(/^<|>$/g, '');
      if (!body.includes(`cid:${cid}`)) continue;
      try {
        if ((p.size || 0) > 5_000_000) continue;
        const blob = await (this.jmap ?? store.jmap)!.download(p.blobId!, p.name || 'image', p.type);
        const url = await new Promise<string>((res) => {
          const fr = new FileReader();
          fr.onload = () => res(String(fr.result));
          fr.readAsDataURL(blob);
        });
        body = body.split(`cid:${cid}`).join(url);
      } catch {
        /* ignore broken inline image */
      }
    }
    const cs = getComputedStyle(document.documentElement);
    const fg = isHtml ? '#1f1f1f' : cs.getPropertyValue('--md-sys-color-on-surface');
    const bg = isHtml ? '#ffffff' : cs.getPropertyValue('--md-sys-color-surface-container-lowest');
    const link = isHtml ? '#0b57d0' : cs.getPropertyValue('--md-sys-color-primary');
    const csp = `default-src 'none'; style-src 'unsafe-inline'; img-src data: ${this.remote ? 'https: http:' : ''}; font-src data:; media-src data:`;
    this.doc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"><style>
      html{background:${bg};color-scheme:${isHtml ? 'light' : 'normal'}}
      body{margin:0;padding:${isHtml ? '12px' : '0'};font:14px/1.5 Roboto,Arial,sans-serif;color:${fg};overflow-wrap:anywhere;overflow-y:hidden}
      a{color:${link}} img{max-width:100%;height:auto} pre{white-space:pre-wrap}
      blockquote{margin:0 0 0 .8ex;border-left:2px solid #ccc;padding-left:1ex;color:#666}
      table{max-width:100%}
    </style></head><body>${body}</body></html>`;
  }

  private loaded(ev: Event) {
    const f = ev.target as HTMLIFrameElement;
    const d = f.contentDocument;
    if (!d) return;
    const fit = () => (f.style.height = `${Math.max(d.documentElement.scrollHeight, d.body?.scrollHeight || 0) + 4}px`);
    fit();
    this.ro?.disconnect();
    this.ro = new ResizeObserver(fit);
    this.ro.observe(d.documentElement);
    d.querySelectorAll('img').forEach((img) => img.addEventListener('load', fit));
    d.querySelectorAll('a[href]').forEach((a) => a.setAttribute('rel', 'noopener noreferrer'));
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.ro?.disconnect();
  }

  render() {
    return html`${this.hasRemote && !this.remote
        ? html`<div class="banner">${icon('image')}<span class="spacer">Hình ảnh từ bên ngoài đã bị ẩn để bảo vệ quyền riêng tư.</span><md-text-button @click=${() => (this.remote = true)}>Hiển thị hình ảnh</md-text-button></div>`
        : nothing}
      <iframe sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" referrerpolicy="no-referrer" .srcdoc=${this.doc} @load=${this.loaded} title="Nội dung thư"></iframe>`;
  }
}
customElements.define('mail-body', MailBody);

/* ---------- Conversation view ---------- */

class MailReader extends LitElement {
  static properties = { threadId: {}, box: {}, emails: { state: true }, open: { state: true }, loading: { state: true } };
  threadId = '';
  box = 'inbox';
  emails: Email[] = [];
  open = new Set<string>();
  loading = true;
  private rev = -1;
  readonly storeCtl = new StoreController(this);

  static styles = [
    shared,
    css`
      :host {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-height: 100%;
      }
      .toolbar {
        position: sticky;
        top: 0;
        z-index: 2;
        display: flex;
        align-items: center;
        gap: 2px;
        height: 48px;
        padding: 0 8px;
        background: var(--md-sys-color-surface-container-lowest);
        border-bottom: 1px solid var(--row-border);
        flex-shrink: 0;
      }
      .thread {
        width: 100%;
        max-width: 1080px;
      }
      .subject {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 20px 24px 12px 72px;
        flex-wrap: wrap;
      }
      .subject h1 {
        font-size: 22px;
        line-height: 28px;
      }
      .lbl {
        display: inline-flex;
        align-items: center;
        height: 20px;
        padding: 0 8px;
        border-radius: 4px;
        font: 500 11px var(--md-ref-typeface-brand);
        background: var(--md-sys-color-surface-container-high);
        color: var(--md-sys-color-on-surface-variant);
      }
      .msg {
        padding: 0 24px 0 16px;
        border-bottom: 1px solid var(--row-border);
      }
      .msg:last-of-type {
        border-bottom: 0;
      }
      .head {
        display: flex;
        gap: 16px;
        padding: 16px 0 8px;
        cursor: pointer;
        align-items: flex-start;
      }
      .av {
        width: 40px;
        height: 40px;
        border-radius: 50%;
        display: grid;
        place-items: center;
        color: #fff;
        font: 500 17px var(--md-ref-typeface-brand);
        flex-shrink: 0;
      }
      .who {
        flex: 1;
        min-width: 0;
      }
      .who b {
        font: 600 14px var(--md-ref-typeface-brand);
      }
      .who .addr {
        font-size: 12px;
        color: var(--md-sys-color-on-surface-variant);
      }
      .to-btn {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        margin-top: 2px;
        padding: 0;
        border: 0;
        background: none;
        font: 12px var(--md-ref-typeface-plain);
        color: var(--md-sys-color-on-surface-variant);
        cursor: pointer;
        max-width: 100%;
      }
      .to-btn span:first-child {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .to-btn .icon {
        font-size: 16px;
      }
      .snip {
        font-size: 14px;
        color: var(--md-sys-color-on-surface-variant);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        margin-top: 2px;
      }
      .date {
        font-size: 12px;
        color: var(--md-sys-color-on-surface-variant);
        white-space: nowrap;
        padding-top: 4px;
      }
      .body {
        padding: 4px 0 16px 56px;
      }
      .details {
        font-size: 12px;
        color: var(--md-sys-color-on-surface-variant);
        margin: 0 0 14px 56px;
        padding: 12px 16px;
        border-radius: 12px;
        border: 1px solid var(--border-subtle);
        background: var(--md-sys-color-surface-container-low);
        display: grid;
        grid-template-columns: auto 1fr;
        gap: 4px 12px;
      }
      .atts {
        display: flex;
        flex-wrap: wrap;
        gap: 12px;
        padding: 8px 0 16px 56px;
      }
      .att {
        display: flex;
        align-items: center;
        gap: 10px;
        width: 220px;
        padding: 10px 12px;
        border: 1px solid var(--border-subtle);
        border-radius: 12px;
        cursor: pointer;
        background: var(--md-sys-color-surface-container-low);
        color: inherit;
        text-align: left;
        font: inherit;
        position: relative;
        overflow: hidden;
      }
      .att .icon {
        color: var(--md-sys-color-error);
        font-size: 24px;
      }
      .att .n {
        font-size: 13px;
        font-weight: 500;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .att .z {
        font-size: 12px;
        color: var(--md-sys-color-on-surface-variant);
      }
      .replies {
        display: flex;
        gap: 10px;
        padding: 16px 24px 36px 72px;
        flex-wrap: wrap;
      }
      .replies md-outlined-button {
        --md-outlined-button-container-shape: 20px;
      }
      .star {
        color: var(--md-sys-color-on-surface-variant);
      }
      .star.on {
        color: var(--star);
      }
      .draft {
        color: var(--md-sys-color-error);
        font-weight: 500;
      }
      @media (max-width: 700px) {
        .subject {
          padding: 14px 16px 8px;
        }
        .msg {
          padding: 0 12px;
        }
        .body,
        .atts,
        .details {
          padding-left: 0;
          margin-left: 0;
        }
        .details {
          padding: 12px;
        }
        .replies {
          padding: 16px 12px 96px;
        }
        .att {
          width: 100%;
        }
      }
    `,
  ];

  private get visible() {
    const trash = store.role('trash')?.id;
    const inTrash = this.box === 'trash' || store.mailbox(this.box)?.id === trash;
    return this.emails.filter((e) => inTrash || !trash || !e.mailboxIds[trash]);
  }

  protected willUpdate(ch: PropertyValues) {
    if (ch.has('threadId')) {
      this.emails = [];
      this.loading = true;
      this.load(true);
    } else if (this.rev !== store.revision) this.load(false);
    this.rev = store.revision;
  }

  private async load(first: boolean) {
    try {
      const list = (await loadThread(store.jmap!, this.threadId)).sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
      this.emails = list;
      if (first) {
        const vis = this.visible;
        const unread = vis.filter((e) => !e.keywords?.$seen);
        this.open = new Set([...unread.map((e) => e.id), vis[vis.length - 1]?.id].filter(Boolean));
        if (unread.length) setKeyword(store.jmap!, unread.map((e) => e.id), '$seen', true).then(() => store.refresh(), () => {});
      }
      if (!this.visible.length && !first) this.back();
    } catch (e) {
      toastError(e);
    } finally {
      this.loading = false;
    }
  }

  private back() {
    go(href({ box: this.box, q: store.route.view === 'mail' ? store.route.q : undefined }));
  }

  private async moveAll(to: string, msg: string) {
    try {
      const vis = this.visible;
      await moveEmails(store.jmap!, vis, to);
      toast(msg);
      this.back();
      store.refresh();
    } catch (e) {
      toastError(e);
    }
  }

  private async deleteAll() {
    const trash = store.role('trash');
    const box = store.mailbox(this.box);
    if (!trash || box?.id === trash.id || box?.role === 'junk') {
      try {
        await destroyEmails(store.jmap!, this.visible.map((e) => e.id));
        toast('Đã xoá vĩnh viễn cuộc hội thoại');
        this.back();
        store.refresh();
      } catch (e) {
        toastError(e);
      }
    } else this.moveAll(trash.id, 'Đã chuyển cuộc hội thoại vào thùng rác');
  }

  private async markUnread() {
    const last = this.visible[this.visible.length - 1];
    if (!last) return;
    await setKeyword(store.jmap!, [last.id], '$seen', false).catch(toastError);
    this.back();
    store.refresh();
  }

  private async toggleStar(e: Email, ev: Event) {
    ev.stopPropagation();
    const on = !e.keywords?.$flagged;
    e.keywords = { ...e.keywords, $flagged: on };
    this.requestUpdate();
    await setKeyword(store.jmap!, [e.id], '$flagged', on).catch(toastError);
    store.refresh();
  }

  private async deleteOne(e: Email) {
    const trash = store.role('trash');
    try {
      if (!trash || e.mailboxIds[trash.id]) await destroyEmails(store.jmap!, [e.id]);
      else await moveEmails(store.jmap!, [e], trash.id);
      toast('Đã xoá thư');
      store.refresh();
    } catch (err) {
      toastError(err);
    }
  }

  private async download(p: BodyPart) {
    try {
      const blob = await store.jmap!.download(p.blobId!, p.name || 'attachment', p.type);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = p.name || 'attachment';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    } catch (e) {
      toastError(e);
    }
  }

  private toggleOpen(id: string) {
    const s = new Set(this.open);
    s.has(id) ? s.delete(id) : s.add(id);
    this.open = s;
  }

  private renderMsg(e: Email, i: number, all: Email[]) {
    const from = e.from?.[0];
    const name = addrName(from) || '?';
    const isOpen = this.open.has(e.id);
    const me = store.email.toLowerCase();
    const recips = [...(e.to || []), ...(e.cc || [])].map((a) => (a.email.toLowerCase() === me ? 'tôi' : addrName(a))).join(', ');
    const atts = (e.attachments || []).filter((p) => p.blobId && !(p.cid && p.disposition === 'inline' && p.type.startsWith('image/')));
    if (e.keywords?.$draft) {
      return html`<div class="msg"><div class="head" @click=${() => openCompose({ draft: e })}>
        <div class="av" style="background:${avatarColor(name)}">${name[0]?.toUpperCase()}</div>
        <div class="who"><span class="draft">Thư nháp</span><div class="snip">${e.preview}</div></div>
        <div class="date">${shortDate(e.receivedAt)}</div></div></div>`;
    }
    return html`<div class="msg">
      <div class="head" @click=${() => (i < all.length - 1 || !isOpen) && this.toggleOpen(e.id)}>
        <div class="av" style="background:${avatarColor(name)}">${name[0]?.toUpperCase()}</div>
        <div class="who">
          <div><b>${name}</b> ${isOpen && from ? html`<span class="addr">&lt;${from.email}&gt;</span>` : nothing}</div>
          ${isOpen
            ? html`<button class="to-btn" title="Hiện chi tiết" @click=${(ev: Event) => { ev.stopPropagation(); this.msgAction('details', e); }}>
                <span>tới ${recips || '(không có)'}</span>${icon('arrow_drop_down')}
              </button>`
            : html`<div class="snip">${e.preview}</div>`}
        </div>
        <div class="date">${isOpen ? longDate(e.receivedAt) : shortDate(e.receivedAt)}</div>
        ${isOpen
          ? html`<md-icon-button class="star ${e.keywords?.$flagged ? 'on' : ''}" title="Gắn dấu sao" @click=${(ev: Event) => this.toggleStar(e, ev)}><span class="icon ${e.keywords?.$flagged ? 'fill' : ''}">star</span></md-icon-button>
              <md-icon-button title="Trả lời" @click=${(ev: Event) => { ev.stopPropagation(); openCompose({ mode: 'reply', source: e }); }}><md-icon>reply</md-icon></md-icon-button>
              <span style="position:relative" @click=${(ev: Event) => ev.stopPropagation()}>
                <md-icon-button id="more-${e.id}" title="Thêm" @click=${() => this.renderRoot.querySelector<any>(`#menu-${e.id}`).show()}><md-icon>more_vert</md-icon></md-icon-button>
                <md-menu id="menu-${e.id}" anchor="more-${e.id}" positioning="popover" @close-menu=${(ev: any) => this.msgAction(ev.detail.initiator.dataset.act, e)}>
                  <md-menu-item data-act="replyAll"><md-icon slot="start">reply_all</md-icon><div slot="headline">Trả lời tất cả</div></md-menu-item>
                  <md-menu-item data-act="forward"><md-icon slot="start">forward</md-icon><div slot="headline">Chuyển tiếp</div></md-menu-item>
                  <md-menu-item data-act="details"><md-icon slot="start">info</md-icon><div slot="headline">Chi tiết người gửi/nhận</div></md-menu-item>
                  <md-menu-item data-act="unread"><md-icon slot="start">mark_email_unread</md-icon><div slot="headline">Đánh dấu là chưa đọc</div></md-menu-item>
                  <md-menu-item data-act="delete"><md-icon slot="start">delete</md-icon><div slot="headline">Xoá thư này</div></md-menu-item>
                </md-menu>
              </span>`
          : nothing}
      </div>
      ${isOpen
        ? html`${this.details.has(e.id)
              ? html`<div class="details">
                  <span>từ:</span><span>${(e.from || []).map(addrFull).join(', ')}</span>
                  ${e.replyTo?.length ? html`<span>trả lời:</span><span>${e.replyTo.map(addrFull).join(', ')}</span>` : nothing}
                  <span>tới:</span><span>${(e.to || []).map(addrFull).join(', ')}</span>
                  ${e.cc?.length ? html`<span>cc:</span><span>${e.cc.map(addrFull).join(', ')}</span>` : nothing}
                  ${e.bcc?.length ? html`<span>bcc:</span><span>${e.bcc.map(addrFull).join(', ')}</span>` : nothing}
                  <span>ngày:</span><span>${longDate(e.sentAt || e.receivedAt)}</span>
                  <span>tiêu đề:</span><span>${e.subject}</span>
                </div>`
              : nothing}
            <div class="body"><mail-body .email=${e}></mail-body></div>
            ${atts.length
              ? html`<div class="atts">${atts.map((p) => html`<button class="att" @click=${() => this.download(p)} title="Tải xuống ${p.name}">
                  <md-ripple></md-ripple>${icon(p.type.startsWith('image/') ? 'image' : 'attach_file')}
                  <div style="min-width:0"><div class="n">${p.name || 'tệp đính kèm'}</div><div class="z">${formatSize(p.size)}</div></div>
                </button>`)}</div>`
              : nothing}`
        : nothing}
    </div>`;
  }

  private details = new Set<string>();

  private msgAction(act: string | undefined, e: Email) {
    if (act === 'replyAll') openCompose({ mode: 'replyAll', source: e });
    else if (act === 'forward') openCompose({ mode: 'forward', source: e });
    else if (act === 'unread') setKeyword(store.jmap!, [e.id], '$seen', false).then(() => { this.back(); store.refresh(); }, toastError);
    else if (act === 'delete') this.deleteOne(e);
    else if (act === 'details') {
      this.details.has(e.id) ? this.details.delete(e.id) : this.details.add(e.id);
      this.requestUpdate();
    }
  }

  render() {
    const vis = this.visible;
    const last = vis.filter((e) => !e.keywords?.$draft).pop();
    const box = store.mailbox(this.box);
    const trash = store.role('trash');
    const junk = store.role('junk');
    const inbox = store.role('inbox');
    const labels = [...new Set(vis.flatMap((e) => Object.keys(e.mailboxIds)))].map((id) => store.mailbox(id)).filter((m) => m && m.role !== 'sent' && m.role !== 'drafts');
    return html`
      <div class="toolbar">
        <md-icon-button title="Quay lại" @click=${this.back}><md-icon>arrow_back</md-icon></md-icon-button>
        ${box?.role === 'junk' && inbox
          ? html`<md-icon-button title="Không phải thư rác" @click=${() => this.moveAll(inbox.id, 'Đã chuyển vào hộp thư đến')}><md-icon>report</md-icon></md-icon-button>`
          : junk && box?.role !== 'trash' ? html`<md-icon-button title="Báo cáo thư rác" @click=${() => this.moveAll(junk.id, 'Đã chuyển vào thư rác')}><md-icon>report</md-icon></md-icon-button>` : nothing}
        ${box?.role === 'trash' && inbox ? html`<md-icon-button title="Khôi phục" @click=${() => this.moveAll(inbox.id, 'Đã khôi phục')}><md-icon>restore_from_trash</md-icon></md-icon-button>` : nothing}
        <md-icon-button title=${box?.id === trash?.id ? 'Xoá vĩnh viễn' : 'Xoá'} @click=${this.deleteAll}><md-icon>delete</md-icon></md-icon-button>
        <md-icon-button title="Đánh dấu là chưa đọc" @click=${this.markUnread}><md-icon>mark_email_unread</md-icon></md-icon-button>
        <span style="position:relative">
          <md-icon-button id="mv" title="Di chuyển tới" @click=${() => this.renderRoot.querySelector<any>('#mvmenu').show()}><md-icon>drive_file_move</md-icon></md-icon-button>
          <md-menu id="mvmenu" anchor="mv" positioning="popover" @close-menu=${(e: any) => { const m = store.mailbox(e.detail.initiator.dataset.id); if (m) this.moveAll(m.id, `Đã chuyển tới ${mailboxLabel(m)}`); }}>
            ${store.mailboxes.filter((m) => m.role !== 'drafts' && m.role !== 'sent' && m.id !== box?.id).map((m) =>
              html`<md-menu-item data-id=${m.id}><md-icon slot="start">${mailboxIcon(m)}</md-icon><div slot="headline">${mailboxLabel(m)}</div></md-menu-item>`)}
          </md-menu>
        </span>
      </div>
      ${this.loading
        ? html`<md-linear-progress indeterminate></md-linear-progress>`
        : vis.length
          ? html`<div class="thread">
              <div class="subject"><h1>${vis[0].subject || '(không có tiêu đề)'}</h1>${labels.map((m) => html`<span class="lbl">${mailboxLabel(m!)}</span>`)}</div>
              ${vis.map((e, i, all) => this.renderMsg(e, i, all))}
              ${last
                ? html`<div class="replies">
                    <md-outlined-button @click=${() => openCompose({ mode: 'reply', source: last })}><md-icon slot="icon">reply</md-icon>Trả lời</md-outlined-button>
                    ${[...(last.to || []), ...(last.cc || [])].length > 1
                      ? html`<md-outlined-button @click=${() => openCompose({ mode: 'replyAll', source: last })}><md-icon slot="icon">reply_all</md-icon>Trả lời tất cả</md-outlined-button>`
                      : nothing}
                    <md-outlined-button @click=${() => openCompose({ mode: 'forward', source: last })}><md-icon slot="icon">forward</md-icon>Chuyển tiếp</md-outlined-button>
                  </div>`
                : nothing}
            </div>`
          : html`<div class="empty">${icon('mail')}Không tìm thấy cuộc hội thoại</div>`}
    `;
  }
}
customElements.define('mail-reader', MailReader);
