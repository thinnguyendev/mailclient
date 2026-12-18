import { css, html, LitElement, nothing, type PropertyValues } from 'lit';
import {
  cancelQueued, flowMessage, flowMessages, flowStats, listQueue, retryQueued,
  type FlowMessage, type FlowQuery, type QueuedMessage,
} from '../admin';
import { formatSize, longDate, shortDate } from '../mail';
import { store } from '../store';
import { confirmDialog, icon, shared, toast, toastError } from '../ui';

export const STATUS_LABEL: Record<string, [string, string]> = {
  queued: ['Đang chờ', ''],
  deferred: ['Đang thử lại', 'warn'],
  delivered: ['Thành công', 'ok'],
  partial: ['Một phần', 'warn'],
  failed: ['Thất bại', 'err'],
  rejected: ['Bị từ chối', 'err'],
};
const DIRECTION: Record<string, [string, string]> = {
  out: ['call_made', 'Gửi đi'],
  in: ['call_received', 'Nhận vào'],
  dsn: ['assignment_return', 'Thư báo lỗi'],
  auto: ['smart_toy', 'Tự động'],
  report: ['summarize', 'Báo cáo'],
};
const LISTENER: Record<string, string> = { submission: 'SMTP 587', submissions: 'SMTP 465', smtp: 'SMTP 25' };

export const statusChip = (s: string) => {
  const [label, cls] = STATUS_LABEL[s] ?? [s, ''];
  return html`<span class="chip ${cls}">${label}</span>`;
};

const flowStyles = css`
  .chip.err { background: var(--md-sys-color-error-container); color: var(--md-sys-color-on-error-container); }
  .chip.warn { background: #fef7e0; color: #7a4f01; }
  :host-context([data-theme='dark']) .chip.warn { background: #4a3a10; color: #fde293; }
  tr.link { cursor: pointer; }
  tr.link:hover td { background: var(--md-sys-color-surface-container); }
  td.dir { width: 36px; color: var(--md-sys-color-on-surface-variant); }
  td.when { white-space: nowrap; font-size: 13px; color: var(--md-sys-color-on-surface-variant); }
  .addr { font-size: 13.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 280px; }
  .sub { font-size: 12px; color: var(--md-sys-color-on-surface-variant); margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 420px; }
  .table-wrap { overflow-x: auto; }
  .more { display: flex; justify-content: center; padding: 12px; }
  .tl { list-style: none; margin: 0; padding: 0; border-left: 2px solid var(--border-subtle); margin-left: 8px; }
  .tl li { position: relative; padding: 0 0 12px 16px; font-size: 13px; }
  .tl li::before { content: ''; position: absolute; left: -6px; top: 4px; width: 10px; height: 10px; border-radius: 50%; background: var(--md-sys-color-outline); }
  .tl li.ok::before { background: var(--md-sys-color-tertiary); }
  .tl li.err::before { background: var(--md-sys-color-error); }
  .tl .t { color: var(--md-sys-color-on-surface-variant); font-size: 12px; }
  .kv { display: grid; grid-template-columns: 130px 1fr; gap: 6px 12px; font-size: 13.5px; margin-bottom: 16px; }
  .kv span:nth-child(odd) { color: var(--md-sys-color-on-surface-variant); }
  .rc { display: flex; gap: 8px; align-items: flex-start; padding: 8px 0; border-top: 1px solid var(--border-subtle); font-size: 13.5px; }
  .rc .d { font-size: 12px; color: var(--md-sys-color-on-surface-variant); margin-top: 2px; word-break: break-word; }
  md-dialog { max-width: min(760px, 96vw); width: 760px; }
  h3 { font-size: 14px; font-weight: 500; margin: 16px 0 8px; }
`;

