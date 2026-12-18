#!/usr/bin/env python3
"""sysmon - server resource monitor with guarded process termination.

GET  /api/overview                 CPU, memory, swap, disks, load, uptime, history, mail-stack services
GET  /api/processes                processes with CPU %, RSS, user, systemd unit and protection status
POST /api/processes/<pid>/signal   {"signal": "TERM"|"KILL", "start": <starttime from the listing>}

Processes of the mail system (Stalwart, nginx, oauth2-proxy, mailflow), of this monitor and of core OS
services are protected and can never be signalled. Runs as an unprivileged user with only CAP_KILL.
"""
import json, os, pwd, re, signal, threading, time
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

BIND = os.environ.get('SYSMON_BIND', '127.0.0.1')
PORT = int(os.environ.get('SYSMON_PORT', '8092'))
INTERVAL = 5           # seconds between samples
HISTORY = 720          # 1 hour of samples
TICK = os.sysconf('SC_CLK_TCK')
PAGE = os.sysconf('SC_PAGE_SIZE')
CORES = os.cpu_count() or 1
SELF = os.getpid()

MAIL_UNITS = {'stalwart.service': 'Máy chủ mail (Stalwart)', 'nginx.service': 'Web / reverse proxy (nginx)',
              'oauth2-proxy.service': 'Đăng nhập Google (oauth2-proxy)', 'mailflow.service': 'Nhật ký thư (mailflow)',
              'sysmon.service': 'Giám sát máy chủ (sysmon)'}
SYSTEM_UNITS = {'init.scope', 'ssh.service', 'sshd.service', 'dbus.service', 'polkit.service', 'cron.service',
                'rsyslog.service', 'snapd.service', 'networkd-dispatcher.service', 'unattended-upgrades.service'}
MAIL_USERS = {'stalwart', 'oauth2-proxy', 'mailflow', 'sysmon'}
REAL_FS = {'ext2', 'ext3', 'ext4', 'xfs', 'btrfs', 'vfat', 'zfs', 'f2fs'}

lock = threading.Lock()
history = deque(maxlen=HISTORY)
state = {'cpu': 0.0, 'procs': {}, 'prev_total': None, 'prev_proc': {}}


def read(path, default=''):
    try:
        with open(path, 'rb') as f:
            return f.read().decode('utf-8', 'replace')
    except OSError:
        return default


def cpu_times():
    v = [int(x) for x in read('/proc/stat').split('\n', 1)[0].split()[1:]]
    idle = v[3] + (v[4] if len(v) > 4 else 0)
    return sum(v[:8]), idle


def meminfo():
    m = {}
    for line in read('/proc/meminfo').splitlines():
        k, _, rest = line.partition(':')
        m[k] = int(rest.split()[0]) * 1024 if rest.split() else 0
    total, avail = m.get('MemTotal', 0), m.get('MemAvailable', 0)
    cached = m.get('Cached', 0) + m.get('SReclaimable', 0) + m.get('Buffers', 0)
    return {'total': total, 'available': avail, 'used': total - avail, 'cached': cached,
            'swapTotal': m.get('SwapTotal', 0), 'swapUsed': m.get('SwapTotal', 0) - m.get('SwapFree', 0)}


def disks():
    out, seen = [], set()
    for line in read('/proc/mounts').splitlines():
        dev, mnt, fs = (line.split() + ['', '', ''])[:3]
        if fs not in REAL_FS or dev in seen:
            continue
        seen.add(dev)
        try:
            s = os.statvfs(mnt.replace('\\040', ' '))
        except OSError:
            continue
        total, free = s.f_blocks * s.f_frsize, s.f_bavail * s.f_frsize
        out.append({'mount': mnt, 'fs': fs, 'total': total, 'used': total - free, 'free': free})
    return out


def unit_of(pid):
    for line in read(f'/proc/{pid}/cgroup').splitlines():
        if line.startswith('0::'):
            path = line[3:]
            return path.rsplit('/', 1)[-1] or '/', path
    return '', ''


