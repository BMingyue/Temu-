"""Chrome/Edge Native Messaging Host & CLI helper for force-restarting 明月工作台.

Allows the browser extension's 「强制重启工作台」 button to recover both local
ports (18769 backend + 5173 frontend) even when both servers are completely
stopped or unresponsive.
"""
from __future__ import annotations

import json
import os
import shutil
import struct
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

import psutil

ROOT = Path(__file__).resolve().parent
DATA = ROOT / 'data'
BACKEND_PORT = int(os.environ.get('TEMU_WORKBENCH_PORT', '18769'))
WEB_PORT = int(os.environ.get('TEMU_WORKBENCH_WEB_PORT', '5173'))
VINEXT = ROOT / 'node_modules' / 'vinext' / 'dist' / 'cli.js'
PORTABLE = (ROOT / 'web-dist' / 'index.html').is_file()
WEB_SERVER = ROOT / 'portable_web.py'
SUPERVISOR_TASK = 'Temu Workbench Supervisor'
_DIRECT_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
_CREATE_BREAKAWAY_FROM_JOB = 0x01000000


def _node_exe() -> Path | None:
    bundled = ROOT / 'runtime' / 'node.exe'
    if bundled.is_file():
        return bundled
    found = shutil.which('node')
    return Path(found).resolve() if found else None


def _log(msg: str):
    try:
        DATA.mkdir(parents=True, exist_ok=True)
        with (DATA / 'native-host.log').open('a', encoding='utf-8') as f:
            f.write(f'{time.strftime("%Y-%m-%d %H:%M:%S")} {msg}\n')
    except OSError:
        pass


def _pythonw() -> Path:
    for base in (
        ROOT / 'runtime' / 'python' / 'pythonw.exe',
        ROOT / 'runtime' / 'python' / 'python.exe',
        Path(sys.executable).resolve().with_name('pythonw.exe'),
        Path(sys.executable).resolve(),
    ):
        if base.is_file():
            return base
    return Path(sys.executable).resolve()


def _read_version() -> str:
    try:
        info = json.loads((ROOT / 'workbench-release.json').read_text(encoding='utf-8-sig'))
        return str(info.get('version') or '')
    except (OSError, ValueError):
        return ''


def _probe_backend(timeout=2.0):
    try:
        with _DIRECT_OPENER.open(f'http://127.0.0.1:{BACKEND_PORT}/api/health', timeout=timeout) as r:
            if r.status == 200:
                return json.loads(r.read().decode('utf-8'))
    except Exception:
        pass
    return None


def _probe_frontend(timeout=2.5) -> bool:
    try:
        with _DIRECT_OPENER.open(f'http://127.0.0.1:{WEB_PORT}/api/health', timeout=timeout) as r:
            return r.status == 200
    except Exception:
        return False


def _is_workspace_process(proc: psutil.Process) -> bool:
    try:
        if proc.pid == os.getpid():
            return False
        cmdline = proc.cmdline()
        if not cmdline:
            return False
        root_norm = str(ROOT.resolve()).lower()
        exe_name = Path(proc.exe()).name.lower()
        joined = ' '.join(cmdline).lower()
        if exe_name in ('python.exe', 'pythonw.exe'):
            for target in ('backend.py', 'service_supervisor.py', 'portable_web.py'):
                target_path = str((ROOT / target).resolve()).lower()
                if target_path in joined:
                    return True
                if len(cmdline) >= 2 and Path(cmdline[1]).name.lower() == target:
                    try:
                        if str(Path(proc.cwd()).resolve()).lower() == root_norm:
                            return True
                    except (psutil.Error, OSError):
                        pass
        if exe_name == 'node.exe' and 'vinext' in joined and root_norm in joined:
            return True
    except (psutil.Error, OSError, ValueError):
        return False
    return False


def _listener_pids(ports):
    pids = set()
    try:
        for conn in psutil.net_connections(kind='tcp'):
            if conn.status == psutil.CONN_LISTEN and conn.laddr and conn.laddr.port in ports and conn.pid:
                pids.add(conn.pid)
    except psutil.Error:
        pass
    return pids


def _stop_workspace_services():
    targets = []
    seen = set()
    for proc in psutil.process_iter():
        if _is_workspace_process(proc) and proc.pid not in seen:
            targets.append(proc)
            seen.add(proc.pid)
    # Also stop any stuck process directly holding our workbench ports if it runs from this workspace or node/python
    for pid in _listener_pids({BACKEND_PORT, WEB_PORT}):
        if pid in seen or pid == os.getpid():
            continue
        try:
            proc = psutil.Process(pid)
            exe = Path(proc.exe()).name.lower()
            if exe in ('python.exe', 'pythonw.exe', 'node.exe'):
                targets.append(proc)
                seen.add(pid)
        except (psutil.Error, OSError):
            pass

    for proc in targets:
        try:
            proc.terminate()
        except psutil.Error:
            pass
    _, alive = psutil.wait_procs(targets, timeout=6)
    for proc in alive:
        try:
            proc.kill()
        except psutil.Error:
            pass
    if alive:
        psutil.wait_procs(alive, timeout=3)


def _spawn_detached(cmd, log_name, env=None):
    DATA.mkdir(parents=True, exist_ok=True)
    base_flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0) | getattr(subprocess, 'DETACHED_PROCESS', 0) | getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0)
    with (DATA / log_name).open('ab') as log_file:
        for flags in (base_flags | _CREATE_BREAKAWAY_FROM_JOB, base_flags):
            try:
                subprocess.Popen(
                    cmd,
                    cwd=str(ROOT),
                    env=env or os.environ.copy(),
                    stdin=subprocess.DEVNULL,
                    stdout=log_file,
                    stderr=log_file,
                    close_fds=True,
                    creationflags=flags,
                )
                return
            except OSError:
                if flags == base_flags:
                    raise