const EVENT_LABEL: Record<string, string> = {
  'queue.authenticated-message-queued': 'Nhận thư gửi đi từ người dùng đã xác thực',
  'queue.message-queued': 'Nhận thư từ máy chủ bên ngoài',
  'queue.dsn-queued': 'Tạo thư báo lỗi gửi (DSN)',
  'queue.rescheduled': 'Lên lịch gửi lại',
  'message-ingest.ham': 'Lưu vào hộp thư đến',
  'message-ingest.spam': 'Lưu vào thư rác',
  'message-ingest.duplicate': 'Bỏ qua thư trùng lặp',
  'delivery.delivered': 'Máy chủ nhận đã chấp nhận',
  'delivery.completed': 'Hoàn tất xử lý',
  'delivery.attempt-end': 'Kết thúc lượt gửi',
  'delivery.failed': 'Gửi thất bại tạm thời',
  'delivery.dsn-perm-fail': 'Thất bại vĩnh viễn',
  'delivery.dsn-temp-fail': 'Thất bại tạm thời',
  'delivery.null-mx': 'Tên miền nhận không nhận thư (null MX)',
  'delivery.mx-lookup-failed': 'Không tra được MX',
  'delivery.connect-error': 'Không kết nối được máy chủ nhận',
  'delivery.rcpt-to-rejected': 'Người nhận bị từ chối',
  'delivery.message-rejected': 'Thư bị máy chủ nhận từ chối',
  'smtp.relay-not-allowed': 'Từ chối chuyển tiếp',
  'smtp.mailbox-does-not-exist': 'Hộp thư không tồn tại',
};
const eventClass = (t: string) => (/delivered|ingest\.(ham|spam)/.test(t) ? 'ok' : /fail|reject|error|null-mx|does-not-exist|relay/.test(t) ? 'err' : '');

/** Mail-flow log table with a detail dialog (recipients + event timeline). */
export class FlowTable extends LitElement {
  static properties = { query: { attribute: false }, rows: { state: true }, loading: { state: true }, done: { state: true }, detail: { state: true }, showAccount: { type: Boolean } };
  query: FlowQuery = {};
  rows: FlowMessage[] = [];
  loading = false;
  done = false;
  showAccount = false;
  detail?: FlowMessage;
  private seq = 0;

  static styles = [shared, flowStyles];

  protected willUpdate(ch: PropertyValues) {
    if (ch.has('query')) this.load();
  }

  async load(more = false) {
    const seq = ++this.seq;
    this.loading = true;
    try {
      const limit = 50;
      const page = await flowMessages({ ...this.query, limit, before: more ? this.rows[this.rows.length - 1]?.created : undefined });
      if (seq !== this.seq) return;
      this.rows = more ? [...this.rows, ...page] : page;
      this.done = page.length < limit;
    } catch (e) {
      toastError(e);
    } finally {
      if (seq === this.seq) this.loading = false;
    }
  }

  private async open(m: FlowMessage) {
    try {
      this.detail = await flowMessage(m.id);
    } catch (e) {
      toastError(e);
    }
  }

  private renderDetail() {
    const m = this.detail;
    if (!m) return nothing;
    const [ic, dir] = DIRECTION[m.direction] ?? ['mail', m.direction];
    return html`<md-dialog open @closed=${(e: Event) => e.target === e.currentTarget && (this.detail = undefined)}>
      <div slot="headline" class="row">${icon(ic)}<span>${dir}</span>${statusChip(m.status)}</div>
      <div slot="content">
        <div class="kv">
          <span>Thời gian</span><span>${longDate(m.created)}</span>
          <span>Người gửi</span><span>${m.from || '—'}</span>
          ${m.account ? html`<span>Tài khoản xác thực</span><span>${m.account}</span>` : nothing}
          ${m.listener || m.remoteIp ? html`<span>Nguồn</span><span>${LISTENER[m.listener || ''] || m.listener || ''} ${m.remoteIp ? `· IP ${m.remoteIp}` : ''}</span>` : nothing}
          ${m.size ? html`<span>Kích thước</span><span>${formatSize(m.size)}</span>` : nothing}
          ${m.messageId ? html`<span>Message-ID</span><span><code>${m.messageId}</code></span>` : nothing}
          <span>Mã hàng đợi</span><span><code>${m.id}</code></span>
        </div>
        <h3>Người nhận (${m.rcpts.length})</h3>
        ${m.rcpts.map((r) => html`<div class="rc">${statusChip(r.status)}<div style="min-width:0"><div>${r.rcpt}</div>${r.detail ? html`<div class="d">${r.detail}</div>` : nothing}</div></div>`)}
        ${m.events?.length
          ? html`<h3>Diễn biến</h3>
              <ul class="tl">${m.events.filter((e) => e.type !== 'delivery.attempt-end').map((e) => html`<li class=${eventClass(e.type)}>
                <div>${EVENT_LABEL[e.type] ?? e.type}${(e.data as any).to && !Array.isArray((e.data as any).to) ? html` · ${(e.data as any).to}` : nothing}</div>
                ${(e.data as any).details ? html`<div class="t">${(e.data as any).details}</div>` : nothing}
                <div class="t">${longDate(e.ts)}</div></li>`)}</ul>`
          : nothing}
      </div>
      <div slot="actions"><md-text-button @click=${() => (this.detail = undefined)}>Đóng</md-text-button></div>
    </md-dialog>`;
  }

