"""Windows native desktop push notifications for Temu shop red-dot alerts.

Pushes a Windows 10/11 Toast notification immediately when an unhandled red-dot
alert (customer service, cancellations, refunds, order center) is detected,
re-pushes every `repeat_minutes` (default: 10 minutes) while still unhandled,
and stops (plus clears the Action Center toast) as soon as the user confirms
it handled in the workbench.
"""
from __future__ import annotations

import base64
import json
import os
import subprocess
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from xml.sax.saxutils import escape as xml_escape

import patrol_health

ROOT = Path(__file__).resolve().parent
APP_ID = 'MingyueWorkbench.Desktop'
APP_DISPLAY_NAME = '明月工作台'
DEFAULT_WEB_URL = os.environ.get('MINGYUE_WEB_URL', 'http://127.0.0.1:5173')
DEFAULT_CONFIG = {
    'enabled': True,
    'repeat_minutes': 10,
    'sound': True,
}
ICON_CANDIDATES = (
    ROOT / 'public' / 'assets' / 'mingyue' / 'mingyue-icon.png',
    ROOT / 'web-dist' / 'assets' / 'mingyue' / 'mingyue-icon.png',
)

_EVAL_LOCK = threading.Lock()
_MONITOR_LOCK = threading.Lock()
_MONITOR_STARTED = False
_RUNTIME_STATUS = {
    'lastDispatchAt': '',
    'lastDispatchError': '',
    'lastErrorEpoch': 0.0,
}


def init(db):
    db.executescript('''
    CREATE TABLE IF NOT EXISTS shop_alert_notifications(
      mall_id TEXT NOT NULL,
      alert_key TEXT NOT NULL,
      badge_kind TEXT NOT NULL,
      label TEXT NOT NULL,
      count_text TEXT NOT NULL,
      first_notified_at TEXT NOT NULL,
      last_notified_at TEXT NOT NULL,
      notify_count INTEGER NOT NULL DEFAULT 1,
      cleared_at TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(mall_id, alert_key)
    );
    ''')


def _utc_now(now=None):
    current = now or datetime.now(timezone.utc)
    if current.tzinfo is None:
        current = current.replace(tzinfo=patrol_health.SHANGHAI)
    return current.astimezone(timezone.utc)


def _parse_iso(value):
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(str(value).replace('Z', '+00:00'))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=patrol_health.SHANGHAI)
        return parsed.astimezone(timezone.utc)
    except ValueError:
        return None


def get_config(connect):
    with connect() as db:
        row = db.execute("SELECT value FROM settings WHERE key='windows_notify_config'").fetchone()
    raw = {}
    if row:
        try:
            raw = json.loads(row['value'])
        except (ValueError, TypeError):
            raw = {}
    enabled = bool(raw.get('enabled', DEFAULT_CONFIG['enabled']))
    sound = bool(raw.get('sound', DEFAULT_CONFIG['sound']))
    try:
        repeat_minutes = int(raw.get('repeat_minutes', DEFAULT_CONFIG['repeat_minutes']))
    except (ValueError, TypeError):
        repeat_minutes = DEFAULT_CONFIG['repeat_minutes']
    repeat_minutes = max(1, min(120, repeat_minutes))
    return {'enabled': enabled, 'repeat_minutes': repeat_minutes, 'sound': sound}


def save_config(connect, patch):
    if not isinstance(patch, dict):
        raise ValueError('通知设置格式无效')
    current = get_config(connect)
    if 'enabled' in patch:
        current['enabled'] = bool(patch['enabled'])
    if 'sound' in patch:
        current['sound'] = bool(patch['sound'])
    if 'repeat_minutes' in patch or 'repeatMinutes' in patch:
        raw_min = patch.get('repeat_minutes', patch.get('repeatMinutes'))
        try:
            minutes = int(raw_min)
        except (ValueError, TypeError):
            raise ValueError('重推间隔必须是 1 到 120 之间的整数分钟')
        if not 1 <= minutes <= 120:
            raise ValueError('重推间隔必须在 1 到 120 分钟之间')
        current['repeat_minutes'] = minutes
    with connect() as db:
        db.execute(
            "INSERT OR REPLACE INTO settings VALUES('windows_notify_config', ?)",
            (json.dumps(current, ensure_ascii=False),),
        )
    return current


