import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from profile_subtitle_ocr_workers import profile_configuration


class WorkerProfileLifecycleTests(unittest.TestCase):
    def test_timeout_terminates_the_process_group_and_joins_the_sampler(self):
        with tempfile.TemporaryDirectory(prefix='subtitle-profile-timeout-') as temporary:
            directory = Path(temporary)
            sleeper = directory / 'sleeper.py'
            sleeper.write_text('import time\ntime.sleep(30)\n')
            created = []
            popen = subprocess.Popen

            def track_process(*args, **kwargs):
                process = popen(*args, **kwargs)
                created.append(process)
                return process

            with patch('profile_subtitle_ocr_workers.subprocess.Popen', side_effect=track_process):
                with self.assertRaises(subprocess.TimeoutExpired):
                    profile_configuration(
                        ['unused.jpg'],
                        1,
                        1,
                        sleeper,
                        Path(sys.executable),
                        directory,
                        timeout_seconds=0.05,
                    )

            self.assertEqual(len(created), 1)
            self.assertIsNotNone(created[0].poll())
            log_path = directory / 'profile-1x1.stderr.log'
            self.assertEqual(stat.S_IMODE(log_path.stat().st_mode), 0o600)


if __name__ == '__main__':
    unittest.main()
