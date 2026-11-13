"""Temporary synthetic jobs only; no live backend, browser or network."""
import copy
import hashlib
import json
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import gpt_extension_bridge as bridge
import image_jobs
import image_workflows
from test_image_workflows import png


class ClaimReadinessTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.data = Path(self.temp.name) / 'data'
        self.clock = 0.0
        self.timer = patch.object(bridge.time, 'monotonic', lambda: self.clock)
        self.timer.start()
        bridge.CLAIM_READINESS.clear()
        self.body = dict(browser='chrome', worker_id='worker-a',
                         session='worker-a:tab-7', version='0.4.17', draft_present=False)

    def tearDown(self):
        bridge.CLAIM_READINESS.clear()
        self.timer.stop()
        self.temp.cleanup()

    def queued(self, digit='a', browsers=None, workflow=False):
        if workflow:
            reference = Path(self.temp.name) / ('source-' + digit + '.png')
            reference.write_bytes(png(0))
            job = image_jobs.prepare(dict(title='claim-fixture', workflow_id=image_workflows.SWEATER_PRESET,
                                         reference=str(reference), output_folder=str(Path(self.temp.name) / 'output')), self.data)
            job['eligible_browsers'] = browsers or ['chrome']
            bridge._write(self.data, job)
            bridge.enqueue(self.data, job['id'])
            return job['id'], bridge._job_path(self.data, job['id'])
        ident = digit * 32
        folder = self.data / 'image-jobs' / ident
        folder.mkdir(parents=True)
        reference, archive = folder / 'reference.png', folder / 'template.zip'
        reference.write_bytes(png(0)); archive.write_bytes(b'fixture archive')
        stamp = bridge.now()
        job = dict(id=ident, task_no='IMG-FIXTURE', created=stamp, title='fixture',
                   prompt_template='fixture prompt', reference=str(reference), template_archive=str(archive),
                   result_folder=str(folder / 'output'), steps=[dict(number=1, phase='ready')],
                   runner='chrome_extension', batch_phase='queued', queued_at=stamp, logs=[],
                   eligible_browsers=browsers or ['chrome'], status='等待浏览器执行')
        bridge._write(self.data, job)
        return ident, folder / 'job.json'

    def claim(self, **change):
        return bridge.claim(self.data, {**self.body, **change})

    def test_late_foreign_draft_at_126_seconds_resets_without_claiming_or_clearing(self):
        _, path = self.queued()
        before = path.read_bytes()
        self.assertTrue(self.claim()['page_readiness_wait'])
        self.clock = 1.26
        blocked = self.claim(draft_present=True)
        self.assertTrue(blocked['draft_blocked'])
        self.assertEqual(path.read_bytes(), before)
        self.assertFalse(bridge.CLAIM_READINESS)
        self.clock = 1.3
        self.assertTrue(self.claim()['page_readiness_wait'])
        self.clock = 15
        self.assertIsNone(self.claim()['task'])
        self.assertEqual(path.read_bytes(), before)
        self.clock = 16.3
        self.assertIsNotNone(self.claim()['task'])

    def test_two_observations_and_full_15_seconds_are_both_required(self):
        _, path = self.queued()
        before = path.read_bytes()
        self.assertTrue(self.claim()['page_readiness_wait'])
        self.assertTrue(self.claim()['page_readiness_wait'])
        self.clock = 14.999
        self.assertIsNone(self.claim()['task'])
        self.assertEqual(path.read_bytes(), before)
        self.clock = 15
        self.assertIsNotNone(self.claim()['task'])
        self.assertFalse(bridge.CLAIM_READINESS)

    def test_first_observation_at_an_old_clock_still_needs_a_second(self):
        self.queued(); self.clock = 10000
        self.assertTrue(self.claim()['page_readiness_wait'])
        self.clock += 15
        self.assertIsNotNone(self.claim()['task'])

    def test_new_18_client_preserves_the_same_startup_precheck(self):
        _, path = self.queued()
        before = path.read_bytes()
        self.assertTrue(self.claim(version='0.4.18')['page_readiness_wait'])
        self.clock = 14.999
        self.assertIsNone(self.claim(version='0.4.18')['task'])
        self.assertEqual(path.read_bytes(), before)
        self.clock = 15
        self.assertIsNotNone(self.claim(version='0.4.18')['task'])

    def test_new_19_client_preserves_the_same_startup_precheck(self):
        _, path = self.queued()
        before = path.read_bytes()
        self.assertTrue(self.claim(version='0.4.19')['page_readiness_wait'])
        self.clock = 14.999
        self.assertIsNone(self.claim(version='0.4.19')['task'])
        self.assertEqual(path.read_bytes(), before)
        self.clock = 15
        self.assertIsNotNone(self.claim(version='0.4.19')['task'])

    def test_old_clients_and_missing_or_non_boolean_field_keep_existing_behavior(self):
        for change in ({'version': '0.4.16'}, {'draft_present': None}, {'draft_present': 0}, {'missing': True}):
            with self.subTest(change=change), TemporaryDirectory() as directory:
                old = self.data; self.data = Path(directory)
                self.queued()
                body = dict(self.body)
                if change.get('missing'): body.pop('draft_present')
                else: body.update(change)
                self.assertIsNotNone(bridge.claim(self.data, body)['task'])
                self.data = old

    def test_explicit_new_client_without_canonical_source_holds_conservatively(self):
        _, path = self.queued(); before = path.read_bytes()
        for change in ({'worker_id': ''}, {'session': 'unbound-session'}, {'session': 'worker-a:tab--1'},
                       {'session': 'worker-a:tab-01'}, {'session': 'worker-a:tab-2147483648'}):
            with self.subTest(change=change):
                result = self.claim(**change)
                self.assertIsNone(result['task']); self.assertTrue(result['page_readiness_wait'])
                self.assertNotIn('draft_blocked', result)
        self.assertEqual(path.read_bytes(), before)
        self.assertFalse(bridge.CLAIM_READINESS)

    def test_false_with_marker_or_signature_is_not_a_blank_observation(self):
        _, path = self.queued(); before = path.read_bytes()
        for field in ('draft_workflow_marker', 'draft_signature'):
            self.assertTrue(self.claim()['page_readiness_wait'])
            self.clock += 10
            self.assertTrue(self.claim(**{field: 'fixture-owned-or-foreign-proof'})['draft_blocked'])
            self.assertFalse(bridge.CLAIM_READINESS)
        self.assertEqual(path.read_bytes(), before)

    def test_workers_tabs_and_data_roots_cannot_share_blank_age(self):
        self.queued(); self.assertTrue(self.claim()['page_readiness_wait'])
        self.clock = 15
        self.assertTrue(self.claim(session='worker-a:tab-8')['page_readiness_wait'])
        self.assertTrue(self.claim(worker_id='worker-b', session='worker-b:tab-7')['page_readiness_wait'])
        with TemporaryDirectory() as directory:
            old = self.data; self.data = Path(directory)
            self.queued(); self.assertTrue(self.claim()['page_readiness_wait'])
            self.data = old
        self.assertIsNotNone(self.claim()['task'])

    def test_no_work_or_ineligible_work_does_not_arm_or_request_clean_chat(self):
        for draft in (False, True):
            result = self.claim(draft_present=draft)
            self.assertNotIn('draft_blocked', result); self.assertNotIn('page_readiness_wait', result)
        self.queued(browsers=['edge'])
        self.assertNotIn('draft_blocked', self.claim(draft_present=True))
        self.assertNotIn('page_readiness_wait', self.claim())
        self.assertFalse(bridge.CLAIM_READINESS)

    def test_no_longer_eligible_clears_an_armed_session(self):
        _, path = self.queued(); self.claim()
        job = json.loads(path.read_text(encoding='utf-8')); job['eligible_browsers'] = ['edge']
        bridge._write(self.data, job)
        self.clock = 15; self.assertIsNone(self.claim()['task'])
        self.assertFalse(bridge.CLAIM_READINESS)

    def test_cache_ttl_180_boundary_and_clock_reversal_reset_blank_age(self):
        self.queued(); self.claim(); self.clock = 180
        self.assertTrue(self.claim()['page_readiness_wait'])
        self.clock = 179
        self.assertTrue(self.claim()['page_readiness_wait'])
        self.clock = 194
        self.assertIsNotNone(self.claim()['task'])

    def test_two_slow_observations_inside_ttl_can_claim(self):
        self.queued(); self.claim(); self.clock = 60
        self.assertIsNotNone(self.claim()['task'])

    def test_cache_is_bounded_even_with_many_tabs(self):
        self.queued()
        for number in range(bridge.CLAIM_READINESS_LIMIT + 3):
            self.assertIsNone(self.claim(session='worker-a:tab-' + str(number))['task'])
        self.assertEqual(len(bridge.CLAIM_READINESS), bridge.CLAIM_READINESS_LIMIT)

    def test_owned_active_work_does_not_wait_for_blank_or_false_source_fields(self):
        ident, _ = self.queued()
        first = self.claim(version='0.4.16')['task']
        self.assertEqual(first['job_id'], ident)
        resumed = self.claim(draft_present=True, draft_signature='unrelated')['task']
        self.assertEqual(resumed['job_id'], ident)
        self.assertFalse(bridge.CLAIM_READINESS)

    def test_active_work_owned_by_another_tab_clears_old_blank_cache(self):
        _, path = self.queued(); self.claim()
        self.clock = 1
        self.assertIsNotNone(self.claim(version='0.4.16', session='worker-a:tab-8')['task'])
        self.assertIsNone(self.claim()['task']); self.assertFalse(bridge.CLAIM_READINESS)
        job = json.loads(path.read_text(encoding='utf-8')); job.update(batch_phase='paused', runner=None)
        bridge._write(self.data, job); self.queued('b'); self.clock = 16
        self.assertTrue(self.claim()['page_readiness_wait'])

    def test_queued_ready_continuation_with_chat_still_requires_precheck(self):
        _, path = self.queued(workflow=True)
        job = json.loads(path.read_text(encoding='utf-8'))
        job.update(current_step=3, chat_url='https://chatgpt.com/c/original', assigned_browser='chrome', assigned_worker='worker-a')
        reference = Path(job['reference'])
        for step in job['steps'][:2]:
            step.update(phase='saved', output=str(reference), sha256=hashlib.sha256(reference.read_bytes()).hexdigest())
        bridge._write(self.data, job); before = path.read_bytes()
        self.assertTrue(self.claim()['page_readiness_wait']); self.assertEqual(path.read_bytes(), before)
        self.clock = 15
        self.assertEqual(self.claim()['task']['step_number'], 3)

    def test_elapsed_time_without_another_claim_never_modifies_a_job(self):
        _, path = self.queued(); before = path.read_bytes()
        self.claim(); self.clock = 10000
        self.assertEqual(path.read_bytes(), before)

    def test_gap_account_and_circuit_wait_clear_previously_armed_blank_state(self):
        import gpt_unattended
        self.queued()
        for reason in ('gap', 'account', 'circuit'):
            with self.subTest(reason=reason):
                self.claim(); self.assertTrue(bridge.CLAIM_READINESS)
                if reason == 'gap':
                    with patch.object(bridge, '_task_gap_remaining', return_value=300):
                        self.assertIsNone(self.claim()['task'])
                elif reason == 'account':
                    with patch.object(gpt_unattended, 'account', return_value=dict(blocked=True, wait_seconds=30, message='fixture quota')):
                        self.assertTrue(self.claim()['account_blocked'])
                else:
                    with patch.object(bridge, '_generation_circuit', return_value=dict(open=True, wait_seconds=30, consecutive=3)):
                        self.assertTrue(self.claim()['circuit_open'])
                self.assertFalse(bridge.CLAIM_READINESS)

    def test_queued_sent_collection_and_existing_owned_draft_keep_old_path(self):
        for sent in (True, False):
            with self.subTest(sent=sent), TemporaryDirectory() as directory:
                old = self.data; self.data = Path(directory)
                _, path = self.queued(workflow=True)
                job = json.loads(path.read_text(encoding='utf-8'))
                job.update(assigned_browser='chrome', assigned_worker='worker-a')
                if sent:
                    job.update(chat_url='https://chatgpt.com/c/original')
                    job['steps'][0].update(phase='sent', sent_at=bridge.now(), user_message_id='fixture-user')
                    change = {}
                else:
                    marker, prompt = image_workflows.step_prompt(job, job['steps'][0])
                    change = dict(draft_present=True, draft_workflow_marker=marker,
                                  draft_signature=hashlib.sha256(''.join(prompt.split()).encode()).hexdigest())
                bridge._write(self.data, job)
                self.assertIsNotNone(self.claim(**change)['task'])
                self.assertFalse(bridge.CLAIM_READINESS); self.data = old

    def test_claim_log_has_only_numeric_tab_and_version_additions(self):
        _, path = self.queued(); self.claim(); self.clock = 15; self.claim()
        entry = next(e for e in json.loads(path.read_text(encoding='utf-8'))['logs'] if e['event']=='claimed')
        self.assertEqual(entry['details'], dict(browser='chrome', worker_id='worker-a', extension_version='0.4.17', tab_id=7))
        self.assertNotIn(self.body['session'], json.dumps(entry))


