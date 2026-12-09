import json
import unittest
import zipfile
from pathlib import Path


ROOT = Path(__file__).resolve().parent
RELEASE = ROOT / 'release'
VERSION = json.loads((ROOT / 'browser_extension/manifest.json').read_text(encoding='utf-8'))['version']
WARNING_TEXT = '当前价格低于店铺预设'


class ExtensionPackageTests(unittest.TestCase):
    def test_0310_packages_keep_the_collector_bridges_in_their_own_worlds(self):
        source = ROOT / 'browser_extension'
        self.assertGreaterEqual(tuple(map(int, VERSION.split('.'))), (0, 31, 0))
        for browser, suffix in [('chrome', 'zip'), ('edge', 'zip'), ('firefox', 'xpi')]:
            with self.subTest(browser=browser), zipfile.ZipFile(
                    RELEASE / f'Temu-data-collector-{browser}-{VERSION}.{suffix}') as archive:
                self.assertIsNone(archive.testzip())
                manifest = json.loads(archive.read('manifest.json'))
                self.assertEqual(manifest['version'], VERSION)
                main = next(entry for entry in manifest['content_scripts'] if 'page-bridge.js' in entry['js'])
                panel = next(entry for entry in manifest['content_scripts'] if 'sidepanel.js' in entry['js'])
                local_web = next(entry for entry in manifest['content_scripts'] if 'workbench-web-bridge.js' in entry['js'])
                self.assertEqual(main['world'], 'MAIN')
                self.assertEqual(main['run_at'], 'document_start')
                self.assertEqual(panel.get('world', 'ISOLATED'), 'ISOLATED')
                self.assertIn('collector.css', panel['css'])
                self.assertEqual(local_web['matches'], ['http://127.0.0.1:5173/*'])
                traffic = [entry for entry in manifest['content_scripts'] if 'traffic/identity-reader.js' in entry['js']]
                self.assertEqual(traffic, [{
                    'matches': ['https://agentseller-us.temu.com/*'],
                    'js': ['traffic/identity-reader.js'],
                    'run_at': 'document_start',
                    'world': 'MAIN',
                }])
                for name in ('collector.css', 'flow-gallery.js', 'promotion-audit.js', 'enter-query.js',
                             'quick-nav.js', 'image-hover-download.js', 'popup.js'):
                    self.assertEqual(archive.read(name), (source / name).read_bytes())

    def test_price_review_content_script_and_bridge_match_in_every_package(self):
        source = ROOT / 'browser_extension'
        for browser, suffix in [('chrome', 'zip'), ('edge', 'zip'), ('firefox', 'xpi')]:
            with self.subTest(browser=browser), zipfile.ZipFile(
                    RELEASE / f'Temu-data-collector-{browser}-{VERSION}.{suffix}') as archive:
                manifest = json.loads(archive.read('manifest.json'))
                scripts = [entry for entry in manifest['content_scripts'] if 'price-review.js' in entry['js']]
                self.assertEqual(len(scripts), 1)
                for host in ('agentseller.temu.com', 'agentseller-us.temu.com'):
                    self.assertIn(f'https://{host}/*', scripts[0]['matches'])
                for name in ('price-review.js', 'workbench-sync.js', 'workbench-panel-drag.js', 'workbench-panel-manager.js', 'page-bridge.js'):
                    self.assertEqual(archive.read(name), (source / name).read_bytes())

    def test_chrome_and_edge_packages_use_service_worker_and_contain_fix(self):
        for browser in ('chrome', 'edge'):
            path = RELEASE / f'Temu-data-collector-{browser}-{VERSION}.zip'
            self.assertTrue(path.is_file(), path)
            with zipfile.ZipFile(path) as archive:
                manifest = json.loads(archive.read('manifest.json'))
                script = archive.read('price-window.js').decode('utf-8')
                drag = archive.read('workbench-panel-drag.js').decode('utf-8')
                manager = archive.read('workbench-panel-manager.js').decode('utf-8')
                review = archive.read('price-review.js').decode('utf-8')
            self.assertEqual(manifest['version'], VERSION)
            self.assertEqual(manifest['background']['service_worker'], 'service-worker.js')
            self.assertIn(WARNING_TEXT, script)
            self.assertIn("addEventListener('pointermove'", drag)
            self.assertIn('WorkbenchPanelDrag.bind', manager)
            self.assertIn('workbench.panel.fab.position.v1', manager)
            self.assertIn('workbench.priceReview.fab.position.v1', review)

    def test_product_status_scripts_match_source_in_every_package(self):
        scripts = ['collector-engine.js', 'sidebar-alerts.js', 'accelerator-query.js', 'content.js', 'sidepanel.js', 'service-worker.js', 'workbench-daily.js', 'page-bridge.js', 'workbench-auto.js', 'product-status-sync.js', 'product-state-evidence.js', 'extension-features.js', 'traffic-background.js', 'workbench-web-bridge.js', 'traffic/adapter.js', 'traffic/scan-only.js', 'traffic/runner.js', 'traffic/rules.js', 'traffic/identity-reader.js', 'traffic/records-transfer.js', 'traffic/default-rules.json']
        for browser, suffix in [('chrome','zip'),('edge','zip'),('firefox','xpi')]:
            with zipfile.ZipFile(RELEASE / f'Temu-data-collector-{browser}-{VERSION}.{suffix}') as archive:
                for name in scripts:
                    self.assertEqual(archive.read(name), (ROOT / 'browser_extension' / name).read_bytes())

    def test_delisting_scripts_match_source_in_every_package(self):
        source = ROOT / 'browser_extension'
        for browser, suffix in [('chrome', 'zip'), ('edge', 'zip'), ('firefox', 'xpi')]:
            with self.subTest(browser=browser), zipfile.ZipFile(
                    RELEASE / f'Temu-data-collector-{browser}-{VERSION}.{suffix}') as archive:
                for name in ('delisting-assistant.js', 'delisting-background.js'):
                    self.assertEqual(archive.read(name), (source / name).read_bytes())
                manifest = json.loads(archive.read('manifest.json'))
                self.assertTrue(any('delisting-assistant.js' in entry['js'] for entry in manifest['content_scripts']))
                background = manifest['background']['scripts']
                self.assertLess(background.index('delisting-background.js'), background.index('service-worker.js'))

    def test_firefox_package_uses_scripts_and_contains_fix(self):
        path = RELEASE / f'Temu-data-collector-firefox-{VERSION}.xpi'
        self.assertTrue(path.is_file(), path)
        with zipfile.ZipFile(path) as archive:
            manifest = json.loads(archive.read('manifest.json'))
            script = archive.read('price-window.js').decode('utf-8')
            drag = archive.read('workbench-panel-drag.js').decode('utf-8')
            manager = archive.read('workbench-panel-manager.js').decode('utf-8')
            review = archive.read('price-review.js').decode('utf-8')
        self.assertEqual(manifest['version'], VERSION)
        self.assertNotIn('service_worker', manifest['background'])
        self.assertIn('service-worker.js', manifest['background']['scripts'])
        self.assertIn(WARNING_TEXT, script)
        self.assertIn("addEventListener('pointermove'", drag)
        self.assertIn('WorkbenchPanelDrag.bind', manager)
        self.assertIn('workbench.panel.fab.position.v1', manager)
        self.assertIn('workbench.priceReview.fab.position.v1', review)


if __name__ == '__main__':
    unittest.main()
