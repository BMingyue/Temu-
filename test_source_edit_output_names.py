from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import image_workflows as flow


class SourceEditOutputNamesTests(unittest.TestCase):
    def test_goose_uses_original_literal_stem(self):
        for name in ('0e2a3f6d-b8d3-4f6a.png', 'ChatGPT 图像 [1].webp', '樱桃大鹅（正面）.jpeg', 'A.detail.JPG'):
            job = dict(workflow_input_mode='single_source_edit', workflow_id='goose-polyester-convert-v1',
                       source_name=name)
            self.assertEqual(flow._output_basename(job, dict(output_basename=Path(name).stem)), Path(name).stem)

    def test_rejects_unsafe_stems_and_original_name_mismatch(self):
        for value in ('', '.', '..', '../escape', 'a/b', 'a\\b', 'a:b', 'a*', 'a?', 'a\x00b', 'a\x1fb',
                      'trailing.', ' leading', 'trailing ', 'CON', 'con.extra', 'COM1', 'LPT²', 'x' * 181):
            with self.subTest(value=value), self.assertRaises(ValueError):
                flow.validate_source_edit_basename(value)
        job = dict(workflow_input_mode='single_source_edit', workflow_id='goose-polyester-convert-v1',
                   source_name='original.png')
        for value in ('different', None):
            with self.assertRaises(ValueError):
                flow._output_basename(job, dict(output_basename=value))
        for name in ('../original.png', 'folder\\original.png', 'original.exe'):
            with self.assertRaises(ValueError):
                flow._output_basename({**job, 'source_name': name}, dict(output_basename='original'))

    def test_legacy_single_edits_keep_strict_names(self):
        job = dict(workflow_input_mode='single_source_edit', workflow_id='sweater-front-back-fix-v1')
        for value in ('01-main', '02-back'):
            self.assertEqual(flow._output_basename(job, dict(output_basename=value)), value)
        with self.assertRaises(ValueError):
            flow._output_basename(job, dict(output_basename='unrelated'))
        self.assertEqual(flow._output_basename(dict(workflow_input_mode='other'),
                                              dict(number=2, key='back', output_basename='../ignored')), '02-back')

    def test_existing_files_use_literal_brackets_and_case_insensitive_names(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            (root / '樱桃 [1].WEBP').write_bytes(b'existing')
            self.assertTrue(flow._has_output(root, '樱桃 [1]'))
            self.assertFalse(flow._has_output(root, '樱桃 1'))
            (root / 'UPPER.PNG').write_bytes(b'existing')
            self.assertTrue(flow._has_output(root, 'upper'))
            (root / 'new-name.png').mkdir()
            self.assertTrue(flow._has_output(root, 'new-name'))
            self.assertFalse(flow._has_output(root / 'missing', 'upper'))
            (root / 'a.b.png').write_bytes(b'different design')
            self.assertFalse(flow._has_output(root, 'a'))
            self.assertTrue(flow._has_output(root, 'a.b'))


if __name__ == '__main__':
    unittest.main()

