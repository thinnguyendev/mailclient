import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import { JmapError } from './jmap';

export const shared = css`
  :host {
    display: block;
    font-family: var(--md-ref-typeface-plain);
    color: var(--md-sys-color-on-surface);
    box-sizing: border-box;
  }
  *, *::before, *::after {
    box-sizing: border-box;
  }
  .icon {
    font-family: 'Material Symbols Outlined';
    font-weight: normal;
    font-style: normal;
    font-size: 20px;
    line-height: 1;
    display: inline-block;
    white-space: nowrap;
    direction: ltr;
    font-feature-settings: 'liga';
    -webkit-font-smoothing: antialiased;
    user-select: none;
  }
  .icon.fill {
    font-variation-settings: 'FILL' 1;
  }
  h1, h2, h3 {
    font-family: var(--md-ref-typeface-brand);
    font-weight: 400;
    margin: 0;
  }
  .muted {
    color: var(--md-sys-color-on-surface-variant);
  }
  .spacer {
    flex: 1;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .page {
    width: 100%;
    max-width: 1040px;
    margin: 0 auto;
    padding: 20px 32px 48px;
  }
  .page-head {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 52px;
    margin-bottom: 16px;
  }
  .page-head h1 {
    font-size: 24px;
    line-height: 32px;
    letter-spacing: -0.2px;
  }
  .card {
    background: var(--md-sys-color-surface-container-lowest);
    border: 1px solid var(--border-subtle);
    border-radius: 16px;
    padding: 20px 24px;
    margin-bottom: 16px;
  }
  .card h2 {
    font-size: 16px;
    font-weight: 500;
    margin-bottom: 12px;
    letter-spacing: 0.1px;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 14px;
  }
  th {
    text-align: left;
    font-family: var(--md-ref-typeface-brand);
    font-weight: 500;
    color: var(--md-sys-color-on-surface-variant);
    font-size: 12px;
    letter-spacing: 0.2px;
    padding: 12px 16px;
    border-bottom: 1px solid var(--border-subtle);
  }
  td {
    padding: 12px 16px;
    border-bottom: 1px solid var(--border-subtle);
    vertical-align: middle;
  }
  tr:last-child td {
    border-bottom: 0;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 24px;
    padding: 0 10px;
    border-radius: 12px;
    font-family: var(--md-ref-typeface-brand);
    font-size: 12px;
    font-weight: 500;
    background: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
    white-space: nowrap;
  }
  .chip.ok {
    background: var(--md-sys-color-tertiary-container);
    color: var(--md-sys-color-on-tertiary-container);
  }
  .chip.warn {
    background: var(--md-sys-color-error-container);
    color: var(--md-sys-color-on-error-container);
  }
  code, .mono {
    font-family: ui-monospace, 'Roboto Mono', Menlo, monospace;
    font-size: 12.5px;
    word-break: break-all;
  }
  .empty {
    flex: 1;
    min-height: 280px;
    padding: 48px 24px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    color: var(--md-sys-color-on-surface-variant);
    font-family: var(--md-ref-typeface-brand);
    font-size: 15px;
  }
  .empty .icon {
    font-size: 40px;
    width: 72px;
    height: 72px;
    border-radius: 50%;
    background: var(--md-sys-color-surface-container);
    display: grid;
    place-items: center;
    margin: 0 auto 16px;
    color: var(--md-sys-color-on-surface-variant);
  }
  .form {
    display: flex;
    flex-direction: column;
    gap: 16px;
    min-width: min(420px, 80vw);
    padding-top: 4px;
  }
  .form .row > * {
    flex: 1;
  }
  md-outlined-text-field, md-outlined-select {
    width: 100%;
  }
  md-linear-progress {
    width: 100%;
  }
  @media (max-width: 700px) {
    .page {
      padding: 12px 16px 40px;
    }
    .card {
      padding: 16px;
    }
    th, td {
      padding: 10px 12px;
    }
    .hide-sm {
      display: none;
    }
  }
`;

export const icon = (name: string, fill = false) => html`<span class="icon ${fill ? 'fill' : ''}">${name}</span>`;

/* ---------- Toasts (MD3 snackbar) ---------- */

