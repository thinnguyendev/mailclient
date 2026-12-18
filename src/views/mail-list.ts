import { css, html, LitElement, nothing, type PropertyValues } from 'lit';
import { go, href, store, StoreController } from '../store';
import { icon, shared, toast, toastError } from '../ui';
import {
  addrName, avatarColor, destroyEmails, listThreads, loadEmail, mailboxIcon, mailboxLabel, moveEmails, setKeyword, shortDate,
  updateEmails, type Email, type Mailbox, type ThreadRow,
} from '../mail';
import { openCompose } from './compose';

const PAGE = 50;

class MailList extends LitElement {
  static properties = {
    box: {}, q: {}, page: { type: Number },
    rows: { state: true }, total: { state: true }, loading: { state: true }, selected: { state: true },
  };
  box = 'inbox';
  q?: string;
  page = 0;
  rows: ThreadRow[] = [];
  total = 0;
  loading = false;
  selected = new Set<string>();
  private rev = -1;
  private seq = 0;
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
        padding: 0 12px 0 8px;
        background: var(--md-sys-color-surface-container-lowest);
        border-bottom: 1px solid var(--row-border);
        flex-shrink: 0;
      }
      .toolbar .pager {
        font: 400 12px var(--md-ref-typeface-brand);
        color: var(--md-sys-color-on-surface-variant);
        padding: 0 8px;
        white-space: nowrap;
      }
      .title {
        font: 500 14px var(--md-ref-typeface-brand);
        color: var(--md-sys-color-on-surface-variant);
        padding: 0 8px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      md-linear-progress {
        position: absolute;
        left: 0;
        right: 0;
        top: 47px;
        z-index: 3;
      }
      .list {
        flex: 1;
        display: flex;
        flex-direction: column;
      }
      .r {
        position: relative;
        display: flex;
        align-items: center;
        height: 40px;
        padding: 0 16px 0 8px;
        box-shadow: inset 0 -1px 0 0 var(--row-border);
        background: var(--read-bg);
        cursor: pointer;
        font-size: 14px;
        color: var(--md-sys-color-on-surface);
        transition: background 0.08s;
      }
      .r.unread {
        background: var(--unread-bg);
        font-weight: 700;
      }
      .r.sel {
        background: var(--sel-bg);
      }
      .r:hover {
        box-shadow: inset 1px 0 0 var(--border-subtle), inset -1px 0 0 var(--border-subtle),
          0 1px 2px 0 rgb(60 64 67 / 0.3), 0 1px 3px 1px rgb(60 64 67 / 0.15);
        z-index: 1;
      }
      .r md-checkbox {
        margin: 0 4px 0 4px;
        flex-shrink: 0;
      }
      .star {
        border: 0;
        background: none;
        padding: 6px;
        cursor: pointer;
        color: var(--md-sys-color-on-surface-variant);
        border-radius: 50%;
        display: grid;
        flex-shrink: 0;
        opacity: 0.72;
      }
      .star:hover {
        opacity: 1;
        background: var(--nav-hover);
      }
      .star.on {
        color: var(--star);
        opacity: 1;
      }
      .from {
        width: 204px;
        flex-shrink: 0;
        padding: 0 24px 0 4px;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
        letter-spacing: 0.1px;
      }
      .from .n {
        font-weight: 400;
        font-size: 12px;
        color: var(--md-sys-color-on-surface-variant);
        margin-left: 4px;
      }
      .from .draft {
        color: var(--md-sys-color-error);
        font-weight: 400;
      }
      .subj {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
      }
      .subj .pv {
        font-weight: 400;
        color: var(--md-sys-color-on-surface-variant);
      }
      .meta {
        display: flex;
        align-items: center;
        gap: 6px;
        padding-left: 12px;
        flex-shrink: 0;
        font-size: 12px;
        color: var(--md-sys-color-on-surface-variant);
      }
      .meta .icon {
        font-size: 18px;
        color: var(--md-sys-color-on-surface-variant);
      }
      .hover {
        display: none;
        align-items: center;
        gap: 2px;
      }
      .hover md-icon-button {
        --md-icon-button-icon-size: 18px;
        width: 32px;
        height: 32px;
      }
      .r:hover .hover {
        display: flex;
      }
      .r:hover .date {
        display: none;
      }
      .av {
        display: none;
      }
      .m-star {
        display: none;
      }
      .date {
        min-width: 64px;
        text-align: right;
        font-family: var(--md-ref-typeface-brand);
      }
      .r.unread .date {
        color: var(--md-sys-color-on-surface);
        font-weight: 700;
      }

      @media (max-width: 700px) {
        .r {
          height: auto;
          min-height: 78px;
          align-items: flex-start;
          padding: 12px 12px 12px 16px;
          display: grid;
          grid-template-columns: 40px 1fr auto;
          grid-template-rows: auto auto auto;
          column-gap: 14px;
          box-shadow: none;
          background: none;
        }
        .r.unread {
          background: none;
        }
        .r md-checkbox,
        .hover {
          display: none !important;
        }
        .av {
          display: grid;
          grid-row: 1 / 4;
          width: 40px;
          height: 40px;
          border-radius: 50%;
          place-items: center;
          color: #fff;
          font: 500 17px var(--md-ref-typeface-brand);
        }
        .r.sel .av {
          background: var(--md-sys-color-primary) !important;
        }
        .from {
          width: auto;
          padding: 0;
          grid-column: 2;
        }
        .meta {
          grid-column: 3;
          grid-row: 1;
          padding: 0;
        }
        .r:hover .date {
          display: block;
        }
        .subj {
          grid-column: 2 / 4;
          white-space: nowrap;
        }
        .subj .pv {
          display: block;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .m-star {
          display: grid;
        }
        .star:not(.m-star) {
          display: none;
        }
        .star {
          grid-column: 3;
          grid-row: 2 / 4;
          justify-self: end;
          align-self: end;
          padding: 0;
        }
        .r:hover {
          box-shadow: none;
        }
      }
    `,
  ];

  private get mailbox(): Mailbox | undefined {
    return store.mailbox(this.box);
  }

  private filter() {
    const excl = [store.role('trash')?.id, store.role('junk')?.id].filter(Boolean);
    if (this.box === 'search') return { operator: 'AND', conditions: [{ text: this.q || '' }, { inMailboxOtherThan: excl }] };
    if (this.box === 'starred') return { operator: 'AND', conditions: [{ hasKeyword: '$flagged' }, { inMailboxOtherThan: excl }] };
    return { inMailbox: this.mailbox?.id };
  }

  /** Which messages of a thread an action applies to in the current view. */
  private scope = (e: Pick<Email, 'mailboxIds'>) => {
    const mb = this.mailbox;
    if (mb && this.box !== 'search' && this.box !== 'starred') return !!e.mailboxIds[mb.id];
    const trash = store.role('trash')?.id;
    return !trash || !e.mailboxIds[trash];
  };

  protected willUpdate(ch: PropertyValues) {
    if (ch.has('box') || ch.has('q')) this.selected = new Set();
    if (ch.has('box') || ch.has('q') || ch.has('page') || this.rev !== store.revision) {
      this.rev = store.revision;
      this.load();
    }
  }

  async load() {
    const j = store.jmap;
    if (!j || (!this.mailbox && this.box !== 'search' && this.box !== 'starred')) return;
    const seq = ++this.seq;
    this.loading = true;
    try {
      const { total, rows } = await listThreads(j, this.filter(), this.page * PAGE, PAGE, this.scope);
      if (seq !== this.seq) return;
      this.rows = rows;
      this.total = total;
      const ids = new Set(rows.map((r) => r.email.threadId));
      this.selected = new Set([...this.selected].filter((id) => ids.has(id)));
    } catch (e) {
      toastError(e);
    } finally {
      if (seq === this.seq) this.loading = false;
    }
  }

  private get selRows() {
    return this.rows.filter((r) => this.selected.has(r.email.threadId));
  }

  private toggle(r: ThreadRow, e: Event) {
    e.stopPropagation();
    const s = new Set(this.selected);
    s.has(r.email.threadId) ? s.delete(r.email.threadId) : s.add(r.email.threadId);
    this.selected = s;
  }

  private toggleAll() {
    this.selected = this.selected.size ? new Set() : new Set(this.rows.map((r) => r.email.threadId));
  }

  private async act(fn: () => Promise<unknown>, msg?: string, undo?: () => Promise<unknown>) {
    try {
      await fn();
      this.selected = new Set();
      if (msg) toast(msg, undo ? { label: 'Hoàn tác', run: () => undo().then(() => store.refresh(), toastError) } : undefined);
      await store.refresh();
    } catch (e) {
      toastError(e);
    }
  }

  private emailsOf(rows: ThreadRow[]) {
    return rows.flatMap((r) => r.emails);
  }

  private move(rows: ThreadRow[], to: string, msg: string) {
    const emails = this.emailsOf(rows);
    const before = emails.map((e) => ({ id: e.id, mailboxIds: { ...e.mailboxIds } }));
    const from = this.mailbox && this.box !== 'search' && this.box !== 'starred' ? this.mailbox.id : undefined;
    return this.act(() => moveEmails(store.jmap!, emails, to, from), msg, async () => {
      for (const b of before) await updateEmails(store.jmap!, { mailboxIds: b.mailboxIds }, [b.id]);
    });
  }

  private del(rows: ThreadRow[]) {
    const trash = store.role('trash');
    const n = rows.length;
    if (!trash || this.mailbox?.id === trash.id || this.mailbox?.role === 'junk') {
      return this.act(() => destroyEmails(store.jmap!, this.emailsOf(rows).map((e) => e.id)), `Đã xoá vĩnh viễn ${n} cuộc hội thoại`);
    }
    return this.move(rows, trash.id, `Đã chuyển ${n} cuộc hội thoại vào thùng rác`);
  }

  private mark(rows: ThreadRow[], kw: string, on: boolean) {
    return this.act(() => setKeyword(store.jmap!, this.emailsOf(rows).map((e) => e.id), kw, on));
  }

  private star(r: ThreadRow, e: Event) {
    e.stopPropagation();
    const ids = r.flagged ? r.emails.filter((x) => x.keywords?.$flagged).map((x) => x.id) : [r.email.id];
    r.flagged = !r.flagged;
    this.requestUpdate();
    setKeyword(store.jmap!, ids, '$flagged', r.flagged).then(() => store.refresh(), toastError);
  }

  private async open(r: ThreadRow) {
    if (r.email.keywords?.$draft) {
      const full = await loadEmail(store.jmap!, r.email.id).catch(toastError);
      if (full) openCompose({ draft: full });
      return;
    }
    go(href({ box: this.box, threadId: r.email.threadId, q: this.q }));
  }

  private who(r: ThreadRow) {
    const me = store.email.toLowerCase();
    const role = this.mailbox?.role;
    if (role === 'sent' || role === 'drafts') {
      const to = (r.email.to || []).map(addrName).join(', ');
      return html`${role === 'drafts' ? html`<span class="draft">Thư nháp</span> ` : nothing}${to ? `Tới: ${to}` : '(không có người nhận)'}`;
    }
    const names: string[] = [];
    for (const e of r.emails) {
      const a = e.from?.[0];
      if (!a) continue;
      const n = a.email.toLowerCase() === me ? 'tôi' : addrName(a);
      if (!names.includes(n)) names.push(n);
    }
    const hasDraft = r.emails.some((e) => e.keywords?.$draft);
    return html`${names.slice(-3).join(', ') || addrName(r.email.from?.[0])}${hasDraft ? html`, <span class="draft">Nháp</span>` : nothing}${r.emails.length > 1 ? html`<span class="n">${r.emails.length}</span>` : nothing}`;
  }

  private heading() {
    if (this.box === 'search') return `Kết quả tìm kiếm: “${this.q}”`;
    if (this.box === 'starred') return 'Có gắn dấu sao';
    return this.mailbox ? mailboxLabel(this.mailbox) : '';
  }

  private renderToolbar() {
    const sel = this.selRows;
    const all = this.selected.size > 0 && this.selected.size === this.rows.length;
    const trash = store.role('trash');
    const junk = store.role('junk');
    const inbox = store.role('inbox');
    const archive = store.role('archive');
    const role = this.mailbox?.role;
    const from = this.page * PAGE;
    return html`<div class="toolbar">
      <md-checkbox touch-target="wrapper" aria-label="Chọn tất cả" ?checked=${all} ?indeterminate=${this.selected.size > 0 && !all} @change=${this.toggleAll}></md-checkbox>
      ${sel.length
        ? html`
            ${role === 'inbox' && archive
              ? html`<md-icon-button title="Lưu trữ" @click=${() => this.move(sel, archive.id, 'Đã lưu trữ cuộc hội thoại')}><md-icon>archive</md-icon></md-icon-button>`
              : nothing}
            ${role === 'junk' && inbox
              ? html`<md-icon-button title="Không phải thư rác" @click=${() => this.move(sel, inbox.id, 'Đã chuyển vào hộp thư đến')}><md-icon>report</md-icon></md-icon-button>`
              : junk && role !== 'trash' ? html`<md-icon-button title="Báo cáo thư rác" @click=${() => this.move(sel, junk.id, 'Đã chuyển vào thư rác')}><md-icon>report</md-icon></md-icon-button>` : nothing}
            ${role === 'trash' && inbox ? html`<md-icon-button title="Khôi phục" @click=${() => this.move(sel, inbox.id, 'Đã khôi phục vào hộp thư đến')}><md-icon>restore_from_trash</md-icon></md-icon-button>` : nothing}
            <md-icon-button title=${role === 'trash' || !trash ? 'Xoá vĩnh viễn' : 'Xoá'} @click=${() => this.del(sel)}><md-icon>delete</md-icon></md-icon-button>
            ${sel.some((r) => r.unread)
              ? html`<md-icon-button title="Đánh dấu là đã đọc" @click=${() => this.mark(sel, '$seen', true)}><md-icon>mark_email_read</md-icon></md-icon-button>`
              : html`<md-icon-button title="Đánh dấu là chưa đọc" @click=${() => this.mark(sel, '$seen', false)}><md-icon>mark_email_unread</md-icon></md-icon-button>`}
            <span style="position:relative">
              <md-icon-button id="mv" title="Di chuyển tới" @click=${() => this.renderRoot.querySelector<any>('#mvmenu').show()}><md-icon>drive_file_move</md-icon></md-icon-button>
              <md-menu id="mvmenu" anchor="mv" positioning="popover" @close-menu=${(e: any) => { const id = e.detail.initiator.dataset.id; const m = store.mailbox(id); if (m) this.move(sel, id, `Đã chuyển tới ${mailboxLabel(m)}`); }}>
                ${store.mailboxes.filter((m) => m.id !== this.mailbox?.id && m.role !== 'drafts' && m.role !== 'sent').map((m) =>
                  html`<md-menu-item data-id=${m.id}><md-icon slot="start">${mailboxIcon(m)}</md-icon><div slot="headline">${mailboxLabel(m)}</div></md-menu-item>`)}
              </md-menu>
            </span>
            <span class="pager">Đã chọn ${sel.length}</span>`
        : html`<md-icon-button title="Làm mới" @click=${() => store.refresh()}><md-icon>refresh</md-icon></md-icon-button>
            <span class="title">${this.heading()}</span>`}
      <span class="spacer"></span>
      ${this.total
        ? html`<span class="pager">${from + 1}–${Math.min(from + PAGE, this.total)} trong ${this.total}</span>
            <md-icon-button ?disabled=${this.page === 0} title="Mới hơn" @click=${() => go(href({ box: this.box, q: this.q, page: this.page - 1 }))}><md-icon>chevron_left</md-icon></md-icon-button>
            <md-icon-button ?disabled=${from + PAGE >= this.total} title="Cũ hơn" @click=${() => go(href({ box: this.box, q: this.q, page: this.page + 1 }))}><md-icon>chevron_right</md-icon></md-icon-button>`
        : nothing}
    </div>`;
  }

  private renderRow(r: ThreadRow) {
    const e = r.email;
    const sel = this.selected.has(e.threadId);
    const trash = store.role('trash');
    const archive = store.role('archive');
    const name = addrName(e.from?.[0]) || '?';
    return html`<div class="r ${r.unread ? 'unread' : ''} ${sel ? 'sel' : ''}" @click=${() => this.open(r)}>
      <span class="av" style="background:${avatarColor(name)}" @click=${(ev: Event) => this.toggle(r, ev)}>${sel ? icon('check') : name[0]?.toUpperCase()}</span>
      <md-checkbox touch-target="wrapper" ?checked=${sel} @click=${(ev: Event) => this.toggle(r, ev)}></md-checkbox>
      <button class="star ${r.flagged ? 'on' : ''} hide-sm" title=${r.flagged ? 'Bỏ gắn dấu sao' : 'Gắn dấu sao'} @click=${(ev: Event) => this.star(r, ev)}>${icon('star', r.flagged)}</button>
      <div class="from">${this.who(r)}</div>
      <div class="subj">${e.subject || '(không có tiêu đề)'}<span class="pv"> – ${e.preview || ''}</span></div>
      <div class="meta">
        ${e.hasAttachment ? icon('attach_file') : nothing}
        <span class="hover">
          ${this.mailbox?.role === 'inbox' && archive
            ? html`<md-icon-button title="Lưu trữ" @click=${(ev: Event) => { ev.stopPropagation(); this.move([r], archive.id, 'Đã lưu trữ cuộc hội thoại'); }}><md-icon>archive</md-icon></md-icon-button>`
            : nothing}
          <md-icon-button title=${trash && this.mailbox?.id !== trash.id ? 'Xoá' : 'Xoá vĩnh viễn'} @click=${(ev: Event) => { ev.stopPropagation(); this.del([r]); }}><md-icon>delete</md-icon></md-icon-button>
          <md-icon-button title=${r.unread ? 'Đánh dấu là đã đọc' : 'Đánh dấu là chưa đọc'} @click=${(ev: Event) => { ev.stopPropagation(); this.mark([r], '$seen', r.unread); }}><md-icon>${r.unread ? 'mark_email_read' : 'mark_email_unread'}</md-icon></md-icon-button>
        </span>
        <span class="date">${shortDate(e.receivedAt)}</span>
      </div>
      <button class="star m-star ${r.flagged ? 'on' : ''}" @click=${(ev: Event) => this.star(r, ev)}>${icon('star', r.flagged)}</button>
    </div>`;
  }

  render() {
    return html`${this.renderToolbar()}
      ${this.loading ? html`<md-linear-progress indeterminate></md-linear-progress>` : nothing}
      <div class="list">
        ${this.rows.length
          ? this.rows.map((r) => this.renderRow(r))
          : this.loading ? nothing
          : html`<div class="empty">${icon(this.box === 'search' ? 'search' : 'inbox')}${this.box === 'search' ? 'Không tìm thấy thư nào' : 'Không có thư nào'}</div>`}
      </div>`;
  }
}
customElements.define('mail-list', MailList);
