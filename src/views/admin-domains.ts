import { css, html, LitElement, nothing, type PropertyValues } from 'lit';
import {
  createDomain, deleteDomain, getDomain, inspectRecord, listAccounts, listDnsServers, listDomains, parseZone, recordKey,
  syncDnsAndWait, updateDomain, type Account, type DnsServer, type DnsLevel, type DnsRecord, type Domain, type PublishKey,
} from '../admin';
import { go, href, store } from '../store';
import './dns-auto';
import { confirmDialog, copyText, icon, shared, toast, toastError } from '../ui';

const LEVELS: Record<DnsLevel, string> = { required: 'Bắt buộc', recommended: 'Khuyến nghị', advanced: 'Nâng cao' };
const STATUS = {
  ok: html`<span class="chip ok">Đã cấu hình</span>`,
  missing: html`<span class="chip warn">Chưa có</span>`,
  different: html`<span class="chip">Giá trị khác</span>`,
  error: html`<span class="chip warn">Lỗi</span>`,
  checking: html`<span class="chip">Đang kiểm tra…</span>`,
  fixing: html`<span class="chip">Đang sửa…</span>`,
};
type RowStatus = keyof typeof STATUS;
const KEY_LABEL: Record<PublishKey, string> = {
  mx: 'MX', spf: 'SPF', dkim: 'DKIM', dmarc: 'DMARC', tlsRpt: 'TLS-RPT', srv: 'SRV', mtaSts: 'MTA-STS', autoConfig: 'Autoconfig',
  autoConfigLegacy: 'Autoconfig (Thunderbird)', autoDiscover: 'Autodiscover', tlsa: 'TLSA', caa: 'CAA',
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rk = (r: DnsRecord) => r.name + r.type + r.value;

class AdminDomains extends LitElement {
  static properties = {
    domainId: {}, domains: { state: true }, defaultId: { state: true }, accounts: { state: true }, domain: { state: true },
    loading: { state: true }, adding: { state: true }, level: { state: true }, status: { state: true }, checking: { state: true },
    current: { state: true }, failures: { state: true },
    servers: { state: true },
  };
  servers: DnsServer[] = [];
  domainId?: string;
  domains: Domain[] = [];
  defaultId: string | null = null;
  accounts: Account[] = [];
  domain?: Domain;
  loading = true;
  adding = false;
  level: DnsLevel | 'all' = 'required';
  status: Record<string, RowStatus> = {};
  /** Values currently published (for rows that differ) and provider errors from the last fix attempt. */
  current: Record<string, string[]> = {};
  failures: Record<string, string> = {};
  checking = false;

  static styles = [
    shared,
    css`
      tr.link { cursor: pointer; }
      tr.link:hover td { background: var(--md-sys-color-surface-container); }
      .rec td { font-size: 13px; }
      .rec .val { max-width: 460px; }
      .filters { display: flex; gap: 8px; margin-bottom: 12px; flex-wrap: wrap; }
      .filters button { height: 32px; padding: 0 16px; border-radius: 8px; border: 1px solid var(--md-sys-color-outline-variant); background: none; color: var(--md-sys-color-on-surface-variant); font: 500 14px var(--md-ref-typeface-plain); cursor: pointer; }
      .filters button[on] { background: var(--md-sys-color-secondary-container); color: var(--md-sys-color-on-secondary-container); border-color: transparent; }
      .note { display: flex; gap: 8px; font-size: 13px; padding: 12px 16px; border-radius: 12px; background: var(--md-sys-color-surface-container); color: var(--md-sys-color-on-surface-variant); margin-bottom: 12px; line-height: 1.5; }
      .tags { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
      .tag { display: inline-flex; align-items: center; gap: 4px; height: 32px; padding: 0 4px 0 12px; border-radius: 8px; border: 1px solid var(--md-sys-color-outline-variant); font-size: 14px; }
      .tag button { border: 0; background: none; color: inherit; cursor: pointer; display: grid; padding: 4px; border-radius: 50%; }
      .danger { border-color: var(--md-sys-color-error-container); }
      .danger md-filled-button { --md-filled-button-container-color: var(--md-sys-color-error); --md-filled-button-label-text-color: var(--md-sys-color-on-error); }
      .table-wrap { overflow-x: auto; }
      .rec .cur { margin-top: 6px; font-size: 12px; color: var(--md-sys-color-on-surface-variant); }
      .rec .fail { display: flex; gap: 6px; align-items: flex-start; margin-top: 6px; color: var(--md-sys-color-error); font-size: 12px; }
      .rec .fail .icon { font-size: 16px; }
      .rec .st { display: flex; flex-wrap: wrap; gap: 4px; min-width: 150px; }
      .rec .acts { white-space: nowrap; text-align: right; }
    `,
  ];

  private polls = 0;
  private pollTimer?: number;

  protected willUpdate(ch: PropertyValues) {
    if (ch.has('domainId') || !this.hasUpdated) {
      this.polls = 0;
      this.load();
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    clearTimeout(this.pollTimer);
  }

  /** DKIM keys are generated asynchronously after a domain is created (RSA takes a few seconds). */
  private get dkimPending() {
    const z = this.domain?.dnsZoneFile || '';
    return !!this.domain && (z.match(/\._domainkey\./g) || []).length < 2 && this.polls < 15;
  }

  private async load(silent = false) {
    clearTimeout(this.pollTimer);
    if (!silent) {
      this.loading = true;
      this.status = {};
    }
    try {
      const j = store.jmap!;
      const [{ domains, defaultDomainId }, accounts, domain, servers] = await Promise.all([
        listDomains(j), listAccounts(j), this.domainId ? getDomain(j, this.domainId) : undefined, listDnsServers(j).catch(() => []),
      ]);
      Object.assign(this, { domains, defaultId: defaultDomainId, accounts, domain, servers: servers.filter((x) => x['@type'] === 'Cloudflare') });
      if (this.domainId && this.dkimPending) {
        this.polls++;
        this.pollTimer = window.setTimeout(() => this.load(true), 2000);
      }
    } catch (e) {
      toastError(e);
    } finally {
      this.loading = false;
    }
  }

  private async add(e: SubmitEvent) {
    e.preventDefault();
    const f = new FormData(e.target as HTMLFormElement);
    const name = String(f.get('name') || '').trim().toLowerCase();
    const serverId = String(f.get('dns') || '');
    if (!/^([a-z0-9-]+\.)+[a-z]{2,}$/i.test(name)) return toast('Tên miền không hợp lệ');
    try {
      const dns = serverId ? { serverId, origin: name, publish: ['mx', 'spf', 'dkim', 'dmarc', 'tlsRpt', 'srv'] } : undefined;
      const id = await createDomain(store.jmap!, name, dns);
      this.adding = false;
      toast(dns ? `Đã thêm ${name}, đang tạo DKIM và đồng bộ DNS lên Cloudflare` : `Đã thêm ${name}, khoá DKIM đã được tạo`);
      go(href({ view: 'admin', section: 'domains', id }));
    } catch (err) {
      toastError(err);
    }
  }

  private async save(patch: Partial<Domain>, msg: string) {
    try {
      await updateDomain(store.jmap!, this.domain!.id, patch);
      toast(msg);
      await this.load();
    } catch (e) {
      toastError(e);
    }
  }

  private async del() {
    const d = this.domain!;
    const n = this.accounts.filter((a) => a.domainId === d.id).length;
    if (n) return toast(`Hãy xoá hoặc chuyển ${n} tài khoản thuộc ${d.name} trước`);
    if (!(await confirmDialog(`Xoá tên miền ${d.name}?`, 'Khoá DKIM của tên miền cũng sẽ bị xoá. Bản ghi DNS cần được gỡ thủ công tại nhà cung cấp DNS.', 'Xoá', true))) return;
    try {
      await deleteDomain(store.jmap!, d.id);
      toast(`Đã xoá ${d.name}`);
      go(href({ view: 'admin', section: 'domains' }));
    } catch (e) {
      toastError(e);
    }
  }

  private setRow(r: DnsRecord, st: RowStatus) {
    this.status = { ...this.status, [rk(r)]: st };
  }

  /** Checks one record; `retries` re-checks every 5 s while not yet correct (DNS propagation / resolver cache). */
  private async checkOne(r: DnsRecord, retries = 0): Promise<RowStatus> {
    this.setRow(r, 'checking');
    for (let i = 0; ; i++) {
      const res = await inspectRecord(r).catch(() => null);
      const st: RowStatus = res?.status ?? 'error';
      if (st === 'ok' || i >= retries) {
        this.setRow(r, st);
        this.current = { ...this.current, [rk(r)]: st === 'different' ? res!.answers : [] };
        return st;
      }
      await sleep(5000);
    }
  }

  private async check(records: DnsRecord[], retries = 0) {
    this.checking = true;
    this.failures = {};
    await Promise.all(records.filter((r) => r.type !== 'TLSA').map((r) => this.checkOne(r, retries)));
    this.checking = false;
  }

  private get auto() {
    const dm = this.domain?.dnsManagement;
    return dm?.['@type'] === 'Automatic' && dm.dnsServerId ? dm : undefined;
  }

  private broken(records: DnsRecord[]) {
    return records.filter((r) => ['missing', 'different', 'error'].includes(this.status[rk(r)]));
  }

  /** Fixes records through Stalwart (Cloudflare), enabling their record type for automatic management if needed. */
  private async fixAuto(rows: DnsRecord[]) {
    const dm = this.auto!;
    const d = this.domain!;
    const keys = [...new Set(rows.map(recordKey).filter((k): k is PublishKey => !!k))];
    const enable = keys.filter((k) => !dm.publishRecords?.[k]);
    const replace = rows.filter((r) => this.status[rk(r)] === 'different');
    if (enable.length || replace.length) {
      const ok = await confirmDialog(rows.length > 1 ? `Sửa ${rows.length} bản ghi DNS?` : `Sửa bản ghi ${rows[0].type} ${rows[0].host}?`, html`
        ${enable.length ? html`<p>Bật tự quản lý <b>${enable.map((k) => KEY_LABEL[k]).join(', ')}</b> cho ${d.name}: Stalwart sẽ ghi và giữ đồng bộ các bản ghi này trên Cloudflare.</p>` : nothing}
        ${replace.length ? html`<p>Các bản ghi sau đang có giá trị khác và sẽ bị <b>thay thế</b>:</p>
          <ul>${replace.map((r) => html`<li><b>${r.type} ${r.host}</b><br /><span class="muted">Hiện tại:</span> <code>${(this.current[rk(r)] || []).join(' | ') || '—'}</code><br /><span class="muted">Mới:</span> <code>${r.value}</code></li>`)}</ul>` : nothing}`,
        'Sửa', replace.length > 0);
      if (!ok) return;
    }
    const prev = Object.fromEntries(rows.map((r) => [rk(r), this.status[rk(r)]]));
    rows.forEach((r) => this.setRow(r, 'fixing'));
    this.failures = {};
    try {
      if (enable.length) await updateDomain(store.jmap!, d.id, { dnsManagement: { ...dm, publishRecords: { ...dm.publishRecords, ...Object.fromEntries(enable.map((k) => [k, true])) } } });
      const err = await syncDnsAndWait(store.jmap!, d.id, keys);
      if (err) {
        rows.forEach((r) => this.setRow(r, 'error'));
        this.failures = Object.fromEntries(rows.map((r) => [rk(r), err]));
        toast('Cloudflare từ chối cập nhật — xem chi tiết lỗi trong bảng');
        return;
      }
      if (enable.length) await this.load(true);
      const res = await Promise.all(rows.map((r) => this.checkOne(r, 8)));
      const pending = res.filter((x) => x !== 'ok').length;
      toast(pending ? `Đã ghi lên Cloudflare; ${pending} bản ghi chưa hiện trên DNS công khai (bộ nhớ đệm) — bấm Kiểm tra lại sau ít phút` : `Đã sửa ${rows.length} bản ghi DNS`);
    } catch (e) {
      rows.forEach((r) => this.setRow(r, prev[rk(r)] as RowStatus));
      toastError(e);
    }
  }

  /** Step-by-step instructions for domains without automatic DNS (or record types Stalwart cannot publish). */
  private async fixManual(r: DnsRecord) {
    const cur = this.current[rk(r)] || [];
    const field = (label: string, value: string) => html`<div class="fx"><span class="muted">${label}</span><code>${value}</code>
      <md-icon-button title="Sao chép" @click=${() => copyText(value)}><md-icon>content_copy</md-icon></md-icon-button></div>`;
    const ok = await confirmDialog(`Sửa bản ghi ${r.type} ${r.host}`, html`
      <style>.fx{display:grid;grid-template-columns:72px 1fr auto;gap:8px;align-items:center;font-size:14px;margin:4px 0}.fx code{word-break:break-all;font-size:12.5px}ol{padding-left:18px;font-size:14px;line-height:1.6}</style>
      <ol>
        <li>Mở trang quản lý DNS của <b>${this.domain!.name}</b>${this.servers.length ? ' trên Cloudflare' : ''}.</li>
        ${cur.length ? html`<li>${r.type === 'TXT' && !r.name.includes('._domainkey.') ? 'Sửa' : 'Sửa hoặc xoá'} bản ghi hiện có: <code>${cur.join(' | ')}</code></li>` : nothing}
        <li>${cur.length ? 'Đặt' : 'Thêm'} bản ghi với các giá trị sau (TTL: Auto${r.type === 'CNAME' || r.type === 'A' ? ', Proxy: DNS only' : ''}):</li>
      </ol>
      ${field('Loại', r.type)}${field('Tên', r.host)}${field('Giá trị', r.value)}
      ${!this.auto && this.servers.length ? html`<p class="muted" style="font-size:13px">Hoặc bật <b>Tự động cấu hình DNS</b> ở trên để sửa bằng một nút bấm.</p>` : nothing}`,
      'Đã sửa, kiểm tra lại');
    if (ok) {
      const st = await this.checkOne(r, 6);
      toast(st === 'ok' ? `${r.type} ${r.host} đã đúng` : 'DNS công khai chưa cập nhật — có thể mất vài phút để lan truyền');
    }
  }

  private fix(r: DnsRecord) {
    return this.auto && recordKey(r) ? this.fixAuto([r]) : this.fixManual(r);
  }

  private renderList() {
    return html`<div class="page">
      <div class="page-head"><h1>Tên miền</h1><span class="spacer"></span>
        <md-filled-button @click=${() => (this.adding = true)}><md-icon slot="icon">add</md-icon>Thêm tên miền</md-filled-button>
      </div>
      ${this.loading ? html`<md-linear-progress indeterminate></md-linear-progress>` : nothing}
      <div class="card" style="padding:0;overflow:hidden">
        <table>
          <thead><tr><th>Tên miền</th><th>Tài khoản</th><th class="hide-sm">Catch-all</th><th class="hide-sm">Bí danh tên miền</th><th></th></tr></thead>
          <tbody>
            ${this.domains.map((d) => html`<tr class="link" @click=${() => go(href({ view: 'admin', section: 'domains', id: d.id }))}>
              <td><b>${d.name}</b> ${d.id === this.defaultId ? html`<span class="chip">Mặc định</span>` : nothing}</td>
              <td>${this.accounts.filter((a) => a.domainId === d.id).length}</td>
              <td class="hide-sm">${d.catchAllAddress || html`<span class="muted">—</span>`}</td>
              <td class="hide-sm">${Object.keys(d.aliases || {}).join(', ') || html`<span class="muted">—</span>`}</td>
              <td style="text-align:right">${icon('chevron_right')}</td>
            </tr>`)}
          </tbody>
        </table>
      </div>
      <md-dialog ?open=${this.adding} @closed=${() => (this.adding = false)}>
        <div slot="headline">Thêm tên miền</div>
        <form slot="content" id="addf" method="dialog" class="form" @submit=${this.add}>
          <md-outlined-text-field name="name" label="Tên miền" placeholder="vidu.com" required supporting-text="Khoá DKIM sẽ được tạo tự động"></md-outlined-text-field>
          ${this.servers.length
            ? html`<md-outlined-select name="dns" label="Cấu hình DNS">
                <md-select-option value="" selected><div slot="headline">Thủ công (tự thêm bản ghi)</div></md-select-option>
                ${this.servers.map((sv) => html`<md-select-option value=${sv.id}><div slot="headline">Tự động · ${sv.description}</div></md-select-option>`)}
              </md-outlined-select>
              <span class="muted" style="font-size:12px">Tự động: tạo MX, SPF, DKIM, DMARC, TLS-RPT, SRV trên Cloudflare (token phải có quyền với zone này).</span>`
            : nothing}
        </form>
        <div slot="actions">
          <md-text-button @click=${() => (this.adding = false)}>Huỷ</md-text-button>
          <md-filled-button form="addf" type="submit">Thêm</md-filled-button>
        </div>
      </md-dialog>
    </div>`;
  }

  private renderDetail(d: Domain) {
    const records = parseZone(d.dnsZoneFile || '', d.name);
    const shown = records.filter((r) => this.level === 'all' || r.level === this.level);
    const domainAccounts = this.accounts.filter((a) => a.domainId === d.id);
    const otherAccounts = this.accounts.filter((a) => a.domainId !== d.id);
    const aliases = Object.keys(d.aliases || {});
    return html`<div class="page">
      <div class="page-head">
        <md-icon-button title="Quay lại" @click=${() => go(href({ view: 'admin', section: 'domains' }))}><md-icon>arrow_back</md-icon></md-icon-button>
        <h1>${d.name}</h1>${d.id === this.defaultId ? html`<span class="chip">Mặc định</span>` : nothing}
      </div>

      <dns-auto .domain=${d} .records=${records}
        @dns-changed=${() => this.load(true)}
        @dns-synced=${() => this.check(records, 6)}></dns-auto>

      <div class="card">
        <div class="row" style="margin-bottom:12px"><h2 style="margin:0">Bản ghi DNS</h2>${d.dnsManagement?.['@type'] === 'Automatic' ? html`<span class="chip ok">Tự động</span>` : nothing}<span class="spacer"></span>
          ${(() => {
            const fixable = this.auto ? this.broken(records).filter((r) => recordKey(r)) : [];
            return fixable.length > 1
              ? html`<md-filled-tonal-button @click=${() => this.fixAuto(fixable)}><md-icon slot="icon">auto_fix_high</md-icon>Sửa tất cả (${fixable.length})</md-filled-tonal-button>`
              : nothing;
          })()}
          <md-outlined-button ?disabled=${this.checking} @click=${() => this.check(records)}><md-icon slot="icon">dns</md-icon>${this.checking ? 'Đang kiểm tra…' : 'Kiểm tra DNS'}</md-outlined-button>
          <md-icon-button title="Sao chép toàn bộ zone" @click=${() => copyText(d.dnsZoneFile || '')}><md-icon>content_copy</md-icon></md-icon-button>
        </div>
        ${this.dkimPending ? html`<div class="note">${icon('key')}<span>Đang tạo khoá DKIM… danh sách bản ghi sẽ tự cập nhật.</span></div>` : nothing}
        <div class="note">${icon('info')}<span>${d.dnsManagement?.['@type'] === 'Automatic' ? 'Các loại bản ghi đã chọn ở trên được Stalwart tự ghi lên Cloudflare; phần còn lại có thể thêm thủ công. ' : ''}Thêm các bản ghi sau tại nhà cung cấp DNS của <b>${d.name}</b>. Nhóm <b>Bắt buộc</b> (MX, SPF, DKIM, DMARC) quyết định thư có vào hộp thư đến hay không. Bản ghi <b>TLSA</b> chỉ dùng khi tên miền bật DNSSEC.</span></div>
        <div class="filters">
          ${(['required', 'recommended', 'advanced', 'all'] as const).map((l) => html`<button ?on=${this.level === l} @click=${() => (this.level = l)}>${l === 'all' ? 'Tất cả' : LEVELS[l]} (${l === 'all' ? records.length : records.filter((r) => r.level === l).length})</button>`)}
        </div>
        <div class="table-wrap"><table class="rec">
          <thead><tr><th>Loại</th><th>Tên (host)</th><th>Giá trị</th><th>Trạng thái</th><th></th></tr></thead>
          <tbody>${shown.map((r) => {
            const st = this.status[rk(r)];
            const key = recordKey(r);
            const managed = !!(key && this.auto?.publishRecords?.[key]);
            const busy = st === 'checking' || st === 'fixing';
            return html`<tr>
              <td><b>${r.type}</b></td>
              <td><code>${r.host}</code></td>
              <td class="val"><code>${r.value}</code>
                ${st === 'different' && this.current[rk(r)]?.length ? html`<div class="cur">Hiện tại: <code>${this.current[rk(r)].join(' | ')}</code></div>` : nothing}
                ${this.failures[rk(r)] ? html`<div class="fail">${icon('error')}<code>${this.failures[rk(r)]}</code></div>` : nothing}
              </td>
              <td><div class="st">${STATUS[st] ?? html`<span class="muted">—</span>`}${managed ? html`<span class="chip ok" title="Stalwart tự quản lý bản ghi này">Tự động</span>` : nothing}</div></td>
              <td class="acts">
                ${st === 'missing' || st === 'different' || st === 'error'
                  ? html`<md-text-button ?disabled=${busy} title=${this.auto && key ? 'Ghi bản ghi lên Cloudflare qua Stalwart' : 'Hướng dẫn sửa thủ công'} @click=${() => this.fix(r)}><md-icon slot="icon">auto_fix_high</md-icon>Sửa</md-text-button>`
                  : nothing}
                ${r.type !== 'TLSA' ? html`<md-icon-button ?disabled=${busy} title="Kiểm tra lại" @click=${() => this.checkOne(r)}><md-icon>refresh</md-icon></md-icon-button>` : nothing}
                <md-icon-button title="Sao chép giá trị" @click=${() => copyText(r.value)}><md-icon>content_copy</md-icon></md-icon-button>
              </td>
            </tr>`;
          })}</tbody>
        </table></div>
      </div>

      <div class="card">
        <h2>Catch-all</h2>
        <p class="muted" style="font-size:14px;margin-top:0">Nhận mọi thư gửi tới địa chỉ không tồn tại trong <b>@${d.name}</b>. Lưu ý: sẽ làm tăng lượng thư rác.</p>
        <div class="row" style="max-width:520px">
          <md-outlined-select id="ca" label="Chuyển thư tới">
            <md-select-option value="" ?selected=${!d.catchAllAddress}><div slot="headline">Tắt</div></md-select-option>
            ${[...domainAccounts, ...otherAccounts].map((a) => html`<md-select-option value=${a.emailAddress} ?selected=${a.emailAddress === d.catchAllAddress}><div slot="headline">${a.emailAddress}</div></md-select-option>`)}
          </md-outlined-select>
          <md-filled-tonal-button style="flex:none" @click=${() => { const v = (this.renderRoot.querySelector('#ca') as any).value; this.save({ catchAllAddress: v || null }, v ? `Catch-all → ${v}` : 'Đã tắt catch-all'); }}>Lưu</md-filled-tonal-button>
        </div>
      </div>

      <div class="card">
        <h2>Bí danh tên miền</h2>
        <p class="muted" style="font-size:14px;margin-top:0">Thư gửi tới <b>ten@bidanh.com</b> được giao vào <b>ten@${d.name}</b>. Tên miền bí danh cần bản ghi MX trỏ về máy chủ này.</p>
        <div class="tags">${aliases.length
          ? aliases.map((a) => html`<span class="tag">${a}<button title="Xoá" @click=${() => { const n = { ...d.aliases }; delete n[a]; this.save({ aliases: n }, `Đã xoá bí danh ${a}`); }}>${icon('close')}</button></span>`)
          : html`<span class="muted" style="font-size:14px">Chưa có bí danh tên miền</span>`}</div>
        <form class="row" style="max-width:520px" @submit=${(e: SubmitEvent) => {
          e.preventDefault();
          const f = e.target as HTMLFormElement;
          const v = String(new FormData(f).get('alias') || '').trim().toLowerCase();
          if (!/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(v)) return toast('Tên miền không hợp lệ');
          this.save({ aliases: { ...d.aliases, [v]: true } }, `Đã thêm bí danh ${v}`);
          f.reset();
        }}>
          <md-outlined-text-field name="alias" label="Tên miền bí danh" placeholder="vidu.net"></md-outlined-text-field>
          <md-filled-tonal-button type="submit" style="flex:none"><md-icon slot="icon">add</md-icon>Thêm</md-filled-tonal-button>
        </form>
      </div>

      ${d.id !== this.defaultId
        ? html`<div class="card danger">
            <h2>Xoá tên miền</h2>
            <p class="muted" style="font-size:14px;margin-top:0">Chỉ xoá được khi không còn tài khoản nào thuộc tên miền này.</p>
            <md-filled-button @click=${this.del}><md-icon slot="icon">delete</md-icon>Xoá ${d.name}</md-filled-button>
          </div>`
        : nothing}
    </div>`;
  }

  render() {
    if (this.domainId) {
      if (this.loading && !this.domain) return html`<md-linear-progress indeterminate></md-linear-progress>`;
      return this.domain ? this.renderDetail(this.domain) : html`<div class="empty">${icon('domain')}Không tìm thấy tên miền</div>`;
    }
    return this.renderList();
  }
}
customElements.define('admin-domains', AdminDomains);
