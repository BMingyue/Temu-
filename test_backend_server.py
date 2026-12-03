import json
import socket
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

import backend


class SnapshotSkcTests(unittest.TestCase):
    def setUp(self):
        root = self.enterContext(TemporaryDirectory())
        self.enterContext(patch.object(backend, 'DATA', Path(root)))
        self.enterContext(patch.object(backend, 'tool_status', return_value={}))
        backend.init()
        self.day = '2026-10-29'

    def seed_product(self, db, shop, skc, site='US', level='SPU'):
        row = {'shop': shop, 'site': site, 'date': self.day, 'product_id': '1001',
               'level': level, 'currency': 'USD'}
        db.execute('INSERT INTO facts VALUES (?,?,?,?,?,?,?,?)',
                   (shop, site, 'USD', level, self.day, '1001', json.dumps(row), 'batch'))
        if level != 'SPU':
            return
        db.execute('INSERT INTO traffic VALUES (?,?,?,?,?,?)',
                   (shop, site, self.day, '1001', json.dumps(row), self.day))
        catalog = {'title': '商品', 'todo': '待核对', 'skc': skc}
        db.execute('INSERT INTO catalog VALUES (?,?,?,?,?)', (shop, site, '1001', json.dumps(catalog), self.day))
        review = {**row, 'title': '复查', 'followup': self.day}
        db.execute('INSERT INTO entries VALUES (?,?,?,?)', (f'{shop}/{site}', 'review', self.day, json.dumps(review)))

    def test_ads_history_route_reads_beijing_date_and_validates_shop(self):
        report = {'date':'2026-12-03', 'response_ok':True, 'values':{'total_roas':{'val':2000}}}
        with backend.connect() as db:
            db.executemany('INSERT INTO collector_payloads VALUES(?,?,?,?)', [
                ('first','2026-12-02T16:00:00+00:00','/api/client/ads/save',json.dumps({'mall_id':'11','reports':[report]})),
                ('other','2026-12-02T17:00:00+00:00','/api/client/ads/save',json.dumps({'mall_id':'22','reports':[]})),
            ])
        server = backend.BoundedThreadingHTTPServer(('127.0.0.1', 0), backend.Handler, max_workers=2)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join, 3)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        url = f'http://127.0.0.1:{server.server_port}/api/collector/ads-history'
        with urllib.request.urlopen(url+'?mall_id=11&day=2026-12-03', timeout=3) as response:
            history = json.load(response)
        self.assertEqual(history['dates'], ['2026-12-03'])
        self.assertEqual(history['snapshots'], [{'id':'first@2026-12-02T16:00:00+00:00',
                        'captured':'2026-12-02T16:00:00+00:00', 'reports':[report]}])
        with self.assertRaises(urllib.error.HTTPError) as raised:
            urllib.request.urlopen(url+'?mall_id=abc', timeout=3)
        self.assertEqual(raised.exception.code, 400)
        raised.exception.close()

    def test_state_and_daily_match_skc_by_shop_and_spu(self):
        with backend.connect() as db:
            self.seed_product(db, '甲店', '10003')
            self.seed_product(db, '甲店', ' 10001 ', site='CA')
            self.seed_product(db, '甲店', '10099', level='SKU')
            self.seed_product(db, '乙店', '20001')
            self.seed_product(db, '重名店', '—')
            self.seed_product(db, '无采集店', '-')
            db.executemany('INSERT INTO collector_shops VALUES (?,?,?)', [
                ('11', '甲店', self.day), ('22', '乙店', self.day),
                ('33', '重名店', self.day), ('44', '重名店', self.day),
            ])
            for mall, product, skc, dataset in [
                ('11', '1001', '10003', 'products'), ('11', '1001', '10002', 'products'),
                ('11', '1001', ' ', 'products'), ('11', '9999', '99991', 'products'),
                ('11', '1001', '99992', 'activities'), ('22', '1001', '20002', 'products'),
                ('33', '1001', '30001', 'products'), ('44', '1001', '40001', 'products'),
            ]:
                payload = json.dumps({'spuId': product, 'skcId': skc})
                db.execute('INSERT INTO collector_records VALUES (?,?,?,?,?)', (dataset, mall, skc, payload, self.day))
        expected = {'甲店': ['10001', '10002', '10003'], '乙店': ['20001', '20002'], '重名店': [], '无采集店': []}
        state = backend.snapshot({})
        for row in state['traffic'] + state['products']:
            self.assertEqual(row['skcIds'], expected[row['shop']] if row['level'] == 'SPU' else [])
        self.assertEqual(len(state['traffic']), 5)
        self.assertEqual(len(state['products']), 6)
        tasks = backend.operations.snapshot(backend.connect)['tasks']
        self.assertEqual({kind: sum(task['kind'] == kind for task in tasks) for kind in ('catalog', 'review')},
                         {'catalog': 5, 'review': 5})
        for task in tasks:
            self.assertEqual(task['skcIds'], expected[task['shop']])

    def test_snapshots_accept_catalog_without_collector_tables(self):
        with backend.connect() as db:
            self.seed_product(db, '历史店', '9001')
            db.execute('DROP TABLE collector_shops')
            db.execute('DROP TABLE collector_records')
        state = backend.snapshot({})
        self.assertEqual(state['traffic'][0]['skcIds'], ['9001'])
        self.assertEqual(state['products'][0]['skcIds'], ['9001'])
        tasks = backend.operations.snapshot(backend.connect)['tasks']
        self.assertEqual([task['skcIds'] for task in tasks], [['9001'], ['9001']])


