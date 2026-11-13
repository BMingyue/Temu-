"""Explicit local-admin registration of one already preserved result.

No claim, sending, normal extension update, session restoration or browser calls.
Run inside the backend process: every operation uses its bridge.LOCK. The fixed
candidate is evidence, not a successful lifecycle receipt. Failures preserve all
partial files; status reports facts and never retries or repairs automatically.
"""
from pathlib import Path
from datetime import datetime, timezone
from io import BytesIO
import copy
import hashlib
import json
import os
import re
import uuid

JOB_ID = '71bf458f3ea74a4d85ab053399d3ee16'
WORKER = '79fcba37-5e22-4f84-ae66-63d164ea610e'
ORIGIN = 'chrome-extension://enhlmbjliokpjgmbleeeifehlokinkhj'
CHAT = 'https://chatgpt.com/c/6aeccd15-474c-83e9-8d06-1fe7ef12cedb'
CANDIDATE_SHA256 = '864895eb87b543d909450af360ba68e7262c5e409e866eb4ddf90bf1bed4ed4b'
CANDIDATE_RELATIVE = Path('verification/20261106-overnight-scale/operations/boundary-71bf-72085-20261106-025447-b6d7/grok-collect-only/candidate-original.png')
RECEIPT_RELATIVE = CANDIDATE_RELATIVE.with_name('collection-receipt.json')
OBSERVATION_RELATIVE = CANDIDATE_RELATIVE.with_name('collection-observation.md')
PLAN_SCHEMA = 'gpt-preserved-output-adoption-plan/v1'
PROVENANCE_SCHEMA = 'gpt-preserved-output-adoption/v1'
ROOT_FOLDER = 'preserved-output-adoptions'
ACTIVE = frozenset(('claimed', 'sending', 'sent', 'waiting', 'downloading'))


def _sha(raw):
    return hashlib.sha256(raw).hexdigest()