  render() {
    return html`${this.loading && !this.rows.length ? html`<md-linear-progress indeterminate></md-linear-progress>` : nothing}
      ${!this.loading && !this.rows.length
        ? html`<div class="empty">${icon('history')}Chưa có thư nào trong nhật ký</div>`
        : html`<div class="table-wrap"><table>
            <thead><tr><th></th><th>Người gửi → Người nhận</th>${this.showAccount ? html`<th class="hide-sm">Nguồn</th>` : nothing}<th>Trạng thái</th><th>Thời gian</th></tr></thead>
            <tbody>${this.rows.map((m) => {
              const [ic, dir] = DIRECTION[m.direction] ?? ['mail', m.direction];
              const bad = m.rcpts.find((r) => r.status === 'failed' || r.status === 'deferred' || r.status === 'rejected');
              return html`<tr class="link" @click=${() => this.open(m)}>
                <td class="dir" title=${dir}>${icon(ic)}</td>
                <td><div class="addr">${m.from || (m.direction === 'in' ? '(không rõ)' : '—')} → ${m.rcpts.map((r) => r.rcpt).join(', ') || '—'}</div>
                  ${bad?.detail ? html`<div class="sub">${bad.detail}</div>` : nothing}</td>
                ${this.showAccount ? html`<td class="hide-sm when">${m.account || LISTENER[m.listener || ''] || dir}${m.remoteIp ? html`<div class="sub">${m.remoteIp}</div>` : nothing}</td>` : nothing}
                <td>${statusChip(m.status)}</td>
                <td class="when" title=${longDate(m.created)}>${shortDate(m.created)}</td>
              </tr>`;
            })}</tbody></table></div>
          ${this.done ? nothing : html`<div class="more"><md-text-button ?disabled=${this.loading} @click=${() => this.load(true)}>Tải thêm</md-text-button></div>`}`}
      ${this.renderDetail()}`;
  }
}
customElements.define('flow-table', FlowTable);

/** Outbound queue (messages still waiting for delivery) with retry / cancel. */
export class QueueTable extends LitElement {
  static properties = { senders: { attribute: false }, rows: { state: true }, loading: { state: true } };
  /** Restrict to these envelope senders (MAIL FROM); empty = whole queue. */
  senders: string[] = [];
  rows: QueuedMessage[] = [];
  loading = false;

  static styles = [shared, flowStyles];

  protected willUpdate(ch: PropertyValues) {
    if (ch.has('senders')) this.load();
  }

