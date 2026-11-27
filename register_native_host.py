"""Register the Mingyue Workbench Chrome/Edge Native Messaging Host in HKCU.

Requires zero admin privileges and contains zero personal/machine-specific
hardcoded paths or IDs. Automatically derives Chromium unpacked extension IDs
for this installation's browser_extension and colleague collector-browser
directories, and scans local Chrome/Edge profiles so the extension's
「强制重启工作台」 button works out of the box on every colleague's machine.
"""
from __future__ import annotations

import hashlib
import json
import os
import sys
from pathlib import Path

HOST_NAME = 'com.mingyue.workbench.control'


def compute_unpacked_extension_id(extension_dir: Path) -> str:
    """Compute Chromium's deterministic unpacked extension ID for a directory."""
    resolved = str(Path(extension_dir).resolve())
    raw = resolved.encode('utf-16-le') if os.name == 'nt' else resolved.encode('utf-8')
    digest = hashlib.sha256(raw).digest()[:16]
    return ''.join(chr(ord('a') + (b >> 4)) + chr(ord('a') + (b & 0x0F)) for b in digest)


def _scan_profile_roots(roots, ids: set[str]):
    for root in roots:
        if not root or not root.exists():
            continue
        for fname in ('Secure Preferences', 'Preferences'):
            try:
                matches = list(root.rglob(fname))
            except OSError:
                continue
            for pref in matches:
                try:
                    data = json.loads(pref.read_text(encoding='utf-8', errors='ignore'))
                except Exception:
                    continue
                exts = (data.get('extensions') or {}).get('settings') or {}
                for eid, info in exts.items():
                    if not isinstance(info, dict) or len(str(eid)) != 32:
                        continue
                    path_str = str(info.get('path') or '').lower()
                    name = str((info.get('manifest') or {}).get('name') or '')
                    if (
                        'browser_extension' in path_str
                        or 'collector-browser\\extension' in path_str
                        or 'collector-browser/extension' in path_str
                        or '明月工作台' in name
                        or '织品工作台' in name
                    ):
                        ids.add(str(eid))


def discover_extension_ids(target_dir: Path | None = None, extra_ids=(), extra_paths=()):
    ids: set[str] = {str(i).strip() for i in extra_ids if len(str(i).strip()) == 32}

    candidate_paths: list[Path] = []
    if target_dir is not None:
        base = Path(target_dir).resolve()
        candidate_paths.extend([
            base / 'browser_extension',
            base / 'data' / 'collector-browser' / 'extension',
        ])
    for item in extra_paths:
        if item:
            candidate_paths.append(Path(item))

    for ext_path in candidate_paths:
        try:
            ids.add(compute_unpacked_extension_id(ext_path))
        except OSError:
            continue

    profile_roots = []
    local_app_data = os.environ.get('LOCALAPPDATA', '').strip()
    if local_app_data:
        lad = Path(local_app_data)
        profile_roots.extend([
            lad / 'Google' / 'Chrome' / 'User Data',
            lad / 'Microsoft' / 'Edge' / 'User Data',
            lad / 'Chromium' / 'User Data',
        ])
    if target_dir is not None:
        profile_roots.append(Path(target_dir).resolve() / 'data' / 'collector-browser' / 'user-data')

    _scan_profile_roots(profile_roots, ids)
    return sorted(ids)


def _resolve_python_exe(target: Path, python_exe: Path | None = None) -> Path:
    if python_exe is not None:
        return Path(python_exe).resolve()
    for cand in (
        target / 'runtime' / 'python' / 'python.exe',
        target.parent / '.venv' / 'Scripts' / 'python.exe',
        Path(sys.executable),
    ):
        try:
            if cand.is_file():
                return cand.resolve()
        except OSError:
            continue
    return Path(sys.executable).resolve()


def register(
    target_dir: Path,
    python_exe: Path | None = None,
    extra_ids=(),
    extra_paths=(),
    write_registry: bool = True,
):
    target = Path(target_dir).resolve()
    py_exe = _resolve_python_exe(target, python_exe)
    host_script = target / 'native_host.py'

    # Store machine-local generated launcher files under data/native-host so
    # git checkouts remain clean and portable upgrades preserve registration.
    out_dir = target / 'data' / 'native-host'
    out_dir.mkdir(parents=True, exist_ok=True)
    cmd_path = out_dir / 'native_host.cmd'
    manifest_path = out_dir / 'native-messaging-host.json'

    cmd_path.write_text(
        f'@echo off\r\nset PYTHONUTF8=1\r\n"{py_exe}" -E -B "{host_script}" %*\r\n',
        encoding='utf-8',
    )

    ext_ids = discover_extension_ids(target, extra_ids=extra_ids, extra_paths=extra_paths)
    manifest = {
        'name': HOST_NAME,
        'description': '明月工作台本机服务守护与强制重启通道',
        'path': str(cmd_path),
        'type': 'stdio',
        'allowed_origins': [f'chrome-extension://{eid}/' for eid in ext_ids],
    }
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')

    registered_keys = []
    if write_registry and sys.platform == 'win32':
        import winreg
        for reg_path in (
            rf'Software\Google\Chrome\NativeMessagingHosts\{HOST_NAME}',
            rf'Software\Microsoft\Edge\NativeMessagingHosts\{HOST_NAME}',
            rf'Software\Chromium\NativeMessagingHosts\{HOST_NAME}',
        ):
            with winreg.CreateKey(winreg.HKEY_CURRENT_USER, reg_path) as key:
                winreg.SetValueEx(key, '', 0, winreg.REG_SZ, str(manifest_path))
                registered_keys.append(reg_path)

    return {
        'host_name': HOST_NAME,
        'manifest_path': str(manifest_path),
        'cmd_path': str(cmd_path),
        'extension_ids': ext_ids,
        'registry_keys': registered_keys,
    }


def ensure_registered(target_dir: Path, python_exe: Path | None = None, extra_ids=(), extra_paths=()):
    """Best-effort registration helper safe to call on startup/install."""
    if os.environ.get('TEMU_SKIP_NATIVE_HOST_REGISTER') == '1':
        return None
    target = Path(target_dir).resolve()
    if not (target / 'native_host.py').is_file():
        return None
    try:
        return register(target, python_exe=python_exe, extra_ids=extra_ids, extra_paths=extra_paths)
    except Exception:
        return None


if __name__ == '__main__':
    target_arg = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parent
    extra = sys.argv[2:]
    result = register(target_arg, extra_ids=extra)
    print(json.dumps(result, ensure_ascii=False, indent=2))