def _read(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def _encode(row):
    return (json.dumps(row, ensure_ascii=False, indent=2) + '\n').encode('utf-8')


def _now():
    return datetime.now(timezone.utc).isoformat()


def _exclusive(path, raw):
    with path.open('xb') as stream:
        stream.write(raw)
        stream.flush()
        os.fsync(stream.fileno())


def _replace_owned(path, row):
    pending = path.with_name(path.name + '.pending-' + uuid.uuid4().hex)
    _exclusive(pending, _encode(row))
    os.replace(pending, path)


def _identity(body, required):
    if not isinstance(body, dict) or set(body) != set(required):
        raise ValueError('adoption request fields invalid')
    if body.get('job_id') != JOB_ID or not isinstance(body.get('transaction_id'), str) or not re.fullmatch('[A-Za-z0-9_-]{8,100}', body['transaction_id']):
        raise ValueError('adoption identity invalid')
    for key in ('expected_job_sha256', 'plan_sha256'):
        if key in required and (not isinstance(body[key], str) or not re.fullmatch('[a-f0-9]{64}', body[key])):
            raise ValueError('adoption digest invalid')


def _folder(data, transaction, *, create=False):
    data = Path(data).resolve()
    parent = data / ROOT_FOLDER
    if parent.is_symlink() or getattr(parent, 'is_junction', lambda: False)() or parent.resolve().parent != data:
        raise ValueError('adoption transaction root invalid')
    if create:
        parent.mkdir(exist_ok=True)
    folder = parent / transaction
    if folder.is_symlink() or getattr(folder, 'is_junction', lambda: False)() or folder.resolve().parent != parent.resolve():
        raise ValueError('adoption transaction path invalid')
    if create:
        folder.mkdir(exist_ok=False)
    return folder


def _inventory(data):
    result = {}
    for path in (Path(data) / 'image-jobs').glob('*/job.json'):
        raw = path.read_bytes()
        job = json.loads(raw)
        if path.parent.name != job.get('id'):
            raise ValueError('adoption library identity mismatch')
        if job.get('batch_phase') in ACTIVE:
            raise ValueError('adoption requires drained backend library')
        result[job['id']] = _sha(raw)
    if JOB_ID not in result:
        raise ValueError('adoption task missing')
    return result


def _image(raw):
    from PIL import Image
    if not 1024 <= len(raw) <= 30 * 1024 * 1024 or not raw.startswith(b'\x89PNG\r\n\x1a\n'):
        raise ValueError('preserved candidate is not bounded PNG')
    with Image.open(BytesIO(raw)) as image:
        if image.format != 'PNG':
            raise ValueError('preserved candidate format mismatch')
        width, height = image.size
        image.verify()
    with Image.open(BytesIO(raw)) as image:
        image.load()
    return dict(width=width, height=height, bytes=len(raw), mime='image/png')


def _proof(data, job):
    candidate = Path(data) / CANDIDATE_RELATIVE
    receipt_path = Path(data) / RECEIPT_RELATIVE
    observation_path = Path(data) / OBSERVATION_RELATIVE
    if candidate.is_symlink() or receipt_path.is_symlink() or observation_path.is_symlink():
        raise ValueError('preserved proof symlink refused')
    raw, receipt_raw, observation_raw = candidate.read_bytes(), receipt_path.read_bytes(), observation_path.read_bytes()
    digest, receipt = _sha(raw), json.loads(receipt_raw)
    step = job['steps'][0]
    marker = 'WBSTEP-' + JOB_ID[:12] + '-' + step['step_token']
    meta = _image(raw)
    collection = receipt.get('collection', {})
    if (digest != CANDIDATE_SHA256 or receipt.get('job_id') != JOB_ID or receipt.get('message_marker') != marker or
            receipt.get('chat_url') != CHAT or receipt.get('chrome_profile') != 'chrome-a' or receipt.get('worker_id') != WORKER or
            receipt.get('origin') != ORIGIN or receipt.get('precheck', {}).get('marker_hit_count') != 1 or
            receipt.get('precheck', {}).get('copy_image_button_count') != 1 or receipt.get('clicks_copy_image') != 1 or
            collection.get('obtained_via') != 'native_copy_image_clipboard' or collection.get('candidate_original_obtained') is not True or
            collection.get('sha256') != digest or collection.get('filename') != candidate.name or
            any(collection.get(key) != value for key, value in meta.items()) or
            receipt.get('business_save') is not False or receipt.get('acceptance_pass') is not False):
        raise ValueError('preserved candidate provenance mismatch')
    # The signed collection receipt carries the exact marker and its unique-hit
    # observation. Its companion note records chat + candidate digest, not the
    # marker; require only fields the actual preserved note really exports.
    if digest not in observation_raw.decode('utf-8-sig') or CHAT not in observation_raw.decode('utf-8-sig'):
        raise ValueError('preserved candidate observation mismatch')
    return raw, dict(candidate_sha256=digest, candidate_relative=str(CANDIDATE_RELATIVE),
        receipt_sha256=_sha(receipt_raw), observation_sha256=_sha(observation_raw),
        marker_sha256=_sha(marker.encode('ascii')), original_chat_url=CHAT, worker_id=WORKER,
        extension_origin=ORIGIN, collection_kind='native_copy_image_clipboard', metadata=meta)


def _snapshot(data, expected):
    import gpt_extension_bridge as bridge
    path = bridge._job_path(data, JOB_ID)
    raw = path.read_bytes()
    if _sha(raw) != expected:
        raise ValueError('adoption task changed; reconcile instead of retry')
    job = json.loads(raw)
    steps = job.get('steps')
    if (job.get('id') != JOB_ID or job.get('batch_no') != 'EDIT-20261103-173957-BDC8' or
            job.get('workflow_mode') != 'single_image_chat_v1' or job.get('workflow_input_mode') != 'single_source_edit' or
            job.get('expected_count') != 1 or job.get('current_step') != 1 or not isinstance(steps, list) or len(steps) != 1 or
            steps[0].get('number') != 1 or job.get('batch_phase') != 'needs_review' or steps[0].get('phase') != 'sending' or
            job.get('claim_session') or job.get('runner') is not None or job.get('chat_url') or
            job.get('assigned_browser') != 'chrome' or job.get('assigned_worker') != WORKER or
            not steps[0].get('send_started_at') or not job.get('send_started_at') or
            steps[0].get('output') or steps[0].get('sha256') or job.get('fixed_images') or job.get('preserved_output_adoption')):
        raise ValueError('adoption task boundary differs from reviewed incident')
    if (not isinstance(steps[0].get('step_token'), str) or not re.fullmatch('[a-f0-9]{32}', steps[0]['step_token']) or
            not job.get('isolated_at') or not job.get('failure_reason') or not any(entry.get('event') == 'sending' for entry in job.get('logs', []))):
        raise ValueError('adoption original send/isolation evidence missing')
    inputs = {}
    for name in ('reference', 'source_reference'):
        source = Path(job[name])
        digest = _sha(source.read_bytes())
        if digest != job.get('source_sha256'):
            raise ValueError('adoption source reference changed')
        inputs[name] = dict(path=str(source), sha256=digest)
    raw_image, proof = _proof(data, job)
    if proof['candidate_sha256'] in bridge._input_hashes(job):
        raise ValueError('candidate duplicates an input')
    base = steps[0].get('output_basename')
    if not isinstance(base, str) or not re.fullmatch('[A-Za-z0-9_-]{1,200}', base):
        raise ValueError('adoption output basename invalid')
    folder = Path(job['result_folder'])
    if not folder.is_absolute() or not folder.is_dir() or folder.is_symlink() or getattr(folder, 'is_junction', lambda: False)():
        raise ValueError('adoption output directory invalid')
    target = folder / (base + '.png')
    if target.resolve().parent != folder.resolve() or any(folder.glob(base + '.*')):
        raise ValueError('adoption refuses existing output collision')
    return raw, job, raw_image, dict(job_sha256=expected, inputs=inputs, proof=proof, target=str(target.resolve()),
        step_token_sha256=_sha(steps[0]['step_token'].encode('ascii')))


def prepare(data, body):
    """Read-only business preparation: writes only an immutable plan + backup."""
    import gpt_extension_bridge as bridge
    _identity(body, ('job_id', 'transaction_id', 'expected_job_sha256'))
    with bridge.LOCK:
        inventory = _inventory(data)
        raw, job, image, checked = _snapshot(data, body['expected_job_sha256'])
        if _inventory(data) != inventory:
            raise ValueError('adoption library changed during preparation')
        folder = _folder(data, body['transaction_id'], create=True)
        plan = dict(schema=PLAN_SCHEMA, transaction_id=body['transaction_id'], job_id=JOB_ID, step=1,
            prepared_at=_now(), library_sha256=inventory, checked=checked,
            effects=['exclusive_new_output_file', 'one_step_saved_with_external_provenance'],
            cleanup_authorized=False, resend_authorized=False, lifecycle_verified=False,
            owner_journal_status='not_exported_preserved_no_session_restoration')
        _exclusive(folder / 'before-job.json', raw)
        _exclusive(folder / 'plan.json', _encode(plan))
        return dict(ok=True, schema='gpt-preserved-output-adoption-prepare/v1', transaction_id=body['transaction_id'],
            job_id=JOB_ID, plan_sha256=_sha((folder / 'plan.json').read_bytes()), target=checked['target'],
            output_sha256=checked['proof']['candidate_sha256'], business_save=False, lifecycle_verified=False)


def _status_locked(data, body):
    import gpt_extension_bridge as bridge
    folder = _folder(data, body['transaction_id'])
    plan = _read(folder / 'plan.json')
    if plan.get('schema') != PLAN_SCHEMA or plan.get('transaction_id') != body['transaction_id'] or plan.get('job_id') != JOB_ID:
        raise ValueError('adoption plan identity invalid')
    journal = _read(folder / 'commit-journal.json') if (folder / 'commit-journal.json').exists() else None
    target = Path(plan['checked']['target'])
    expected = plan['checked']['proof']['candidate_sha256']
    exists = target.is_file()
    digest = _sha(target.read_bytes()) if exists else None
    job = bridge._read(data, JOB_ID)
    step = job['steps'][0]
    provenance = job.get('preserved_output_adoption', {})
    registered = (job.get('batch_phase') == 'saved' and step.get('phase') == 'saved' and
        provenance.get('transaction_id') == body['transaction_id'] and provenance.get('schema') == PROVENANCE_SCHEMA and
        provenance.get('lifecycle_verified') is False and step.get('sha256') == expected and
        step.get('output') == str(target) and digest == expected)
    if registered:
        _image(target.read_bytes())
    fact = 'saved_verified_lifecycle_unverified' if registered else 'output_only_reconcile' if digest == expected else 'conflicting_or_partial_output' if exists else 'not_committed'
    return dict(ok=True, schema='gpt-preserved-output-adoption-status/v1', job_id=JOB_ID,
        transaction_id=body['transaction_id'], fact=fact, business_save=registered, lifecycle_verified=False,
        journal_state=journal.get('status') if journal else None, target_exists=exists,
        target_sha256=digest, job_phase=job.get('batch_phase'), step_phase=step.get('phase'), retry_authorized=False)


def status(data, body):
    import gpt_extension_bridge as bridge
    _identity(body, ('job_id', 'transaction_id'))
    with bridge.LOCK:
        folder = _folder(data, body['transaction_id'])
        if not (folder / 'plan.json').is_file():
            return dict(ok=True, schema='gpt-preserved-output-adoption-status/v1', job_id=JOB_ID,
                transaction_id=body['transaction_id'], fact='not_prepared', business_save=False,
                lifecycle_verified=False, journal_state=None, retry_authorized=False)
        return _status_locked(data, body)


def commit(data, body):
    """Exactly one commit attempt. An existing journal returns read-only facts."""
    import gpt_extension_bridge as bridge
    _identity(body, ('job_id', 'transaction_id', 'plan_sha256'))
    with bridge.LOCK:
        folder = _folder(data, body['transaction_id'])
        plan_raw = (folder / 'plan.json').read_bytes()
        if _sha(plan_raw) != body['plan_sha256']:
            raise ValueError('adoption plan changed')
        plan = json.loads(plan_raw)
        if plan.get('schema') != PLAN_SCHEMA or plan.get('transaction_id') != body['transaction_id'] or plan.get('job_id') != JOB_ID:
            raise ValueError('adoption plan identity invalid')
        journal_path = folder / 'commit-journal.json'
        if journal_path.exists():
            result = _status_locked(data, body)
            result.update(replayed_commit=False, commit_already_attempted=True)
            return result
        journal = dict(schema='gpt-preserved-output-adoption-journal/v1', transaction_id=body['transaction_id'],
            job_id=JOB_ID, plan_sha256=body['plan_sha256'], started_at=_now(), status='started_before_business_write')
        _exclusive(journal_path, _encode(journal))
        try:
            if _inventory(data) != plan['library_sha256']:
                raise ValueError('adoption library changed before commit')
            raw, job, image, checked = _snapshot(data, plan['checked']['job_sha256'])
            if checked != plan['checked'] or (folder / 'before-job.json').read_bytes() != raw:
                raise ValueError('adoption binding changed before commit')
            target = Path(checked['target'])
            journal.update(status='verified_before_output_write', output_sha256=_sha(image))
            _replace_owned(journal_path, journal)
            _exclusive(target, image)
            if _sha(target.read_bytes()) != checked['proof']['candidate_sha256'] or _image(target.read_bytes()) != checked['proof']['metadata']:
                raise ValueError('adoption published image validation failed')
            journal.update(status='output_published_job_not_written', output=str(target))
            _replace_owned(journal_path, journal)
            # Keep send, isolation, failure and original logs unchanged. Do not
            # synthesize sent_at/chat_url/claim_session or a workflow receipt.
            stamp = _now()
            provenance = dict(schema=PROVENANCE_SCHEMA, transaction_id=body['transaction_id'],
                adopted_at=stamp, original_job_sha256=checked['job_sha256'], plan_sha256=body['plan_sha256'],
                **copy.deepcopy(checked['proof']), lifecycle_verified=False,
                owner_journal_status='not_exported_preserved_no_session_restoration', original_failure_preserved=True)
            job['steps'][0].update(phase='saved', status='已保全成图登记；生命周期待核对',
                output=str(target), sha256=checked['proof']['candidate_sha256'], saved_at=stamp,
                preserved_output_adoption_id=body['transaction_id'])
            job.update(batch_phase='saved', status='1 张已登记；原发送及隔离证据保留，生命周期未验收',
                runner=None, completed_at=stamp, preserved_output_adoption=provenance)
            bridge._trace(job, 'preserved_output_adopted', '已有候选原图经独立事务登记；未重新发送，非生命周期完成回执',
                step=1, transaction_id=body['transaction_id'], sha256=checked['proof']['candidate_sha256'], lifecycle_verified=False)
            if bridge._job_path(data, JOB_ID).read_bytes() != raw:
                raise ValueError('adoption task changed at final write boundary')
            bridge._write(data, job)
            current = _status_locked(data, body)
            if not current['business_save']:
                raise ValueError('adoption registered task readback failed')
            current_inventory = _inventory(data)
            if {k:v for k,v in current_inventory.items() if k != JOB_ID} != {k:v for k,v in plan['library_sha256'].items() if k != JOB_ID}:
                raise ValueError('adoption out-of-scope tasks changed')
            journal.update(status='committed_saved_lifecycle_unverified', finished_at=_now(),
                job_after_sha256=current_inventory[JOB_ID], out_of_scope_jobs_preserved=True)
            _replace_owned(journal_path, journal)
            current.update(journal_state=journal['status'])
            return current
        except BaseException as error:
            journal.update(status='stopped_reconcile_no_retry', stopped_at=_now(), error_type=type(error).__name__,
                error=str(error)[:250], rollback_performed=False)
            try:
                _replace_owned(journal_path, journal)
            except OSError:
                pass
            raise
