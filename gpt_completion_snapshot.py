"""ISOLATED CANDIDATE: authenticated bridge adapter returns saved facts, never acts."""
from datetime import datetime, timezone
from pathlib import Path
import hashlib
import json
import re
from urllib.parse import urlsplit


def _snapshot(data, body, bridge):
    """Called only after existing bridge_allowed auth; bridge supplies LOCK and _saved."""
    required = {'browser', 'worker_id', 'session', 'job_id', 'step', 'step_token'}
    if not isinstance(body, dict) or not required <= body.keys() or body.keys() - required - {'request_id'}:
        raise ValueError('completion snapshot request fields invalid')
    browser, worker = body['browser'], body['worker_id']
    if browser not in ('chrome', 'edge', 'firefox') or not isinstance(worker, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,64}', worker):
        raise ValueError('completion snapshot identity invalid')
    session, ident, number, token = (body[key] for key in ('session', 'job_id', 'step', 'step_token'))
    if not isinstance(session, str) or not re.fullmatch(re.escape(worker) + r':tab-(?:0|[1-9][0-9]{0,14})', session):
        raise ValueError('completion snapshot session invalid')
    if not isinstance(ident, str) or not re.fullmatch(r'[a-f0-9]{32}', ident) or type(number) is not int or not 1 <= number <= 100:
        raise ValueError('completion snapshot step invalid')
    if not isinstance(token, str) or not re.fullmatch(r'[a-f0-9]{32}', token):
        raise ValueError('completion snapshot token invalid')
    request_id = body.get('request_id')
    if request_id is not None and (not isinstance(request_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', request_id)):
        raise ValueError('completion snapshot request id invalid')
    with bridge.LOCK:
        path = Path(data) / 'image-jobs' / ident / 'job.json'
        raw = path.read_bytes()
        job = json.loads(raw)
        if (job.get('id') != ident or job.get('workflow_mode') != 'single_image_chat_v1' or
                job.get('assigned_browser') != browser or job.get('assigned_worker') != worker or
                job.get('claim_session') != session):
            raise ValueError('completion snapshot owner mismatch')
        steps = job.get('steps')
        if (job.get('batch_phase') != 'saved' or type(job.get('current_step')) is not int or job['current_step'] != number or
                not isinstance(steps, list) or not 1 <= len(steps) <= 100 or number > len(steps) or
                any(not isinstance(step, dict) or type(step.get('number')) is not int or step['number'] != index
                    for index, step in enumerate(steps, 1))):
            raise ValueError('completion snapshot job not completely saved')
        current = steps[number - 1]
        if current.get('step_token') != token:
            raise ValueError('completion snapshot step token mismatch')
        execution_total = job.get('execution_end_step', len(steps))
        if (type(execution_total) is not int or not 1 <= execution_total <= len(steps) or
                number != execution_total or type(job.get('expected_count')) is not int or job['expected_count'] != len(steps)):
            raise ValueError('completion snapshot execution range invalid')
        chat = urlsplit(job.get('chat_url', ''))
        if (chat.scheme != 'https' or chat.hostname != 'chatgpt.com' or chat.username or chat.password or
                chat.port or chat.query or chat.fragment or not re.fullmatch(r'/c/[A-Za-z0-9_-]{1,128}/?', chat.path)):
            raise ValueError('completion snapshot chat identity invalid')
        digests = []
        from PIL import Image
        for step in steps:
            if (step.get('phase') != 'saved' or not isinstance(step.get('sha256'), str) or
                    not re.fullmatch(r'[a-f0-9]{64}', step['sha256']) or not isinstance(step.get('output'), str) or
                    not step['output'] or not bridge._saved(step)):
                raise ValueError('completion snapshot output not verified')
            # _saved proves current bytes match the recorded SHA; verify/load also
            # rejects an invalid image even if malformed metadata matches its SHA.
            with Image.open(step['output']) as image:
                image.verify()
            with Image.open(step['output']) as image:
                image.load()
            if not bridge._saved(step):
                raise ValueError('completion snapshot output changed during read')
            digests.append([step['number'], step['sha256']])
        if path.read_bytes() != raw:
            raise ValueError('completion snapshot job changed during read')
        return dict(ok=True, schema='gpt-completion-snapshot/v2', read_only=True,
            job_id=ident, step=number, job_phase='saved', step_phase='saved',
            chat_path=chat.path.rstrip('/'), execution_total=execution_total, stored_total=len(steps),
            owner_verified=True, session_verified=True, token_verified=True,
            step_token_sha256=hashlib.sha256(token.encode('ascii')).hexdigest(),
            verified_outputs_count=len(steps),
            verified_outputs_digest=hashlib.sha256(json.dumps(digests, separators=(',', ':')).encode('ascii')).hexdigest(),
            job_snapshot_sha256=hashlib.sha256(raw).hexdigest(),
            observed_at_utc=datetime.now(timezone.utc).isoformat(), request_id=request_id,
            is_fresh_save_receipt=False, action_authority='none')


def snapshot(data, body, bridge):
    try:
        return _snapshot(data, body, bridge)
    except Exception:
        # Backend serializes ValueError text. Never leak a filesystem path or
        # decoder exception through an invalid completion query.
        raise ValueError('completion snapshot validation failed') from None
