import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import image_studio_bridge
import register_native_host


class ColleagueCompatibilityTests(unittest.TestCase):
    def test_unpacked_extension_id_is_32_char_chromium_alphabet(self):
        with tempfile.TemporaryDirectory() as tmp:
            ext_dir = Path(tmp) / 'browser_extension'
            ext_dir.mkdir()
            eid = register_native_host.compute_unpacked_extension_id(ext_dir)
            self.assertEqual(len(eid), 32)
            self.assertTrue(all('a' <= ch <= 'p' for ch in eid))
            self.assertEqual(eid, register_native_host.compute_unpacked_extension_id(ext_dir))

    def test_register_writes_clean_data_files_without_hardcoded_personal_ids(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / 'mingyue-workbench'
            (root / 'browser_extension').mkdir(parents=True)
            (root / 'native_host.py').write_text('# stub\n', encoding='utf-8')
            with patch.dict(os.environ, {'LOCALAPPDATA': str(Path(tmp) / 'empty-appdata')}):
                res = register_native_host.register(root, write_registry=False)
            cmd_path = Path(res['cmd_path'])
            manifest_path = Path(res['manifest_path'])
            self.assertTrue(cmd_path.is_file())
            self.assertTrue(manifest_path.is_file())
            self.assertEqual(cmd_path.parent, (root / 'data' / 'native-host').resolve())
            manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
            self.assertEqual(manifest['name'], register_native_host.HOST_NAME)
            expected_main = register_native_host.compute_unpacked_extension_id(root / 'browser_extension')
            expected_colleague = register_native_host.compute_unpacked_extension_id(
                root / 'data' / 'collector-browser' / 'extension'
            )
            self.assertIn(f'chrome-extension://{expected_main}/', manifest['allowed_origins'])
            self.assertIn(f'chrome-extension://{expected_colleague}/', manifest['allowed_origins'])
            self.assertEqual(len(manifest['allowed_origins']), 2)

    def test_image_studio_bridge_discovers_parent_monorepo_without_hardcoded_paths(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo_root = Path(tmp) / 'automated-image-pure'
            (repo_root / 'services').mkdir(parents=True)
            (repo_root / 'app.py').write_text('# studio\n', encoding='utf-8')
            wb_root = repo_root / 'mingyue-workbench'
            wb_root.mkdir()
            with patch.object(image_studio_bridge, 'ROOT', wb_root), \
                 patch.dict(os.environ, {'TEMU_IMAGE_STUDIO_DIR': '', 'TEMU_WORKBENCH_DATA': str(wb_root / 'data')}):
                found = image_studio_bridge.locate_studio_dir()
                self.assertEqual(found, repo_root.resolve())

    def test_image_studio_bridge_honors_untracked_studio_dir_override(self):
        with tempfile.TemporaryDirectory() as tmp:
            studio = Path(tmp) / 'custom-studio'
            (studio / 'services').mkdir(parents=True)
            (studio / 'app.py').write_text('# studio\n', encoding='utf-8')
            wb_root = Path(tmp) / 'standalone-wb'
            data_dir = wb_root / 'data'
            data_dir.mkdir(parents=True)
            (data_dir / 'studio-dir.txt').write_text(str(studio), encoding='utf-8')
            with patch.object(image_studio_bridge, 'ROOT', wb_root), \
                 patch.dict(os.environ, {'TEMU_IMAGE_STUDIO_DIR': '', 'TEMU_WORKBENCH_DATA': str(data_dir)}):
                found = image_studio_bridge.locate_studio_dir()
                self.assertEqual(found, studio.resolve())


if __name__ == '__main__':
    unittest.main()