def _has_matching_scheduled_supervisor() -> bool:
    """Return True when the local Windows Scheduled Task targets this workspace's supervisor."""
    if PORTABLE or not (ROOT / 'service_supervisor.py').is_file():
        return False
    flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
    try:
        res = subprocess.run(
            ['schtasks.exe', '/Query', '/TN', SUPERVISOR_TASK, '/XML'],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=6,
            creationflags=flags,
        )
        if res.returncode != 0:
            return False
        text = res.stdout.decode('utf-8', errors='ignore').lower()
        target = str((ROOT / 'service_supervisor.py').resolve()).lower()
        return target in text
    except (OSError, subprocess.SubprocessError):
        return False


def _clear_stale_vinext_lock():
    lock = ROOT / '.vinext' / 'dev' / 'lock.json'
    if not lock.is_file():
        return
    try:
        lock.unlink()
    except OSError:
        pass


def _run_schtasks(*args) -> bool:
    flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
    try:
        res = subprocess.run(
            ['schtasks.exe', *args],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=10,
            creationflags=flags,
        )
        return res.returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def force_restart(wait_timeout=45):
    _log('force_restart requested')
    use_task = _has_matching_scheduled_supervisor()
    if use_task:
        _run_schtasks('/End', '/TN', SUPERVISOR_TASK)
    _stop_workspace_services()
    _clear_stale_vinext_lock()
    time.sleep(0.6)

    started_via_task = False
    if use_task:
        started_via_task = _run_schtasks('/Run', '/TN', SUPERVISOR_TASK)
        _log(f'scheduled task start: {started_via_task}')

    if not started_via_task:
        pyw = str(_pythonw())
        _spawn_detached([pyw, str(ROOT / 'backend.py')], 'backend.log')

        node = _node_exe()
        if PORTABLE and WEB_SERVER.is_file():
            _spawn_detached([pyw, str(WEB_SERVER)], 'frontend.log')
        elif node is not None and VINEXT.is_file():
            env = os.environ.copy()
            env['PATH'] = str(node.parent) + os.pathsep + env.get('PATH', '')
            _spawn_detached([str(node), str(VINEXT), 'dev'], 'frontend.log', env=env)

        time.sleep(1.5)
        if (ROOT / 'service_supervisor.py').is_file():
            _spawn_detached([pyw, str(ROOT / 'service_supervisor.py')], 'supervisor.log')

    deadline = time.monotonic() + wait_timeout
    backend_info = None
    frontend_ok = False
    while time.monotonic() < deadline:
        if backend_info is None:
            backend_info = _probe_backend(timeout=2.0)
        if not frontend_ok:
            frontend_ok = _probe_frontend(timeout=2.5)
        if backend_info and frontend_ok:
            break
        time.sleep(0.8)

    ok = bool(backend_info and frontend_ok)
    version = (backend_info or {}).get('version') or _read_version()
    msg = (
        '明月工作台已强制重启并恢复在线'
        if ok
        else '已触发强制重启，服务正在初始化，请稍候 3 秒再打开'
        if (backend_info or frontend_ok)
        else '重启已下发，但端口仍在恢复中，请查看 data/backend.log 或 frontend.log'
    )
    _log(f'force_restart finished ok={ok} backend={bool(backend_info)} frontend={frontend_ok} via_task={started_via_task}')
    return {
        'ok': ok,
        'backend_online': bool(backend_info),
        'frontend_online': frontend_ok,
        'version': version,
        'message': msg,
    }


def status_info():
    backend_info = _probe_backend(timeout=1.5)
    frontend_ok = _probe_frontend(timeout=1.5)
    return {
        'ok': True,
        'backend_online': bool(backend_info),
        'frontend_online': frontend_ok,
        'version': (backend_info or {}).get('version') or _read_version(),
        'workspace': str(ROOT),
    }


def _read_native_message():
    raw_len = sys.stdin.buffer.read(4)
    if not raw_len or len(raw_len) < 4:
        return None
    length = struct.unpack('<I', raw_len)[0]
    if length <= 0 or length > 1_000_000:
        return None
    payload = sys.stdin.buffer.read(length)
    return json.loads(payload.decode('utf-8'))


def _send_native_message(obj):
    data = json.dumps(obj, ensure_ascii=False).encode('utf-8')
    sys.stdout.buffer.write(struct.pack('<I', len(data)))
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


def main():
    if '--force-restart' in sys.argv:
        time.sleep(0.3)
        res = force_restart()
        print(json.dumps(res, ensure_ascii=False))
        return
    if '--status' in sys.argv:
        print(json.dumps(status_info(), ensure_ascii=False))
        return

    try:
        req = _read_native_message()
        if not isinstance(req, dict):
            _send_native_message({'ok': False, 'error': '无效请求'})
            return
        action = str(req.get('action') or 'status')
        if action == 'force_restart':
            _send_native_message(force_restart())
        elif action == 'status':
            _send_native_message(status_info())
        else:
            _send_native_message({'ok': False, 'error': f'不支持的指令：{action}'})
    except Exception as exc:
        _log(f'native host error: {exc}')
        try:
            _send_native_message({'ok': False, 'error': str(exc)})
        except Exception:
            pass


if __name__ == '__main__':
    main()