_users = {}


def user_of(uid):
    if uid not in _users:
        try:
            _users[uid] = pwd.getpwuid(uid).pw_name
        except KeyError:
            _users[uid] = str(uid)
    return _users[uid]


def proc_info(pid):
    """Snapshot of one process (None if gone)."""
    stat = read(f'/proc/{pid}/stat')
    if not stat:
        return None
    r = stat.rfind(')')
    name, f = stat[stat.find('(') + 1:r], stat[r + 2:].split()
    status = read(f'/proc/{pid}/status')
    um = re.search(r'^Uid:\s+(\d+)', status, re.M)
    cmd = read(f'/proc/{pid}/cmdline').replace('\0', ' ').strip()
    unit, cg = unit_of(pid)
    return {'pid': pid, 'ppid': int(f[1]), 'state': f[0], 'name': name, 'cmd': cmd or f'[{name}]',
            'uid': int(um.group(1)) if um else -1, 'user': user_of(int(um.group(1))) if um else '?',
            'ticks': int(f[11]) + int(f[12]), 'start': int(f[19]), 'threads': int(f[17]),
            'rss': int(f[21]) * PAGE, 'kernel': not cmd and int(f[1]) in (0, 2) or pid == 2,
            'unit': unit, 'cgroup': cg}


def protection(p):
    """Reason why a process must not be signalled, or None."""
    if p['pid'] in (1, SELF) or p['pid'] == os.getppid():
        return 'Tiến trình hệ thống cốt lõi' if p['pid'] == 1 else 'Chính hệ thống giám sát'
    if p['kernel']:
        return 'Luồng nhân (kernel thread)'
    if p['unit'] in MAIL_UNITS:
        return MAIL_UNITS[p['unit']]
    if p['user'] in MAIL_USERS:
        return 'Thuộc hệ thống mail'
    if p['unit'] in SYSTEM_UNITS or re.fullmatch(r'systemd-[\w-]+\.service', p['unit'] or ''):
        return 'Dịch vụ hệ điều hành'
    if p['name'] in ('systemd', 'sshd') and p['uid'] == 0:
        return 'Dịch vụ hệ điều hành'
    return None


def sample():
    total, idle = cpu_times()
    now_procs, prev = {}, state['prev_proc']
    for d in os.listdir('/proc'):
        if d.isdigit():
            p = proc_info(int(d))
            if p:
                now_procs[(p['pid'], p['start'])] = p
    pt = state['prev_total']
    dt = (total - pt[0]) if pt else 0
    cpu = 100.0 * (1 - (idle - pt[1]) / dt) if pt and dt > 0 else 0.0
    for k, p in now_procs.items():
        old = prev.get(k)
        p['cpu'] = round(100.0 * CORES * (p['ticks'] - old['ticks']) / dt, 1) if old and dt > 0 else 0.0
    mem = meminfo()
    with lock:
        state.update(cpu=round(max(0.0, min(100.0, cpu)), 1), procs=now_procs, prev_total=(total, idle), prev_proc=now_procs)
        history.append({'t': int(time.time()), 'cpu': state['cpu'], 'mem': round(100.0 * mem['used'] / max(1, mem['total']), 1)})


def sampler():
    while True:
        try:
            sample()
        except Exception as e:  # keep sampling even if one pass fails
            print('sample error:', e, flush=True)
        time.sleep(INTERVAL)


def services():
    out = []
    for unit, label in MAIL_UNITS.items():
        base = f'/sys/fs/cgroup/system.slice/{unit}'
        running = os.path.isdir(base) and read(f'{base}/cgroup.procs').strip() != ''
        mem = read(f'{base}/memory.current').strip()
        cpu = re.search(r'usage_usec (\d+)', read(f'{base}/cpu.stat'))
        out.append({'unit': unit, 'label': label, 'active': running, 'memory': int(mem) if mem.isdigit() else 0,
                    'cpuSeconds': round(int(cpu.group(1)) / 1e6, 1) if cpu else 0})
    return out