class BoundedServerTests(unittest.TestCase):
    def make_server(self, workers=1):
        with patch.object(backend.ThreadingHTTPServer, '__init__', return_value=None):
            server = backend.BoundedThreadingHTTPServer(('127.0.0.1', 0), Mock(), max_workers=workers)
        server.shutdown_request = Mock()
        server.handle_error = Mock()
        return server

    def test_saturated_server_returns_503_without_spawning(self):
        server = self.make_server()
        self.assertTrue(server.worker_slots.acquire(blocking=False))
        request = Mock()
        server.process_request(request, ('127.0.0.1', 12345))
        payload = request.sendall.call_args.args[0]
        self.assertIn(b'503 Service Unavailable', payload)
        self.assertIn('本地数据服务繁忙'.encode(), payload)
        server.shutdown_request.assert_called_once_with(request)

    def test_thread_creation_failure_falls_back_inline_and_releases_slot(self):
        server = self.make_server()
        request = Mock()
        with patch.object(backend.ThreadingHTTPServer, 'process_request', side_effect=RuntimeError('can\'t start new thread')):
            server.finish_request = Mock()
            server.process_request(request, ('127.0.0.1', 12345))
        server.finish_request.assert_called_once_with(request, ('127.0.0.1', 12345))
        self.assertTrue(server.worker_slots.acquire(blocking=False), 'worker slot should be released')

    def test_get_exception_still_returns_json_error(self):
        server = backend.BoundedThreadingHTTPServer(
            ('127.0.0.1', 0), backend.Handler, max_workers=2
        )
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with patch.object(backend, 'snapshot', side_effect=RuntimeError('boom')):
                with self.assertRaises(urllib.error.HTTPError) as raised:
                    urllib.request.urlopen(
                        f'http://127.0.0.1:{server.server_port}/api/state',
                        timeout=3,
                    )
                self.assertEqual(raised.exception.code, 500)
                body = json.loads(raised.exception.read().decode('utf-8'))
                self.assertIn('本地读取失败', body['error'])
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=3)


class QualificationLaunchTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(backend, 'DATA', root))
        self.enterContext(patch.object(backend, 'launches', {}))
        self.enterContext(patch.object(backend, 'tool_status', return_value={'available': True}))
        self.popen = self.enterContext(patch.object(backend.subprocess, 'Popen'))
        self.popen.return_value.wait.return_value = 0
        self.popen.return_value.poll.return_value = 0
        self.server = backend.BoundedThreadingHTTPServer(('127.0.0.1', 0), backend.Handler, max_workers=2)
        thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join, 3)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def request(self, payload):
        request = urllib.request.Request(
            f'http://127.0.0.1:{self.server.server_port}/api/launch',
            data=json.dumps(payload).encode(),
            headers={'Content-Type': 'application/json', 'X-Workbench': 'local'},
            method='POST',
        )
        return urllib.request.urlopen(request, timeout=3)

    def test_qualification_launch_passes_supported_values_and_preserves_omission(self):
        for tool in ('qualification', 'compliance_confirmation'):
            for concurrency in (1, 2, 3, None):
                with self.subTest(tool=tool, concurrency=concurrency):
                    payload = {'tool': tool}
                    if concurrency is not None:
                        payload['concurrency'] = concurrency
                    with self.request(payload) as response:
                        self.assertEqual(response.status, 200)
                    folder, script, python = backend.TOOLS[tool]
                    expected = [str(python), str(folder / script)]
                    if concurrency is not None:
                        expected.append(f'--concurrency={concurrency}')
                    self.assertEqual(self.popen.call_args.args[0], expected)

    def test_qualification_launch_rejects_invalid_values_before_starting(self):
        for tool in ('qualification', 'compliance_confirmation'):
            for concurrency in (0, 4, '2', 'two', 2.0, True):
                with self.subTest(tool=tool, concurrency=concurrency):
                    with self.assertRaises(urllib.error.HTTPError) as raised:
                        self.request({'tool': tool, 'concurrency': concurrency})
                    with raised.exception as response:
                        self.assertEqual(response.code, 400)
                        self.assertEqual(json.load(response)['error'], '并发路数仅支持 1 到 3 路')
        self.popen.assert_not_called()


class ExtensionBootstrapTests(unittest.TestCase):
    def start_server(self):
        server = backend.BoundedThreadingHTTPServer(
            ('127.0.0.1', 0), backend.Handler, max_workers=4
        )
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        return server, thread

    def request(self, server, path, *, origin=None, token=None):
        headers = {'Content-Type': 'application/json'}
        if origin:
            headers['Origin'] = origin
        if token:
            headers['Authorization'] = 'Bearer ' + token
        return urllib.request.urlopen(
            urllib.request.Request(
                f'http://127.0.0.1:{server.server_port}{path}',
                data=b'{}', headers=headers, method='POST',
            ), timeout=3,
        )

    def test_extension_origin_can_pair_and_use_returned_token(self):
        with TemporaryDirectory() as root, patch.object(backend, 'DATA', Path(root)):
            token = 'portable-test-token_' + 'x' * 32
            (Path(root) / 'bridge-token').write_text(token, encoding='utf-8')
            server, thread = self.start_server()
            try:
                origin = 'chrome-extension://' + 'a' * 32
                with self.request(server, '/api/bridge/gpt/bootstrap', origin=origin) as response:
                    value = json.loads(response.read().decode('utf-8'))
                    self.assertEqual(value['token'], token)
                    self.assertEqual(value['service'], 'temu-workbench')
                    self.assertEqual(response.headers['Access-Control-Allow-Origin'], origin)
                with self.request(server, '/api/bridge/collector-control', origin=origin, token=value['token']) as response:
                    self.assertEqual(response.status, 200)
                    self.assertIn('pending', json.loads(response.read().decode('utf-8')))
            finally:
                server.shutdown()
                server.server_close()
                thread.join(timeout=3)

    def test_normal_page_and_originless_request_cannot_obtain_token(self):
        with TemporaryDirectory() as root, patch.object(backend, 'DATA', Path(root)):
            (Path(root) / 'bridge-token').write_text('secret_' + 'x' * 32, encoding='utf-8')
            server, thread = self.start_server()
            try:
                for origin in (None, 'https://chatgpt.com'):
                    with self.subTest(origin=origin):
                        with self.assertRaises(urllib.error.HTTPError) as raised:
                            self.request(server, '/api/bridge/gpt/bootstrap', origin=origin)
                        self.assertEqual(raised.exception.code, 403)
                        self.assertNotIn('secret_', raised.exception.read().decode('utf-8'))
            finally:
                server.shutdown()
                server.server_close()
                thread.join(timeout=3)


if __name__ == '__main__':
    unittest.main()
