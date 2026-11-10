"""Explicit per-owner admission. No writes, recovery, account or browser actions.

The real Handler must authenticate Host/Origin/Bearer before calling this module.
v1 remains an exact two-ID, two-hour canary. v2 admits up to three independently
bounded owners and 556 disjoint IDs for an explicitly reviewed overnight scope.
Missing, malformed, changed or expired policies always hold new claims.
"""
from pathlib import Path
import hashlib
import json
import re
import time
from datetime import datetime, timezone

MAX_OWNERS = 3
MAX_SCOPE_IDS = 556
MAX_OVERNIGHT_MS = 12 * 60 * 60 * 1000
PROTECTED = frozenset(('71bf458f3ea74a4d85ab053399d3ee16', '4f98d86455a148aaa89b0c9a436508f0', '57f5b6834c3f46f7b3006ee20e71193a',
 '7b8d4850e4b24642ae335bcf37263d76', 'a3819663eda44036823a5027575c61dd', 'b9a35e579aed496db9d4a541842921b0',
 'bf1063588e2242adbb21af7614977394', '19dda5409ba04ef68bdecced855fcf9d', '716ef60a67cb4a8f853eec5154610b33'))
OWNER_KEYS = {'profile_id', 'worker_id', 'browser', 'extension_origin', 'job_ids', 'expires_at_ms'}


def hold(reason):
    return dict(task=None, lifecycle_canary_hold=True, claim_admission='hold', wait_seconds=60,
                reason=reason, message='受控运行尚未开放此领取；保留原任务和页面')


def _no_duplicate_keys(pairs):
    row = {}
    for key, value in pairs:
        if key in row:
            raise ValueError('duplicate JSON key')
        row[key] = value
    return row


def _parse(raw):
    return json.loads(raw, object_pairs_hook=_no_duplicate_keys)


def control(data):
    """Fixed local control, source/hash/path bound and shell-independent."""
    try:
        data = Path(data).resolve()
        path = data / 'lifecycle-canary-control.json'
        if path.resolve().parent != data:
            return None
        raw = path.read_bytes()
        row = _parse(raw)
        if (not isinstance(row, dict) or set(row) != {'schema', 'policy_path', 'policy_sha256', 'fence_source_sha256', 'backend_source_sha256'} or
                row['schema'] != 'gpt-canary-claim-control/v1'):
            return None
        source = Path(__file__).resolve()
        if (row['fence_source_sha256'] != hashlib.sha256(source.read_bytes()).hexdigest() or
                row['backend_source_sha256'] != hashlib.sha256((source.parent / 'backend.py').read_bytes()).hexdigest()):
            return None
        policy = Path(row['policy_path'])
        if (not policy.is_absolute() or policy.resolve().parent != (data / 'lifecycle-canary-private').resolve() or
                path.read_bytes() != raw):
            return None
        return policy, row['policy_sha256']
    except (OSError, ValueError, TypeError, KeyError):
        return None


def _valid_owner(row, issued, expires, *, v1=False):
    if not isinstance(row, dict) or set(row) != OWNER_KEYS:
        return False
    ids = row['job_ids']
    return (isinstance(row['profile_id'], str) and 1 <= len(row['profile_id']) <= 128 and
            isinstance(row['worker_id'], str) and re.fullmatch('[A-Za-z0-9_-]{8,64}', row['worker_id']) is not None and
            row['browser'] in ('chrome', 'edge') and
            isinstance(row['extension_origin'], str) and re.fullmatch('chrome-extension://[a-p]{32}', row['extension_origin']) is not None and
            isinstance(ids, list) and (len(ids) == 2 if v1 else 1 <= len(ids) <= MAX_SCOPE_IDS) and
            all(isinstance(value, str) and re.fullmatch('[a-f0-9]{32}', value) is not None and value not in PROTECTED for value in ids) and
            len(set(ids)) == len(ids) and type(row['expires_at_ms']) is int and issued < row['expires_at_ms'] <= expires)