def _icon_path():
    for candidate in ICON_CANDIDATES:
        if candidate.is_file():
            return candidate.resolve()
    return None


def ensure_app_id(icon_path=None):
    """Register a per-user HKCU AppUserModelId so Windows displays 明月工作台."""
    if sys.platform != 'win32':
        return APP_ID
    try:
        import winreg
        key_path = rf'Software\Classes\AppUserModelId\{APP_ID}'
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, key_path) as key:
            winreg.SetValueEx(key, 'DisplayName', 0, winreg.REG_SZ, APP_DISPLAY_NAME)
            winreg.SetValueEx(key, 'IconBackgroundColor', 0, winreg.REG_SZ, 'FF162537')
            resolved = icon_path or _icon_path()
            if resolved and Path(resolved).is_file():
                winreg.SetValueEx(key, 'IconUri', 0, winreg.REG_SZ, str(resolved))
    except OSError:
        pass
    return APP_ID


def _decode_ps_output(raw):
    if not raw:
        return ''
    for enc in ('utf-8', 'gb18030'):
        try:
            return raw.decode(enc).strip()
        except UnicodeDecodeError:
            continue
    return raw.decode('utf-8', errors='replace').strip()


def _run_powershell(script, timeout=15):
    encoded = base64.b64encode(script.encode('utf-16le')).decode('ascii')
    flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
    result = subprocess.run(
        [
            'powershell.exe',
            '-NoProfile',
            '-NonInteractive',
            '-WindowStyle',
            'Hidden',
            '-EncodedCommand',
            encoded,
        ],
        capture_output=True,
        timeout=timeout,
        creationflags=flags,
    )
    out = _decode_ps_output(result.stdout)
    err = _decode_ps_output(result.stderr)
    if result.returncode != 0:
        msg = err or out
        raise RuntimeError(f'Windows 通知调用失败：{msg[:240]}')
    return out


def build_toast_xml(title, body_line1, body_line2='', launch_url='', sound=True, icon_path=None):
    url = launch_url or f'{DEFAULT_WEB_URL}/?tab=patrol'
    logo_xml = ''
    resolved_icon = icon_path or _icon_path()
    if resolved_icon and Path(resolved_icon).is_file():
        icon_uri = Path(resolved_icon).resolve().as_uri()
        logo_xml = f'<image placement="appLogoOverride" hint-crop="circle" src="{xml_escape(icon_uri)}"/>'
    lines = [
        f'<text>{xml_escape(title)}</text>',
        f'<text>{xml_escape(body_line1)}</text>',
    ]
    if body_line2:
        lines.append(f'<text>{xml_escape(body_line2)}</text>')
    audio_xml = (
        '<audio src="ms-winsoundevent:Notification.Reminder"/>'
        if sound
        else '<audio silent="true"/>'
    )
    escaped_url = xml_escape(url)
    return (
        f'<toast launch="{escaped_url}" activationType="protocol" scenario="reminder">'
        f'<visual><binding template="ToastGeneric">{logo_xml}{"".join(lines)}</binding></visual>'
        f'<actions><action content="打开明月工作台处理" arguments="{escaped_url}" activationType="protocol"/></actions>'
        f'{audio_xml}'
        f'</toast>'
    )


def _ps_single_quote(value):
    return "'" + str(value).replace("'", "''") + "'"


