"""Maintenance selection races must never pause an already started job."""
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

import gpt_extension_bridge as bridge


class QueuedOnlyPauseTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.data = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def job(self, digit, phase):
        job = dict(id=digit*32, created=bridge.now(), batch_phase=phase,
                   runner='chrome_extension', assigned_browser='chrome',
                   assigned_worker='fixture-owner', logs=[],
                   claim_session='fixture-owner:tab-7', steps=[dict(number=1, phase='ready')])
        bridge._job_path(self.data, job['id']).parent.mkdir(parents=True, exist_ok=True)
        bridge._write(self.data, job)
        return job['id'], bridge._job_path(self.data, job['id'])

    def test_job_claimed_since_selection_is_protected_byte_for_byte(self):
        ident, path = self.job('a', 'queued')
        job = bridge._read(self.data, ident)
        job['batch_phase'] = 'claimed'
        bridge._write(self.data, job)
        before = path.read_bytes()
        result = bridge.pause_many(self.data, [ident], queued_only=True)
        self.assertEqual((result['paused'], result['protected']), (0, 1))
        self.assertEqual(path.read_bytes(), before)

    def test_mixed_selection_pauses_only_the_still_queued_job(self):
        queued, _ = self.job('a', 'queued')
        protected = [self.job(digit, phase) for digit, phase in
                     [('b', 'sending'), ('c', 'sent'), ('d', 'waiting'), ('e', 'saved')]]
        before = {ident: path.read_bytes() for ident, path in protected}
        result = bridge.pause_many(self.data, [queued] + list(before), queued_only=True)
        self.assertEqual((result['paused'], result['protected']), (1, 4))
        self.assertEqual(bridge._read(self.data, queued)['batch_phase'], 'paused')
        for ident, path in protected:
            self.assertEqual(path.read_bytes(), before[ident])

    def test_existing_explicit_pause_behavior_is_preserved_by_default(self):
        ident, _ = self.job('a', 'claimed')
        result = bridge.pause_many(self.data, [ident])
        self.assertEqual(result['paused'], 1)
        self.assertEqual(bridge._read(self.data, ident)['batch_phase'], 'paused')

    def test_non_boolean_maintenance_flag_never_mutates_a_job(self):
        ident, path = self.job('a', 'queued')
        before = path.read_bytes()
        for value in (None, 0, 1, 'true', [], {}):
            with self.subTest(value=value), self.assertRaises(ValueError):
                bridge.pause_many(self.data, [ident], queued_only=value)
        self.assertEqual(path.read_bytes(), before)


if __name__ == '__main__':
    unittest.main()
