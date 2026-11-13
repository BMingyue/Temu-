import unittest
import json
import tempfile
from pathlib import Path
from unittest.mock import Mock, patch

import psutil
import service_supervisor as supervisor


class FrontendScopeTests(unittest.TestCase):
    def process(self, args, cwd=None, executable=None):
        process = Mock()
        process.cmdline.return_value = args
        process.exe.return_value = str(executable or supervisor.NODE)
        process.cwd.return_value = str(cwd or supervisor.ROOT)
        return process

    def test_exact_frontend(self):
        process = self.process([str(supervisor.NODE), str(supervisor.VINEXT), 'dev'])
        self.assertTrue(supervisor.is_our_frontend(process))

    def test_relative_frontend(self):
        process = self.process([str(supervisor.NODE), 'node_modules/vinext/dist/cli.js', 'dev'])
        self.assertTrue(supervisor.is_our_frontend(process))

    def test_other_workspace_not_touched(self):
        process = self.process(
            [str(supervisor.NODE), 'node_modules/vinext/dist/cli.js', 'dev'],
            cwd='C:/another-workspace',
        )
        self.assertFalse(supervisor.is_our_frontend(process))

    def test_other_runtime_not_touched(self):
        process = self.process(
            ['C:/old/runtime/node.exe', str(supervisor.VINEXT), 'dev'],
            executable='C:/old/runtime/node.exe',
        )
        self.assertFalse(supervisor.is_our_frontend(process))

    def test_non_dev_command_not_touched(self):
        process = self.process([str(supervisor.NODE), str(supervisor.VINEXT), 'build'])
        self.assertFalse(supervisor.is_our_frontend(process))

    def test_unknown_identity_not_touched(self):
        process = self.process([])
        process.cmdline.side_effect = psutil.AccessDenied()
        self.assertFalse(supervisor.is_our_frontend(process))

    @patch.object(supervisor.time, 'time', return_value=1000)
    def test_recent_frontend_gets_startup_grace(self, _time):
        process = Mock()
        process.create_time.return_value = 900
        self.assertTrue(supervisor.frontend_starting([process]))

    @patch.object(supervisor.time, 'time', return_value=1000)
    def test_old_frontend_is_not_starting(self, _time):
        process = Mock()
        process.create_time.return_value = 100
        self.assertFalse(supervisor.frontend_starting([process]))

    @patch.object(supervisor, 'our_frontend_processes', return_value=[Mock()])
    @patch.object(supervisor.subprocess, 'Popen')
    def test_restart_does_not_duplicate_known_frontend(self, popen, _known):
        self.assertFalse(supervisor.restart_frontend())
        popen.assert_not_called()

    @patch.object(supervisor, 'listener_process', return_value=None)
    @patch.object(supervisor, 'our_frontend_processes', return_value=[])
    @patch.object(supervisor.subprocess, 'Popen')
    def test_restart_launches_only_current_workspace(self, popen, _missing, _listener):
        self.assertTrue(supervisor.restart_frontend())
        args, kwargs = popen.call_args
        self.assertEqual(args[0], [str(supervisor.NODE), str(supervisor.VINEXT), 'dev'])
        self.assertEqual(kwargs['cwd'], supervisor.ROOT)

    @patch.object(supervisor, 'listener_process', return_value=Mock())
    @patch.object(supervisor, 'our_frontend_processes', return_value=[])
    def test_foreign_listener_is_rejected(self, _missing, _listener):
        with self.assertRaisesRegex(RuntimeError, '5173'):
            supervisor.restart_frontend()

    @patch.object(supervisor, 'listener_process', return_value=None)
    @patch.object(supervisor, 'stop_frontend_processes')
    @patch.object(supervisor, 'our_frontend_processes')
    @patch.object(supervisor.subprocess, 'Popen')
    def test_recycle_stops_verified_frontend(self, popen, known, stop, _listener):
        target = Mock()
        known.return_value = [target]
        self.assertTrue(supervisor.restart_frontend(recycle=True))
        stop.assert_called_once_with([target])
        popen.assert_called_once()

    def test_heartbeat_is_atomic_and_diagnostic(self):
        with tempfile.TemporaryDirectory() as temporary:
            heartbeat = Path(temporary) / 'supervisor-heartbeat.json'
            with patch.object(supervisor, 'HEARTBEAT', heartbeat):
                supervisor.write_heartbeat('running', backend=True, frontend=False, detail='test')
            payload = json.loads(heartbeat.read_text(encoding='utf-8'))
            self.assertEqual(payload['status'], 'running')
            self.assertTrue(payload['backend_healthy'])
            self.assertFalse(payload['frontend_healthy'])
            self.assertEqual(payload['detail'], 'test')
            self.assertFalse(heartbeat.with_suffix('.json.tmp').exists())


class BackendStartupTests(unittest.TestCase):
    def process(self, age=0, script=None):
        process = Mock()
        process.exe.return_value = 'C:/Python/pythonw.exe'
        process.cmdline.return_value = [
            process.exe.return_value, str(script or supervisor.ROOT / 'backend.py')
        ]
        process.create_time.return_value = 1000 - age
        process.is_running.return_value = True
        return process

    def run_failed_probes(self, processes, probes=3):
        with tempfile.TemporaryDirectory() as temporary, \
             patch.object(supervisor, 'DATA', Path(temporary)), \
             patch.object(supervisor, 'check_ports'), \
             patch.object(supervisor, 'write_heartbeat'), \
             patch.object(supervisor, 'append_supervisor_log'), \
             patch.object(supervisor, 'backend_healthy', return_value=False), \
             patch.object(supervisor, 'frontend_healthy', return_value=True), \
             patch.object(supervisor, 'our_frontend_processes', return_value=[]), \
             patch.object(supervisor.psutil, 'process_iter', return_value=processes), \
             patch.object(supervisor.time, 'time', return_value=1000), \
             patch.object(supervisor.time, 'sleep', side_effect=[None] * (probes - 1) + [StopIteration]), \
             patch.object(supervisor, 'restart_backend') as restart:
            with self.assertRaises(StopIteration):
                supervisor.main()
            return restart.call_count

    def test_cold_backend_survives_repeated_failed_probes(self):
        self.assertEqual(self.run_failed_probes([self.process(age=90)], probes=5), 0)

    def test_unresponsive_backend_restarts_at_grace_boundary_after_three_probes(self):
        self.assertEqual(self.run_failed_probes([self.process(age=180)], probes=2), 0)
        self.assertEqual(self.run_failed_probes([self.process(age=180)]), 1)

    def test_missing_backend_recovers_on_first_probe(self):
        self.assertEqual(self.run_failed_probes([], probes=1), 1)

    def test_other_workspace_does_not_receive_or_block_startup_grace(self):
        foreign = self.process(age=5, script=Path('C:/another-workspace/backend.py'))
        self.assertEqual(self.run_failed_probes([foreign], probes=1), 1)

    @patch.object(supervisor.time, 'time', return_value=1000)
    def test_exited_backend_does_not_receive_grace(self, _time):
        process = self.process(age=5)
        process.is_running.return_value = False
        self.assertFalse(supervisor.backend_starting([process]))


if __name__ == '__main__':
    unittest.main()
