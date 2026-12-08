import tempfile
import unittest
from pathlib import Path

import collector_control


class CollectorControlIsolationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.data = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def client(self, client_id, mall_id, browser):
        return {'client_id': client_id, 'mall_id': mall_id, 'browser': browser,
                'store_name': 'shop-' + mall_id[-2:], 'version': '0.15.0', 'claim': True}

    def test_each_browser_only_claims_its_own_store(self):
        collector_control.request(self.data, {'mall_id': '10001'})
        collector_control.request(self.data, {'mall_id': '20002'})
        edge = collector_control.bridge(self.data, self.client('edgeclient01', '20002', 'Edge'))
        chrome = collector_control.bridge(self.data, self.client('chromeclient1', '10001', 'Chrome'))
        self.assertEqual(edge['command']['mall_id'], '20002')
        self.assertEqual(chrome['command']['mall_id'], '10001')
        self.assertNotEqual(edge['command']['claimed_by'], chrome['command']['claimed_by'])

    def test_product_status_requires_new_client_and_correct_store(self):
        old=self.client('chromeclient1', '10001', 'Chrome')
        collector_control.request(self.data, {'mall_id':'10001','task_type':'product_status'})
        self.assertIsNone(collector_control.bridge(self.data, old)['command'])
        new={**old,'version':'0.19.2'}
        self.assertIsNone(collector_control.bridge(self.data,{**new,'mall_id':'20002'})['command'])
        claimed=collector_control.bridge(self.data,new)['command']
        self.assertEqual(claimed['kind'],'product_status')
        self.assertEqual(claimed['mall_id'],'10001')

    def test_explicit_old_product_client_gets_reload_message(self):
        collector_control.bridge(self.data,self.client('chromeclient1','10001','Chrome'))
        with self.assertRaisesRegex(ValueError,'0.19.2'):
            collector_control.request(self.data,{'mall_id':'10001','client_id':'chromeclient1','task_type':'product_status'})

    def test_buggy_product_client_is_rejected_until_fix_is_loaded(self):
        client={**self.client('chromeclient1','10001','Chrome'),'version':'0.19.0'}
        collector_control.bridge(self.data,client)
        with self.assertRaisesRegex(ValueError,'0.19.2'):
            collector_control.request(self.data,{'mall_id':'10001','client_id':'chromeclient1','task_type':'product_status'})

    def test_blocked_queue_and_progress_are_visible_only_for_matching_client(self):
        client={**self.client('chromeclient1','10001','Chrome'),'version':'0.19.2'}
        collector_control.request(self.data,{'mall_id':'10001','client_id':'chromeclient1','task_type':'product_status'})
        collector_control.bridge(self.data,{**client,'claim':False,'blocked_reason':'手动采集仍在运行'})
        self.assertEqual(collector_control.read(self.data)['commands'][0]['message'],'手动采集仍在运行')
        command=collector_control.bridge(self.data,client)['command']
        collector_control.bridge(self.data,{**client,'claim':False,'progress_id':command['id'],'message':'正在采集报名记录'})
        self.assertEqual(collector_control.read(self.data)['commands'][0]['message'],'正在采集报名记录')
        collector_control.bridge(self.data,{**client,'client_id':'otherclient1','claim':False,'progress_id':command['id'],'message':'错误进度'})
        self.assertEqual(collector_control.read(self.data)['commands'][0]['message'],'正在采集报名记录')

    def test_auto_product_error_is_retained_separately_from_generic_flow_message(self):
        client={**self.client('chromeclient1','10001','Chrome'),'version':'0.19.2','claim':False,
                'message':'自动更新已开启，等待下一轮','auto_state':{'enabled':True,'product_error':'页面未就绪','product_retry_at':12345}}
        collector_control.bridge(self.data,client)
        saved=collector_control.read(self.data)['clients']['chromeclient1']
        self.assertEqual(saved['auto_state']['product_error'],'页面未就绪')
        self.assertEqual(saved['auto_state']['product_retry_at'],12345)

    def test_sidebar_diagnostics_are_retained_without_adding_arbitrary_fields(self):
        client={**self.client('chromeclient1','10001','Chrome'),'claim':False,
                'auto_state':{'sidebar_checked_at':123,'sidebar_error':'menu timeout',
                              'sidebar_probe':'{}','unexpected':'do not retain'}}
        collector_control.bridge(self.data,client)
        saved=collector_control.read(self.data)['clients']['chromeclient1']['auto_state']
        self.assertEqual(saved['sidebar_checked_at'],123)
        self.assertEqual(saved['sidebar_error'],'menu timeout')
        self.assertNotIn('unexpected',saved)

    def test_auth_pause_is_retained_and_does_not_claim_a_queued_command(self):
        client = {**self.client('chromeclient1', '10001', 'Chrome'), 'claim': False}
        auth_state = {'auth_paused': True, 'auth_paused_at': 123456, 'auth_reason': 'Temu 登录已失效'}
        requested = collector_control.request(self.data, {'mall_id': '10001', 'client_id': 'chromeclient1'})
        response = collector_control.bridge(self.data, {**client, 'auto_state': auth_state})
        self.assertIsNone(response['command'])
        self.assertTrue(response['pending'])
        self.assertEqual(collector_control.read(self.data)['clients']['chromeclient1']['auto_state'], auth_state)

        recovered = {'auth_paused': False, 'auth_paused_at': 0, 'auth_reason': ''}
        response = collector_control.bridge(self.data, {**client, 'claim': True, 'auto_state': recovered})
        self.assertEqual(response['command']['id'], requested['command_id'])
        self.assertEqual(collector_control.read(self.data)['clients']['chromeclient1']['auto_state'], recovered)

    def test_accelerator_requires_02010_and_only_matching_shop_claims(self):
        old={**self.client('chromeclient1','10001','Chrome'),'version':'0.20.8'}
        collector_control.bridge(self.data,old)
        with self.assertRaisesRegex(ValueError,'0.20.10'):
            collector_control.request(self.data,{'mall_id':'10001','client_id':'chromeclient1','task_type':'accelerator_status'})
        collector_control.request(self.data,{'mall_id':'10001','task_type':'accelerator_status'})
        self.assertIsNone(collector_control.bridge(self.data,old)['command'])
        self.assertIsNone(collector_control.bridge(self.data,{**old,'version':'0.20.10','mall_id':'20002'})['command'])
        command=collector_control.bridge(self.data,{**old,'version':'0.20.10'})['command']
        self.assertEqual(command['kind'],'accelerator_status')
        self.assertEqual(command['mall_id'],'10001')

    def test_accelerator_error_is_independent_from_product_success(self):
        client={**self.client('chromeclient1','10001','Chrome'),'version':'0.19.3','claim':False,
                'auto_state':{'product_error':'','accelerator_error':'翻页未变化','accelerator_retry_at':123}}
        collector_control.bridge(self.data,client)
        saved=collector_control.read(self.data)['clients']['chromeclient1']['auto_state']
        self.assertEqual(saved['product_error'],'')
        self.assertEqual(saved['accelerator_error'],'翻页未变化')
        self.assertEqual(saved['accelerator_retry_at'],123)

    def test_pending_signal_is_scoped_and_clears_after_finish(self):
        client={**self.client('chromeclient1','10001','Chrome'),'version':'0.20.10'}
        # An explicitly targeted online browser keeps its exclusive claim.
        collector_control.bridge(self.data, {**client, 'claim': False})
        requested=collector_control.request(self.data,{'mall_id':'10001','client_id':'chromeclient1','task_type':'accelerator_status'})
        self.assertTrue(requested['command_id'])
        self.assertTrue(collector_control.bridge(self.data,{**client,'claim':False})['pending'])
        self.assertFalse(collector_control.bridge(self.data,{**client,'client_id':'otherclient1','claim':False})['pending'])
        self.assertFalse(collector_control.bridge(self.data,{**client,'mall_id':'20002','claim':False})['pending'])
        claimed=collector_control.bridge(self.data,client)
        self.assertEqual(claimed['command']['id'],requested['command_id'])
        self.assertTrue(claimed['pending'])
        finished=collector_control.bridge(self.data,{**client,'claim':False,'finished_id':requested['command_id'],'message':'已完成'})
        self.assertFalse(finished['pending'])

    def test_same_store_cannot_queue_duplicate_but_other_store_can(self):
        collector_control.request(self.data, {'mall_id': '10001'})
        duplicate = collector_control.request(self.data, {'mall_id': '10001'})
        other = collector_control.request(self.data, {'mall_id': '20002'})
        self.assertIn('这家店已有', duplicate['message'])
        self.assertIn('已请求立即采集', other['message'])

    def test_wrong_browser_cannot_finish_another_claim(self):
        collector_control.request(self.data, {'mall_id': '10001'})
        command = collector_control.bridge(self.data, self.client('chromeclient1', '10001', 'Chrome'))['command']
        collector_control.bridge(self.data, {**self.client('edgeclient01', '20002', 'Edge'), 'claim': False,
                                             'finished_id': command['id'], 'message': 'wrong'})
        state = collector_control.read(self.data)
        self.assertEqual(state['commands'][0]['status'], 'running')

    def test_restart_recovers_null_filled_control_file_without_a_backup(self):
        path = self.data / 'collector-control.json'
        damaged = bytes(45030)
        path.write_bytes(damaged)
        self.assertEqual(collector_control.read(self.data)['commands'], [])
        evidence, = self.data.glob('collector-control.corrupt-*.json')
        self.assertEqual(evidence.read_bytes(), damaged)
        request = collector_control.request(self.data, {'mall_id': '10001'})
        self.assertEqual(collector_control.read(self.data)['commands'][0]['id'], request['command_id'])

    def test_backup_cannot_reissue_previously_claimed_command(self):
        request = collector_control.request(self.data, {'mall_id': '10001'})
        client = self.client('chromeclient1', '10001', 'Chrome')
        self.assertEqual(collector_control.bridge(self.data, client)['command']['id'], request['command_id'])
        (self.data / 'collector-control.json').write_bytes(b'')
        self.assertIsNone(collector_control.bridge(self.data, client)['command'])
        command, = collector_control.read(self.data)['commands']
        self.assertEqual((command['id'], command['status']), (request['command_id'], 'failed'))

    def test_auto_policy_and_full_sync_command_lifecycle(self):
        updated = collector_control.set_auto_policy(self.data, {
            'client_id': 'chromeclient1',
            'mall_id': '10001',
            'enabled': True,
            'interval_minutes': 30,
            'silent_mode': True,
        })
        self.assertTrue(updated['ok'])
        self.assertEqual(updated['policy']['interval_minutes'], 30)
        client = {**self.client('chromeclient1', '10001', 'Chrome'), 'version': '0.21.0'}
        bridged = collector_control.bridge(self.data, {**client, 'claim': False})
        self.assertEqual(bridged['auto_policy']['interval_minutes'], 30)
        self.assertTrue(bridged['auto_policy']['enabled'])
        req = collector_control.request(self.data, {'mall_id': '10001', 'client_id': 'chromeclient1', 'task_type': 'full_sync'})
        self.assertTrue(req['command_id'])
        claimed = collector_control.bridge(self.data, client)['command']
        self.assertEqual(claimed['kind'], 'full_sync')
        self.assertEqual(claimed['stages'], ['products','activities','accelerators','flow'])
        self.assertEqual(claimed['progress_state']['stage_total'], 4)
        self.assertIn('0.31.0', claimed['message'])

    def test_new_full_sync_has_six_stages_and_can_retry_only_ads(self):
        client = {**self.client('chromeclient1', '10001', 'Chrome'), 'version':'0.31.0'}
        request = collector_control.request(self.data, {'mall_id':'10001', 'task_type':'full_sync'})
        claimed = collector_control.bridge(self.data, client)['command']
        self.assertEqual(claimed['id'], request['command_id'])
        self.assertEqual(claimed['stages'], ['products','activities','accelerators','flow','ads','orders'])
        self.assertEqual(claimed['progress_state']['stage_total'], 6)
        collector_control.bridge(self.data, {**client, 'claim':False, 'finished_id':claimed['id'],
                                              'status':'partial', 'failed_stages':['ads']})
        retry = collector_control.retry(self.data, {'command_id':claimed['id']})
        self.assertIsNone(collector_control.bridge(self.data, {**client, 'version':'0.30.1'})['command'])
        claimed_retry = collector_control.bridge(self.data, client)['command']
        self.assertEqual(claimed_retry['id'], retry['command_id'])
        self.assertEqual(claimed_retry['stages'], ['ads'])

    def test_new_client_can_claim_pending_legacy_target_at_full_capability(self):
        client = {**self.client('chromeclient1', '10001', 'Chrome'), 'version':'0.30.1'}
        collector_control.bridge(self.data, {**client, 'claim':False})
        collector_control.request(self.data, {**client, 'task_type':'full_sync'})
        claimed = collector_control.bridge(self.data, {**client, 'version':'0.31.0'})['command']
        self.assertEqual(claimed['stages'], ['products','activities','accelerators','flow','ads','orders'])


if __name__ == '__main__':
    unittest.main()
