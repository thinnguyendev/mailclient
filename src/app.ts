import { css, html, LitElement, nothing } from 'lit';
import { go, href, store, StoreController } from './store';
import { icon, shared, toastError } from './ui';
import { avatarColor, mailboxIcon, mailboxLabel } from './mail';
import { openCompose } from './views/compose';
import './views/mail-list';
import './views/mail-reader';
import './views/compose';
import './views/settings';
import './views/admin-domains';
import './views/admin-accounts';
import './views/admin-aliases';
import './views/admin-smtp';
import './views/mail-flow';
import './views/admin-system';

class MailApp extends LitElement {
  static properties = {
    ready: { state: true },
    drawer: { state: true },
    failed: { state: true },
    acctOpen: { state: true },
    qInput: { state: true },
  };
  ready = false;
  drawer = matchMedia('(min-width: 900px)').matches;
  failed = false;
  acctOpen = false;
  qInput = '';
  readonly storeCtl = new StoreController(this);

  static styles = [
    shared,
    css`
      :host {
        display: flex;
        flex-direction: column;
        height: 100%;
        min-height: 100dvh;
        background: var(--md-sys-color-surface);
      }

      /* ---------- centered splash / auth / offline ---------- */
      .splash {
        flex: 1;
        width: 100%;
        min-height: 100dvh;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 24px;
      }
      .splash-card {
        width: 100%;
        max-width: 360px;
        margin: auto;
        display: flex;
        flex-direction: column;
        align-items: center;
        text-align: center;
        gap: 16px;
      }
      .splash-card img {
        width: 64px;
        height: 64px;
        object-fit: contain;
      }
      .splash-title {
        font: 400 24px/32px var(--md-ref-typeface-brand);
        color: var(--md-sys-color-on-surface);
      }
      .splash-sub {
        font-size: 14px;
        color: var(--md-sys-color-on-surface-variant);
        margin: -8px 0 0;
      }
      .splash-bar {
        width: 180px;
        --md-linear-progress-track-height: 4px;
        --md-linear-progress-active-indicator-height: 4px;
        border-radius: 2px;
        overflow: hidden;
      }

      /* ---------- Gmail top bar ---------- */
      header {
        display: flex;
        align-items: center;
        gap: 8px;
        height: 64px;
        padding: 0 12px;
        flex-shrink: 0;
      }
      .head-left {
        display: flex;
        align-items: center;
        gap: 4px;
        width: 236px;
        flex-shrink: 0;
      }
      .brand {
        display: inline-flex;
        align-items: center;
        gap: 10px;
        padding: 4px 8px 4px 4px;
        border-radius: 8px;
        font: 400 22px/28px var(--md-ref-typeface-brand);
        letter-spacing: -0.2px;
        color: var(--md-sys-color-on-surface-variant);
        text-decoration: none;
      }
      .brand img {
        width: 32px;
        height: 32px;
        object-fit: contain;
        display: block;
      }
      form.search {
        flex: 1;
        min-width: 0;
        max-width: 720px;
        height: 48px;
        display: flex;
        align-items: center;
        gap: 2px;
        padding: 0 6px;
        border-radius: 24px;
        background: var(--search-bg);
        transition: background 0.15s, box-shadow 0.15s;
      }
      form.search:focus-within {
        background: var(--md-sys-color-surface-container-lowest);
        box-shadow: 0 1px 1px 0 rgb(65 69 73 / 0.3), 0 1px 3px 1px rgb(65 69 73 / 0.15);
      }
      form.search input {
        flex: 1;
        min-width: 0;
        border: 0;
        outline: 0;
        background: none;
        color: var(--md-sys-color-on-surface);
        font: 16px var(--md-ref-typeface-plain);
      }
      form.search input::placeholder {
        color: var(--md-sys-color-on-surface-variant);
      }
      .head-actions {
        display: flex;
        align-items: center;
        gap: 2px;
        margin-left: auto;
        position: relative;
      }
      .nav-btn-on {
        border-radius: 50%;
        background: var(--md-sys-color-secondary-container);
      }
      .acct-pill {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        height: 40px;
        padding: 4px 4px 4px 12px;
        margin-left: 4px;
        border-radius: 20px;
        border: 1px solid var(--border-subtle);
        background: var(--md-sys-color-surface-container-lowest);
        color: var(--md-sys-color-on-surface-variant);
        font: 500 13px var(--md-ref-typeface-brand);
        cursor: pointer;
        transition: background 0.15s, box-shadow 0.15s;
      }
      .acct-pill:hover {
        background: var(--md-sys-color-surface-container);
      }
      .acct-domain {
        max-width: 130px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .avatar {
        width: 32px;
        height: 32px;
        border-radius: 50%;
        display: grid;
        place-items: center;
        color: #fff;
        font: 500 15px var(--md-ref-typeface-brand);
        flex-shrink: 0;
      }

      /* ---------- Google Account popover ---------- */
      .acct-backdrop {
        position: fixed;
        inset: 0;
        z-index: 40;
      }
      .acct-pop {
        position: fixed;
        top: 60px;
        right: 16px;
        z-index: 41;
        width: min(360px, calc(100vw - 24px));
        border-radius: 28px;
        padding: 16px;
        background: var(--acct-shell-bg);
        box-shadow: 0 4px 8px 3px rgb(0 0 0 / 0.15), 0 1px 3px rgb(0 0 0 / 0.3);
        display: flex;
        flex-direction: column;
        align-items: center;
        text-align: center;
        animation: pop 0.14s ease-out;
      }
      @keyframes pop {
        from { opacity: 0; transform: translateY(-6px) scale(0.98); }
      }
      .acct-top {
        width: 100%;
        display: flex;
        align-items: center;
        justify-content: center;
        position: relative;
        min-height: 32px;
        font: 500 13px var(--md-ref-typeface-brand);
        color: var(--md-sys-color-on-surface-variant);
      }
      .acct-top md-icon-button {
        position: absolute;
        right: -4px;
        top: -4px;
      }
      .acct-av-lg {
        width: 68px;
        height: 68px;
        border-radius: 50%;
        display: grid;
        place-items: center;
        color: #fff;
        font: 400 28px var(--md-ref-typeface-brand);
        margin: 12px 0 10px;
      }
      .acct-hi {
        font: 400 22px/28px var(--md-ref-typeface-brand);
        margin-bottom: 12px;
      }
      .acct-manage {
        display: inline-flex;
        align-items: center;
        height: 36px;
        padding: 0 20px;
        border-radius: 18px;
        border: 1px solid var(--md-sys-color-outline);
        color: var(--md-sys-color-primary);
        font: 500 14px var(--md-ref-typeface-brand);
        text-decoration: none;
        margin-bottom: 16px;
      }
      .acct-manage:hover {
        background: var(--nav-hover);
      }
      .acct-card {
        width: 100%;
        border-radius: 20px;
        background: var(--md-sys-color-surface-container-lowest);
        overflow: hidden;
        display: flex;
        flex-direction: column;
      }
      .acct-act {
        display: flex;
        align-items: center;
        gap: 14px;
        height: 48px;
        padding: 0 20px;
        border: 0;
        background: none;
        color: var(--md-sys-color-on-surface);
        font: 500 14px var(--md-ref-typeface-brand);
        text-decoration: none;
        cursor: pointer;
        text-align: left;
      }
      .acct-act + .acct-act {
        border-top: 2px solid var(--acct-shell-bg);
      }
      .acct-act:hover {
        background: var(--nav-hover);
      }
      .acct-foot {
        font-size: 12px;
        color: var(--md-sys-color-on-surface-variant);
        margin-top: 12px;
      }

      /* ---------- Gmail shell body & navigation ---------- */
      .body {
        flex: 1;
        display: flex;
        min-height: 0;
      }
      nav {
        width: 256px;
        flex-shrink: 0;
        overflow-y: auto;
        overflow-x: hidden;
        padding: 4px 12px 16px 12px;
        display: flex;
        flex-direction: column;
        transition: width 0.18s ease, padding 0.18s ease;
      }
      .compose-btn {
        position: relative;
        display: inline-flex;
        align-items: center;
        gap: 14px;
        height: 56px;
        padding: 0 24px 0 16px;
        margin: 4px 0 16px 4px;
        border: 0;
        border-radius: 16px;
        background: var(--compose-bg);
        color: var(--compose-fg);
        font: 500 14px var(--md-ref-typeface-brand);
        cursor: pointer;
        align-self: flex-start;
        overflow: hidden;
        white-space: nowrap;
        transition: box-shadow 0.2s ease;
      }
      .compose-btn .icon {
        font-size: 24px;
      }
      .compose-btn:hover {
        box-shadow: 0 1px 3px 0 rgb(60 64 67 / 0.3), 0 4px 8px 3px rgb(60 64 67 / 0.15);
      }
      .item {
        position: relative;
        display: flex;
        align-items: center;
        gap: 16px;
        height: 32px;
        padding: 0 12px 0 16px;
        border-radius: 16px;
        color: var(--md-sys-color-on-surface);
        text-decoration: none;
        font-size: 14px;
        white-space: nowrap;
        outline: none;
      }
      .item:hover:not(.active) {
        background: var(--nav-hover);
      }
      .item .label {
        flex: 1;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .item.active {
        background: var(--md-sys-color-secondary-container);
        color: var(--md-sys-color-on-secondary-container);
        font-family: var(--md-ref-typeface-brand);
        font-weight: 600;
      }
      .item.unread {
        font-weight: 700;
      }
      .item .count {
        font-size: 12px;
        font-weight: 600;
      }
      .section {
        display: flex;
        align-items: center;
        font: 500 13px var(--md-ref-typeface-brand);
        padding: 18px 12px 6px 16px;
        color: var(--md-sys-color-on-surface-variant);
      }
      nav.rail {
        width: 72px;
        padding: 4px 8px 16px;
        align-items: center;
      }
      nav.rail .label,
      nav.rail .count,
      nav.rail .section,
      nav.rail .compose-label {
        display: none;
      }
      nav.rail .compose-btn {
        width: 56px;
        padding: 0;
        margin: 4px auto 16px;
        justify-content: center;
        align-self: center;
      }
      nav.rail .item {
        padding: 0;
        justify-content: center;
        width: 48px;
        height: 32px;
        margin: 2px auto;
      }

      main {
        flex: 1;
        min-width: 0;
        margin: 0 16px 16px 0;
        border-radius: 16px;
        background: var(--md-sys-color-surface-container-lowest);
        overflow: auto;
        position: relative;
        display: flex;
        flex-direction: column;
      }
      .scrim {
        display: none;
      }
      .mobile-compose {
        display: none;
      }

      @media (max-width: 899px) {
        header {
          gap: 4px;
          padding: 0 8px;
        }
        .head-left {
          width: auto;
          gap: 0;
        }
        .brand,
        .acct-domain,
        .hide-mob {
          display: none;
        }
        .acct-pill {
          padding: 2px;
          margin-left: 2px;
          border: 0;
          background: none;
          height: auto;
        }
        nav {
          position: fixed;
          z-index: 20;
          top: 0;
          bottom: 0;
          left: 0;
          width: 280px;
          padding: 16px 12px;
          background: var(--md-sys-color-surface-container-low);
          border-radius: 0 24px 24px 0;
          transform: translateX(-100%);
          transition: transform 0.2s ease;
        }
        nav.open {
          transform: none;
          box-shadow: 0 8px 24px rgb(0 0 0 / 0.25);
        }
        nav .compose-btn {
          display: none;
        }
        .drawer-head {
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 4px 12px 16px 16px;
          font: 400 20px var(--md-ref-typeface-brand);
          color: var(--md-sys-color-on-surface-variant);
        }
        .drawer-head img {
          width: 28px;
          height: 28px;
          object-fit: contain;
        }
        .scrim.open {
          display: block;
          position: fixed;
          inset: 0;
          z-index: 19;
          background: rgb(0 0 0 / 0.32);
        }
        main {
          margin: 0;
          border-radius: 16px 16px 0 0;
        }
        .mobile-compose {
          display: inline-flex;
          position: fixed;
          right: 16px;
          bottom: 16px;
          z-index: 10;
          margin: 0;
          box-shadow: 0 3px 5px -1px rgb(0 0 0 / 0.2), 0 6px 10px 0 rgb(0 0 0 / 0.14), 0 1px 18px 0 rgb(0 0 0 / 0.12);
        }
      }
      @media (min-width: 900px) {
        .drawer-head {
          display: none;
        }
      }
    `,
  ];