def overview():
    up = float(read('/proc/uptime', '0').split()[0])
    load = read('/proc/loadavg', '0 0 0').split()[:3]
    with lock:
        cpu, hist, n = state['cpu'], list(history), len(state['procs'])
    return {'cpu': {'percent': cpu, 'cores': CORES, 'load': [float(x) for x in load]}, 'memory': meminfo(), 'disks': disks(),
            'uptime': int(up), 'processes': n, 'history': hist, 'services': services(), 'interval': INTERVAL,
            'hostname': read('/proc/sys/kernel/hostname').strip()}


def processes():
    total = meminfo()['total'] or 1
    with lock:
        procs = list(state['procs'].values())
    out = []
    for p in procs:
        reason = protection(p)
        out.append({k: p[k] for k in ('pid', 'ppid', 'name', 'cmd', 'user', 'state', 'threads', 'rss', 'unit', 'start')}
                   | {'cpu': p.get('cpu', 0.0), 'memPct': round(100.0 * p['rss'] / total, 1), 'protected': reason, 'kernel': p['kernel']})
    out.sort(key=lambda x: (-x['cpu'], -x['rss']))
    return out


def send_signal(pid, body, operator):
    sig = {'TERM': signal.SIGTERM, 'KILL': signal.SIGKILL}.get(str(body.get('signal', 'TERM')).upper())
    if sig is None:
        return 400, {'error': 'Tín hiệu không hợp lệ'}
    p = proc_info(pid)  # fresh read: never trust the cached listing for a destructive action
    if not p:
        return 404, {'error': 'Tiến trình không còn tồn tại'}
    if body.get('start') != p['start']:
        return 409, {'error': 'PID đã được dùng cho tiến trình khác — hãy làm mới danh sách'}
    reason = protection(p)
    if reason:
        return 403, {'error': f'Tiến trình được bảo vệ: {reason}'}
    try:
        os.kill(pid, sig)
    except ProcessLookupError:
        return 404, {'error': 'Tiến trình không còn tồn tại'}
    except PermissionError:
        return 403, {'error': 'Không đủ quyền gửi tín hiệu'}
    print(f'signal {sig.name} -> pid {pid} ({p["name"]}, user {p["user"]}, unit {p["unit"]}) by {operator}', flush=True)
    for _ in range(10):  # report whether it actually exited (up to ~1 s)
        cur = proc_info(pid)
        if not cur or cur['start'] != p['start'] or cur['state'] == 'Z':
            break
        time.sleep(0.1)
    alive = bool(cur and cur['start'] == p['start'] and cur['state'] != 'Z')
    if not alive:
        with lock:
            state['procs'].pop((pid, p['start']), None)
    return 200, {'ok': True, 'signal': sig.name, 'pid': pid, 'alive': alive}


class Handler(BaseHTTPRequestHandler):
    server_version = 'sysmon'
    sys_version = ''

    def reply(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlparse(self.path).path
        if path == '/api/overview':
            return self.reply(200, overview())
        if path == '/api/processes':
            return self.reply(200, {'list': processes()})
        self.reply(404, {'error': 'not found'})

    def do_POST(self):
        m = re.fullmatch(r'/api/processes/(\d{1,9})/signal', urlparse(self.path).path)
        if not m:
            return self.reply(404, {'error': 'not found'})
        n = int(self.headers.get('Content-Length') or 0)
        if not 0 < n <= 4096:
            return self.reply(400, {'error': 'body'})
        try:
            body = json.loads(self.rfile.read(n))
            assert isinstance(body, dict)
        except (ValueError, AssertionError):
            return self.reply(400, {'error': 'json'})
        self.reply(*send_signal(int(m.group(1)), body, self.headers.get('X-Operator') or 'unknown'))

    def log_message(self, *a):
        pass


if __name__ == '__main__':
    sample()
    threading.Thread(target=sampler, daemon=True).start()
    ThreadingHTTPServer((BIND, PORT), Handler).serve_forever()
