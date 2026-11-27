import json
import shutil
import subprocess
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory


ROOT = Path(__file__).resolve().parent
EXTENSION = ROOT / "browser_extension"
INSTALLER = ROOT / "release" / "install-firefox-workbench.ps1"
POWERSHELL = shutil.which("powershell.exe") or shutil.which("pwsh")


class FirefoxExtensionTests(unittest.TestCase):
    def test_manifest_has_cross_browser_background_and_gecko_identity(self):
        manifest = json.loads((EXTENSION / "manifest.json").read_text(encoding="utf-8"))
        background = manifest["background"]
        self.assertEqual(background["service_worker"], "service-worker.js")
        self.assertIn("service-worker.js", background["scripts"])
        self.assertEqual(
            manifest["browser_specific_settings"]["gecko"]["id"],
            "temu-workbench@cutemomomo.local",
        )

    def test_firefox_background_does_not_call_importscripts_in_document_context(self):
        worker = (EXTENSION / "service-worker.js").read_text(encoding="utf-8")
        self.assertIn("typeof importScripts === \"function\"", worker)

    def test_firefox_packaging_and_policy_helpers_exist(self):
        self.assertTrue((ROOT / "release" / "package_firefox_extension.py").is_file())
        installer = INSTALLER.read_text(encoding="utf-8-sig")
        self.assertIn("ExtensionSettings", installer)
        self.assertIn("normal_installed", installer)
        self.assertNotIn("xpinstall.signatures.required", installer)
        for removed in ("gpt_chrome_extension", "package_firefox_gpt_extension", "Temu-gpt-image-helper-firefox"):
            self.assertNotIn(removed, installer)


@unittest.skipUnless(POWERSHELL, "PowerShell is required to run the Firefox policy installer")
class FirefoxPolicyInstallerTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.installer = self.root / "release" / INSTALLER.name
        self.installer.parent.mkdir()
        shutil.copy2(INSTALLER, self.installer)
        manifest_path = self.root / "browser_extension" / "manifest.json"
        manifest_path.parent.mkdir()
        shutil.copy2(EXTENSION / "manifest.json", manifest_path)
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        self.gecko_id = manifest["browser_specific_settings"]["gecko"]["id"]
        self.xpi = self.installer.parent / f"Temu-data-collector-firefox-{manifest['version']}.xpi"
        self.firefox = self.root / "Test Firefox" / "firefox.exe"
        self.firefox.parent.mkdir()
        self.distribution = self.firefox.parent / "distribution"

    def run_installer(self):
        return subprocess.run(
            [POWERSHELL, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
             "-File", str(self.installer), "-UseInstallDirectoryPolicy", "-FirefoxPath", str(self.firefox)],
            cwd=self.root, capture_output=True, timeout=30,
        )

    def test_missing_xpi_reports_the_expected_package(self):
        self.firefox.touch()
        result = self.run_installer()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(self.xpi.name.encode("ascii"), result.stderr)
        self.assertIn(b"package_firefox_extension.py", result.stderr)
        self.assertFalse(self.distribution.exists())

    def test_missing_firefox_reports_the_requested_path(self):
        self.xpi.write_bytes(b"temporary XPI payload")
        result = self.run_installer()
        self.assertNotEqual(result.returncode, 0)
        relative_firefox = self.firefox.relative_to(self.root)
        self.assertIn(str(relative_firefox).encode("ascii"), result.stderr)
        self.assertFalse(self.distribution.exists())

    def test_writes_policy_and_copies_only_the_workbench_xpi(self):
        self.firefox.touch()
        self.xpi.write_bytes(b"temporary XPI payload")
        result = self.run_installer()
        self.assertEqual(result.returncode, 0, result.stderr)
        policy = json.loads((self.distribution / "policies.json").read_text(encoding="utf-8-sig"))
        self.assertEqual(policy, {"policies": {"ExtensionSettings": {
            self.gecko_id: {"installation_mode": "normal_installed", "install_url": self.xpi.as_uri()},
        }}})
        extensions = self.distribution / "extensions"
        self.assertEqual(list(extensions.iterdir()), [extensions / f"{self.gecko_id}.xpi"])
        self.assertEqual((extensions / f"{self.gecko_id}.xpi").read_bytes(), self.xpi.read_bytes())


if __name__ == "__main__":
    unittest.main()