  async load() {
    this.loading = true;
    try {
      // Stalwart queue filters only support AND: query each sender and merge.
      const lists = this.senders.length ? await Promise.all(this.senders.map((s) => listQueue(store.jmap!, { returnPath: s }))) : [await listQueue(store.jmap!)];
      const seen = new Set<string>();
      this.rows = lists.flat().filter((m) => !seen.has(m.id) && !!seen.add(m.id)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      this.dispatchEvent(new CustomEvent('count', { detail: this.rows.length }));
    } catch (e) {
      toastError(e);
    } finally {
      this.loading = false;
    }
  }

  private async act(fn: () => Promise<unknown>, msg: string) {
    try {
      await fn();
      toast(msg);
    } catch (e) {
      toastError(e);
    }
    await this.load();
  }

  private status(r: QueuedMessage['recipients'][string]) {
    const s = r.status;
    const t = s['@type'];
    const err = 'errorMessage' in s ? [s.responseHostname, s.responseCode, s.errorMessage || s.responseMessage].filter(Boolean).join(' ') : '';
    return html`${statusChip(t === 'Scheduled' ? 'queued' : t === 'Completed' ? 'delivered' : t === 'TemporaryFailure' ? 'deferred' : 'failed')}
      <span class="sub">${r.retryCount ? `${r.retryCount} lần thử · ` : ''}${t === 'Scheduled' || t === 'TemporaryFailure' ? `lần tới ${shortDate(r.retryDue)}` : ''}</span>
      ${err ? html`<div class="sub" title=${err}>${err}</div>` : nothing}`;
  }

  render() {
    if (this.loading && !this.rows.length) return html`<md-linear-progress indeterminate></md-linear-progress>`;
    if (!this.rows.length) return html`<div class="empty">${icon('check_circle')}Hàng đợi trống — mọi thư đã được xử lý</div>`;
    return html`<div class="table-wrap"><table>
      <thead><tr><th>Người gửi</th><th>Người nhận</th><th>Trạng thái</th><th class="hide-sm">Tạo lúc</th><th></th></tr></thead>
      <tbody>${this.rows.map((m) => {
        const rc = Object.entries(m.recipients);
        return rc.map(([addr, r], i) => html`<tr>
          ${i === 0 ? html`<td rowspan=${rc.length}><div class="addr">${m.returnPath || '<>'}</div><div class="sub">${formatSize(m.size)}${m.receivedFromIp ? ` · ${m.receivedFromIp}` : ''}</div></td>` : nothing}
          <td><div class="addr">${addr}</div></td>
          <td>${this.status(r)}</td>
          ${i === 0 ? html`<td rowspan=${rc.length} class="hide-sm when">${shortDate(m.createdAt)}</td>
            <td rowspan=${rc.length} style="white-space:nowrap;text-align:right">
              <md-icon-button title="Gửi lại ngay" @click=${() => this.act(() => retryQueued(store.jmap!, m), 'Đã lên lịch gửi lại ngay')}><md-icon>replay</md-icon></md-icon-button>
              <md-icon-button title="Huỷ gửi" @click=${async () => (await confirmDialog('Huỷ gửi thư này?', `Thư từ ${m.returnPath || '<>'} tới ${rc.map(([a]) => a).join(', ')} sẽ bị xoá khỏi hàng đợi và không được gửi.`, 'Huỷ gửi', true)) && this.act(() => cancelQueued(store.jmap!, m.id), 'Đã huỷ gửi')}><md-icon>cancel</md-icon></md-icon-button>
            </td>` : nothing}
        </tr>`);
      })}</tbody></table></div>`;
  }
}
customElements.define('queue-table', QueueTable);

/** Admin page: mail-flow log of the whole server + outbound queue. */
class AdminFlow extends LitElement {
  static properties = { tab: { state: true }, direction: { state: true }, status: { state: true }, q: { state: true }, stats: { state: true }, queued: { state: true } };
  tab: 'log' | 'queue' = 'log';
  direction = '';
  status = '';
  q = '';
  queued = 0;
  stats?: { total: number; byDirection: Record<string, number>; byStatus: Record<string, number> };
  private qTimer?: number;

  static styles = [
    shared,
    flowStyles,
    css`
      .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-bottom: 16px; }
      .stat { padding: 14px 16px; border-radius: 16px; background: var(--md-sys-color-surface-container-low); border: 1px solid var(--border-subtle); cursor: pointer; text-align: left; font: inherit; color: inherit; }
      .stat:hover { background: var(--md-sys-color-surface-container); }
      .stat b { display: block; font: 400 26px var(--md-ref-typeface-brand); margin-top: 4px; }
      .stat span { font-size: 13px; color: var(--md-sys-color-on-surface-variant); }
      .tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--border-subtle); margin-bottom: 12px; }
      .tabs button { border: 0; background: none; padding: 12px 16px; font: 500 14px var(--md-ref-typeface-brand); color: var(--md-sys-color-on-surface-variant); cursor: pointer; border-bottom: 3px solid transparent; }
      .tabs button[on] { color: var(--md-sys-color-primary); border-bottom-color: var(--md-sys-color-primary); }
      .filters { display: flex; gap: 12px; flex-wrap: wrap; align-items: center; margin-bottom: 12px; }
      .filters md-outlined-select { width: 180px; }
      .filters md-outlined-text-field { flex: 1; min-width: 220px; }
    `,
  ];

