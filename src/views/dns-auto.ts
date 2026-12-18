import { css, html, LitElement, nothing, type PropertyValues } from 'lit';
import {
  compareRecord, createCloudflareServer, deleteDnsServer, deleteTasks, listDnsServers, listDnsTasks, listDomains, lookupRecord,
  recordKey, runDnsTask, setDnsAutomatic, setDnsManual, verifyCloudflare,
  type DnsRecord, type DnsServer, type DnsTask, type Domain, type PublishKey, type RecordStatus,
} from '../admin';
import { store } from '../store';
import { confirmDialog, icon, shared, toast, toastError } from '../ui';

interface KeyInfo {
  label: string;
  desc: string;
  advanced?: string;
}

const KEYS: Record<PublishKey, KeyInfo> = {
  mx: { label: 'MX', desc: 'Máy chủ nhận thư của tên miền' },
  spf: { label: 'SPF', desc: 'Cho phép máy chủ này gửi thư (v=spf1 mx -all). Ghi đè SPF cũ ở gốc tên miền.' },
  dkim: { label: 'DKIM', desc: 'Chữ ký số. Khi bật, khoá DKIM tự xoay vòng 90 ngày và DNS được cập nhật tự động.' },
  dmarc: { label: 'DMARC', desc: 'Chính sách p=reject, báo cáo gửi về postmaster@' },
  tlsRpt: { label: 'TLS-RPT', desc: 'Nhận báo cáo khi máy chủ khác gặp lỗi TLS lúc gửi thư tới bạn' },
  srv: { label: 'SRV', desc: 'Giúp ứng dụng mail tự tìm IMAP/SMTP' },
  autoConfig: { label: 'Autoconfig (UAAC)', desc: 'Tự cấu hình ứng dụng mail', advanced: 'Cần web công khai — web đang khoá bằng Google OAuth' },
  autoConfigLegacy: { label: 'Autoconfig (Thunderbird)', desc: 'CNAME autoconfig', advanced: 'Cần web công khai — web đang khoá bằng Google OAuth' },
  autoDiscover: { label: 'Autodiscover (Outlook)', desc: 'CNAME autodiscover', advanced: 'Cần web công khai — web đang khoá bằng Google OAuth' },
  mtaSts: { label: 'MTA-STS', desc: 'Bắt buộc TLS khi nhận thư', advanced: 'Cần chứng chỉ và web công khai cho mta-sts.<tên miền>' },
  tlsa: { label: 'TLSA (DANE)', desc: 'Ghim chứng chỉ qua DNS', advanced: 'Chỉ bật khi zone đã bật DNSSEC' },
  caa: { label: 'CAA', desc: 'Giới hạn CA được cấp chứng chỉ', advanced: 'Chỉ áp dụng khi dùng ACME của Stalwart' },
};
const BASIC: PublishKey[] = ['mx', 'spf', 'dkim', 'dmarc', 'tlsRpt', 'srv'];

const STATUS_CHIP: Record<RecordStatus, unknown> = {
  ok: html`<span class="chip ok">Đã đúng</span>`,
  missing: html`<span class="chip warn">Chưa có</span>`,
  different: html`<span class="chip">Khác — sẽ ghi đè</span>`,
};

interface Row {
  key: PublishKey;
  status: RecordStatus | 'loading';
  current: string[];
  wanted: string[];
}

class DnsAuto extends LitElement {
  static properties = {
    domain: { attribute: false }, records: { attribute: false },
    servers: { state: true }, tasks: { state: true }, step: { state: true }, rows: { state: true },
    selected: { state: true }, origin: { state: true }, serverChoice: { state: true }, busy: { state: true }, error: { state: true },
  };
  domain!: Domain;
  records: DnsRecord[] = [];
  servers: DnsServer[] = [];
  tasks: DnsTask[] = [];
  /** idle → preview (choose records) */
  step: 'idle' | 'preview' = 'idle';
  rows: Row[] = [];
  selected = new Set<PublishKey>();
  origin = '';
  /** 'new' = token typed in the form, otherwise an existing DnsServer id */
  serverChoice = 'new';
  busy = false;
  error = '';
  private token = '';
  private poll?: number;
  private hadTasks = false;
  /** DnsServer being replaced by "Đổi token" (removed after the switch if unused). */
  private replaceServerId?: string;