  async connectedCallback() {
    super.connectedCallback();
    await this.connect();
  }

  private async connect() {
    this.ready = false;
    this.failed = !(await store.connect());
    this.ready = true;
  }

  private search(e: SubmitEvent) {
    e.preventDefault();
    const q = String(new FormData(e.target as HTMLFormElement).get('q') || '').trim();
    this.qInput = q;
    go(q ? href({ box: 'search', q }) : href({ box: 'inbox' }));
  }

  private clearSearch() {
    this.qInput = '';
    const inp = this.renderRoot.querySelector<HTMLInputElement>('form.search input');
    if (inp) inp.value = '';
    if (store.route.view === 'mail' && store.route.box === 'search') go(href({ box: 'inbox' }));
  }

  private navClick() {
    if (!matchMedia('(min-width: 900px)').matches) this.drawer = false;
  }

  private navItem(link: string, ic: string, label: string, active: boolean, count = 0) {
    return html`<a class="item ${active ? 'active' : ''} ${count ? 'unread' : ''}" href=${link} title=${label} @click=${this.navClick}>
      <md-ripple></md-ripple>${icon(ic, active)}<span class="label">${label}</span>${count ? html`<span class="count">${count}</span>` : nothing}
    </a>`;
  }

  private renderNav() {
    const r = store.route;
    const box = r.view === 'mail' ? r.box : '';
    const boxActive = (id: string, role: string | null) => box === id || (!!role && box === role);
    const wide = matchMedia('(min-width: 900px)').matches;
    return html`<nav class="${wide ? (this.drawer ? '' : 'rail') : this.drawer ? 'open' : ''}">
      <div class="drawer-head"><img src="/logo-hero.png" alt="thinnguyen" /><span>Mail</span></div>
      <button class="compose-btn" @click=${() => openCompose({})} title="Soạn thư">
        <md-ripple></md-ripple>${icon('edit')}<span class="compose-label">Soạn thư</span>
      </button>
      ${store.mailboxes.filter((m) => m.role === 'inbox').map((m) => this.navItem(href({ box: 'inbox' }), mailboxIcon(m), mailboxLabel(m), boxActive(m.id, m.role), m.unreadThreads))}
      ${this.navItem(href({ box: 'starred' }), 'star', 'Có gắn dấu sao', box === 'starred')}
      ${store.mailboxes.filter((m) => m.role !== 'inbox').map((m) =>
        this.navItem(href({ box: m.role || m.id }), mailboxIcon(m), mailboxLabel(m), boxActive(m.id, m.role),
          m.role === 'drafts' ? m.totalEmails : m.role === 'trash' || m.role === 'sent' ? 0 : m.unreadThreads))}
      ${store.isAdmin
        ? html`<div class="section">Quản trị</div>
            ${this.navItem(href({ view: 'admin', section: 'domains' }), 'domain', 'Tên miền', r.view === 'admin' && r.section === 'domains')}
            ${this.navItem(href({ view: 'admin', section: 'accounts' }), 'group', 'Tài khoản', r.view === 'admin' && r.section === 'accounts')}
            ${this.navItem(href({ view: 'admin', section: 'aliases' }), 'alternate_email', 'Bí danh', r.view === 'admin' && r.section === 'aliases')}
            ${this.navItem(href({ view: 'admin', section: 'smtp' }), 'outgoing_mail', 'Hộp thư SMTP', r.view === 'admin' && r.section === 'smtp')}
            ${this.navItem(href({ view: 'admin', section: 'flow' }), 'query_stats', 'Nhật ký thư', r.view === 'admin' && r.section === 'flow')}
            ${this.navItem(href({ view: 'admin', section: 'system' }), 'monitor_heart', 'Máy chủ', r.view === 'admin' && r.section === 'system')}`
        : nothing}
      <div class="section">Hệ thống</div>
      ${this.navItem(href({ view: 'settings' }), 'settings', 'Cài đặt', r.view === 'settings')}
    </nav>`;
  }

