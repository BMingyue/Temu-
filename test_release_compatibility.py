"""Portable release contracts, without launching services or merchant actions."""
import importlib.util
from contextlib import redirect_stdout
import io
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

import delta_update_workbench
import update_workbench

ROOT = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('portable_build_contract', ROOT/'release/build_workbench_bundle.py')
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


class ReleaseCompatibilityTests(unittest.TestCase):
    def test_traffic_version_comes_from_runner_export(self):
        with tempfile.TemporaryDirectory() as temp:
            extension = Path(temp)
            (extension/'traffic').mkdir()
            (extension/'traffic/runner.js').write_text(
                "globalThis.__temuTrafficAssistant = {version:'7.8.9', show(){}};", encoding='utf-8')
            self.assertEqual(builder.traffic_version(extension), '7.8.9')
            (extension/'traffic/runner.js').write_text('/* no runtime version */', encoding='utf-8')
            with self.assertRaisesRegex(RuntimeError, 'version'):
                builder.traffic_version(extension)

    def test_release_cannot_omit_new_local_runtime_import(self):
        with tempfile.TemporaryDirectory() as temp:
            source = Path(temp)
            (source/'backend.py').write_text('import json\nfrom new_feature import action\n', encoding='utf-8')
            (source/'new_feature.py').write_text('def action(): pass\n', encoding='utf-8')
            with self.assertRaisesRegex(RuntimeError, 'new_feature.py'):
                builder.validate_production_sources(source, ('backend.py',))
            builder.validate_production_sources(source, ('backend.py', 'new_feature.py'))

    def test_archive_preserves_full_dotted_release_directory_name(self):
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp)/'Workbench-2026.11.02.1'
            output.mkdir()
            (output/'entry.txt').write_text('portable fixture', encoding='utf-8')
            with patch.object(builder, 'audit'), redirect_stdout(io.StringIO()):
                builder.archive(output)
            self.assertTrue((output.parent/'Workbench-2026.11.02.1.zip').is_file())
            self.assertFalse((output.parent/'Workbench-2026.11.02.zip').exists())

    def test_current_python_production_allowlist_is_closed(self):
        builder.validate_production_sources(ROOT, tuple(name for name in builder.PRODUCTION if name.endswith('.py')))

    def test_staged_maintenance_source_includes_public_theme_assets(self):
        with tempfile.TemporaryDirectory() as temp:
            target = Path(temp) / 'source'
            builder.stage_maintenance_source(target)
            assets = ('mingyue-icon.png', 'ornament-jade-rabbit.png',
                      'ornament-mist-hills.png', 'ornament-moon-branch.png',
                      'bg-snow-landscape.webp', 'scenery-crane.webp')
            for name in assets:
                with self.subTest(asset=name):
                    relative = Path('public/assets/mingyue') / name
                    self.assertEqual((target / relative).read_bytes(), (ROOT / relative).read_bytes())

    def test_source_launcher_dependency_probe_detects_missing_shanghai_timezone(self):
        launcher = (ROOT / '启动明月工作台.cmd').read_text(encoding='utf-8')
        check = re.search(r'^"%PY_EXE%" -c "([^"]+)" >nul 2>nul\nif errorlevel 1 \(', launcher, re.MULTILINE)
        self.assertIsNotNone(check)
        probe = check.group(1)
        self.assertIn('"%PY_EXE%" -m pip install -r "%~dp0requirements.txt"', launcher)

        # Remove both timezone sources while keeping the unrelated imports available.
        no_timezone_data = (
            "import sys, types, zoneinfo\n"
            "sys.modules['psutil'] = types.ModuleType('psutil')\n"
            "sys.modules['PIL'] = types.ModuleType('PIL')\n"
            "sys.modules['tzdata'] = None\n"
            "zoneinfo.reset_tzpath(())\n"
        )
        result = subprocess.run([sys.executable, '-B', '-c', no_timezone_data + probe],
                                capture_output=True, timeout=15)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b'ZoneInfoNotFoundError', result.stderr)
        self.assertIn(b'Asia/Shanghai', result.stderr)

    def test_online_delivery_paths_are_explicitly_managed_without_directory_wildcard(self):
        for module in (update_workbench, delta_update_workbench):
            self.assertTrue(module.managed('从GitHub安装更新.cmd'))
            self.assertTrue(module.managed('maintenance/github_workbench_update.ps1'))
            self.assertFalse(module.managed('maintenance/unreviewed.ps1'))
            self.assertFalse(module.managed('maintenance/data/private.json'))
            self.assertFalse(module.managed('data/private.json'))


if __name__ == '__main__':
    unittest.main()
