import base64
import io
import json
import subprocess
import threading
import unittest
from http.client import HTTPConnection
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from PIL import Image, ImageChops

import backend
import image_stamp as stamp


def decode_preview(url):
    header, payload = url.split(',', 1)
    assert header == 'data:image/png;base64'
    with Image.open(io.BytesIO(base64.b64decode(payload))) as image:
        return image.copy()


class StampRenderingTests(unittest.TestCase):
    def test_ink_origin_height_and_colour_follow_short_side(self):
        for size in [(2000, 2200), (1200, 800)]:
            with self.subTest(size=size):
                original = Image.new('RGB', size, 'white')
                after = stamp.stamp_pil_image(original)
                self.assertEqual(after.size, size)
                self.assertEqual(original.getextrema(), ((255, 255),) * 3)
                red = after.getchannel('G').point(lambda value: 255 if value < 140 else 0)
                left, top, right, bottom = red.getbbox()
                self.assertAlmostEqual(left, round(min(size) * 0.0175), delta=1)
                self.assertAlmostEqual(top, round(min(size) * 0.0225), delta=1)
                self.assertAlmostEqual(bottom - top, round(min(size) * 0.0235), delta=1)
                region = after.crop((left, top, right, bottom))
                self.assertIn(stamp.RED, {color for _, color in region.getcolors(65536)})

    def test_threshold_depends_on_corner_only(self):
        for grey, outline in [(94, True), (95, False)]:
            with self.subTest(grey=grey):
                image = Image.new('RGB', (800, 800), 'white' if outline else 'black')
                image.paste((grey,) * 3, (0, 0, 300, 100))
                crop = stamp.stamp_pil_image(image).crop((0, 0, 300, 100))
                self.assertEqual(crop.getchannel('G').getextrema()[1] > 160, outline)

    def test_custom_coordinates_match_rendered_ink(self):
        image = Image.new('RGB', (1000, 500), 'white')
        after = stamp.stamp_pil_image(image, 'Print', rel_x=0.1, rel_y=0.2, rel_text_h=0.08)
        red = after.getchannel('G').point(lambda value: 255 if value < 140 else 0)
        left, top, _, bottom = red.getbbox()
        self.assertAlmostEqual(left, 50, delta=1)
        self.assertAlmostEqual(top, 100, delta=1)
        self.assertAlmostEqual(bottom - top, 40, delta=1)

    def test_text_validation_trim_and_fallback(self):
        image = Image.new('RGBA', (400, 400))
        for value in ['', '  ', None, 'x' * 41, 'one\ntwo']:
            with self.assertRaises(ValueError):
                stamp.stamp_pil_image(image, value)
        with patch.object(stamp, 'FONT_PATHS', ()):
            one = stamp.stamp_pil_image(image, '  Test  ')
            two = stamp.stamp_pil_image(image, 'Test')
            self.assertIsNone(ImageChops.difference(one, two).getbbox())
            self.assertIsNotNone(one.getbbox())
            self.assertEqual(one.getpixel((399, 399)), (0, 0, 0, 0))