  private renderMain() {
    const r = store.route;
    if (r.view === 'settings') return html`<mail-settings></mail-settings>`;
    if (r.view === 'admin') {
      if (!store.isAdmin) return html`<div class="empty">${icon('lock')}Bạn không có quyền quản trị</div>`;
      if (r.section === 'accounts') return html`<admin-accounts></admin-accounts>`;
      if (r.section === 'aliases') return html`<admin-aliases></admin-aliases>`;
      if (r.section === 'smtp') return html`<admin-smtp .accountId=${r.id}></admin-smtp>`;
      if (r.section === 'flow') return html`<admin-flow></admin-flow>`;
      if (r.section === 'system') return html`<admin-system></admin-system>`;
      return html`<admin-domains .domainId=${r.id}></admin-domains>`;
    }
    return r.threadId
      ? html`<mail-reader .threadId=${r.threadId} .box=${r.box}></mail-reader>`
      : html`<mail-list .box=${r.box} .q=${r.q} .page=${r.page}></mail-list>`;
  }

  private renderAccountPopover(email: string) {
    if (!this.acctOpen) return nothing;
    const display = store.identities[0]?.name || email.split('@')[0];
    const color = avatarColor(email);
    return html`
      <div class="acct-backdrop" @click=${() => (this.acctOpen = false)}></div>
      <div class="acct-pop" role="dialog" aria-label="Tài khoản">
        <div class="acct-top">
          <span>${email}</span>
          <md-icon-button title="Đóng" @click=${() => (this.acctOpen = false)}><md-icon>close</md-icon></md-icon-button>
        </div>
        <div class="acct-av-lg" style="background:${color}">${email[0]?.toUpperCase()}</div>
        <div class="acct-hi">Xin chào, ${display}!</div>
        <a class="acct-manage" href="#/settings" @click=${() => (this.acctOpen = false)}>Quản lý cài đặt hộp thư</a>
        <div class="acct-card">
          ${store.isAdmin
            ? html`<a class="acct-act" href="#/admin/domains" @click=${() => (this.acctOpen = false)}>${icon('admin_panel_settings')}<span>Bảng điều khiển quản trị</span></a>`
            : nothing}
          <button class="acct-act" @click=${() => { this.acctOpen = false; store.logout(); }}>${icon('logout')}<span>Đăng xuất</span></button>
        </div>
        <div class="acct-foot">Bảo mật bởi Google OAuth · ${location.hostname}</div>
      </div>
    `;
  }