class ForeignDraftCircuitTests(unittest.TestCase):
    def terminal(self):
        stamp = datetime.fromtimestamp(time.time()-2, timezone.utc).isoformat()
        return dict(workflow_mode='single_image_chat_v1', assigned_browser='chrome', assigned_worker='worker-a',
                    batch_phase='needs_review', failed_at=stamp, failure_reason='workflow_attachment_not_ready',
                    error='准备上传时输入框已有其他草稿，已停止上传', current_step=3,
                    sent_at=stamp, send_started_at=stamp,
                    steps=[dict(number=1, phase='saved'), dict(number=2, phase='saved'),
                           dict(number=3, phase='ready', step_token='current-token')],
                    logs=[dict(event='sending', details=dict(step=1)), dict(event='sent', details=dict(step=2))])

    def test_fixed_unsent_foreign_draft_is_excluded_without_mutating_history(self):
        jobs = [self.terminal() for _ in range(3)]; before = copy.deepcopy(jobs)
        self.assertEqual(bridge._generation_circuit(jobs, 'chrome', 'worker-a')['consecutive'], 0)
        self.assertEqual(jobs, before)

    def test_true_attachment_response_and_near_match_messages_still_count(self):
        for change in ({'error': '准备上传时输入框已有其他草稿，已停止上传。'},
                       {'error': '当前输入框已有附件，已停止重新选择文件'},
                       {'failure_reason': 'workflow_response_timeout'}, {'workflow_mode': 'other'}):
            jobs = [{**self.terminal(), **change} for _ in range(3)]
            self.assertTrue(bridge._generation_circuit(jobs, 'chrome', 'worker-a')['open'])

    def test_all_current_send_fields_and_phases_prevent_exclusion(self):
        for field in ('send_started_at', 'sent_at', 'user_message_id'):
            job = self.terminal(); job['steps'][2][field] = 'known-send'
            self.assertFalse(bridge._unmatched_presend_draft(job), field)
        for phase in ('sending', 'sent', 'saved'):
            job = self.terminal(); job['steps'][2]['phase'] = phase
            self.assertFalse(bridge._unmatched_presend_draft(job), phase)

    def test_corresponding_or_unknown_send_logs_prevent_exclusion(self):
        for details in ({'step': 3}, {'step': '3'}, {}, {'step': 0}, {'step': 'unknown'},
                        {'step_token': 'current-token'}, {'step': 1, 'step_token': 'current-token'}):
            for event in ('sending', 'sent', 'send_pending', 'attachment_repair_sending', 'workflow_sending', 'workflow_sent'):
                job = self.terminal(); job['logs'].append(dict(event=event, details=details))
                self.assertFalse(bridge._unmatched_presend_draft(job), (event, details))

    def test_known_other_step_or_other_attempt_send_does_not_implicate_current_token(self):
        job = self.terminal(); job['logs'].append(dict(event='sending', details=dict(step=3, step_token='older-token')))
        self.assertTrue(bridge._unmatched_presend_draft(job))

    def test_malformed_current_step_or_missing_token_is_not_excluded(self):
        for current in (None, 0, 4, '3', True):
            job = self.terminal(); job['current_step'] = current
            self.assertFalse(bridge._unmatched_presend_draft(job))
        for change in ({'number': True}, {'number': 2}, {'step_token': ''}, {'step_token': None}):
            job = self.terminal(); job['steps'][2].update(change)
            self.assertFalse(bridge._unmatched_presend_draft(job))

    def test_first_step_job_send_evidence_remains_protected(self):
        job = self.terminal(); job['current_step'] = 1
        job['steps'][0] = dict(number=1, phase='ready', step_token='first')
        self.assertFalse(bridge._unmatched_presend_draft(job))

    def test_real_errors_still_open_circuit_around_excluded_draft(self):
        failures = []
        for _ in range(3):
            job = self.terminal(); job['error'] = '2 个附件未在发送框中稳定挂载，已停止发送'; failures.append(job)
        state = bridge._generation_circuit([self.terminal(), *failures], 'chrome', 'worker-a')
        self.assertTrue(state['open']); self.assertEqual(state['consecutive'], 3)


if __name__ == '__main__':
    unittest.main()
