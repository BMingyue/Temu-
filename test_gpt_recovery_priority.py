"""Synthetic temporary workflows only; no browser, backend or network."""
import copy
import hashlib
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import gpt_extension_bridge as bridge
import gpt_unattended as policy
import image_jobs
import image_workflows as flow
from test_image_workflows import png


class RecoveryPriorityTests(unittest.TestCase):
    def setUp(self):
        self.temp=TemporaryDirectory();self.root=Path(self.temp.name);self.data=self.root/'data'
        self.ref=self.root/'reference.png';self.ref.write_bytes(png(0))
        bridge.CLAIM_READINESS.clear()

    def tearDown(self):
        bridge.CLAIM_READINESS.clear();self.temp.cleanup()

    def prepare(self, *, queued=False, single=False):
        job=image_jobs.prepare(dict(title='priority-fixture',workflow_id=flow.SWEATER_PRESET,
            reference=str(self.ref),output_folder=str(self.root/'out')),self.data)
        job.update(eligible_browsers=['chrome'],preferred_browser='chrome')
        if single:
            job.update(workflow_input_mode='single_source_edit',expected_count=1,steps=job['steps'][:1])
        bridge._write(self.data,job);bridge.enqueue(self.data,job['id'],browsers=['chrome'])
        job=bridge._read(self.data,job['id'])
        if queued:
            job['queued_at']='2000-01-01T00:00:00+00:00';bridge._write(self.data,job)
        else:policy.isolate(self.data,job,'fixture unsent upload','fixture_attachment')
        return job['id']

    def claim(self, worker='one', **changes):
        return bridge.claim(self.data,{**dict(browser='chrome',worker_id=worker,session=worker+':tab-1',
            version='0.4.19',draft_present=False),**changes})

    def recover(self, ids, **change):
        return bridge.unattended_action(self.data,dict(action='recover-skipped',ids=ids,browsers=['chrome'],**change))

    def test_two_selected_initial_tasks_precede_goose_once_without_pausing_it(self):
        goose=self.prepare(queued=True,single=True);a=self.prepare();b=self.prepare()
        original=bridge._job_path(self.data,goose).read_bytes()
        inputs={path:hashlib.sha256(Path(path).read_bytes()).hexdigest()
                for ident in (a,b) for path in [bridge._read(self.data,ident)['reference'],
                    *(s['template'] for s in bridge._read(self.data,ident)['steps'])]}
        result=self.recover([a,b],prioritize=True)
        self.assertEqual(result,dict(ok=True,queued=[a,b],protected=[]))
        with patch.object(bridge,'_claim_page_wait',return_value=None):
            self.assertEqual(self.claim()['task']['job_id'],a)
            self.assertEqual(self.claim('two')['task']['job_id'],b)
        self.assertEqual(bridge._job_path(self.data,goose).read_bytes(),original)
        for ident in (a,b):
            job=bridge._read(self.data,ident)
            self.assertNotIn('priority_recovery_at',job)
            self.assertTrue(any(e['event']=='recovery_prioritized' for e in job['logs']))
            claim=next(e for e in job['logs'] if e['event']=='claimed')
            self.assertTrue(claim['details']['priority_recovery_at'])
            self.assertTrue(all(s['phase']=='ready' and not s.get('output') for s in job['steps']))
        for path,digest in inputs.items():self.assertEqual(hashlib.sha256(Path(path).read_bytes()).hexdigest(),digest)

    def test_default_and_false_keep_old_queue_order_and_log_shape(self):
        for explicit in (False,True):
            with self.subTest(explicit=explicit),TemporaryDirectory() as temp:
                old=self.data;self.data=Path(temp)/'data'
                goose=self.prepare(queued=True,single=True);target=self.prepare()
                self.recover([target],**({'prioritize':False} if explicit else {}))
                self.assertNotIn('priority_recovery_at',bridge._read(self.data,target))
                with patch.object(bridge,'_claim_page_wait',return_value=None):task=self.claim()['task']
                self.assertEqual(task['job_id'],goose)
                claim=next(e for e in bridge._read(self.data,goose)['logs'] if e['event']=='claimed')
                self.assertNotIn('priority_recovery_at',claim['details']);self.data=old

    def test_non_boolean_flag_rejected_before_any_mutation(self):
        ident=self.prepare();path=bridge._job_path(self.data,ident);before=path.read_bytes()
        for value in (None,0,1,'true',[],{}):
            with self.subTest(value=value),self.assertRaises(ValueError):self.recover([ident],prioritize=value)
            self.assertEqual(path.read_bytes(),before)

    def test_ready_with_send_chat_history_or_future_evidence_stays_byte_identical(self):
        ident=self.prepare();original=bridge._read(self.data,ident);path=bridge._job_path(self.data,ident)
        changes=[]
        for field in ('send_started_at','sent_at','user_message_id'):
            changes.append(lambda j,k=field:j.update({k:'evidence'}))
            changes.append(lambda j,k=field:j['steps'][0].update({k:'evidence'}))
            changes.append(lambda j,k=field:j['steps'][4].update({k:'evidence'}))
        for event in ('sending','sent','workflow_sending','workflow_sent','send_pending','attachment_repair_sending',
                      'downloaded','downloaded_bytes','workflow_downloaded','workflow_downloaded_bytes',
                      'completed','workflow_completed','saved','workflow_saved'):
            changes.append(lambda j,e=event:j['logs'].append(dict(event=e,details={})))
        changes += [lambda j:j.update(chat_url='https://chatgpt.com/c/old'),
                    lambda j:j.update(chat_history=[dict(chat_url='https://chatgpt.com/c/old')]),
                    lambda j:j.update(current_step=2),lambda j:j['steps'][2].update(phase='sent')]
        for change in changes:
            candidate=copy.deepcopy(original);change(candidate);bridge._write(self.data,candidate);before=path.read_bytes()
            self.assertEqual(self.recover([ident],prioritize=True),dict(ok=True,queued=[],protected=[ident]))
            self.assertEqual(path.read_bytes(),before)

    def test_missing_or_contradictory_initial_structure_is_protected(self):
        ident=self.prepare();original=bridge._read(self.data,ident);path=bridge._job_path(self.data,ident)
        changes=[lambda j:j.pop('current_step'),lambda j:j.update(current_step=True),
                 lambda j:j.update(expected_count=4),lambda j:j.pop('logs'),
                 lambda j:j.update(logs=[{}]),lambda j:j['steps'][0].pop('step_token'),
                 lambda j:j['steps'][0].update(number=True),lambda j:j.update(steps=[]),
                 lambda j:j.update(chat_url=False),lambda j:j.update(chat_history={}),
                 lambda j:j.update(chat_history=None),
                 lambda j:j['steps'][4].update(output='saved.png',sha256='digest')]
        for change in changes:
            candidate=copy.deepcopy(original);change(candidate);bridge._write(self.data,candidate);before=path.read_bytes()
            self.assertEqual(self.recover([ident],prioritize=True)['protected'],[ident])
            self.assertEqual(path.read_bytes(),before)

    def test_priority_does_not_preempt_active_or_bypass_draft_precheck(self):
        active=self.prepare(queued=True,single=True)
        with patch.object(bridge,'_claim_page_wait',return_value=None):self.claim()
        target=self.prepare();self.recover([target],prioritize=True)
        self.assertEqual(self.claim()['task']['job_id'],active)
        self.assertIn('priority_recovery_at',bridge._read(self.data,target))
        blocked=self.claim('two',draft_present=True)
        self.assertTrue(blocked['draft_blocked'])
        self.assertIn('priority_recovery_at',bridge._read(self.data,target))
        waiting=self.claim('two');self.assertTrue(waiting['page_readiness_wait'])
        self.assertIn('priority_recovery_at',bridge._read(self.data,target))

    def test_priority_respects_quota_and_circuit_without_consuming_marker(self):
        target=self.prepare();self.recover([target],prioritize=True)
        for protection in ('quota','circuit'):
            if protection=='quota':
                context=patch.object(policy,'account',return_value=dict(blocked=True,wait_seconds=20,message='quota'))
            else:context=patch.object(bridge,'_generation_circuit',return_value=dict(open=True,wait_seconds=20,consecutive=3))
            with context:self.assertIsNone(self.claim()['task'])
            self.assertIn('priority_recovery_at',bridge._read(self.data,target))

    def test_existing_quota_handoff_is_not_given_priority_or_its_history_erased(self):
        target=self.prepare();job=bridge._read(self.data,target)
        job.update(assigned_browser='chrome',assigned_worker='old-worker');bridge._write(self.data,job)
        with patch.object(policy,'account',return_value=dict(blocked=True)):
            self.assertEqual(self.recover([target],prioritize=True)['queued'],[target])
        after=bridge._read(self.data,target)
        self.assertNotIn('priority_recovery_at',after)
        self.assertEqual(after['chat_history'][0]['reason'],'image_quota')
        self.assertTrue(any(e['event']=='quota_handoff' for e in after['logs']))


if __name__=='__main__':unittest.main()