def send_windows_toast(title, body_line1, body_line2='', launch_url='', tag='shop-alert', group='mingyue-shop', sound=True):
    if sys.platform != 'win32':
        return {'sent': False, 'reason': 'non-windows'}
    app_id = ensure_app_id()
    toast_xml = build_toast_xml(
        title=title,
        body_line1=body_line1,
        body_line2=body_line2,
        launch_url=launch_url,
        sound=sound,
    )
    script = '\n'.join([
        '$ErrorActionPreference = "Stop"',
        '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null',
        '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null',
        f'$xmlText = {_ps_single_quote(toast_xml)}',
        '$xml = New-Object Windows.Data.Xml.Dom.XmlDocument',
        '$xml.LoadXml($xmlText)',
        '$toast = New-Object Windows.UI.Notifications.ToastNotification $xml',
        f'$toast.Tag = {_ps_single_quote(tag[:64])}',
        f'$toast.Group = {_ps_single_quote(group[:64])}',
        f'$notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier({_ps_single_quote(app_id)})',
        '$notifier.Show($toast)',
        'Write-Output "OK"',
    ])
    _run_powershell(script, timeout=15)
    return {'sent': True, 'appId': app_id, 'tag': tag, 'group': group}


def clear_windows_toast(mall_id):
    if sys.platform != 'win32':
        return
    group = f'mingyue-shop-{mall_id}'
    script = '\n'.join([
        '$ErrorActionPreference = "SilentlyContinue"',
        '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null',
        f'[Windows.UI.Notifications.ToastNotificationManager]::History.Remove("shop-alert", {_ps_single_quote(group[:64])}, {_ps_single_quote(APP_ID)})',
    ])
    try:
        _run_powershell(script, timeout=10)
    except Exception:
        pass


def _count_label(item):
    count = item.get('count')
    if count is None:
        return '有红点'
    return f'{count}+' if item.get('countLowerBound') else str(count)


def _store_name(db, mall_id):
    row = db.execute('SELECT name FROM collector_shops WHERE mall_id=?', (mall_id,)).fetchone()
    if row and row['name']:
        return str(row['name'])
    return f'店铺 {mall_id}'


def _dispatch_message(store, mall_id, pending_items, attempt, repeat_minutes, is_repeat):
    summary = '、'.join(f"{item['label']}（{_count_label(item)}）" for item in pending_items)
    if is_repeat and attempt >= 2:
        title = f'明月工作台 · {store} 红点未处理（第 {attempt} 次提醒）'
        line1 = f'仍有 {len(pending_items)} 项待处理：{summary}'
        line2 = f'已超过 {repeat_minutes} 分钟未确认，请在工作台点击「确认已处理」消除。'
    else:
        title = f'明月工作台 · {store} 店铺红点提醒'
        line1 = f'待处理 {len(pending_items)} 项：{summary}'
        line2 = f'请及时处理并在工作台点击「确认已处理」消除（未处理每 {repeat_minutes} 分钟重推）。'
    launch_url = f'{DEFAULT_WEB_URL}/?tab=patrol&mall_id={mall_id}'
    return title, line1, line2, launch_url


def evaluate_and_notify(connect, mall_id=None, now=None, dispatch_fn=None, clear_fn=None):
    """Evaluate active shop red dots and push/re-push Windows notifications."""
    with _EVAL_LOCK:
        return _evaluate_locked(connect, mall_id=mall_id, now=now, dispatch_fn=dispatch_fn, clear_fn=clear_fn)


def _parse_int_count(count_text):
    text = str(count_text or '').strip().rstrip('+')
    return int(text) if text.isdigit() else None


def _count_increased(new_item, prev_count_text):
    new_count = new_item.get('count')
    prev_count = _parse_int_count(prev_count_text)
    return isinstance(new_count, int) and isinstance(prev_count, int) and new_count > prev_count


