"""Continuation-only claim branch. Caller must already hold the bridge LOCK."""
import re


def expected_job_claim(data, expected_job_id, browser, worker, session, version, *,
                       read_job, owns, payload, active_phases, workflow_versions,
                       source_edit_versions):
    def unavailable(reason):
        return dict(task=None, expected_job_unavailable=True, reason=reason,
                    message='原任务不可续接；未领取其他任务')

    if not isinstance(expected_job_id, str) or not re.fullmatch(r'[a-f0-9]{32}', expected_job_id):
        return unavailable('invalid_expected_job_id')
    if not isinstance(worker, str) or not worker or not isinstance(session, str) or not session:
        return unavailable('expected_job_owner_unavailable')
    try:
        job = read_job(data, expected_job_id)
        if not isinstance(job, dict) or job.get('id') != expected_job_id:
            return unavailable('expected_job_unavailable')
        if (job.get('runner') != 'chrome_extension' or job.get('batch_phase') not in active_phases or
                job.get('assigned_worker') != worker or not owns(job, browser, worker) or
                job.get('claim_session') != session):
            return unavailable('expected_job_not_owned_active_session')
        if job.get('workflow_mode') == 'single_image_chat_v1' and version not in workflow_versions:
            return unavailable('expected_job_version_unsupported')
        if job.get('workflow_input_mode') == 'single_source_edit' and version not in source_edit_versions:
            return unavailable('expected_job_version_unsupported')
        result = payload(job)
        if not isinstance(result, dict) or not isinstance(result.get('task'), dict) or result['task'].get('job_id') != expected_job_id:
            return unavailable('expected_job_payload_unavailable')
        return result
    except (OSError, ValueError, TypeError, KeyError):
        return unavailable('expected_job_unavailable')
