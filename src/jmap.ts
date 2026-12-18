export type Id = string;
export type Call = [string, Record<string, unknown>, string];

export interface Session {
  apiUrl: string;
  downloadUrl: string;
  uploadUrl: string;
  eventSourceUrl: string;
  username: string;
  accounts: Record<Id, { name: string }>;
  primaryAccounts: Record<string, Id>;
  capabilities: Record<string, any>;
}

export class JmapError extends Error {
  constructor(public type: string, message?: string) {
    super(message || type);
  }
}

const USING = [
  'urn:ietf:params:jmap:core',
  'urn:ietf:params:jmap:mail',
  'urn:ietf:params:jmap:submission',
  'urn:stalwart:jmap',
];

const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const ERRORS: Record<string, string> = {
  forbidden: 'Bạn không có quyền thực hiện thao tác này',
  objectIsLinked: 'Đối tượng đang được sử dụng bởi đối tượng khác',
  alreadyExists: 'Đối tượng đã tồn tại',
  overQuota: 'Vượt quá dung lượng cho phép',
  invalidProperties: 'Dữ liệu không hợp lệ',
};

/** Throws when a /set response reports failures. */
export function checkSet(res: any): any {
  const fails = { ...res.notCreated, ...res.notUpdated, ...res.notDestroyed };
  const first = Object.values(fails)[0] as any;
  if (first) throw new JmapError(first.type, first.description || ERRORS[first.type] || first.type);
  return res;
}

export class Jmap {
  session!: Session;
  accountId!: Id;
  adminAccountId!: Id;
  onUnauthorized?: () => void;

  /**
   * In production the gateway (nginx + Google OAuth) injects the credential, so `auth` is empty.
   * Basic auth is only used by tests talking to Stalwart directly.
   */
  constructor(private auth = '') {}

  /** Connects through the authenticated gateway. */
  static async connect() {
    const j = new Jmap();
    await j.init();
    return j;
  }

  static async login(user: string, password: string) {
    const j = new Jmap('Basic ' + b64(`${user}:${password}`));
    await j.init();
    return j;
  }

  /** Headers for every request: the X-MC marker is required by nginx (CSRF guard). */
  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return { 'X-MC': '1', ...(this.auth ? { Authorization: this.auth } : {}), ...extra };
  }

  get username() {
    return this.session.username;
  }

  private async init() {
    const r = await fetch('/jmap/session', { headers: this.headers() });
    if (r.status === 401 || r.status === 403) throw new JmapError('unauthorized', 'Sai địa chỉ email hoặc mật khẩu');
    if (r.status === 429) throw new JmapError('rateLimit', 'Thử lại quá nhiều lần, vui lòng đợi');
    if (!r.ok) throw new JmapError('http', `Lỗi máy chủ (${r.status})`);
    this.session = await r.json();
    if (!Object.keys(this.session.accounts || {}).length)
      throw new JmapError('unauthorized', 'Sai địa chỉ email hoặc mật khẩu');
    const p = this.session.primaryAccounts;
    this.accountId = p['urn:ietf:params:jmap:mail'];
    this.adminAccountId = p['urn:stalwart:jmap'] ?? this.accountId;
  }

  /** Executes a batch of method calls; throws on the first method-level error. */
  async request(calls: Call[]): Promise<any[]> {
    const r = await fetch(this.session.apiUrl, {
      method: 'POST',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ using: USING, methodCalls: calls }),
    });
    if (r.status === 401 || r.status === 403) {
      this.onUnauthorized?.();
      throw new JmapError('unauthorized', 'Phiên đăng nhập đã hết hạn');
    }
    if (!r.ok) {
      const e = await r.json().catch(() => ({}));
      throw new JmapError(e.type || 'http', e.detail || e.title || `Lỗi máy chủ (${r.status})`);
    }
    const data = await r.json();
    return data.methodResponses.map(([name, args]: [string, any]) => {
      if (name === 'error') throw new JmapError(args.type, args.description || ERRORS[args.type]);
      return args;
    });
  }

  async call(method: string, args: Record<string, unknown> = {}) {
    const [res] = await this.request([[method, args, '0']]);
    return res;
  }

  /** Same session scoped to another mail account (admins may read any mailbox). */
  forAccount(accountId: Id): Jmap {
    const view = Object.create(this) as Jmap;
    view.accountId = accountId;
    return view;
  }

  /** Mail-scoped call helper (injects accountId). */
  m(method: string, args: Record<string, unknown>, id: string): Call {
    return [method, { accountId: this.accountId, ...args }, id];
  }

  async upload(file: Blob): Promise<{ blobId: Id; type: string; size: number }> {
    const url = this.session.uploadUrl.replace('{accountId}', encodeURIComponent(this.accountId));
    const r = await fetch(url, {
      method: 'POST',
      headers: this.headers({ 'Content-Type': file.type || 'application/octet-stream' }),
      body: file,
    });
    if (!r.ok) throw new JmapError('upload', `Tải lên thất bại (${r.status})`);
    return r.json();
  }

  async download(blobId: Id, name = 'file', type = 'application/octet-stream'): Promise<Blob> {
    const url = this.session.downloadUrl
      .replace('{accountId}', encodeURIComponent(this.accountId))
      .replace('{blobId}', encodeURIComponent(blobId))
      .replace('{name}', encodeURIComponent(name))
      .replace('{type}', encodeURIComponent(type));
    const r = await fetch(url, { headers: this.headers() });
    if (r.status === 401 || r.status === 403) this.onUnauthorized?.();
    if (!r.ok) throw new JmapError('download', `Tải xuống thất bại (${r.status})`);
    return r.blob();
  }

  /** Server push over EventSource, read via fetch so the Authorization header can be sent. */
  async listen(onChange: (changed: Record<string, string>) => void, signal: AbortSignal) {
    const url = this.session.eventSourceUrl
      .replace('{types}', '*')
      .replace('{closeafter}', 'no')
      .replace('{ping}', '60');
    while (!signal.aborted) {
      try {
        const r = await fetch(url, {
          headers: this.headers({ Accept: 'text/event-stream' }),
          signal,
        });
        if (r.status === 401 || r.status === 403) return this.onUnauthorized?.();
        if (!r.ok || !r.body) throw new Error(String(r.status));
        const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
        let buf = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += value.replace(/\r/g, '');
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            let event = 'message';
            let data = '';
            for (const line of block.split('\n')) {
              if (line.startsWith('event:')) event = line.slice(6).trim();
              else if (line.startsWith('data:')) data += line.slice(5).trim();
            }
            if (event === 'state' && data) {
              const changed = JSON.parse(data).changed?.[this.accountId];
              if (changed) onChange(changed);
            }
          }
        }
      } catch {
        if (signal.aborted) return;
      }
      await sleep(5000);
    }
  }
}