  render() {
    if (!this.ready || !store.jmap) {
      return html`<div class="splash">
        <div class="splash-card">
          <img src="/logo-hero.png" alt="thinnguyen" />
          <div class="splash-title">Mail</div>
          ${!this.ready
            ? html`<div class="splash-sub">Đang tải hộp thư…</div><md-linear-progress class="splash-bar" indeterminate></md-linear-progress>`
            : this.failed
              ? html`<div class="splash-sub">Không thể kết nối tới máy chủ mail.</div>
                  <md-filled-tonal-button @click=${() => this.connect()}><md-icon slot="icon">refresh</md-icon>Thử lại</md-filled-tonal-button>`
              : html`<div class="splash-sub">Đang chuyển tới trang đăng nhập Google…</div><md-linear-progress class="splash-bar" indeterminate></md-linear-progress>`}
        </div>
      </div>`;
    }
    const r = store.route;
    const email = store.email;
    const domain = email.split('@')[1] || '';
    const activeQ = r.view === 'mail' && r.box === 'search' ? r.q || '' : this.qInput;
    const isDark = document.documentElement.dataset.theme === 'dark';
    return html`
      <header>
        <div class="head-left">
          <md-icon-button @click=${() => (this.drawer = !this.drawer)} aria-label="Menu"><md-icon>menu</md-icon></md-icon-button>
          <a class="brand" href="#/"><img src="/logo-hero.png" alt="thinnguyen" /><span>Mail</span></a>
        </div>
        <form class="search" @submit=${this.search} role="search">
          <md-icon-button type="submit" aria-label="Tìm kiếm"><md-icon>search</md-icon></md-icon-button>
          <input name="q" placeholder="Tìm kiếm trong thư" .value=${r.view === 'mail' && r.box === 'search' ? r.q || '' : ''} @input=${(e: any) => (this.qInput = e.target.value)} autocomplete="off" />
          ${activeQ ? html`<md-icon-button type="button" title="Xoá tìm kiếm" @click=${this.clearSearch}><md-icon>close</md-icon></md-icon-button>` : nothing}
        </form>
        <div class="head-actions">
          <md-icon-button title=${isDark ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối'} @click=${() => store.setTheme(isDark ? 'light' : 'dark')}>
            <md-icon>${isDark ? 'light_mode' : 'dark_mode'}</md-icon>
          </md-icon-button>
          ${store.isAdmin
            ? html`<md-icon-button class="hide-mob ${r.view === 'admin' ? 'nav-btn-on' : ''}" title="Quản trị hệ thống" @click=${() => go(href({ view: 'admin', section: 'domains' }))}>
                <md-icon>admin_panel_settings</md-icon>
              </md-icon-button>`
            : nothing}
          <md-icon-button class="hide-mob ${r.view === 'settings' ? 'nav-btn-on' : ''}" title="Cài đặt" @click=${() => go('#/settings')}>
            <md-icon>settings</md-icon>
          </md-icon-button>
          <button class="acct-pill" title=${email} @click=${() => (this.acctOpen = !this.acctOpen)}>
            ${domain ? html`<span class="acct-domain">${domain}</span>` : nothing}
            <span class="avatar" style="background:${avatarColor(email)}">${email[0]?.toUpperCase()}</span>
          </button>
        </div>
      </header>
      ${this.renderAccountPopover(email)}
      <div class="body">
        <div class="scrim ${this.drawer ? 'open' : ''}" @click=${() => (this.drawer = false)}></div>
        ${this.renderNav()}
        <main>${this.renderMain()}</main>
      </div>
      ${r.view === 'mail' && !r.threadId
        ? html`<button class="compose-btn mobile-compose" @click=${() => openCompose({})}><md-ripple></md-ripple>${icon('edit')}<span>Soạn thư</span></button>`
        : nothing}
      <mail-compose></mail-compose>
    `;
  }
}
customElements.define('mail-app', MailApp);

addEventListener('unhandledrejection', (e) => toastError(e.reason));
