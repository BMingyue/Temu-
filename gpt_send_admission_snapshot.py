"""ISOLATED CANDIDATE. Read-only facts behind the existing fixed bridge auth.

This response is not an executable send permission. A trusted SW must bind it to
its actual claim, operation, tab/document and persisted lifecycle generation.
No production import, job update, maintenance, heartbeat or owner refresh here.
"""
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit
import hashlib
import json
import re

SEND_EVENTS = frozenset({
    'sending', 'sent', 'send_pending', 'attachment_repair_sending',
    'workflow_sending', 'workflow_sent', 'workflow_send_pending',
    'workflow_attachment_repair_sending',
})
EMPTY_STEP_FIELDS = ('send_started_at', 'sent_at', 'user_message_id', 'output', 'sha256', 'saved_at')


def _empty(value):
    return value is None or value == ''


def _chat_path(value):
    if value is None or value == '':
        return ''
    if not isinstance(value, str) or len(value) > 1000:
        raise ValueError('invalid chat')
    parsed = urlsplit(value)
    if (parsed.scheme != 'https' or parsed.hostname != 'chatgpt.com' or
            parsed.username or parsed.password or parsed.port or parsed.query or parsed.fragment or
            not re.fullmatch(r'/c/[A-Za-z0-9._-]+/?', parsed.path)):
        raise ValueError('invalid chat')
    return parsed.path.rstrip('/')


def _request(body):
    required = {'browser', 'worker_id', 'session', 'job_id', 'step', 'step_token', 'request_id'}
    if not isinstance(body, dict) or set(body) != required:
        raise ValueError('invalid request fields')
    browser, worker = body['browser'], body['worker_id']
    if browser not in ('chrome', 'edge', 'firefox') or not isinstance(worker, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,64}', worker):
        raise ValueError('invalid identity')
    session, ident, number, token = (body[key] for key in ('session', 'job_id', 'step', 'step_token'))
    if not isinstance(session, str) or not re.fullmatch(re.escape(worker) + r':tab-(?:0|[1-9][0-9]{0,14})', session):
        raise ValueError('invalid session')
    if not isinstance(ident, str) or not re.fullmatch(r'[a-f0-9]{32}', ident) or type(number) is not int or not 1 <= number <= 100:
        raise ValueError('invalid step')
    if not isinstance(token, str) or not re.fullmatch(r'[a-f0-9]{32}', token):
        raise ValueError('invalid token')
    if not isinstance(body['request_id'], str) or not re.fullmatch(r'[A-Za-z0-9_-]{8,128}', body['request_id']):
        raise ValueError('invalid request id')
    return browser, worker, session, ident, number, token


def _facts(job, body):
    browser, worker, session, ident, number, token = _request(body)
    if (not isinstance(job, dict) or job.get('id') != ident or
            job.get('runner') != 'chrome_extension' or job.get('workflow_mode') != 'single_image_chat_v1' or
            job.get('assigned_browser') != browser or job.get('assigned_worker') != worker or
            job.get('claim_session') != session or job.get('batch_phase') not in ('claimed', 'waiting') or
            type(job.get('current_step')) is not int or job['current_step'] != number):
        raise ValueError('owner or phase mismatch')
    steps = job.get('steps')
    if (not isinstance(steps, list) or not 1 <= len(steps) <= 100 or number > len(steps) or
            type(job.get('expected_count')) is not int or job['expected_count'] != len(steps) or
            any(not isinstance(step, dict) or type(step.get('number')) is not int or step['number'] != index
                for index, step in enumerate(steps, 1))):
        raise ValueError('invalid steps')
    total = job.get('execution_end_step', len(steps))
    if type(total) is not int or not number <= total <= len(steps):
        raise ValueError('invalid execution total')
    current = steps[number - 1]
    if current.get('step_token') != token or current.get('phase') != 'ready':
        raise ValueError('current token or phase mismatch')
    if any(not _empty(current.get(key)) for key in EMPTY_STEP_FIELDS):
        raise ValueError('current step has send or output facts')
    # A job-level sent_at belongs to an older step for valid continuations.
    if number == 1 and any(not _empty(job.get(key)) for key in ('send_started_at', 'sent_at', 'user_message_id')):
        raise ValueError('initial step has job send facts')
    logs = job.get('logs')
    if not isinstance(logs, list):
        raise ValueError('missing history')
    chat = _chat_path(job.get('chat_url'))
    for entry in logs:
        if not isinstance(entry, dict) or not isinstance(entry.get('event'), str):
            raise ValueError('invalid history')
        details = entry.get('details', {})
        if not isinstance(details, dict):
            raise ValueError('invalid history details')
        # A job without a direct chat cannot silently fall back to a historical
        # chat while the trusted adapter expects the homepage.
        if not chat and not _empty(details.get('chat_url')):
            raise ValueError('unresolved historical chat')
        if entry['event'] not in SEND_EVENTS:
            continue
        logged = details.get('step')
        if isinstance(logged, str) and re.fullmatch(r'[1-9][0-9]*', logged):
            logged = int(logged)
        if type(logged) is not int or not 1 <= logged <= len(steps) or logged == number:
            raise ValueError('same step or ambiguous send history')
    return dict(job_id=ident, step=number, runner='chrome_extension',
        job_phase=job['batch_phase'], step_phase='ready', execution_total=total, stored_total=len(steps),
        chat_path=chat, step_token_sha256=hashlib.sha256(token.encode('ascii')).hexdigest())


def _snapshot(data, body, bridge):
    browser, worker, session, ident, number, token = _request(body)
    with bridge.LOCK:
        path = Path(data) / 'image-jobs' / ident / 'job.json'
        raw = path.read_bytes()
        result = _facts(json.loads(raw), body)
        # Re-read and revalidate actual bytes. No owner_seen refresh or writes.
        after = path.read_bytes()
        if after != raw or _facts(json.loads(after), body) != result:
            raise ValueError('job changed during snapshot')
        return dict(result, ok=True, schema='gpt-send-admission-snapshot/v1',
            read_only=True, owner_verified=True, session_verified=True, token_verified=True,
            ready_without_send_history=True, request_id=body['request_id'],
            job_snapshot_sha256=hashlib.sha256(raw).hexdigest(),
            observed_at_utc=datetime.now(timezone.utc).isoformat(),
            is_send_admission=False, action_authority='none')


def snapshot(data, body, bridge):
    try:
        return _snapshot(data, body, bridge)
    except Exception:
        # Backend serializes ValueError. Hide private paths and parsing details.
        raise ValueError('send admission snapshot validation failed') from None
