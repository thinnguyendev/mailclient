import type { ReactiveController, ReactiveControllerHost } from 'lit';
import { Jmap, JmapError } from './jmap';
import { byRole, loadIdentities, loadMailboxes, type Identity, type Mailbox } from './mail';

export type Route =
  | { view: 'mail'; box: string; threadId?: string; q?: string; page: number }
  | { view: 'settings' }
  | { view: 'admin'; section: 'domains' | 'accounts' | 'aliases' | 'smtp' | 'flow' | 'system'; id?: string };

export function parseRoute(hash = location.hash): Route {
  const [path, query = ''] = hash.replace(/^#\/?/, '').split('?');
  const parts = path.split('/').filter(Boolean).map(decodeURIComponent);
  const params = new URLSearchParams(query);
  if (parts[0] === 'settings') return { view: 'settings' };
  if (parts[0] === 'admin') {
    const section = (['domains', 'accounts', 'aliases', 'smtp', 'flow', 'system'] as const).find((s) => s === parts[1]) || 'domains';
    return { view: 'admin', section, id: parts[2] };
  }
  return {
    view: 'mail',
    box: parts[1] || 'inbox',
    threadId: parts[2],
    q: params.get('q') || undefined,
    page: Math.max(0, Number(params.get('p') || 0)),
  };
}

type MailRoute = Extract<Route, { view: 'mail' }>;

export function href(r: Exclude<Route, MailRoute> | (Partial<MailRoute> & { view?: 'mail' })): string {
  if (r.view === 'settings') return '#/settings';
  if (r.view === 'admin') return `#/admin/${r.section}${r.id ? '/' + encodeURIComponent(r.id) : ''}`;
  const m = r;
  const qs = new URLSearchParams();
  if (m.q) qs.set('q', m.q);
  if (m.page) qs.set('p', String(m.page));
  const q = qs.toString();
  return `#/mail/${encodeURIComponent(m.box || 'inbox')}${m.threadId ? '/' + encodeURIComponent(m.threadId) : ''}${q ? '?' + q : ''}`;
}

export const go = (h: string) => {
  location.hash = h;
};

const THEME_KEY = 'mc.theme';
const SENDER_KEY = 'mc.sender';
export type Theme = 'light' | 'dark' | 'system';

/** Session expired or missing: hand over to the Google sign-in page of the gateway. */
let redirecting = false;
export function signIn() {
  if (redirecting) return;
  redirecting = true;
  location.href = '/oauth2/sign_in?rd=' + encodeURIComponent(location.pathname);
}

class Store extends EventTarget {
  jmap: Jmap | null = null;
  mailboxes: Mailbox[] = [];
  identities: Identity[] = [];
  isAdmin = false;
  route: Route = parseRoute();
  theme: Theme = (localStorage.getItem(THEME_KEY) as Theme) || 'system';
  /** Incremented whenever server state changes (push), so views can reload. */
  revision = 0;
  private push?: AbortController;

  constructor() {
    super();
    addEventListener('hashchange', () => this.set({ route: parseRoute() }));
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.applyTheme());
    this.applyTheme();
  }

  set(patch: Partial<Store>) {
    Object.assign(this, patch);
    this.dispatchEvent(new Event('change'));
  }

  get email() {
    return this.jmap?.username || '';
  }

  mailbox(key: string): Mailbox | undefined {
    return this.mailboxes.find((m) => m.id === key) || byRole(this.mailboxes, key);
  }

  role(role: string) {
    return byRole(this.mailboxes, role);
  }

  /** Default "From" identity (chosen in Settings, remembered per browser); falls back to the primary address. */
  get defaultIdentity(): Identity | undefined {
    const id = localStorage.getItem(SENDER_KEY);
    return this.identities.find((i) => i.id === id) || this.identities[0];
  }

  setDefaultIdentity(id: string) {
    localStorage.setItem(SENDER_KEY, id);
    this.set({});
  }

  setTheme(theme: Theme) {
    localStorage.setItem(THEME_KEY, theme);
    this.set({ theme });
    this.applyTheme();
  }

  private applyTheme() {
    const dark = this.theme === 'dark' || (this.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  }

  /** Connects through the Google-OAuth gateway; returns false when the server is unreachable. */
  async connect() {
    try {
      await this.start(await Jmap.connect());
      return true;
    } catch (e) {
      if (e instanceof JmapError && e.type === 'unauthorized') {
        signIn();
        return true;
      }
      return false;
    }
  }

  logout() {
    this.push?.abort();
    location.href = '/oauth2/sign_out?rd=' + encodeURIComponent('/oauth2/sign_in');
  }

  private async start(j: Jmap) {
    j.onUnauthorized = () => signIn();
    const [mailboxes, identities, isAdmin] = await Promise.all([
      loadMailboxes(j),
      loadIdentities(j),
      j.call('x:Domain/query', { limit: 1 }).then(() => true, () => false),
    ]);
    this.set({ jmap: j, mailboxes, identities: this.sortIdentities(identities, j.username), isAdmin });
    this.push = new AbortController();
    let timer: number | undefined;
    j.listen(() => {
      clearTimeout(timer);
      timer = window.setTimeout(() => this.refresh(), 300);
    }, this.push.signal);
  }

  async refresh() {
    if (!this.jmap) return;
    const mailboxes = await loadMailboxes(this.jmap).catch(() => this.mailboxes);
    this.set({ mailboxes, revision: this.revision + 1 });
  }

  async refreshIdentities() {
    if (this.jmap) this.set({ identities: this.sortIdentities(await loadIdentities(this.jmap), this.jmap.username) });
  }

  /** Primary address first, aliases after. */
  private sortIdentities(list: Identity[], primary: string) {
    const p = primary.toLowerCase();
    return [...list].sort((a, b) => Number(b.email.toLowerCase() === p) - Number(a.email.toLowerCase() === p) || a.email.localeCompare(b.email));
  }
}

export const store = new Store();

/** Re-renders the host whenever the store changes. */
export class StoreController implements ReactiveController {
  private h = () => this.host.requestUpdate();
  constructor(private host: ReactiveControllerHost) {
    host.addController(this);
  }
  hostConnected() {
    store.addEventListener('change', this.h);
  }
  hostDisconnected() {
    store.removeEventListener('change', this.h);
  }
}