def _evaluate_locked(connect, mall_id=None, now=None, dispatch_fn=None, clear_fn=None):
    current_now = _utc_now(now)
    now_iso = current_now.isoformat()
    cfg = get_config(connect)
    repeat_seconds = cfg['repeat_minutes'] * 60
    sender = dispatch_fn or send_windows_toast
    cleaner = clear_fn or clear_windows_toast

    with connect() as db:
        init(db)
        if mall_id:
            malls = [str(mall_id).strip()]
        else:
            malls = [
                r[0]
                for r in db.execute(
                    "SELECT DISTINCT mall_id FROM collector_records WHERE dataset='shop_alerts'"
                )
            ]

    dispatched = []
    for mall in malls:
        if not mall:
            continue
        try:
            shop = patrol_health.shop_attention(connect, mall, now=current_now)
        except ValueError:
            continue
        items = shop.get('items') or []
        pending = [i for i in items if i.get('status') == 'attention' and not i.get('cleared')]
        cleared_or_clear_kinds = {i['badgeKind'] for i in items if i.get('status') == 'clear'}
        if 'order_center' not in {i['badgeKind'] for i in items}:
            cleared_or_clear_kinds.add('order_center')
        cleared_keys = {i['alertKey'] for i in items if i.get('cleared')}

        had_active_before = False
        recent_by_kind = {}
        manual_clears = {}
        with connect() as db:
            for r in db.execute(
                "SELECT alert_key, cleared_at FROM patrol_alert_clears WHERE mall_id=? AND kind='shop_attention'",
                (mall,),
            ):
                manual_clears[r['alert_key']] = r['cleared_at']
            all_cleared_keys = cleared_keys | set(manual_clears.keys())
            active_rows = {
                r['alert_key']: dict(r)
                for r in db.execute(
                    "SELECT * FROM shop_alert_notifications WHERE mall_id=? AND cleared_at=''",
                    (mall,),
                )
            }
            had_active_before = bool(active_rows)
            for key, row in list(active_rows.items()):
                if key in all_cleared_keys or row['badge_kind'] in cleared_or_clear_kinds:
                    db.execute(
                        "UPDATE shop_alert_notifications SET cleared_at=? WHERE mall_id=? AND alert_key=?",
                        (now_iso, mall, key),
                    )
                    active_rows.pop(key, None)
            # Track the latest notification per badge_kind to absorb multi-tab
            # attention<->clear oscillation without re-pushing before repeat_minutes.
            for r in db.execute(
                '''SELECT * FROM shop_alert_notifications
                   WHERE mall_id=? ORDER BY last_notified_at DESC''',
                (mall,),
            ):
                kind = r['badge_kind']
                if kind not in recent_by_kind:
                    recent_by_kind[kind] = dict(r)
            store = _store_name(db, mall)

        if not pending:
            if had_active_before and not active_rows:
                try:
                    cleaner(mall)
                except Exception:
                    pass
            continue

        if not cfg['enabled']:
            continue

        due_new = []
        due_repeat = []
        adopted_flaps = []
        for item in pending:
            existing = active_rows.get(item['alertKey'])
            if existing:
                last_dt = _parse_iso(existing.get('last_notified_at'))
                if last_dt is None or (current_now - last_dt).total_seconds() >= repeat_seconds:
                    due_repeat.append((item, existing))
                continue

            # New alertKey: check if same badge_kind flapped within repeat_seconds
            # without a manual 确认已处理 or a count increase.
            prior = recent_by_kind.get(item['badgeKind'])
            if prior:
                prior_dt = _parse_iso(prior.get('last_notified_at'))
                manually_cleared_prior = prior['alert_key'] in manual_clears
                if (
                    prior_dt is not None
                    and not manually_cleared_prior
                    and not _count_increased(item, prior.get('count_text'))
                    and (current_now - prior_dt).total_seconds() < repeat_seconds
                ):
                    adopted_flaps.append((item, prior))
                    active_rows[item['alertKey']] = {
                        **prior,
                        'alert_key': item['alertKey'],
                        'cleared_at': '',
                    }
                    continue
            due_new.append(item)

        if adopted_flaps:
            with connect() as db:
                for item, prior in adopted_flaps:
                    db.execute(
                        '''INSERT OR REPLACE INTO shop_alert_notifications
                           (mall_id, alert_key, badge_kind, label, count_text, first_notified_at, last_notified_at, notify_count, cleared_at)
                           VALUES(?,?,?,?,?,?,?,?,?)''',
                        (
                            mall,
                            item['alertKey'],
                            item['badgeKind'],
                            item['label'],
                            _count_label(item),
                            prior['first_notified_at'],
                            prior['last_notified_at'],
                            int(prior.get('notify_count') or 1),
                            '',
                        ),
                    )

        if not due_new and not due_repeat:
            continue

        # Back off briefly if the real Windows dispatcher failed very recently.
        if (
            dispatch_fn is None
            and _RUNTIME_STATUS['lastErrorEpoch']
            and time.monotonic() - _RUNTIME_STATUS['lastErrorEpoch'] < 60
        ):
            continue

        is_repeat = bool(due_repeat) and not due_new
        attempt = (
            max(int(row.get('notify_count') or 1) for _, row in due_repeat) + 1
            if due_repeat
            else 1
        )
        title, line1, line2, launch_url = _dispatch_message(
            store=store,
            mall_id=mall,
            pending_items=pending,
            attempt=attempt,
            repeat_minutes=cfg['repeat_minutes'],
            is_repeat=is_repeat,
        )
        try:
            sender(
                title=title,
                body_line1=line1,
                body_line2=line2,
                launch_url=launch_url,
                tag='shop-alert',
                group=f'mingyue-shop-{mall}',
                sound=cfg['sound'],
            )
        except Exception as exc:
            _RUNTIME_STATUS['lastDispatchError'] = str(exc)[:240]
            _RUNTIME_STATUS['lastErrorEpoch'] = time.monotonic()
            continue

        _RUNTIME_STATUS['lastDispatchAt'] = now_iso
        _RUNTIME_STATUS['lastDispatchError'] = ''
        _RUNTIME_STATUS['lastErrorEpoch'] = 0.0

        due_keys = {i['alertKey'] for i in due_new} | {i['alertKey'] for i, _ in due_repeat}
        with connect() as db:
            for item in pending:
                existing = active_rows.get(item['alertKey'])
                if existing:
                    if item['alertKey'] in due_keys:
                        db.execute(
                            '''UPDATE shop_alert_notifications
                               SET count_text=?, last_notified_at=?, notify_count=notify_count+1, cleared_at=''
                               WHERE mall_id=? AND alert_key=?''',
                            (_count_label(item), now_iso, mall, item['alertKey']),
                        )
                    else:
                        # Already included in the combined toast; refresh timestamp
                        # without inflating notify_count prematurely.
                        db.execute(
                            '''UPDATE shop_alert_notifications
                               SET count_text=?, last_notified_at=?, cleared_at=''
                               WHERE mall_id=? AND alert_key=?''',
                            (_count_label(item), now_iso, mall, item['alertKey']),
                        )
                else:
                    db.execute(
                        '''INSERT OR REPLACE INTO shop_alert_notifications
                           (mall_id, alert_key, badge_kind, label, count_text, first_notified_at, last_notified_at, notify_count, cleared_at)
                           VALUES(?,?,?,?,?,?,?,?,?)''',
                        (
                            mall,
                            item['alertKey'],
                            item['badgeKind'],
                            item['label'],
                            _count_label(item),
                            now_iso,
                            now_iso,
                            1,
                            '',
                        ),
                    )
        dispatched.append({
            'mallId': mall,
            'store': store,
            'attempt': attempt,
            'isRepeat': is_repeat,
            'items': [i['alertKey'] for i in pending],
            'title': title,
        })
    return dispatched


