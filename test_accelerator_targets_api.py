import json
import threading
import unittest
import urllib.error
import urllib.request
from unittest.mock import patch

import backend


class AcceleratorTargetsApiTests(unittest.TestCase):
    def test_traffic_plan_route_reads_only_an_explicit_mall_and_rejects_invalid_scope(self):
        with backend.BoundedThreadingHTTPServer(('127.0.0.1', 0), backend.Handler, max_workers=2) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            base = f'http://127.0.0.1:{server.server_port}/api/features/traffic-accelerator-plan'
            try:
                with patch.object(backend.product_operations, 'traffic_accelerator_plan',
                                  wraps=backend.product_operations.traffic_accelerator_plan) as plan:
                    for query in ('', '?mall_id=', '?mall_id=invalid', '?mall_id=123&mall_id=999'):
                        with self.subTest(query=query), self.assertRaises(urllib.error.HTTPError) as rejected:
                            urllib.request.urlopen(base + query, timeout=3)
                        self.assertEqual(rejected.exception.code, 400)
                    self.assertEqual(plan.call_count, 2)  # Blank and malformed single values reach state validation.
                with patch.object(backend.product_operations, 'traffic_accelerator_plan',
                                  return_value={'success': True, 'mallId': '123', 'products': {}}) as plan:
                    with urllib.request.urlopen(base + '?mall_id=123', timeout=3) as response:
                        self.assertEqual(json.loads(response.read())['mallId'], '123')
                    plan.assert_called_once_with(backend.connect, '123')
            finally:
                server.shutdown()
                thread.join(timeout=3)

    def test_read_only_get_uses_validated_product_targets_and_returns_errors(self):
        server = backend.BoundedThreadingHTTPServer(('127.0.0.1', 0), backend.Handler, max_workers=2)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        url = f'http://127.0.0.1:{server.server_port}/api/features/product-status/accelerator-targets?mall_id=123'
        value = {'success': True, 'mallId': '123', 'spuIds': ['100001'],
                 'catalogCaptured': '2026-10-28T08:23:32+00:00', 'targetHash': 'a'*64, 'complete': True}
        try:
            with patch.object(backend.product_operations, 'accelerator_targets', return_value=value) as targets:
                with urllib.request.urlopen(url, timeout=3) as response:
                    self.assertEqual(json.loads(response.read()), value)
                targets.assert_called_once_with(backend.connect, '123')
            with patch.object(backend.product_operations, 'accelerator_targets', side_effect=ValueError('快照已过期')):
                with self.assertRaises(urllib.error.HTTPError) as raised:
                    urllib.request.urlopen(url, timeout=3)
                self.assertEqual(raised.exception.code, 400)
                self.assertEqual(json.loads(raised.exception.read()), {'error': '快照已过期'})
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=3)


if __name__ == '__main__':
    unittest.main()