  static styles = [
    shared,
    css`
      .steps { font-size: 14px; line-height: 1.6; margin: 0 0 16px; padding-left: 20px; color: var(--md-sys-color-on-surface-variant); }
      .steps a { color: var(--md-sys-color-primary); }
      .err { color: var(--md-sys-color-error); font-size: 14px; display: flex; gap: 8px; align-items: center; margin: 8px 0; }
      .okline { display: flex; gap: 8px; align-items: center; font-size: 14px; }
      .keys td { font-size: 13px; vertical-align: top; }
      .keys .cur { color: var(--md-sys-color-on-surface-variant); font-size: 12px; margin-top: 4px; }
      .keys .adv { color: var(--md-sys-color-error); font-size: 12px; margin-top: 2px; }
      .task { display: flex; gap: 10px; align-items: flex-start; padding: 10px 12px; border-radius: 12px; background: var(--md-sys-color-surface-container); margin-bottom: 8px; font-size: 13px; }
      .task.failed { background: var(--md-sys-color-error-container); color: var(--md-sys-color-on-error-container); }
      .task code { display: block; margin-top: 4px; opacity: 0.85; }
      .actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 16px; }
      .table-wrap { overflow-x: auto; }
      md-outlined-select { max-width: 420px; }
    `,
  ];

  private get auto() {
    return this.domain.dnsManagement?.['@type'] === 'Automatic' ? this.domain.dnsManagement : undefined;
  }