def on_alert_cleared(connect, mall_id, alert_key, now=None, clear_fn=None):
    """Stop repeat reminders immediately when the user clicks 确认已处理."""
    current_now = _utc_now(now)
    now_iso = current_now.isoformat()
    mall = str(mall_id or '').strip()
    key = str(alert_key or '').strip()
    if not mall or not key:
        return
    with _EVAL_LOCK:
        with connect() as db:
            init(db)
            db.execute(
                "UPDATE shop_alert_notifications SET cleared_at=? WHERE mall_id=? AND alert_key=?",
                (now_iso, mall, key),
            )
        try:
            shop = patrol_health.shop_attention(connect, mall, now=current_now)
            remaining = [i for i in shop.get('items', []) if i.get('status') == 'attention' and not i.get('cleared')]
        except Exception:
            remaining = []
        if not remaining:
            cleaner = clear_fn or clear_windows_toast
            if clear_fn is not None:
                cleaner(mall)
            else:
                threading.Thread(target=cleaner, args=(mall,), daemon=True).start()


def status_for_mall(connect, mall_id='', now=None):
    current_now = _utc_now(now)
    cfg = get_config(connect)
    repeat_seconds = cfg['repeat_minutes'] * 60
    items_map = {}
    mall = str(mall_id or '').strip()
    with connect() as db:
        init(db)
        if mall:
            rows = db.execute(
                "SELECT * FROM shop_alert_notifications WHERE mall_id=? AND cleared_at=''",
                (mall,),
            ).fetchall()
            for r in rows:
                last_dt = _parse_iso(r['last_notified_at'])
                next_dt = (last_dt + timedelta(seconds=repeat_seconds)) if last_dt else None
                sec_left = max(0, int((next_dt - current_now).total_seconds())) if next_dt else 0
                items_map[r['alert_key']] = {
                    'badgeKind': r['badge_kind'],
                    'firstNotifiedAt': r['first_notified_at'],
                    'lastNotifiedAt': r['last_notified_at'],
                    'notifyCount': int(r['notify_count'] or 1),
                    'nextRemindAt': next_dt.isoformat() if next_dt else '',
                    'secondsUntilNext': sec_left,
                }
    return {
        'enabled': cfg['enabled'],
        'repeatMinutes': cfg['repeat_minutes'],
        'sound': cfg['sound'],
        'supported': sys.platform == 'win32',
        'appDisplayName': APP_DISPLAY_NAME,
        'lastDispatchAt': _RUNTIME_STATUS['lastDispatchAt'],
        'lastDispatchError': _RUNTIME_STATUS['lastDispatchError'],
        'items': items_map,
    }


