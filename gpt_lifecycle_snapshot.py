"""Fixed authenticated lifecycle read actions. No task/worker writes or leases.

The HTTP handler must run its existing bridge Host/Origin/Bearer authentication
before dispatching here. These are observations, never send/cleanup authority.
"""
from datetime import datetime, timezone
from pathlib import Path
import hashlib
import json
import re

import gpt_send_admission_snapshot as ready
import gpt_completion_snapshot as completed

ACTIVE = frozenset(('claimed', 'sending', 'sent', 'waiting', 'downloading'))
PHASES = ACTIVE | frozenset(('queued', 'paused', 'needs_review', 'failed', 'saved'))
PROTOCOL = 'gpt-page-lifecycle/v1'
BUILD = 'gpt-lifecycle-0.5.0'
CAPABILITIES = ('profile-snapshot-v1', 'send-admission-snapshot-v1',
                'completion-snapshot-v2', 'active-snapshot-v1', 'expected-job-claim')


def _stamp(request_id):
    return dict(ok=True, read_only=True, action_authority='none', request_id=request_id,
                observed_at_utc=datetime.now(timezone.utc).isoformat(),
                build=BUILD, protocol=PROTOCOL)


def _profile_request(body):
    if not isinstance(body, dict) or set(body) != {'browser', 'worker_id', 'request_id'}:
        raise ValueError('invalid profile request')
    if body['browser'] not in ('chrome', 'edge', 'firefox'):
        raise ValueError('invalid browser')
    if not isinstance(body['worker_id'], str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,64}', body['worker_id']):
        raise ValueError('invalid worker')
    if not isinstance(body['request_id'], str) or not re.fullmatch(r'[A-Za-z0-9_-]{8,128}', body['request_id']):
        raise ValueError('invalid request id')


def _profile(data, body, bridge):
    _profile_request(body)
    worker, browser = body['worker_id'], body['browser']
    with bridge.LOCK:
        paths = sorted((Path(data) / 'image-jobs').glob('*/job.json'))
        raw_rows = {}
        active_count = ambiguous = errors = 0
        for path in paths:
            try:
                raw = path.read_bytes()
                raw_rows[path] = raw
                job = json.loads(raw)
                if (not isinstance(job, dict) or job.get('id') != path.parent.name or
                        not re.fullmatch(r'[a-f0-9]{32}', str(job.get('id', ''))) or
                        job.get('batch_phase') not in PHASES or not isinstance(job.get('steps'), list) or
                        not 1 <= len(job['steps']) <= 100 or
                        any(not isinstance(step, dict) or type(step.get('number')) is not int or step['number'] != index
                            for index, step in enumerate(job['steps'], 1))):
                    raise ValueError('invalid job metadata')
                if job['batch_phase'] not in ACTIVE:
                    continue
                assigned_browser, assigned_worker = job.get('assigned_browser'), job.get('assigned_worker')
                if assigned_browser == browser and assigned_worker == worker:
                    active_count += 1
                elif (assigned_browser not in ('chrome', 'edge', 'firefox') or
                      assigned_browser == browser and (not isinstance(assigned_worker, str) or
                          not re.fullmatch(r'[A-Za-z0-9_-]{1,64}', assigned_worker)) or
                      assigned_worker == worker):
                    ambiguous += 1
            except (OSError, ValueError, TypeError, KeyError):
                errors += 1
        # A profile observation is not silently assembled across a moving queue.
        if sorted((Path(data) / 'image-jobs').glob('*/job.json')) != paths:
            errors += 1
        for path, raw in raw_rows.items():
            try:
                if path.read_bytes() != raw:
                    errors += 1
            except OSError:
                errors += 1
        return dict(_stamp(body['request_id']), schema='gpt-lifecycle-profile/v1',
                    worker_id=worker, browser=browser, active_count=active_count,
                    ambiguous_active_count=ambiguous, read_errors=errors,
                    drained=not (active_count or ambiguous or errors), capabilities=list(CAPABILITIES))


def _active(data, body, bridge):
    browser, worker, session, ident, number, token = ready._request(body)
    with bridge.LOCK:
        path = Path(data) / 'image-jobs' / ident / 'job.json'
        raw = path.read_bytes()
        job = json.loads(raw)
        if (not isinstance(job, dict) or job.get('id') != ident or
                job.get('workflow_mode') != 'single_image_chat_v1' or job.get('runner') != 'chrome_extension' or
                job.get('assigned_worker') != worker or job.get('assigned_browser') != browser or
                job.get('claim_session') != session or job.get('batch_phase') not in ACTIVE or
                type(job.get('current_step')) is not int or job['current_step'] != number):
            raise ValueError('unproven active owner')
        steps = job.get('steps')
        if (not isinstance(steps, list) or not 1 <= len(steps) <= 100 or number > len(steps) or
                type(job.get('expected_count')) is not int or job['expected_count'] != len(steps) or
                any(not isinstance(step, dict) or type(step.get('number')) is not int or step['number'] != index
                    for index, step in enumerate(steps, 1))):
            raise ValueError('invalid active steps')
        total = job.get('execution_end_step', len(steps))
        if type(total) is not int or not number <= total <= len(steps):
            raise ValueError('invalid execution range')
        step = steps[number - 1]
        if step.get('step_token') != token or step.get('phase') not in ('ready', 'sending', 'sent'):
            raise ValueError('active token or phase mismatch')
        chat = ready._chat_path(job.get('chat_url'))
        if step['phase'] in ('sending', 'sent') and (not isinstance(step.get('send_started_at'), str) or not step['send_started_at']):
            raise ValueError('missing send boundary')
        if step['phase'] == 'sent' and (not chat or not isinstance(step.get('sent_at'), str) or not step['sent_at'] or
                                      not isinstance(step.get('user_message_id'), str) or not step['user_message_id']):
            raise ValueError('unproven confirmed message')
        fresh_ready = False
        if step['phase'] == 'ready':
            try:
                ready._facts(job, body)
                fresh_ready = True
            except ValueError:
                # A ready record with history remains visible as an existing
                # owned record, but it must never become new-send authority.
                fresh_ready = False
        if path.read_bytes() != raw:
            raise ValueError('active job changed')
        return dict(_stamp(body['request_id']), schema='gpt-active-snapshot/v1',
                    owner_verified=True, session_verified=True, token_verified=True,
                    job_id=ident, step=number, runner='chrome_extension',
                    job_phase=job['batch_phase'], step_phase=step['phase'],
                    execution_total=total, stored_total=len(steps), chat_path=chat,
                    ready_without_send_history=fresh_ready,
                    step_token_sha256=hashlib.sha256(token.encode('ascii')).hexdigest(),
                    job_snapshot_sha256=hashlib.sha256(raw).hexdigest())


def snapshot(data, body, bridge, action):
    """A fixed route selects action; caller cannot choose arbitrary code/paths."""
    try:
        if action == 'profile-snapshot':
            return _profile(data, body, bridge)
        if action == 'send-admission-snapshot':
            ready._request(body)
            result = ready.snapshot(data, body, bridge)
        elif action == 'completion-snapshot':
            ready._request(body)  # Require the request correlation nonce here too.
            result = completed.snapshot(data, body, bridge)
        elif action == 'active-snapshot':
            return _active(data, body, bridge)
        else:
            raise ValueError('unknown lifecycle action')
        return dict(result, build=BUILD, protocol=PROTOCOL)
    except Exception:
        raise ValueError('lifecycle snapshot validation failed') from None
