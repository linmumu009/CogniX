"""Physical occupancy is read from controlled files, independent of the scoring law."""

from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

from checks.cache_files import Directory


class FileDemo(TestCase):
    def test_directory_contents_are_used_on_every_request(self):
        with TemporaryDirectory() as root:
            d = Directory(Path(root))
            x = "11001010"
            self.assertEqual(d.observe("test", "scope", "id", x), 1)
            (d.keys / "1100").unlink()
            self.assertEqual(d.observe("test", "scope", "id", x), 0)
            (d.keys / "1001").write_bytes(b"new reservation")
            self.assertEqual(d.observe("test", "scope", "id", x), 1)
            self.assertEqual(d.measured["test"], 3)

    def test_interaction_and_independent_change(self):
        with TemporaryDirectory() as root:
            d = Directory(Path(root))
            for w in (
                "000000000000",
                "000100000000",
                "000100001000",
                "000010000000",
                "010001001100",
            ):
                d.mode = "stable"
                y = d.observe("test", "a", "1", w)
                d.mode = "repeat"
                self.assertEqual(d.observe("test", "a", "1", w), y ^ int(w[3] != w[-4]))
                d.mode = "other"
                self.assertEqual(d.observe("test", "a", "1", w), y ^ int(w[4]))

    def test_malformed_keys_are_rejected_before_io(self):
        with TemporaryDirectory() as root:
            d = Directory(Path(root))
            for w in ("", "001", "....", "110A", "000/11"):
                with self.assertRaises(AssertionError):
                    d.observe("test", "a", "1", w)
            self.assertFalse(d.status.exists())
            self.assertFalse(d.measured)