  connectedCallback() {
    super.connectedCallback();
    flowStats(undefined, 7).then((s) => (this.stats = s), toastError);
    listQueue(store.jmap!).then((l) => (this.queued = l.length), () => {});
  }

  private get query(): FlowQuery {
    return { direction: this.direction || undefined, status: this.status || undefined, q: this.q || undefined };
  }

  private stat(label: string, n: number | undefined, dir = '', st = '') {
    return html`<button class="stat" @click=${() => { this.tab = 'log'; this.direction = dir; this.status = st; }}><span>${label}</span><b>${n ?? '…'}</b></button>`;
  }

  render() {
    const s = this.stats;
    return html`<div class="page">
      <div class="page-head"><h1>Nhật ký thư</h1><span class="spacer"></span><span class="muted" style="font-size:13px">7 ngày qua</span></div>
      <div class="stats">
        ${this.stat('Gửi đi', s?.byDirection.out ?? 0, 'out')}
        ${this.stat('Nhận vào', s?.byDirection.in ?? 0, 'in')}
        ${this.stat('Thất bại', (s?.byStatus.failed ?? 0) + (s?.byStatus.partial ?? 0), '', 'failed,partial')}
        ${this.stat('Đang thử lại', (s?.byStatus.deferred ?? 0) + (s?.byStatus.queued ?? 0), '', 'deferred,queued')}
        ${this.stat('Bị từ chối', s?.byStatus.rejected ?? 0, '', 'rejected')}
      </div>
      <div class="card" style="padding:4px 16px 16px">
        <div class="tabs">
          <button ?on=${this.tab === 'log'} @click=${() => (this.tab = 'log')}>Nhật ký gửi / nhận</button>
          <button ?on=${this.tab === 'queue'} @click=${() => (this.tab = 'queue')}>Hàng đợi${this.queued ? ` (${this.queued})` : ''}</button>
        </div>
        ${this.tab === 'log'
          ? html`<div class="filters">
                <md-outlined-select label="Chiều" .value=${this.direction} @change=${(e: any) => (this.direction = e.target.value)}>
                  ${[['', 'Tất cả'], ['out', 'Gửi đi'], ['in', 'Nhận vào'], ['dsn', 'Thư báo lỗi']].map(([v, l]) => html`<md-select-option value=${v} ?selected=${v === this.direction}><div slot="headline">${l}</div></md-select-option>`)}
                </md-outlined-select>
                <md-outlined-select label="Trạng thái" .value=${this.status} @change=${(e: any) => (this.status = e.target.value)}>
                  ${[['', 'Tất cả'], ['delivered', 'Thành công'], ['failed,partial', 'Thất bại'], ['deferred,queued', 'Đang chờ / thử lại'], ['rejected', 'Bị từ chối']].map(([v, l]) => html`<md-select-option value=${v} ?selected=${v === this.status}><div slot="headline">${l}</div></md-select-option>`)}
                </md-outlined-select>
                <md-outlined-text-field placeholder="Tìm địa chỉ, IP, mã hàng đợi, lỗi…" .value=${this.q} @input=${(e: any) => { clearTimeout(this.qTimer); this.qTimer = window.setTimeout(() => (this.q = e.target.value.trim()), 350); }}>
                  <md-icon slot="leading-icon">search</md-icon>
                </md-outlined-text-field>
              </div>
              <flow-table showAccount .query=${this.query}></flow-table>`
          : html`<queue-table .senders=${[]} @count=${(e: CustomEvent) => (this.queued = e.detail)}></queue-table>`}
      </div>
    </div>`;
  }
}
customElements.define('admin-flow', AdminFlow);
