import os
import runpy
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace


class EnglishOnlyProfileTests(unittest.TestCase):
    def test_profile_detail_does_not_time_a_nonexistent_bilingual_merge(self):
        script_dir = Path(__file__).parent
        sys.path.insert(0, str(script_dir))
        os.environ['LISTENING_OCR_PROFILE_DETAIL'] = '1'
        try:
            module = runpy.run_path(str(script_dir / 'subtitle-ocr.py'))

            class FakeEngine:
                def __call__(self, _path, return_word_box=False):
                    return SimpleNamespace(
                        elapse_list=[0, 0, 0],
                        txts=[],
                        scores=[],
                        boxes=[],
                    )

            profile = module['empty_request_profile']()
            lines = module['recognize_request'](
                {'path': 'unused.jpg', 'bilingual': False},
                (FakeEngine(), None),
                profile,
            )
        finally:
            os.environ.pop('LISTENING_OCR_PROFILE_DETAIL', None)
            sys.path.remove(str(script_dir))

        self.assertEqual(lines, [])
        self.assertEqual(profile['bilingualMergeSeconds'], 0)


if __name__ == '__main__':
    unittest.main()
