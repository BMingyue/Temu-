"""Bridge to the unified 18030 Automated Image & Dianxiaomi Listing Studio."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parent
START_LOCK = threading.Lock()
LAST_START_AT = 0.0


def studio_base_url() -> str:
    raw = os.environ.get('TEMU_IMAGE_STUDIO_URL', 'http://127.0.0.1:18030').strip().rstrip('/')
    parsed = urllib.parse.urlparse(raw)
    if parsed.scheme not in ('http', 'https') or parsed.hostname not in ('127.0.0.1', 'localhost'):
        return 'http://127.0.0.1:18030'
    return raw


def _studio_port(base_url: str) -> tuple[str, int]:
    parsed = urllib.parse.urlparse(base_url)
    return parsed.hostname or '127.0.0.1', int(parsed.port or 18030)


def locate_studio_dir() -> Path | None:
    candidates: list[Path] = []
    env_dir = os.environ.get('TEMU_IMAGE_STUDIO_DIR', '').strip()
    if env_dir:
        candidates.append(Path(env_dir))
    # Optional per-machine override stored inside untracked data/ directory.
    data_dir = Path(os.environ.get('TEMU_WORKBENCH_DATA', ROOT / 'data'))
    override_file = data_dir / 'studio-dir.txt'
    if override_file.is_file():
        try:
            custom = override_file.read_text(encoding='utf-8-sig').strip()
            if custom:
                candidates.append(Path(custom))
        except OSError:
            pass
    # Standard relative layouts:
    # 1) Mono-repo: <automated-image-pure>/mingyue-workbench/ -> ROOT.parent
    # 2) Sibling repo: <workspace>/mingyue-workbench/ + <workspace>/automated-image-pure/
    # 3) Evaluation layout: <workspace>/colleague-image-evaluation/automated-image-pure/
    candidates.extend([
        ROOT.parent,
        ROOT.parent / 'automated-image-pure',
        ROOT.parent / 'colleague-image-evaluation' / 'automated-image-pure',
        ROOT.parent.parent / 'automated-image-pure',
    ])
    for folder in candidates:
        try:
            if (folder / 'app.py').is_file() and (folder / 'services').is_dir():
                return folder.resolve()
        except OSError:
            continue
    return None


def _views(base_url: str) -> dict[str, str]:
    return {
        'automation': f'{base_url}/?view=automation',
        'current': f'{base_url}/?view=current',
        'goose_wash': f'{base_url}/goose-wash',
        'ideas': f'{base_url}/ideas',
        'fission': f'{base_url}/fission',
        'accounts': f'{base_url}/?view=accounts',
        'analytics': f'{base_url}/?view=analytics',
        'listing': f'{base_url}/listing-templates?embedded=1',
        'listing_hub': f'{base_url}/?view=listing',
    }


def _port_open(host: str, port: int, timeout: float = 0.35) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def _fetch_json(url: str, timeout: float = 2.2) -> dict | None:
    req = urllib.request.Request(url, headers={'Accept': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if resp.status != 200:
                return None
            return json.loads(resp.read().decode('utf-8', errors='replace'))
    except (OSError, urllib.error.URLError, ValueError):
        return None


def status() -> dict:
    base_url = studio_base_url()
    host, port = _studio_port(base_url)
    studio_dir = locate_studio_dir()
    base_payload = {
        'online': False,
        'base_url': base_url,
        'port': port,
        'studio_dir': str(studio_dir) if studio_dir else '',
        'can_start': studio_dir is not None,
        'views': _views(base_url),
        'batch': {
            'status': 'offline',
            'active_task': None,
            'recoverable_count': 0,
        },
        'dianxiaomi': {
            'browser_connected': False,
            'form_open': False,
            'message': '服务未连接',
        },
        'listing_job': {
            'job_id': '',
            'status': 'idle',
            'message': '',
            'template_name': '',
        },
    }
    if not _port_open(host, port):
        return base_payload

    endpoints = {
        'batch': f'{base_url}/api/tasks/batch/active',
        'dxm': f'{base_url}/api/dianxiaomi/status',
        'listing': f'{base_url}/api/dianxiaomi/listings/auto/status',
    }
    results: dict[str, dict | None] = {}
    with ThreadPoolExecutor(max_workers=3) as pool:
        futures = {key: pool.submit(_fetch_json, url) for key, url in endpoints.items()}
        for key, future in futures.items():
            try:
                results[key] = future.result(timeout=2.6)
            except Exception:
                results[key] = None

    if not any(isinstance(v, dict) for v in results.values()):
        return base_payload

    batch = results.get('batch') or {}
    dxm = results.get('dxm') or {}
    listing = results.get('listing') or {}
    recoverable = batch.get('recoverable_tasks')
    base_payload.update(
        online=True,
        batch={
            'status': str(batch.get('status') or 'idle'),
            'active_task': batch.get('active_task'),
            'recoverable_count': len(recoverable) if isinstance(recoverable, list) else 0,
        },
        dianxiaomi={
            'browser_connected': bool(dxm.get('browser_connected')),
            'form_open': bool(dxm.get('form_open')),
            'message': str(dxm.get('message') or ''),
        },
        listing_job={
            'job_id': str(listing.get('job_id') or ''),
            'status': str(listing.get('status') or 'idle'),
            'message': str(listing.get('message') or ''),
            'template_name': str(listing.get('template_name') or ''),
        },
    )
    return base_payload


def start(data_dir: Path | None = None) -> dict:
    global LAST_START_AT
    current = status()
    if current['online']:
        return {
            **current,
            'ok': True,
            'already_running': True,
            'message': '18030 自动生图与上架工作台已在线',
        }
    studio_dir = locate_studio_dir()
    if not studio_dir:
        raise ValueError('未检测到本机 18030 自动生图工作台目录，请确认 automated-image-pure 路径是否存在')

    base_url = studio_base_url()
    _, port = _studio_port(base_url)
    flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0)

    with START_LOCK:
        current = status()
        if current['online']:
            return {
                **current,
                'ok': True,
                'already_running': True,
                'message': '18030 自动生图与上架工作台已在线',
            }
        now = time.monotonic()
        if now - LAST_START_AT >= 4.0:
            launcher_ps1 = studio_dir / '启动器' / 'Windows' / 'start-local.ps1'
            venv_python = studio_dir / '.venv' / 'Scripts' / 'python.exe'
            env = os.environ.copy()
            for key in ('PYTHONHOME', 'PYTHONPATH', 'TCL_LIBRARY', 'TK_LIBRARY'):
                env.pop(key, None)
            env['PYTHONUTF8'] = '1'
            log_handle = subprocess.DEVNULL
            log_file = None
            if data_dir is not None:
                Path(data_dir).mkdir(parents=True, exist_ok=True)
                log_file = open(Path(data_dir) / 'image-studio-18030-launch.log', 'ab')
                log_handle = log_file
            try:
                if os.name == 'nt' and launcher_ps1.is_file():
                    cmd = [
                        'powershell.exe',
                        '-NoProfile',
                        '-NonInteractive',
                        '-ExecutionPolicy',
                        'Bypass',
                        '-File',
                        str(launcher_ps1),
                        '-PortOverride',
                        str(port),
                        '-NoOpenBrowser',
                        '-SkipAutostartRegistration',
                    ]
                else:
                    py_exe = venv_python if venv_python.is_file() else Path(sys.executable)
                    cmd = [
                        str(py_exe),
                        '-E',
                        '-m',
                        'uvicorn',
                        'app:app',
                        '--app-dir',
                        str(studio_dir),
                        '--host',
                        '127.0.0.1',
                        '--port',
                        str(port),
                    ]
                subprocess.Popen(
                    cmd,
                    cwd=studio_dir,
                    env=env,
                    stdin=subprocess.DEVNULL,
                    stdout=log_handle,
                    stderr=log_handle,
                    creationflags=flags,
                )
                LAST_START_AT = time.monotonic()
            finally:
                if log_file is not None:
                    log_file.close()

    deadline = time.monotonic() + 14.0
    while time.monotonic() < deadline:
        time.sleep(0.45)
        current = status()
        if current['online']:
            return {
                **current,
                'ok': True,
                'already_running': False,
                'message': '已在后台静默启动 18030 自动生图与上架服务',
            }

    current = status()
    return {
        **current,
        'ok': False,
        'already_running': False,
        'message': '已发送后台启动指令，服务正在初始化中，请稍候点击刷新画布',
    }
