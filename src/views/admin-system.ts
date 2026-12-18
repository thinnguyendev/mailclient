import { css, html, LitElement, nothing, svg } from 'lit';
import { sysOverview, sysProcesses, sysSignal, type SysOverview, type SysProcess } from '../admin';
import { formatSize } from '../mail';
import { JmapError } from '../jmap';
import { signIn } from '../store';
import { confirmDialog, icon, shared, toast, toastError } from '../ui';

type SortKey = 'cpu' | 'rss' | 'pid' | 'name';

const pct = (used: number, total: number) => (total ? Math.round((100 * used) / total) : 0);
const level = (p: number) => (p >= 90 ? 'err' : p >= 75 ? 'warn' : 'ok');

function uptime(s: number) {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d} ngày ${h} giờ` : h ? `${h} giờ ${m} phút` : `${m} phút`;
}

/** Tiny area chart (0–100 %) of the sampled history. */
function spark(values: number[], color: string) {
  const w = 300, h = 56;
  if (values.length < 2) return html`<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"></svg>`;
  const step = w / (values.length - 1);
  const pts = values.map((v, i) => `${(i * step).toFixed(1)},${(h - (Math.min(100, v) / 100) * (h - 2) - 1).toFixed(1)}`);
  return html`<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
    ${svg`<polygon points="0,${h} ${pts.join(' ')} ${w},${h}" fill=${color} fill-opacity="0.14"></polygon>
    <polyline points=${pts.join(' ')} fill="none" stroke=${color} stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"></polyline>`}
  </svg>`;
}

class AdminSystem extends LitElement {
  static properties = {
    ov: { state: true }, procs: { state: true }, paused: { state: true }, q: { state: true }, sort: { state: true },
    showSystem: { state: true }, limit: { state: true }, busy: { state: true },
  };
  ov?: SysOverview;
  procs: SysProcess[] = [];
  paused = false;
  q = '';
  sort: SortKey = 'cpu';
  showSystem = false;
  limit = 60;
  busy = new Set<number>();
  private timer?: number;
  private vis = () => document.visibilityState === 'visible' && !this.paused && this.refresh();

  static styles = [
    shared,
    css`
      .page { max-width: none; }
      .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; margin-bottom: 16px; }
      .metric { padding: 16px 18px 12px; border-radius: 16px; background: var(--md-sys-color-surface-container-low); border: 1px solid var(--border-subtle); overflow: hidden; }
      .metric .top { display: flex; align-items: center; gap: 8px; font: 500 13px var(--md-ref-typeface-brand); color: var(--md-sys-color-on-surface-variant); }
      .metric .top .icon { font-size: 18px; }
      .metric .big { font: 400 30px/1.2 var(--md-ref-typeface-brand); margin: 6px 0 2px; }
      .metric .big small { font-size: 15px; color: var(--md-sys-color-on-surface-variant); }
      .metric .sub { font-size: 12.5px; color: var(--md-sys-color-on-surface-variant); }
      .bar { height: 6px; border-radius: 3px; background: var(--md-sys-color-surface-container-highest); overflow: hidden; margin: 8px 0 4px; }
      .bar > i { display: block; height: 100%; border-radius: 3px; background: var(--md-sys-color-primary); transition: width 0.4s; }
      .bar > i.warn { background: #e37400; }
      .bar > i.err { background: var(--md-sys-color-error); }
      .spark { display: block; width: calc(100% + 36px); height: 56px; margin: 8px -18px -12px; }
      .svc { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 8px; }
      .svc div { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border-radius: 12px; border: 1px solid var(--border-subtle); font-size: 13.5px; }
      .dot { width: 10px; height: 10px; border-radius: 50%; background: var(--md-sys-color-tertiary); flex-shrink: 0; box-shadow: 0 0 0 3px color-mix(in srgb, var(--md-sys-color-tertiary) 20%, transparent); }
      .dot.off { background: var(--md-sys-color-error); box-shadow: 0 0 0 3px color-mix(in srgb, var(--md-sys-color-error) 20%, transparent); }
      .svc small { color: var(--md-sys-color-on-surface-variant); margin-left: auto; white-space: nowrap; }
      .tools { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; margin-bottom: 8px; }
      .tools md-outlined-text-field { flex: 1; min-width: 220px; }
      .tools label { display: flex; align-items: center; gap: 8px; font-size: 13.5px; }
      th.s { cursor: pointer; user-select: none; white-space: nowrap; }
      th.s[on] { color: var(--md-sys-color-primary); }
      td.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
      th.num { text-align: right; }
      .pname { font-weight: 500; }
      .cmd { font-size: 12px; color: var(--md-sys-color-on-surface-variant); max-width: 420px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: ui-monospace, 'Roboto Mono', monospace; }
      .lock { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; color: var(--md-sys-color-on-surface-variant); white-space: nowrap; }
      .lock .icon { font-size: 16px; }
      tr.hot td.num.cpu { color: var(--md-sys-color-error); font-weight: 500; }
      .acts { white-space: nowrap; text-align: right; }
      .more { display: flex; justify-content: center; padding: 12px; }
      .table-wrap { overflow-x: auto; }
      .live { display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; color: var(--md-sys-color-on-surface-variant); }
      .live .dot { width: 8px; height: 8px; animation: pulse 2s infinite; }
      .live .dot.off { animation: none; background: var(--md-sys-color-outline); box-shadow: none; }
      @keyframes pulse { 50% { opacity: 0.35; } }
      @media (max-width: 700px) { .cmd { max-width: 180px; } }
    `,
  ];

  connectedCallback() {
    super.connectedCallback();
    this.refresh();
    this.timer = window.setInterval(this.vis, 5000);
    document.addEventListener('visibilitychange', this.vis);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    clearInterval(this.timer);
    document.removeEventListener('visibilitychange', this.vis);
  }

  private async refresh() {
    try {
      const [ov, procs] = await Promise.all([sysOverview(), sysProcesses()]);
      if (ov?.memory && Array.isArray(procs)) Object.assign(this, { ov, procs });
    } catch (e) {
      if (e instanceof JmapError && e.type === 'unauthorized') signIn();
      else if (!this.ov) toastError(e);
    }
  }

  private async signal(p: SysProcess, sig: 'TERM' | 'KILL') {
    const hard = sig === 'KILL';
    const ok = await confirmDialog(hard ? `Buộc dừng ${p.name} (PID ${p.pid})?` : `Dừng ${p.name} (PID ${p.pid})?`, html`
      <p style="margin-top:0">${hard
        ? html`Gửi <b>SIGKILL</b>: tiến trình bị dừng ngay lập tức, <b>không kịp lưu dữ liệu</b>. Chỉ dùng khi “Dừng” không có tác dụng.`
        : html`Gửi <b>SIGTERM</b>: yêu cầu tiến trình tự kết thúc an toàn.`}</p>
      <code style="display:block;padding:10px 12px;border-radius:10px;background:var(--md-sys-color-surface-container);font-size:12px;word-break:break-all">${p.cmd}</code>
      <p class="muted" style="font-size:13px;margin-bottom:0">Người dùng ${p.user} · ${p.unit || 'không thuộc dịch vụ'} · ${formatSize(p.rss)} RAM · CPU ${p.cpu}%.
      ${/\.service$/.test(p.unit) ? 'Nếu là dịch vụ systemd có cấu hình tự khởi động lại, nó có thể chạy lại ngay.' : ''}</p>`,
      hard ? 'Buộc dừng' : 'Dừng', true);
    if (!ok) return;
    this.busy = new Set([...this.busy, p.pid]);
    try {
      const r = await sysSignal(p, sig);
      toast(r.alive
        ? `${p.name} (PID ${p.pid}) vẫn đang chạy sau ${hard ? 'SIGKILL' : 'SIGTERM'}${hard ? '' : ' — có thể dùng “Buộc dừng”'}`
        : `Đã dừng ${p.name} (PID ${p.pid})`);
      await this.refresh();
    } catch (e) {
      if (e instanceof JmapError && e.type === 'unauthorized') signIn();
      else toastError(e);
    } finally {
      const b = new Set(this.busy);
      b.delete(p.pid);
      this.busy = b;
    }
  }

  private get shown() {
    const q = this.q.toLowerCase();
    const list = this.procs.filter((p) => (this.showSystem || !p.kernel) && (!q || `${p.pid} ${p.name} ${p.cmd} ${p.user} ${p.unit}`.toLowerCase().includes(q)));
    const by: Record<SortKey, (a: SysProcess, b: SysProcess) => number> = {
      cpu: (a, b) => b.cpu - a.cpu || b.rss - a.rss,
      rss: (a, b) => b.rss - a.rss,
      pid: (a, b) => a.pid - b.pid,
      name: (a, b) => a.name.localeCompare(b.name),
    };
    return list.sort(by[this.sort]);
  }

  private metric(ic: string, label: string, big: unknown, sub: unknown, p?: number, chart?: unknown) {
    return html`<div class="metric">
      <div class="top">${icon(ic)}${label}</div>
      <div class="big">${big}</div>
      ${p !== undefined ? html`<div class="bar"><i class=${level(p)} style="width:${Math.min(100, p)}%"></i></div>` : nothing}
      <div class="sub">${sub}</div>
      ${chart ?? nothing}
    </div>`;
  }

  private th(key: SortKey, label: string, num = false) {
    return html`<th class="s ${num ? 'num' : ''}" ?on=${this.sort === key} @click=${() => (this.sort = key)}>${label}${this.sort === key ? ' ▾' : ''}</th>`;
  }

  render() {
    const o = this.ov;
    if (!o) return html`<md-linear-progress indeterminate></md-linear-progress>`;
    const m = o.memory;
    const memP = pct(m.used, m.total);
    const shown = this.shown;
    const killable = this.procs.filter((p) => !p.protected).length;
    return html`<div class="page">
      <div class="page-head"><h1>Máy chủ</h1><span class="muted" style="font-size:13px">${o.hostname} · chạy liên tục ${uptime(o.uptime)}</span><span class="spacer"></span>
        <span class="live"><span class="dot ${this.paused ? 'off' : ''}"></span>${this.paused ? 'Đã tạm dừng' : `Cập nhật mỗi ${o.interval} giây`}</span>
        <md-icon-button title=${this.paused ? 'Tiếp tục cập nhật' : 'Tạm dừng cập nhật'} @click=${() => { this.paused = !this.paused; if (!this.paused) this.refresh(); }}>
          <md-icon>${this.paused ? 'play_arrow' : 'pause'}</md-icon></md-icon-button>
      </div>

      <div class="cards">
        ${this.metric('speed', 'CPU', html`${o.cpu.percent}<small> %</small>`, `${o.cpu.cores} nhân · tải ${o.cpu.load.map((x) => x.toFixed(2)).join(' / ')}`, o.cpu.percent,
          spark(o.history.map((h) => h.cpu), 'var(--md-sys-color-primary)'))}
        ${this.metric('memory', 'RAM', html`${formatSize(m.used)}<small> / ${formatSize(m.total)}</small>`,
          `${memP}% · còn trống ${formatSize(m.available)}${m.swapTotal ? ` · swap ${formatSize(m.swapUsed)} / ${formatSize(m.swapTotal)}` : ' · không có swap'}`, memP,
          spark(o.history.map((h) => h.mem), 'var(--md-sys-color-tertiary)'))}
        ${o.disks.filter((d) => d.total > 1 << 30).map((d) => this.metric('storage', `Ổ đĩa ${d.mount}`, html`${formatSize(d.used)}<small> / ${formatSize(d.total)}</small>`,
          `${pct(d.used, d.total)}% · còn ${formatSize(d.free)} · ${d.fs}`, pct(d.used, d.total)))}
        ${this.metric('list_alt', 'Tiến trình', o.processes, `${killable} có thể dừng · ${o.processes - killable} được bảo vệ`)}
      </div>

      <div class="card">
        <h2>Dịch vụ hệ thống mail</h2>
        <div class="svc">${o.services.map((s) => html`<div title=${s.unit}><span class="dot ${s.active ? '' : 'off'}"></span>
          <span>${s.label}</span><small>${s.active ? `${formatSize(s.memory)} · CPU ${s.cpuSeconds}s` : 'Không chạy'}</small></div>`)}</div>
        <p class="muted" style="font-size:12.5px;margin:12px 0 0">${icon('lock')} Các dịch vụ này, hệ thống giám sát và các dịch vụ cốt lõi của hệ điều hành (systemd, SSH, nhân…) được bảo vệ, không thể dừng từ đây.</p>
      </div>

      <div class="card" style="padding:16px 20px 8px">
        <div class="row" style="margin-bottom:12px"><h2 style="margin:0">Tác vụ đang chạy</h2><span class="spacer"></span><span class="muted" style="font-size:13px">${shown.length} tiến trình</span></div>
        <div class="tools">
          <md-outlined-text-field placeholder="Tìm theo tên, lệnh, PID, người dùng, dịch vụ…" .value=${this.q} @input=${(e: any) => { this.q = e.target.value.trim(); this.limit = 60; }}>
            <md-icon slot="leading-icon">search</md-icon></md-outlined-text-field>
          <label><md-switch ?selected=${this.showSystem} @change=${(e: any) => (this.showSystem = e.target.selected)}></md-switch>Hiện luồng nhân</label>
        </div>
        <div class="table-wrap"><table>
          <thead><tr>${this.th('pid', 'PID', true)}${this.th('name', 'Tác vụ')}<th class="hide-sm">Người dùng</th>${this.th('cpu', 'CPU', true)}${this.th('rss', 'RAM', true)}<th class="hide-sm">Dịch vụ</th><th></th></tr></thead>
          <tbody>${shown.slice(0, this.limit).map((p) => html`<tr class=${p.cpu >= 50 ? 'hot' : ''}>
            <td class="num">${p.pid}</td>
            <td><div class="pname">${p.name}</div><div class="cmd" title=${p.cmd}>${p.cmd}</div></td>
            <td class="hide-sm">${p.user}</td>
            <td class="num cpu">${p.cpu.toFixed(1)}%</td>
            <td class="num">${formatSize(p.rss)}<div class="cmd" style="text-align:right">${p.memPct}%</div></td>
            <td class="hide-sm"><div class="cmd" title=${p.unit}>${p.unit || '—'}</div></td>
            <td class="acts">${p.protected
              ? html`<span class="lock" title=${p.protected}>${icon('lock')}<span class="hide-sm">${p.protected}</span></span>`
              : html`<md-text-button ?disabled=${this.busy.has(p.pid)} @click=${() => this.signal(p, 'TERM')}>Dừng</md-text-button>
                  <md-icon-button title="Buộc dừng (SIGKILL)" ?disabled=${this.busy.has(p.pid)} @click=${() => this.signal(p, 'KILL')}><md-icon>dangerous</md-icon></md-icon-button>`}
            </td>
          </tr>`)}</tbody>
        </table></div>
        ${shown.length > this.limit ? html`<div class="more"><md-text-button @click=${() => (this.limit += 100)}>Hiện thêm (${shown.length - this.limit})</md-text-button></div>` : nothing}
        ${!shown.length ? html`<div class="empty">${icon('search')}Không có tiến trình phù hợp</div>` : nothing}
      </div>
    </div>`;
  }
}
customElements.define('admin-system', AdminSystem);