class AppToast extends LitElement {
  static properties = { msg: { state: true }, action: { state: true } };
  msg = '';
  action?: { label: string; run: () => void };
  private timer?: number;

  static styles = css`
    .bar {
      position: fixed;
      left: 24px;
      bottom: 24px;
      z-index: 1000;
      display: flex;
      align-items: center;
      gap: 8px;
      min-height: 48px;
      max-width: min(560px, calc(100vw - 48px));
      padding: 4px 8px 4px 16px;
      border-radius: 4px;
      background: var(--md-sys-color-inverse-surface);
      color: var(--md-sys-color-inverse-on-surface);
      font: 14px/20px var(--md-ref-typeface-plain);
      box-shadow: 0 3px 6px rgb(0 0 0 / 0.2);
      animation: in 150ms ease-out;
    }
    button {
      border: 0;
      background: none;
      color: var(--md-sys-color-inverse-primary);
      font: 500 14px var(--md-ref-typeface-plain);
      padding: 10px 12px;
      border-radius: 20px;
      cursor: pointer;
    }
    button:hover {
      background: rgb(255 255 255 / 0.08);
    }
    @keyframes in {
      from { transform: translateY(16px); opacity: 0; }
    }
    @media (max-width: 600px) {
      .bar { left: 12px; right: 12px; bottom: 80px; max-width: none; }
    }
  `;

  show(msg: string, action?: { label: string; run: () => void }) {
    this.msg = msg;
    this.action = action;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => (this.msg = ''), action ? 6000 : 4000);
  }

  render() {
    if (!this.msg) return nothing;
    return html`<div class="bar" role="status">
      <span style="flex:1;padding:10px 0">${this.msg}</span>
      ${this.action
        ? html`<button @click=${() => { this.action!.run(); this.msg = ''; }}>${this.action.label}</button>`
        : nothing}
    </div>`;
  }
}
customElements.define('app-toast', AppToast);

let toastEl: AppToast | undefined;
export function toast(msg: string, action?: { label: string; run: () => void }) {
  if (!toastEl) toastEl = document.body.appendChild(document.createElement('app-toast') as AppToast);
  toastEl.show(msg, action);
}

export function toastError(e: unknown) {
  console.error(e);
  toast(e instanceof JmapError || e instanceof Error ? e.message : 'Đã xảy ra lỗi');
}

/* ---------- Modal dialogs ---------- */

class AppDialog extends LitElement {
  static properties = { open: { state: true } };
  open = false;
  heading = '';
  content: TemplateResult | string = '';
  okLabel = 'OK';
  cancelLabel = 'Huỷ';
  danger = false;
  resolve?: (v: boolean) => void;

  static styles = [shared, css`md-dialog { max-width: min(560px, 92vw); }`];

  render() {
    return html`<md-dialog ?open=${this.open} @closed=${(e: Event) => this.closed(e)}>
      <div slot="headline">${this.heading}</div>
      <div slot="content">${this.content}</div>
      <div slot="actions">
        ${this.cancelLabel ? html`<md-text-button @click=${() => this.close(false)}>${this.cancelLabel}</md-text-button>` : nothing}
        <md-filled-button
          style=${this.danger ? '--md-filled-button-container-color: var(--md-sys-color-error); --md-filled-button-label-text-color: var(--md-sys-color-on-error)' : ''}
          @click=${() => this.close(true)}>${this.okLabel}</md-filled-button>
      </div>
    </md-dialog>`;
  }

  private result = false;
  private close(v: boolean) {
    this.result = v;
    this.open = false;
  }
  private closed(e: Event) {
    if (e.target !== e.currentTarget) return;
    this.resolve?.(this.result);
    this.remove();
  }
}
customElements.define('app-dialog', AppDialog);

export function confirmDialog(heading: string, content: TemplateResult | string, okLabel = 'Xác nhận', danger = false) {
  const d = document.createElement('app-dialog') as AppDialog;
  Object.assign(d, { heading, content, okLabel, danger });
  document.body.appendChild(d);
  return new Promise<boolean>((resolve) => {
    d.resolve = resolve;
    requestAnimationFrame(() => (d.open = true));
  });
}

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Đã sao chép');
  } catch {
    toast('Không thể sao chép');
  }
}
