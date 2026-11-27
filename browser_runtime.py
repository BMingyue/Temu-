"""Managed Chrome-for-Testing runtime discovery and window helpers."""
from __future__ import annotations

import ctypes
import os
from pathlib import Path
import shutil
import subprocess
import uuid

import psutil

ROOT = Path(__file__).resolve().parent


def _file_description(executable):
    """Do not assume a chrome.exe is a build which supports extension loading."""
    if os.name != 'nt':
        return ''
    from ctypes import wintypes
    version = ctypes.WinDLL('version', use_last_error=True)
    version.GetFileVersionInfoSizeW.argtypes = [wintypes.LPCWSTR, ctypes.POINTER(wintypes.DWORD)]
    version.GetFileVersionInfoW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p]
    version.VerQueryValueW.argtypes = [
        ctypes.c_void_p, wintypes.LPCWSTR,
        ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(wintypes.UINT),
    ]
    size = version.GetFileVersionInfoSizeW(str(executable), None)
    if not size:
        return ''
    buffer = ctypes.create_string_buffer(size)
    if not version.GetFileVersionInfoW(str(executable), 0, size, buffer):
        return ''
    pointer, length = ctypes.c_void_p(), wintypes.UINT()
    if not version.VerQueryValueW(buffer, '\\VarFileInfo\\Translation', ctypes.byref(pointer), ctypes.byref(length)):
        return ''
    languages = ctypes.cast(pointer, ctypes.POINTER(ctypes.c_ushort))
    for index in range(length.value // 4):
        language, page = languages[index * 2], languages[index * 2 + 1]
        key = f'\\StringFileInfo\\{language:04x}{page:04x}\\FileDescription'
        if version.VerQueryValueW(buffer, key, ctypes.byref(pointer), ctypes.byref(length)):
            return ctypes.wstring_at(pointer, max(0, length.value - 1))
    return ''


def _same_path(left, right):
    return os.path.normcase(str(Path(left).resolve())) == os.path.normcase(str(Path(right).resolve()))


def _normalized_path(path):
    return os.path.normcase(str(Path(path).resolve()))


def _testing_runtime():
    # Official branded Chrome >=137 ignores --load-extension. Use only a verified
    # local Chrome for Testing; never fall back silently to regular Chrome.
    for executable in (
        ROOT / 'runtime/gpt-chrome/chrome-win64/chrome.exe',
        ROOT / 'local_tools/dxm-uploader/_internal/browser/chrome.exe',
    ):
        if executable.is_file() and 'Chrome for Testing' in _file_description(executable):
            return executable.resolve()
    return None


def _grant_runtime_read_access(directory):
    """Let Windows' restricted browser processes read this dedicated runtime."""
    if os.name == 'nt':
        subprocess.run(
            ['icacls', str(directory), '/grant', '*S-1-15-2-1:(OI)(CI)RX', '*S-1-15-2-2:(OI)(CI)RX', '/T', '/Q'],
            check=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0),
        )


def _ensure_runtime():
    source = _testing_runtime()
    if not source:
        raise ValueError('未找到支持自动加载扩展的 Chrome for Testing，请修复工作台运行组件')
    target = ROOT / 'runtime/gpt-chrome/chrome-win64'
    if _same_path(source.parent, target):
        return source
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(target.name + '.' + uuid.uuid4().hex + '.tmp')
    try:
        shutil.copytree(source.parent, temporary)
        _grant_runtime_read_access(temporary)
        os.replace(temporary, target)
        return target / 'chrome.exe'
    finally:
        if temporary.exists() and temporary.resolve().parent == target.parent.resolve():
            shutil.rmtree(temporary)


class _ChromeProcessScan(dict):
    """Positive matches plus profiles whose absence could not be confirmed."""

    def __init__(self):
        super().__init__()
        self.unknown = set()


def _process_unknown(scan, ident):
    return ident not in scan and ident in getattr(scan, 'unknown', ())


def _chrome_processes(rows):
    profiles = {
        (_normalized_path(row['executable']), _normalized_path(row['profile_path'])): row['id']
        for row in rows
        if row['browser'] == 'chrome' and row.get('managed')
    }
    running = _ChromeProcessScan()
    if not profiles:
        return running
    all_ids = set(profiles.values())
    try:
        for process in psutil.process_iter(['name', 'exe', 'cmdline']):
            possible = all_ids
            try:
                info = process.info
                name = info.get('name')
                if not name:
                    running.unknown.update(possible)
                    continue
                if name.lower() != 'chrome.exe':
                    continue
                args = info.get('cmdline')
                if args and any(arg.startswith('--type=') for arg in args):
                    continue
                if not info.get('exe'):
                    running.unknown.update(possible)
                    continue
                executable = _normalized_path(info['exe'])
                possible = {ident for (exe, _profile), ident in profiles.items() if exe == executable}
                if not possible:
                    continue
                if not args:
                    running.unknown.update(possible)
                    continue
                profile = next((arg.split('=', 1)[1] for arg in args if arg.startswith('--user-data-dir=')), None)
                if profile:
                    ident = profiles.get((executable, _normalized_path(profile)))
                    if ident:
                        running[ident] = process
            except psutil.NoSuchProcess:
                continue
            except (psutil.Error, OSError, ValueError, TypeError, AttributeError):
                running.unknown.update(possible)
    except (psutil.Error, OSError, ValueError, TypeError, AttributeError):
        running.unknown.update(all_ids)
    return running


def _chrome_process(row):
    scan = _chrome_processes([row])
    if _process_unknown(scan, row['id']):
        raise ValueError(row['label'] + '：暂时无法确认窗口状态，请从任务栏检查或稍后重试')
    process = scan.get(row['id'])
    return process.pid if process else None


def _focus_window(pid):
    if not pid or os.name != 'nt':
        return False
    from ctypes import wintypes
    user32 = ctypes.WinDLL('user32', use_last_error=True)
    callback_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    user32.EnumWindows.argtypes = [callback_type, wintypes.LPARAM]
    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user32.IsWindowVisible.argtypes = [wintypes.HWND]
    user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    user32.SetForegroundWindow.argtypes = [wintypes.HWND]
    handles = []

    @callback_type
    def visit(handle, _param):
        owner = wintypes.DWORD()
        user32.GetWindowThreadProcessId(handle, ctypes.byref(owner))
        if owner.value == pid and user32.IsWindowVisible(handle):
            handles.append(handle)
        return True

    user32.EnumWindows(visit, 0)
    if not handles:
        return False
    user32.ShowWindow(handles[0], 9)
    return bool(user32.SetForegroundWindow(handles[0]))