  protected willUpdate(ch: PropertyValues) {
    if (ch.has('domain') && (ch.get('domain') as Domain | undefined)?.id !== this.domain.id) {
      this.step = 'idle';
      this.origin = this.auto?.origin || this.domain.name;
      this.loadMeta();
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    clearTimeout(this.poll);
  }

  private async loadMeta() {
    try {
      const [servers, tasks] = await Promise.all([listDnsServers(store.jmap!), listDnsTasks(store.jmap!, this.domain.id)]);
      this.servers = servers.filter((s) => s['@type'] === 'Cloudflare');
      if (this.serverChoice === 'new' && this.servers.length && !this.auto) this.serverChoice = this.servers[0].id;
      this.setTasks(tasks);
    } catch (e) {
      toastError(e);
    }
  }

  private setTasks(tasks: DnsTask[]) {
    const active = tasks.some((t) => t.status['@type'] === 'Pending' || t.status['@type'] === 'Retry');
    this.tasks = tasks;
    clearTimeout(this.poll);
    if (active) {
      this.hadTasks = true;
      this.poll = window.setTimeout(async () => this.setTasks(await listDnsTasks(store.jmap!, this.domain.id).catch(() => this.tasks)), 3000);
    } else if (this.hadTasks) {
      this.hadTasks = false;
      if (!tasks.length) toast('Đã đồng bộ bản ghi DNS lên Cloudflare');
      this.dispatchEvent(new CustomEvent('dns-synced', { bubbles: true, composed: true }));
    }
  }

  /** Builds the per-record-type preview by comparing wanted records with public DNS. */
  private async preview() {
    this.error = '';
    this.busy = true;
    try {
      if (this.serverChoice === 'new') {
        if (!this.token.trim()) throw new Error('Vui lòng nhập Cloudflare API token');
        const { zone } = await verifyCloudflare(this.token, this.domain.name);
        this.origin = zone;
      }
      const byKey = new Map<PublishKey, DnsRecord[]>();
      for (const r of this.records) {
        const k = recordKey(r);
        if (k) byKey.set(k, [...(byKey.get(k) || []), r]);
      }
      const keys = (Object.keys(KEYS) as PublishKey[]).filter((k) => byKey.has(k));
      this.rows = keys.map((key) => ({ key, status: 'loading', current: [], wanted: byKey.get(key)!.map((r) => `${r.host} ${r.type} ${r.value}`) }));
      this.step = 'preview';
      const enabled = this.auto?.publishRecords;
      await Promise.all(this.rows.map(async (row) => {
        const recs = byKey.get(row.key)!;
        const results = await Promise.all(recs.map(async (r) => {
          let answers = await lookupRecord(r.name, r.type).catch(() => [] as string[]);
          // shared TXT names (apex, mail.) also hold unrelated records such as site verifications
          if (r.type === 'TXT') {
            const kind = r.value.split(/[;\s]/)[0].toLowerCase();
            answers = answers.filter((a) => a.toLowerCase().startsWith(kind));
          }
          return { status: compareRecord(r, answers), current: answers.map((a) => `${r.host} ${r.type} ${a}`) };
        }));
        const st = results.map((x) => x.status);
        row.status = st.every((x) => x === 'ok') ? 'ok' : st.every((x) => x === 'missing') ? 'missing' : 'different';
        row.current = [...new Set(results.flatMap((x) => (x.status === 'ok' ? [] : x.current)))];
      }));
      this.selected = new Set(
        enabled
          ? (Object.keys(enabled) as PublishKey[]).filter((k) => enabled[k])
          : this.rows.filter((r) => BASIC.includes(r.key) && r.status !== 'different').map((r) => r.key),
      );
      this.rows = [...this.rows];
    } catch (e) {
      this.error = (e as Error).message;
    } finally {
      this.busy = false;
    }
  }

  private toggle(k: PublishKey) {
    const s = new Set(this.selected);
    s.has(k) ? s.delete(k) : s.add(k);
    this.selected = s;
  }

  private async apply() {
    const keys = [...this.selected];
    if (!keys.length) return toast('Chọn ít nhất một loại bản ghi');
    if (!/^([a-z0-9-]+\.)+[a-z]{2,}$/i.test(this.origin) || !(this.domain.name === this.origin || this.domain.name.endsWith('.' + this.origin)))
      return toast(`Zone phải là ${this.domain.name} hoặc tên miền cha của nó`);
    const overwrite = this.rows.filter((r) => this.selected.has(r.key) && r.status === 'different');
    if (overwrite.length && !(await confirmDialog('Ghi đè bản ghi hiện có?',
      html`Các bản ghi sau đang có giá trị khác và sẽ bị <b>thay thế</b> trên Cloudflare: <b>${overwrite.map((r) => KEYS[r.key].label).join(', ')}</b>.`, 'Ghi đè', true))) return;
    this.busy = true;
    try {
      let serverId = this.serverChoice;
      const previous = this.auto?.dnsServerId ?? this.replaceServerId;
      if (serverId === 'new') serverId = await createCloudflareServer(store.jmap!, this.token, `Cloudflare · ${this.origin}`);
      await setDnsAutomatic(store.jmap!, this.domain.id, serverId, this.origin, keys);
      this.token = '';
      this.replaceServerId = undefined;
      if (previous && previous !== serverId) await this.dropServerIfUnused(previous);
      this.hadTasks = true;
      toast('Đang đồng bộ bản ghi DNS…');
      this.step = 'idle';
      this.dispatchEvent(new CustomEvent('dns-changed', { bubbles: true, composed: true }));
      this.setTasks(await listDnsTasks(store.jmap!, this.domain.id));
    } catch (e) {
      toastError(e);
    } finally {
      this.busy = false;
    }
  }

  private async dropServerIfUnused(id: string) {
    const { domains } = await listDomains(store.jmap!);
    if (!domains.some((d) => d.dnsManagement?.['@type'] === 'Automatic' && d.dnsManagement.dnsServerId === id)) await deleteDnsServer(store.jmap!, id).catch(() => {});
  }

  private async disable() {
    if (!(await confirmDialog('Tắt tự động cấu hình DNS?', 'Các bản ghi đã tạo vẫn giữ nguyên trên Cloudflare. Token sẽ bị xoá khỏi máy chủ nếu không còn tên miền nào dùng. DKIM sẽ không còn tự xoay vòng.', 'Tắt'))) return;
    this.busy = true;
    try {
      const id = this.auto?.dnsServerId;
      await deleteTasks(store.jmap!, this.tasks.map((t) => t.id));
      await setDnsManual(store.jmap!, this.domain.id);
      if (id) await this.dropServerIfUnused(id);
      toast('Đã chuyển về cấu hình DNS thủ công');
      this.dispatchEvent(new CustomEvent('dns-changed', { bubbles: true, composed: true }));
    } catch (e) {
      toastError(e);
    } finally {
      this.busy = false;
    }
  }

  private async resync(keys?: PublishKey[]) {
    const enabled = this.auto?.publishRecords || {};
    const list = keys || (Object.keys(enabled) as PublishKey[]).filter((k) => enabled[k]);
    try {
      await deleteTasks(store.jmap!, this.tasks.filter((t) => t.status['@type'] === 'Failed').map((t) => t.id));
      await runDnsTask(store.jmap!, this.domain.id, list);
      this.hadTasks = true;
      toast('Đang đồng bộ lại…');
      this.setTasks(await listDnsTasks(store.jmap!, this.domain.id));
    } catch (e) {
      toastError(e);
    }
  }

  private renderTasks() {
    if (!this.tasks.length) return this.auto ? html`<div class="okline">${icon('check')} Không có tác vụ đang chờ — bản ghi đã được đồng bộ.</div>` : nothing;
    return this.tasks.map((t) => {
      const failed = t.status['@type'] === 'Failed';
      const types = Object.keys(t.updateRecords || {}).map((k) => KEYS[k as PublishKey]?.label || k).join(', ');
      return html`<div class="task ${failed ? 'failed' : ''}">
        ${icon(failed ? 'error' : t.status['@type'] === 'Retry' ? 'warning' : 'refresh')}
        <div style="flex:1;min-width:0">
          <b>${failed ? 'Thất bại' : t.status['@type'] === 'Retry' ? `Đang thử lại (lần ${t.status.attemptNumber})` : 'Đang đồng bộ'}</b> · ${types}
          ${t.status.failureReason ? html`<code>${t.status.failureReason}</code>` : nothing}
        </div>
        ${failed || t.status['@type'] === 'Retry' ? html`<md-text-button @click=${() => deleteTasks(store.jmap!, [t.id]).then(() => this.loadMeta(), toastError)}>Huỷ</md-text-button>` : nothing}
      </div>`;
    });
  }

  private renderSetup() {
    return html`
      <ol class="steps">
        <li>Mở <a href="https://dash.cloudflare.com/profile/api-tokens" target="_blank" rel="noopener noreferrer">Cloudflare → My Profile → API Tokens</a> → <b>Create Token</b> → mẫu <b>Edit zone DNS</b>.</li>
        <li>Quyền: <b>Zone → DNS → Edit</b> và thêm <b>Zone → Zone → Read</b>. Zone Resources: chỉ chọn zone <b>${this.domain.name}</b>.</li>
        <li>Dán token vào ô dưới đây. Token được lưu mã hoá trong Stalwart, không hiển thị lại.</li>
      </ol>
      ${this.servers.length
        ? html`<md-outlined-select label="Token Cloudflare" style="margin-bottom:12px" @change=${(e: any) => (this.serverChoice = e.target.value)}>
            ${this.servers.map((s) => html`<md-select-option value=${s.id} ?selected=${this.serverChoice === s.id}><div slot="headline">Dùng token đã lưu: ${s.description}</div></md-select-option>`)}
            <md-select-option value="new" ?selected=${this.serverChoice === 'new'}><div slot="headline">Nhập token mới</div></md-select-option>
          </md-outlined-select>`
        : nothing}
      ${this.serverChoice === 'new'
        ? html`<div class="row" style="max-width:620px">
            <md-outlined-text-field type="password" label="Cloudflare API token" autocomplete="off" @input=${(e: any) => (this.token = e.target.value)}
              @keydown=${(e: KeyboardEvent) => e.key === 'Enter' && this.preview()}></md-outlined-text-field>
          </div>`
        : html`<md-outlined-text-field label="Zone trên Cloudflare" .value=${this.origin} style="max-width:420px" @input=${(e: any) => (this.origin = e.target.value.trim().toLowerCase())}
            supporting-text="Thường chính là tên miền; nhập tên miền cha nếu đây là tên miền con"></md-outlined-text-field>`}
      ${this.error ? html`<div class="err">${icon('error')} ${this.error}</div>` : nothing}
      <div class="actions">
        <md-filled-button ?disabled=${this.busy} @click=${this.preview}><md-icon slot="icon">dns</md-icon>${this.busy ? 'Đang kiểm tra…' : 'Kiểm tra & xem trước'}</md-filled-button>
      </div>`;
  }

  private renderPreview() {
    return html`
      ${this.serverChoice === 'new' ? html`<div class="okline" style="margin-bottom:12px">${icon('check')} Token hợp lệ · zone <b>${this.origin}</b></div>` : nothing}
      <p class="muted" style="font-size:14px;margin-top:0">Chọn loại bản ghi để Stalwart tự quản lý. Bản ghi khác (xác minh Google, website…) không bị đụng tới.</p>
      <div class="table-wrap"><table class="keys">
        <thead><tr><th></th><th>Loại</th><th>Mô tả</th><th>Hiện trạng</th></tr></thead>
        <tbody>${this.rows.map((r) => html`<tr>
          <td><md-checkbox touch-target="wrapper" ?checked=${this.selected.has(r.key)} @change=${() => this.toggle(r.key)}></md-checkbox></td>
          <td><b>${KEYS[r.key].label}</b></td>
          <td>${KEYS[r.key].desc}${KEYS[r.key].advanced ? html`<div class="adv">${KEYS[r.key].advanced}</div>` : nothing}</td>
          <td>${r.status === 'loading' ? html`<span class="muted">…</span>` : STATUS_CHIP[r.status]}
            ${r.status === 'different' && r.current.length ? html`<div class="cur">Hiện tại: <code>${r.current.join(' | ')}</code></div><div class="cur">Mới: <code>${r.wanted.join(' | ')}</code></div>` : nothing}
          </td>
        </tr>`)}</tbody>
      </table></div>
      <div class="actions">
        <md-filled-button ?disabled=${this.busy || this.rows.some((r) => r.status === 'loading')} @click=${this.apply}><md-icon slot="icon">check</md-icon>Áp dụng (${this.selected.size})</md-filled-button>
        <md-text-button @click=${() => (this.step = 'idle')}>Huỷ</md-text-button>
      </div>`;
  }

  private renderAuto() {
    const a = this.auto!;
    const server = this.servers.find((s) => s.id === a.dnsServerId);
    const keys = (Object.keys(a.publishRecords || {}) as PublishKey[]).filter((k) => a.publishRecords![k]);
    return html`
      <div class="okline" style="margin-bottom:12px">${icon('check')} Đang tự quản lý qua <b>${server?.description || 'Cloudflare'}</b> · zone <b>${a.origin || this.domain.name}</b></div>
      <div class="row" style="flex-wrap:wrap;margin-bottom:12px">${keys.map((k) => html`<span class="chip">${KEYS[k]?.label || k}</span>`)}</div>
      ${this.renderTasks()}
      <div class="actions">
        <md-filled-tonal-button @click=${() => this.resync()}><md-icon slot="icon">refresh</md-icon>Đồng bộ lại</md-filled-tonal-button>
        <md-outlined-button @click=${() => { this.serverChoice = a.dnsServerId || 'new'; this.origin = a.origin || this.domain.name; this.preview(); }}><md-icon slot="icon">edit</md-icon>Chọn loại bản ghi</md-outlined-button>
        <md-outlined-button @click=${() => { this.replaceServerId = a.dnsServerId; this.serverChoice = 'new'; this.step = 'idle'; this.domain = { ...this.domain, dnsManagement: { '@type': 'Manual' } }; }}><md-icon slot="icon">key</md-icon>Đổi token</md-outlined-button>
        <md-text-button @click=${this.disable}>Tắt tự động</md-text-button>
      </div>`;
  }

  render() {
    return html`<div class="card">
      <h2>Tự động cấu hình DNS · Cloudflare</h2>
      ${this.step === 'preview' ? this.renderPreview() : this.auto ? this.renderAuto() : html`${this.renderTasks()}${this.renderSetup()}`}
    </div>`;
  }
}
customElements.define('dns-auto', DnsAuto);
