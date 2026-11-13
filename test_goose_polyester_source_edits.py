"""Isolated source-to-output contract tests; no real browser or production jobs."""
import base64
import hashlib
from io import BytesIO
import json
from pathlib import Path
import random
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from PIL import Image

import gpt_extension_bridge as bridge
import image_job_retry
import image_jobs
import image_source_edits as edits
import image_workflows as flow


def png(seed):
    stream = BytesIO()
    Image.frombytes('RGB', (128, 128), random.Random(seed).randbytes(128 * 128 * 3)).save(stream, 'PNG')
    return stream.getvalue()


class GoosePolyesterSourceEditsTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.source = self.root / '鹅原图'
        self.product = self.source / '产品1'
        self.product.mkdir(parents=True)
        self.data = self.root / 'data'
        self.data.mkdir()
        self.output = self.root / 'outputs'
        self.body = dict(preset_id=edits.GOOSE_PRESET_ID, source_folder=str(self.source),
                         output_folder=str(self.output), browsers=['chrome'])
        self.owner = dict(browser='chrome', worker_id='goose-test-worker', session='goose-test-tab', version='0.4.15')

    def tearDown(self):
        self.temp.cleanup()

    def image(self, folder, name, seed=1):
        path = folder / name
        path.write_bytes(png(seed))
        return path

    def scan(self):
        return edits.scan(self.body, self.data)

    def prepare(self, **extra):
        return edits.prepare({**self.body, 'items': self.scan()['items'], **extra}, self.data)

    def directory_link(self, link, target):
        try:
            link.symlink_to(target, target_is_directory=True)
        except OSError:
            try:
                import _winapi
                _winapi.CreateJunction(str(target), str(link))
            except (ImportError, OSError) as error:
                self.skipTest('host does not permit directory link fixtures: ' + str(error))

    def test_catalog_keeps_sweater_default_and_exposes_separate_goose_metadata(self):
        presets = edits.catalog()['presets']
        self.assertEqual(presets[0]['id'], edits.PRESET_ID)
        goose = next(p for p in presets if p['id'] == edits.GOOSE_PRESET_ID)
        self.assertEqual(goose['scan_mode'], 'images')
        self.assertEqual(goose['source_names'], [])
        self.assertEqual(goose['default_source_folder'], '')
        self.assertEqual(goose['default_output_folder'], '')
        for token in ('涤纶', 'PVC', '一张输入原图对应一张输出', '拼版', '鹅本体', '防水', 'Polyester'):
            self.assertIn(token, goose['prompt'])
        with self.assertRaises(ValueError):
            edits.scan({**self.body, 'preset_id': 'unknown'}, self.data)

    def test_scan_mixed_root_and_one_level_files_with_uuid_and_chatgpt_names(self):
        self.image(self.source, '0e2a3f6d-b8d3-4f6a-a463-0f7271adde0b.png')
        names = ['ChatGPT 图像 1.png', 'GPT_image.jpg', '细节.JPEG', '材料.webp']
        for n, name in enumerate(names, 2):
            self.image(self.product, name, n)
        nested = self.product / '更深'
        nested.mkdir()
        self.image(nested, 'ignored.png', 8)
        (self.product / 'notes.txt').write_text('ignore', encoding='utf-8')
        # Goose sources never inherit the sweater's historical replacement exclusion.
        (self.data / 'source-edit-exclusions.json').write_text('invalid sweater-only json', encoding='utf-8')
        result = edits.scan({**self.body, 'exclude_folders': ['../not-a-goose-exclusion']}, self.data)
        self.assertEqual(result['file_count'], 5)
        self.assertEqual(result['excluded_folders'], [])
        self.assertFalse(result['skipped'])
        self.assertEqual({row['source_name'] for row in result['items']}, set(names) | {'0e2a3f6d-b8d3-4f6a-a463-0f7271adde0b.png'})
        root = next(row for row in result['items'] if '/' not in row['relative_path'])
        self.assertEqual(root['product_folder'], self.source.name)

    def test_scan_excludes_all_same_stem_targets_including_root_product_mapping(self):
        self.image(self.product, 'Same.png')
        self.image(self.product, 'same.JPG', 2)
        self.image(self.product, 'unique.png', 3)
        same_named_child = self.source / self.source.name
        same_named_child.mkdir()
        self.image(self.source, 'root.png', 4)
        self.image(same_named_child, 'root.webp', 5)
        result = self.scan()
        self.assertEqual([row['source_name'] for row in result['items']], ['unique.png'])
        self.assertEqual(sum('冲突' in row['reason'] for row in result['skipped']), 4)

    def test_scan_rejects_invalid_image_or_unsafe_stem_without_losing_other_files(self):
        (self.product / 'broken.png').write_bytes(b'not an image')
        self.image(self.product, 'valid[1].png', 3)
        with patch.object(flow, 'validate_source_edit_basename', wraps=flow.validate_source_edit_basename) as validate:
            result = self.scan()
        self.assertEqual([row['source_name'] for row in result['items']], ['valid[1].png'])
        self.assertIn('校验失败', result['skipped'][0]['reason'])
        validate.assert_any_call('valid[1]')

    def test_scan_has_folder_and_file_limits(self):
        self.image(self.source, 'root.png')
        self.image(self.product, 'child.png', 2)
        with patch.object(edits, 'MAX_IMAGE_FILES', 1):
            with self.assertRaisesRegex(ValueError, '10000'):
                self.scan()
        with patch.object(edits, 'MAX_PRODUCT_FOLDERS', 0):
            with self.assertRaisesRegex(ValueError, '2000'):
                self.scan()

    def test_scan_rejects_real_external_directory_junction(self):
        outside = self.root / 'outside'
        outside.mkdir()
        self.image(outside, 'target.png', 7)
        self.directory_link(self.source / 'external-product', outside)
        self.image(self.product, 'valid.png', 8)
        result = self.scan()
        self.assertEqual([row['source_name'] for row in result['items']], ['valid.png'])
        self.assertEqual(sum('链接超出' in row['reason'] for row in result['skipped']), 1)

    def test_scan_rejects_external_file_resolution_before_reading_contents(self):
        linked = self.image(self.product, 'external-image.png')
        outside = self.root / 'outside.png'
        outside.write_bytes(png(3))
        actual_resolve = Path.resolve

        def resolved(path, *args, **kwargs):
            return outside if path == linked else actual_resolve(path, *args, **kwargs)

        with patch.object(Path, 'resolve', resolved), patch.object(flow, '_image', wraps=flow._image) as validate:
            result = self.scan()
        self.assertFalse(result['items'])
        self.assertIn('图片链接超出', result['skipped'][0]['reason'])
        validate.assert_not_called()

    def test_internal_directory_aliases_do_not_duplicate_source_jobs(self):
        self.image(self.product, 'uuid.png')
        self.directory_link(self.source / 'alias-product', self.product)
        result = self.scan()
        self.assertFalse(result['items'])
        self.assertEqual(sum('别名' in row['reason'] for row in result['skipped']), 2)

    def test_changed_source_directory_or_visible_mapping_stops_prepare(self):
        original = self.image(self.product, 'uuid.png')
        items = self.scan()['items']
        original.write_bytes(png(9))
        self.assertEqual(edits.prepare({**self.body, 'items': items}, self.data)['prepared_count'], 0)
        items = self.scan()['items']
        self.image(self.product, 'new.png', 10)
        self.assertEqual(edits.prepare({**self.body, 'items': items}, self.data)['prepared_count'], 0)
        items = self.scan()['items']
        for field in ('relative_path', 'product_folder', 'source_name', 'resolved_path'):
            tampered = {**items[0], field: 'tampered'}
            result = edits.prepare({**self.body, 'items': [tampered]}, self.data)
            self.assertEqual(result['prepared_count'], 0)
        self.assertFalse(list((self.data / 'image-jobs').glob('*/job.json')))

    def test_snapshot_copy_mutation_is_rejected_and_unwritten_job_cleaned(self):
        source = self.image(self.product, 'uuid.png')
        items = self.scan()['items']
        original_copy = edits.shutil.copyfile

        def mutate_after_copy(src, dest):
            result = original_copy(src, dest)
            Path(src).write_bytes(png(99))
            return result

        with patch.object(edits.shutil, 'copyfile', side_effect=mutate_after_copy):
            result = edits.prepare({**self.body, 'items': items}, self.data)
        self.assertEqual(result['prepared_count'], 0)
        self.assertIn('复制期间', result['errors'][0]['error'])
        self.assertTrue(source.exists())
        self.assertFalse(list((self.data / 'image-jobs').iterdir()))

    def test_prepare_preserves_relative_product_and_stem_with_distinct_jobs_and_dedup(self):
        root_image = self.image(self.source, 'root[one].png')
        child_image = self.image(self.product, 'ChatGPT 图像 uuid.png', 2)
        before = {str(path): path.read_bytes() for path in (root_image, child_image)}
        result = self.prepare()
        self.assertEqual((result['prepared_count'], result['queued_count']), (2, 0))
        for row in result['jobs']:
            job = image_jobs.get_job(self.data, row['id'])
            self.assertEqual(job['workflow_id'], edits.GOOSE_PRESET_ID)
            self.assertEqual(job['workflow_input_mode'], edits.INPUT_MODE)
            self.assertEqual(job['category'], '门廊鹅材质转换')
            self.assertEqual((job['expected_count'], len(job['steps'])), (1, 1))
            self.assertEqual(job['steps'][0]['key'], 'polyester')
            self.assertEqual(job['steps'][0]['output_basename'], Path(job['source_name']).stem)
            self.assertEqual(Path(job['result_folder']), self.output / job['source_product_folder'])
            self.assertEqual(Path(job['reference']).read_bytes(), before[job['source_reference']])
            self.assertIsNone(job['runner'])
            self.assertFalse(job.get('chat_url'))
        again = self.prepare(start=True)
        self.assertEqual((again['prepared_count'], again['queued_count']), (0, 2))
        self.assertEqual(self.prepare(start=True)['queued_count'], 0)
        self.assertEqual({str(path): path.read_bytes() for path in (root_image, child_image)}, before)

    def test_selected_preset_is_part_of_dedup_and_job_identity(self):
        for n, name in enumerate(edits.SOURCE_NAMES):
            self.image(self.product, name, n)
        goose = self.prepare(prompt='shared test prompt')
        sweater = edits.prepare({**self.body, 'preset_id': edits.PRESET_ID, 'prompt': 'shared test prompt',
                                 'items': edits.scan({**self.body, 'preset_id': edits.PRESET_ID}, self.data)['items']}, self.data)
        self.assertEqual((goose['prepared_count'], sweater['prepared_count']), (2, 2))
        goose_job = image_jobs.get_job(self.data, goose['jobs'][0]['id'])
        sweater_job = image_jobs.get_job(self.data, sweater['jobs'][0]['id'])
        self.assertNotEqual(goose_job['source_edit_key'], sweater_job['source_edit_key'])
        self.assertEqual(sweater_job['workflow_id'], edits.PRESET_ID)

    def test_output_overlap_existing_bracket_name_and_case_insensitive_collisions(self):
        self.image(self.product, 'Goose[1].png')
        for output in (self.source, self.product, self.source.parent):
            with self.assertRaises(ValueError):
                self.prepare(output_folder=str(output))
        result_folder = self.output / self.product.name
        result_folder.mkdir(parents=True)
        existing = result_folder / 'gOOSE[1].WEBP'
        existing.write_bytes(png(8))
        result = self.prepare()
        self.assertEqual(result['prepared_count'], 0)
        self.assertIn('已有', result['errors'][0]['error'])
        self.assertEqual(existing.read_bytes(), png(8))

    def test_output_product_link_cannot_escape_output_root(self):
        self.image(self.product, 'uuid.png')
        self.output.mkdir()
        self.directory_link(self.output / self.product.name, self.product)
        result = self.prepare()
        self.assertEqual(result['prepared_count'], 0)
        self.assertIn('链接超出', result['errors'][0]['error'])
        self.assertEqual(len(list(self.product.iterdir())), 1)

    def event(self, task, event, **extra):
        return bridge.update(self.data, dict(self.owner, job_id=task['job_id'], event=event,
                             step=task['step_number'], step_token=task['step_token'], **extra))

    def test_claim_send_save_uses_one_source_and_original_uuid_stem(self):
        original = self.image(self.product, 'uuid[转换] 1.jpg')
        raw_original = original.read_bytes()
        result = self.prepare(start=True)
        task = bridge.claim(self.data, self.owner)['task']
        self.assertEqual((task['step_number'], task['total_steps'], task['expected_count']), (1, 1, 1))
        self.assertEqual(len(task['attachments']), 1)
        self.assertEqual(base64.b64decode(task['attachments'][0]['base64']), raw_original)
        self.event(task, 'workflow_sending', chat_url='https://chatgpt.com/')
        self.event(task, 'workflow_sent', chat_url='https://chatgpt.com/c/goose-test', user_message_id='goose-user')
        self.event(task, 'downloaded_bytes', base64=base64.b64encode(png(70)).decode())
        job = image_jobs.get_job(self.data, result['jobs'][0]['id'])
        self.assertEqual(job['batch_phase'], 'saved')
        self.assertEqual(Path(job['steps'][0]['output']), self.output / self.product.name / 'uuid[转换] 1.png')
        self.assertEqual(original.read_bytes(), raw_original)
        self.assertEqual(len(list(self.output.rglob('*.png'))), 1)

    def test_snapshot_tamper_is_blocked_and_manual_retry_keeps_single_input_and_mapping(self):
        self.image(self.product, 'ChatGPT uuid.png')
        result = self.prepare()
        source = image_jobs.get_job(self.data, result['jobs'][0]['id'])
        before = bridge._job_path(self.data, source['id']).read_bytes()
        child_id = image_job_retry.retry(dict(id=source['id'], request_id='goose-test-retry'), self.data)['id']
        child = image_jobs.get_job(self.data, child_id)
        self.assertEqual(child['workflow_id'], edits.GOOSE_PRESET_ID)
        self.assertEqual(child['source_name'], 'ChatGPT uuid.png')
        self.assertEqual(child['source_relative_path'], source['source_relative_path'])
        self.assertEqual(child['steps'][0]['output_basename'], 'ChatGPT uuid')
        self.assertNotEqual(child['result_folder'], source['result_folder'])
        self.assertEqual(len(flow.payload(child)['task']['attachments']), 1)
        self.assertEqual(bridge._job_path(self.data, source['id']).read_bytes(), before)
        Path(child['reference']).write_bytes(png(90))
        with self.assertRaisesRegex(ValueError, '快照校验'):
            flow.payload(child)


if __name__ == '__main__':
    unittest.main()
