import unittest

from alignment_normalization import spoken


class NormalizationTests(unittest.TestCase):
    def test_year_and_hardware_readings(self):
        expected = {
            "2021": "twenty twenty one",
            "ps5": "p s five",
            "1080p": "ten eighty p",
            "1440p": "fourteen forty p",
            "4k": "four k",
            "gddr6": "g d d r six",
            "16": "sixteen",
            "250": "two hundred fifty",
        }
        for word, result in expected.items():
            with self.subTest(word=word):
                self.assertEqual(spoken(word), result.split())

    def test_contraction_and_ordinary_word(self):
        self.assertEqual(spoken("that's"), ["that's"])
        self.assertEqual(spoken("profitable"), ["profitable"])


if __name__ == "__main__":
    unittest.main()
