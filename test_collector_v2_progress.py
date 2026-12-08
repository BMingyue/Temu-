"""Collector V2 control-plane state transitions, using isolated storage and a loopback test server."""
import json
import sqlite3
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

import backend
import collector_control as control


class ProgressTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(dir=Path(__file__).parent)
        self.addCleanup(self.directory.cleanup)
        self.data = Path(self.directory.name)
        self.identity = {'client_id': 'browser_001', 'mall_id': '100', 'browser': 'Chrome', 'version': '0.24.0'}

    def bridge(self, **fields):
        return control.bridge(self.data, {**self.identity, **fields})

    def enqueue(self, **fields):
        return control.request(self.data, {'mall_id': '100', 'task_type':'full_sync', **fields})['command_id']

    def read(self):
        return control.read(self.data)

    def test_ads_tasks_and_failed_stage_retries_require_0287(self):
        self.assertEqual(control.TASK_STAGES['full_sync'], ['products','activities','accelerators','flow','ads','orders'])
        for kind, stages in [('ads', ['ads']), ('analytics', ['flow','ads'])]:
            with self.subTest(kind=kind):
                self.assertEqual(control.MIN_VERSION[kind], (0,28,7))
                self.assertEqual(control.TASK_STAGES[kind], stages)
                self.bridge(version='0.28.6', claim=False)
                with self.assertRaisesRegex(ValueError, r'0\.28\.7'):
                    self.enqueue(task_type=kind, stages=['ads'], client_id='browser_001')
                self.assertFalse(control.compatible({'kind':kind, 'stages':['ads']}, '0.24.0'))
        command_id = self.enqueue(task_type='analytics')
        self.assertIsNone(self.bridge(version='0.28.6', claim=True)['command'])
        response = self.bridge(version='0.28.7', claim=True)
        self.assertEqual(response['command']['id'], command_id)
        self.assertEqual([stage['key'] for stage in response['command']['progress_state']['stages']], ['flow','ads'])

    def test_automatic_ads_version_gate_and_scoped_status(self):
        auto = {'enabled':True, 'policy_revision':1, 'ads_error':'推广待登录',
                'ads_finished_at':0, 'ads_retry_at':123, 'flow_error':''}
        arguments = {'claim':True, 'scheduled_stages':['ads'], 'auto_state':auto}
        self.assertIsNone(self.bridge(version='0.28.6', **arguments)['command'])
        result = self.bridge(version='0.28.7', **arguments)
        self.assertEqual(result['command']['kind'], 'ads')
        self.assertEqual(result['command']['stages'], ['ads'])
        self.assertTrue(result['command']['scheduled'])
        self.assertEqual(self.read()['clients']['browser_001']['auto_state'], auto)

    def test_custom_ads_range_claim_and_retry_keep_the_original_dates(self):
        today = datetime.now(timezone(timedelta(hours=8))).date()
        dates = {'start_date': (today - timedelta(days=180)).isoformat(), 'end_date': today.isoformat()}
        command_id = self.enqueue(task_type='ads', **dates)
        self.assertIsNone(self.bridge(version='0.28.6', claim=True)['command'])
        claimed = self.bridge(version='0.28.7', claim=True)['command']
        self.assertEqual(claimed['id'], command_id)
        self.assertEqual({key: claimed[key] for key in dates}, dates)
        self.bridge(version='0.28.7', finished_id=command_id, status='failed', failed_stages=['ads'])
        retried = control.retry(self.data, {'command_id': command_id})
        claimed = self.bridge(version='0.28.7', claim=True)['command']
        self.assertEqual(claimed['id'], retried['command_id'])
        self.assertEqual({key: claimed[key] for key in dates}, dates)

    def test_custom_ads_ranges_reject_bad_dates_without_queueing(self):
        today = datetime.now(timezone(timedelta(hours=8))).date()
        end = today.isoformat()
        for fields in [
            {'start_date': end}, {'end_date': end}, {'start_date': '', 'end_date': end},
            {'start_date': 20261201, 'end_date': end}, {'start_date': '2026-02-30', 'end_date': end},
            {'start_date': today.strftime('%Y%m%d'), 'end_date': end},
            {'start_date': end, 'end_date': (today - timedelta(days=1)).isoformat()},
            {'start_date': (today - timedelta(days=181)).isoformat(), 'end_date': end},
            {'start_date': end, 'end_date': (today + timedelta(days=1)).isoformat()},
        ]:
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                self.enqueue(task_type='ads', **fields)
        self.assertEqual(self.read()['commands'], [])

    def test_progress_and_partial_finish_are_mirrored_once(self):
        command_id = self.enqueue()
        self.assertEqual(self.bridge(claim=True)['command']['id'], command_id)
        initial = self.read()['active_tasks'][0]['progress_state']
        self.assertEqual(set(initial), {
            'percent','stage_index','stage_total','stage_key','stage_label','current','total','unit',
            'items_collected','items_total','elapsed_sec','eta_sec','stages','running_stages','failed_stages','cancel_requested',
        })
        progress = {
            'percent': 37.5, 'stage_key': 'activities','current': 4,'total': 7,'unit':'页',
            'items_collected': 200, 'items_total':349,'elapsed_sec':12,'eta_sec':20,
            'stages':[{'key':'products','status':'finished','summary':'337 个商品','duration_sec':10},
                      {'key':'activities','status':'running','duration_sec':2,'current':4,'total':7,'unit':'页',
                       'items_collected':200,'items_total':349},
                      {'key':'flow','status':'running','duration_sec':3,'current':1,'total':6}],
        }
        self.assertFalse(self.bridge(progress_id=command_id, progress_state=progress)['cancel_requested'])
        state = self.read()
        command = state['commands'][0]
        for record in (state['active_tasks'][0],state['task_runs'][0]):
            self.assertEqual(record['progress_state'], command['progress_state'])
            self.assertEqual(record['command_id'], command_id)
            self.assertEqual(record['progress_state']['stage_index'], 2)
            self.assertEqual(record['progress'], 37.5)
            self.assertEqual(record['progress_state']['running_stages'], ['activities','flow'])
            activity = record['progress_state']['stages'][1]
            self.assertEqual([activity['current'],activity['total'],activity['items_collected'],activity['items_total']], [4,7,200,349])
        self.assertEqual(state['task_summary']['running'], 1)
        self.bridge(finished_id=command_id, status='partial', failed_stages=['activities'],
                    progress_state={'stages':[{'key':'activities','status':'failed','error':'请求超时'},
                                              {'key':'flow','status':'finished'}]})
        self.bridge(finished_id=command_id, status='finished')  # late or duplicated delivery
        state = self.read()
        self.assertEqual(state['active_tasks'], [])
        run, = state['task_runs']
        self.assertEqual(run['status'], 'partial')
        self.assertEqual(run['failed_stages'], ['activities'])
        self.assertEqual(run['progress_state']['running_stages'], [])
        self.assertEqual(run['progress_state']['stages'][1]['error'], '请求超时')
        retried = control.retry(self.data, {'command_id':command_id})
        self.assertNotEqual(retried['command_id'], command_id)
        retry_command = self.bridge(claim=True)['command']
        self.assertEqual(retry_command['stages'], ['activities'])
        self.assertEqual(retry_command['progress_state']['stage_total'], 1)
        self.bridge(finished_id=retry_command['id'], status='finished')
        self.assertEqual(self.read()['task_runs'][0]['progress'], 100)

    def test_scheduled_claim_routes_real_stages_and_queued_manual_work_gets_priority(self):
        schedule = {'claim':True, 'scheduled_stages':['activities'],
                    'auto_state':{'enabled':True,'policy_revision':1}}
        automatic = self.bridge(**schedule)['command']
        self.assertTrue(automatic['scheduled'])
        self.assertEqual(automatic['stages'], ['activities'])
        self.assertEqual(self.read()['active_tasks'][0]['command_id'], automatic['id'])
        manual = self.enqueue(task_type='flow')
        self.assertNotEqual(manual, automatic['id'])
        self.assertIsNone(self.bridge(client_id='browser_002', **schedule)['command'])
        self.bridge(finished_id=automatic['id'], status='finished')
        self.assertEqual(self.bridge(client_id='browser_002', **schedule)['command']['id'], manual)
        self.bridge(client_id='browser_002', finished_id=manual, status='finished')
        self.assertIsNone(self.bridge(client_id='browser_002', **schedule)['command'])
        schedule['scheduled_stages'] = ['products','activities']
        next_run = self.bridge(**schedule)['command']
        self.assertEqual(next_run['stages'], ['products'])
        control.cancel(self.data, {'command_id':next_run['id']})
        self.assertTrue(self.bridge(progress_id=next_run['id'])['cancel_requested'])
        self.bridge(finished_id=next_run['id'], status='cancelled')
        self.assertIsNone(self.bridge(**schedule)['command'])

    def test_order_queue_names_running_stage_for_the_same_shop_only(self):
        identity = {'version': '0.29.1', 'auto_state': {'enabled': True, 'policy_revision': 1}}
        automatic = self.bridge(claim=True, scheduled_stages=['accelerators'], **identity)['command']
        self.bridge(claim=False, progress_id=automatic['id'], progress_state={'stage_key': 'accelerators'}, **identity)
        same_shop = control.request(self.data, {'mall_id': '100', 'task_type': 'orders'})
        other_shop = control.request(self.data, {'mall_id': '200', 'task_type': 'orders'})
        commands = {command['id']: command for command in self.read()['commands']}
        self.assertEqual(same_shop['status'], 'queued')
        self.assertEqual(same_shop['message'], '当前浏览器正在执行「加速器状态」，完成后将自动开始')
        self.assertEqual(commands[same_shop['command_id']]['message'], same_shop['message'])
        self.assertEqual(other_shop['message'], '已请求立即采集，等待同店插件领取')
        self.assertEqual(commands[other_shop['command_id']]['message'], '等待登录这家店的浏览器插件领取采集任务')

    def test_automatic_claim_requires_due_stages_current_policy_and_v2(self):
        schedule = {'claim':True, 'scheduled_stages':['flow'], 'auto_state':{'enabled':True,'policy_revision':1}}
        for patch in ({'scheduled_stages':[]}, {'claim':False}, {'version':'0.23.0'},
                      {'auto_state':{'enabled':True,'policy_revision':0}},
                      {'auto_state':{'enabled':True,'policy_revision':1,'auth_paused':True}},
                      {'auto_state':{'enabled':False,'policy_revision':1}}, {'blocked_reason':'busy'}):
            with self.subTest(patch=patch):
                self.assertIsNone(self.bridge(**{**schedule, **patch})['command'])
        control.set_auto_policy(self.data, {'enabled':False})
        self.assertIsNone(self.bridge(**schedule)['command'])
        self.assertFalse(self.read()['task_runs'])

    def test_online_target_that_changes_shop_releases_waiting_command(self):
        self.bridge()
        command_id = self.enqueue(client_id='browser_001')
        self.assertIsNone(self.bridge(mall_id='200', claim=True)['command'])
        self.assertEqual(self.bridge(client_id='browser_002', claim=True)['command']['id'], command_id)

    def test_cancellation_is_sticky_and_owner_scoped(self):
        queued = self.enqueue()
        self.assertEqual(control.cancel(self.data, {'mall_id':'100'})['status'], 'cancelled')
        self.assertIsNone(self.bridge(claim=True)['command'])
        self.assertEqual(self.read()['task_runs'][0]['id'], queued)
        running = self.enqueue()
        self.bridge(claim=True)
        self.assertEqual(control.cancel(self.data, {'command_id':running})['status'], 'running')
        self.assertFalse(self.bridge(mall_id='200',progress_id=running,finished_id=running)['cancel_requested'])
        self.assertFalse(self.bridge(client_id='browser_002',progress_id=running,finished_id=running)['cancel_requested'])
        reply = self.bridge(progress_id=running,progress_state={'cancel_requested':False})
        self.assertTrue(reply['cancel_requested'])
        self.assertTrue(self.read()['active_tasks'][0]['cancel_requested'])
        self.bridge(finished_id=running,status='cancelled')
        self.assertEqual(self.read()['active_tasks'], [])
        self.assertEqual(self.read()['task_runs'][0]['status'], 'cancelled')

    def test_unknown_failure_retries_original_kind_and_live_duplicate_shares_id(self):
        command_id = self.enqueue()
        self.assertEqual(command_id, self.enqueue())
        self.bridge(claim=True)
        self.bridge(finished_id=command_id,error='浏览器没有返回结果')
        retry = control.retry(self.data, {'command_id':command_id})
        command = self.bridge(claim=True)['command']
        self.assertEqual(command['id'], retry['command_id'])
        self.assertEqual(command['progress_state']['stage_total'], 4)
        self.assertEqual(command['kind'], 'full_sync')

    def test_expiry_releases_only_matching_mall_and_skips_old_extensions(self):
        self.bridge(version='0.21.0')
        state = self.read()
        actor = state['clients']['browser_001']
        actor['at'] = (datetime.now(timezone.utc) - timedelta(seconds=121)).isoformat()
        state['clients']['abandoned'] = {**actor,'at':(datetime.now(timezone.utc)-timedelta(days=8)).isoformat()}
        control.write(self.data, state)
        state = self.read()
        self.assertFalse(state['clients']['browser_001']['online'])
        self.assertNotIn('abandoned', state['clients'])
        for target in ('browser_001','unknown_01'):
            command_id = self.enqueue(client_id=target, stages=['accelerators','flow'])
            self.assertEqual(self.read()['commands'][0]['target_client'], '')
            self.assertIsNone(self.bridge(client_id='browser_002', mall_id='200',claim=True)['command'])
            self.assertIsNone(self.bridge(client_id='browser_002',version='0.23.0',claim=True)['command'])
            self.assertEqual(self.bridge(client_id='browser_002',claim=True)['command']['id'], command_id)
            self.bridge(client_id='browser_002',finished_id=command_id,status='finished')
        self.assertTrue(self.read()['clients']['browser_002']['online'])

    def test_blank_store_name_resolves_only_the_reported_mall(self):
        db = sqlite3.connect(self.data / 'workbench.sqlite3')
        try:
            db.execute('CREATE TABLE collector_shops(mall_id TEXT PRIMARY KEY, name TEXT)')
            db.execute("INSERT INTO collector_shops VALUES ('200', '第二家店')")
            db.commit()
        finally:
            db.close()
        self.bridge(store_name='原有店名')
        self.bridge(store_name='   ')
        self.assertEqual(self.read()['heartbeat']['store_name'],'原有店名')
        self.bridge(mall_id='200',store_name='')
        self.assertEqual(self.read()['clients']['browser_001']['store_name'],'第二家店')
        self.bridge(mall_id='300',store_name='')
        self.assertEqual(self.read()['heartbeat']['store_name'],'')

    def test_bad_stage_is_rejected(self):
        for keys in ([],['unrecognized'],['flow'],'products'):
            with self.subTest(keys=keys), self.assertRaises(ValueError):
                self.enqueue(task_type='product_status', stages=keys)
        self.assertEqual(self.read()['commands'], [])

    def test_local_cancel_and_retry_http_authorization_and_transitions(self):
        server = backend.BoundedThreadingHTTPServer(('127.0.0.1',0), backend.Handler, max_workers=2)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        def post(path, body, *, marker=True, origin='http://127.0.0.1:5173'):
            headers = {'Origin':origin, 'Content-Type':'application/json'}
            if marker:
                headers['X-Workbench'] = 'local'
            request = urllib.request.Request(f'http://127.0.0.1:{server.server_port}/api/collector/{path}',
                                             data=json.dumps(body).encode(), headers=headers)
            with urllib.request.urlopen(request, timeout=3) as response:
                return json.load(response)
        try:
            with patch.object(backend, 'DATA', self.data):
                command_id = post('collect-now', {'mall_id':'100'})['command_id']
                for path in ('cancel','retry'):
                    for kwargs in ({'marker':False},{'origin':'https://untrusted.invalid'}):
                        with self.subTest(path=path, kwargs=kwargs), self.assertRaises(urllib.error.HTTPError) as failure:
                            post(path, {'command_id':command_id}, **kwargs)
                        self.assertEqual(failure.exception.code, 403)
                        failure.exception.close()
                self.assertEqual(post('cancel', {'command_id':command_id})['status'], 'cancelled')
                retry = post('retry', {'command_id':command_id})
                self.assertEqual(retry['status'], 'queued')
                self.assertNotEqual(retry['command_id'],command_id)
        finally:
            server.shutdown()
            server.server_close()
            thread.join(3)

    def test_extension_accelerator_button_requires_pairing_and_keeps_fixed_kind(self):
        token = 'test-accelerator-' + 'x' * 40
        (self.data / 'bridge-token').write_text(token)
        with patch.object(backend, 'DATA', self.data):
            server = backend.BoundedThreadingHTTPServer(('127.0.0.1', 0), backend.Handler, max_workers=2)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                url = f'http://127.0.0.1:{server.server_port}/api/bridge/collector-accelerator-request'
                request = urllib.request.Request(url, data=b'{"mall_id":"100","task_type":"full_sync"}',
                    headers={'Origin':'chrome-extension://' + 'a'*32, 'Content-Type':'application/json'})
                with self.assertRaises(urllib.error.HTTPError) as failure:
                    urllib.request.urlopen(request, timeout=3)
                self.assertEqual(failure.exception.code, 403)
                failure.exception.close()
                request.add_header('Authorization', 'Bearer ' + token)
                with urllib.request.urlopen(request, timeout=3) as response:
                    self.assertEqual(json.load(response)['status'], 'queued')
                self.assertEqual(self.read()['commands'][0]['kind'], 'accelerator_status')
            finally:
                server.shutdown()
                server.server_close()
                thread.join(3)


if __name__ == '__main__':
    unittest.main()