def send_test_notification(connect, mall_id='', dispatch_fn=None):
    cfg = get_config(connect)
    sender = dispatch_fn or send_windows_toast
    launch_url = f'{DEFAULT_WEB_URL}/?tab=patrol' + (f'&mall_id={mall_id}' if mall_id else '')
    title = '明月工作台 · 红点推送通道测试'
    line1 = 'Windows 原生桌面实时推送已就绪！'
    line2 = f'检测到客服/取消/退款红点将立即推送；未点击「确认已处理」时每 {cfg["repeat_minutes"]} 分钟重推。'
    sender(
        title=title,
        body_line1=line1,
        body_line2=line2,
        launch_url=launch_url,
        tag='shop-alert-test',
        group='mingyue-test',
        sound=cfg['sound'],
    )
    now_iso = _utc_now().isoformat()
    _RUNTIME_STATUS['lastDispatchAt'] = now_iso
    _RUNTIME_STATUS['lastDispatchError'] = ''
    _RUNTIME_STATUS['lastErrorEpoch'] = 0.0
    return {'success': True, 'message': '已向 Windows 发送一条测试通知，请留意屏幕右下角通知横幅'}


def trigger_check_async(connect, mall_id=None):
    """Trigger immediate non-blocking evaluation when new shop_alerts arrive."""
    def _worker():
        try:
            evaluate_and_notify(connect, mall_id=mall_id)
        except Exception as exc:
            _RUNTIME_STATUS['lastDispatchError'] = str(exc)[:240]
            _RUNTIME_STATUS['lastErrorEpoch'] = time.monotonic()

    threading.Thread(target=_worker, daemon=True, name='mingyue-notify-trigger').start()


def start_background_monitor(connect, interval_seconds=15):
    """Run periodic check for 10-minute unhandled repeat notifications."""
    global _MONITOR_STARTED
    with _MONITOR_LOCK:
        if _MONITOR_STARTED:
            return
        _MONITOR_STARTED = True

    def _loop():
        ensure_app_id()
        # Small startup delay so DB and initial HTTP probes settle cleanly.
        time.sleep(3)
        while True:
            try:
                evaluate_and_notify(connect)
            except Exception as exc:
                _RUNTIME_STATUS['lastDispatchError'] = str(exc)[:240]
                _RUNTIME_STATUS['lastErrorEpoch'] = time.monotonic()
            time.sleep(max(5, int(interval_seconds)))

    threading.Thread(target=_loop, daemon=True, name='mingyue-notify-monitor').start()