class LocalImages(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.folder = self.root / '上架包'
        self.folder.mkdir()

    def make_image(self, name):
        path = self.folder / name
        path.parent.mkdir(parents=True, exist_ok=True)
        Image.new('RGB', (800, 400), 'white').save(path)
        return path


class BatchTests(LocalImages):
    def test_nested_preview_count_and_zoom(self):
        source = self.make_image('甲/01_主图.PNG')
        self.make_image('甲/04_尺寸.jpg')
        (self.folder / '备注.txt').write_text('skip', encoding='utf-8')
        scan = stamp.scan_target(self.folder)
        self.assertEqual((scan['kind'], scan['matched_count'], scan['skipped_count']), ('folder', 1, 1))
        self.assertEqual(scan['matched_samples'], ['甲/01_主图.PNG'])
        self.assertEqual(scan['preview_sample_path'], str(source))
        before = decode_preview(scan['before_data_url'])
        after = decode_preview(scan['after_data_url'])
        zoom = decode_preview(scan['corner_zoom_data_url'])
        self.assertIsNotNone(ImageChops.difference(before, after).convert('RGB').getbbox())
        self.assertEqual(zoom.height, round((9 + 2 * 9) * 2.5))
        self.assertFalse((self.root / '上架包_2DStamped').exists())

    def test_single_file_name_and_collisions(self):
        source = self.make_image('自选图.jpg')
        original = source.read_bytes()
        self.assertEqual(stamp.scan_target(source)['kind'], 'file')
        first = Path(stamp.run_stamp(source)['output_path'])
        self.assertEqual(first, self.folder / '自选图_2DStamped.jpg')
        for _ in range(2):
            output = Path(stamp.run_stamp(source)['output_path'])
            self.assertRegex(output.name, r'^自选图_2DStamped_\d{6}(_\d+)?\.jpg$')
        self.assertEqual(len(list(self.folder.glob('*Stamped*.jpg'))), 3)
        self.assertEqual(source.read_bytes(), original)

    def test_batch_formats_structure_and_custom_prefixes(self):
        names = ['01_前.png', '产品/02_后.JPG', '产品/03_近.webp', '产品/04_尺寸.jpeg']
        sources = [self.make_image(name) for name in names]
        originals = [source.read_bytes() for source in sources]
        run = stamp.run_stamp(self.folder)
        self.assertEqual((run['stamped_count'], run['skipped_count'], run['errors']), (3, 1, []))
        output = self.root / '上架包_2DStamped'
        self.assertEqual(run['output_path'], str(output))
        self.assertEqual(set(run['sample_outputs']), {str(output / name) for name in names[:3]})
        self.assertFalse((output / names[-1]).exists())
        again = stamp.run_stamp(self.folder, prefixes=['04_'])
        self.assertRegex(again['output_path'], r'_2DStamped_\d{6}$')
        self.assertEqual(again['stamped_count'], 1)
        self.assertEqual(stamp.scan_target(self.folder, scope='all')['matched_count'], 4)
        for name in names[:3]:
            with Image.open(output / name) as image:
                self.assertEqual(image.size, (800, 400))
                self.assertLess(image.convert('RGB').getchannel('G').getextrema()[0], 100)
        self.assertEqual([source.read_bytes() for source in sources], originals)

    def test_empty_match_and_invalid_options(self):
        self.make_image('04_尺寸.jpg')
        self.assertEqual(stamp.scan_target(self.folder)['before_data_url'], '')
        self.assertEqual(stamp.run_stamp(self.folder)['output_path'], '')
        for kwargs in [dict(scope='bad'), dict(prefixes=['']), dict(prefixes='01_'),
                       dict(output_mode='bad'), dict(scope='all', output_dir=self.folder / 'out')]:
            with self.assertRaises(ValueError):
                stamp.run_stamp(self.folder, **kwargs)
        for path in ['', None, self.root / '不存在', self.root.anchor]:
            with self.assertRaises(ValueError):
                stamp.scan_target(path)

    def test_file_limit_counts_skipped_images_and_sample_limit(self):
        self.make_image('01_0.png')
        for index in range(30):
            (self.folder / f'02_{index}.jpg').touch()
        self.assertEqual(len(stamp.scan_target(self.folder)['matched_samples']), 25)
        with patch.object(stamp, 'MAX_FILES', 29):
            with self.assertRaisesRegex(ValueError, '超过'):
                stamp.run_stamp(self.folder, prefixes=['03_'])

    def test_bad_sample_does_not_block_other_files(self):
        bad = self.folder / '01_损坏.jpg'
        bad.write_bytes(b'broken')
        good = self.make_image('02_正常.png')
        self.assertEqual(stamp.scan_target(self.folder)['preview_sample_path'], str(good))
        result = stamp.run_stamp(self.folder, output_dir=self.root / '结果')
        self.assertEqual(result['stamped_count'], 1)
        self.assertEqual(result['errors'][0]['path'], str(bad))
        self.assertTrue((self.root / '结果' / good.name).exists())
        self.assertEqual(bad.read_bytes(), b'broken')

    def test_in_place_survives_encoding_failure(self):
        source = self.make_image('01_主图.png')
        original = source.read_bytes()
        with patch.object(Image.Image, 'save', side_effect=OSError('磁盘空间不足')):
            result = stamp.run_stamp(source, output_mode='in_place')
            self.assertEqual(result['stamped_count'], 0)
        self.assertEqual(source.read_bytes(), original)
        self.assertEqual(list(self.folder.iterdir()), [source])
        self.assertEqual(stamp.run_stamp(source, output_mode='in_place')['stamped_count'], 1)
        self.assertNotEqual(source.read_bytes(), original)

    def test_picker_subprocess_cancel_and_timeout(self):
        with patch.object(stamp.subprocess, 'run') as call:
            call.return_value.stdout = b'""'
            self.assertTrue(stamp.pick_local_path()['cancelled'])
            self.assertEqual(call.call_args.kwargs['timeout'], 120)
            self.assertIn('tkinter', call.call_args.args[0][2])
            call.side_effect = subprocess.TimeoutExpired('picker', 120)
            with self.assertRaisesRegex(ValueError, '超时'):
                stamp.pick_local_path('file')


class StampHttpTests(LocalImages):
    def setUp(self):
        super().setUp()
        self.enterContext(patch.object(backend, 'DATA', self.root))
        self.server = backend.BoundedThreadingHTTPServer(('127.0.0.1', 0), backend.Handler)
        thread = threading.Thread(target=self.server.serve_forever, args=(0.05,), daemon=True)
        thread.start()
        self.addCleanup(thread.join, 3)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def post(self, action, data, status=200, local=True):
        connection = HTTPConnection('127.0.0.1', self.server.server_port, timeout=5)
        headers = {'X-Workbench': 'local'} if local else {}
        try:
            body = data if isinstance(data, bytes) else json.dumps(data)
            connection.request('POST', '/api/launch/image-stamp/' + action, body, headers)
            response = connection.getresponse()
            payload = json.load(response)
            self.assertEqual(response.status, status, str(payload)[:150])
            return payload
        finally:
            connection.close()

    def test_local_gate_errors_and_overwrite_confirmation(self):
        for action in ['pick', 'scan', 'run', 'open-output']:
            self.post(action, {}, 403, local=False)
        for action, data in [('pick', {'mode': 'bad'}), ('scan', {}), ('scan', b'{'), ('run', {'text': ''}),
                             ('open-output', {'path': str(self.root / 'missing')})]:
            self.assertRegex(self.post(action, data, 400)['error'], '[一-鿿]')
        source = self.make_image('01_样图.png')
        body = {'target_path': str(source), 'output_mode': 'in_place'}
        self.post('run', body, 400)
        self.assertEqual(self.post('run', dict(body, confirm_in_place=True))['stamped_count'], 1)

    def test_pick_scan_run_open(self):
        source = self.make_image('01_样图.webp')
        with patch.object(stamp.subprocess, 'run') as call:
            call.return_value.stdout = json.dumps(str(source)).encode()
            selected = self.post('pick', {'mode': 'file'})
        params = {'target_path': selected['path'], 'text': 'Flat Print'}
        self.assertEqual(self.post('scan', params)['matched_count'], 1)
        output = self.post('run', params)['output_path']
        self.assertTrue(Path(output).is_file())
        with patch.object(stamp.os, 'startfile', create=True) as opened:
            self.post('open-output', {'path': output})
            opened.assert_called_once_with(str(self.folder))


if __name__ == '__main__':
    unittest.main()