def _owners(policy):
    """Return a validated immutable policy shape, or None. No clock or I/O."""
    if not isinstance(policy, dict):
        return None
    schema = policy.get('schema')
    if schema == 'gpt-canary-claim-policy/v1':
        if set(policy) != OWNER_KEYS | {'schema', 'issued_at_ms'}:
            return None
        issued, expires = policy['issued_at_ms'], policy['expires_at_ms']
        if type(issued) is not int or type(expires) is not int or not 0 < expires - issued <= 7200000:
            return None
        owner = {key: policy[key] for key in OWNER_KEYS}
        if not _valid_owner(owner, issued, expires, v1=True):
            return None
        return schema, issued, expires, [owner]
    if schema != 'gpt-canary-claim-policy/v2' or set(policy) != {'schema', 'issued_at_ms', 'expires_at_ms', 'owners'}:
        return None
    issued, expires, owners = policy['issued_at_ms'], policy['expires_at_ms'], policy['owners']
    if (type(issued) is not int or type(expires) is not int or not 0 < expires - issued <= MAX_OVERNIGHT_MS or
            not isinstance(owners, list) or not 1 <= len(owners) <= MAX_OWNERS):
        return None
    profiles, identities, ids = set(), set(), set()
    for owner in owners:
        if not _valid_owner(owner, issued, expires):
            return None
        identity = owner['browser'], owner['worker_id']
        if owner['profile_id'] in profiles or identity in identities or ids.intersection(owner['job_ids']):
            return None
        profiles.add(owner['profile_id'])
        identities.add(identity)
        ids.update(owner['job_ids'])
    if len(ids) > MAX_SCOPE_IDS:
        return None
    return schema, issued, expires, owners


def claim(data, body, allocator, *, origin=None, policy_path=None, expected_sha256=None, clock=None):
    """Call the original allocator once, only for this authenticated owner scope."""
    clock = clock or (lambda: int(time.time() * 1000))
    fixed = policy_path is None and expected_sha256 is None
    if fixed:
        trusted = control(data)
        if trusted is None:
            return hold('trusted_canary_control_missing_or_invalid')
        policy_path, expected_sha256 = trusted
    if not policy_path or not isinstance(expected_sha256, str) or not re.fullmatch('[a-f0-9]{64}', expected_sha256):
        return hold('trusted_canary_policy_missing')
    try:
        path = Path(policy_path)
        if not path.is_absolute():
            return hold('trusted_canary_policy_invalid')
        raw = path.read_bytes()
        if hashlib.sha256(raw).hexdigest() != expected_sha256:
            return hold('trusted_canary_policy_changed')
        parsed = _owners(_parse(raw))
        if parsed is None:
            return hold('trusted_canary_policy_invalid')
        schema, issued, expires, owners = parsed
        current = clock()
        if type(current) is not int or not issued <= current < expires:
            return hold('trusted_canary_policy_expired_or_clock_invalid')
        if not isinstance(body, dict) or body.get('version') != '0.5.0':
            return hold('worker_build_or_origin_outside_canary')
        owner = next((row for row in owners if body.get('worker_id') == row['worker_id'] and
                      body.get('browser') == row['browser'] and origin == row['extension_origin']), None)
        if owner is None:
            return hold('worker_build_or_origin_outside_canary')
        if current >= owner['expires_at_ms']:
            return hold('trusted_canary_owner_expired')
        ids = owner['job_ids']
        if 'expected_job_id' in body:
            if body['expected_job_id'] not in ids or 'lifecycle_job_ids' in body:
                return hold('expected_job_outside_canary')
        elif body.get('lifecycle_job_ids') != ids:
            return hold('exact_two_id_scope_required' if schema.endswith('/v1') else 'exact_owner_scope_required')
        if path.read_bytes() != raw:
            return hold('trusted_canary_policy_changed')
        # A replacement control during this read cannot authorize the old policy.
        if fixed and control(data) != (path, expected_sha256):
            return hold('trusted_canary_control_changed')
        final_clock = clock()
        if type(final_clock) is not int or not current <= final_clock < min(expires, owner['expires_at_ms']):
            return hold('trusted_canary_policy_expired_or_clock_invalid')
    except (OSError, ValueError, TypeError, KeyError):
        return hold('trusted_canary_policy_unreadable')
    # Business exceptions are unknown outcomes. Never turn them into task:null.
    return allocator(data, body)


def snapshot(data, body, *, origin=None):
    """Facts only. The private popup must present its exact owner job scope."""
    if (not isinstance(body, dict) or set(body) != {'browser', 'worker_id', 'job_ids', 'request_id'} or
            not isinstance(body['request_id'], str) or not re.fullmatch('[A-Za-z0-9_-]{8,128}', body['request_id'])):
        return dict(ok=False, read_only=True, action_authority='none', reason='invalid_canary_snapshot_request')
    response = claim(data, dict(version='0.5.0', browser=body['browser'], worker_id=body['worker_id'], lifecycle_job_ids=body['job_ids']),
                     lambda *_: dict(admitted=True), origin=origin)
    return dict(ok=response.get('admitted') is True, schema='gpt-canary-admission-snapshot/v1', read_only=True,
                action_authority='none', request_id=body['request_id'], worker_id=body['worker_id'], browser=body['browser'],
                job_ids=body['job_ids'], fenced_other_new_claims=response.get('admitted') is True,
                observed_at_utc=datetime.now(timezone.utc).isoformat(), build='gpt-lifecycle-safe-load/v1', reason=response.get('reason'))
