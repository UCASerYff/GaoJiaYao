import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from storage import Library


def document(*recipes):
    return json.dumps({"schema": 1, "recipes": recipes, "meals": [], "purchases": []}, ensure_ascii=False)


class LibraryTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.directory = Path(temporary.name) / "GaoJiaYao"
        self.library = Library(self.directory)

    def test_atomic_save_preserves_utf8_and_refuses_external_change(self):
        self.assertEqual(self.library.load(), {"ok": True, "value": None})
        first = document("番茄炒蛋")
        self.assertTrue(self.library.save(first)["ok"])
        self.assertEqual(self.library.path.read_text(encoding="utf-8"), first)
        other = document("蛋花汤")
        self.library.path.write_text(other, encoding="utf-8")
        self.assertFalse(self.library.save(document("清蒸豆腐"))["ok"])
        self.assertEqual(self.library.path.read_text(encoding="utf-8"), other)
        self.assertEqual(Library(self.directory).load(), {"ok": True, "value": other})
        self.assertEqual(list(self.directory.iterdir()), [self.library.path])

    def test_unknown_directory_and_malformed_existing_file_are_preserved(self):
        self.directory.mkdir()
        unrelated = self.directory / "unknown.txt"
        unrelated.write_text("keep", encoding="utf-8")
        self.assertFalse(self.library.load()["ok"])
        self.assertFalse(self.library.save(document())["ok"])
        self.assertFalse(self.library.path.exists())
        self.library.path.write_bytes(b"{broken")
        self.assertFalse(self.library.load()["ok"])
        self.assertFalse(self.library.save(document())["ok"])
        self.assertEqual(self.library.path.read_bytes(), b"{broken")
        self.assertEqual(unrelated.read_text(encoding="utf-8"), "keep")

    def test_version_one_can_upgrade_and_future_or_partial_data_is_refused(self):
        self.directory.mkdir()
        old = document("番茄炒蛋")
        self.library.path.write_text(old, encoding="utf-8")
        self.assertEqual(self.library.load(), {"ok": True, "value": old})
        next_data = json.loads(old)
        next_data.update(schema=2, stock=[], stockTransactions=[], manualItems=[], shoppingAdjustments=[],
                         shoppingOptions={"shortagesOnly": False}, cookLogs=[], cooking=None, timers=[])
        updated = json.dumps(next_data, ensure_ascii=False)
        for bad in ({**next_data, "schema": 3}, {**next_data, "stock": None}):
            self.assertFalse(self.library.save(json.dumps(bad))["ok"])
            self.assertEqual(self.library.path.read_text(encoding="utf-8"), old)
        self.assertTrue(self.library.save(updated)["ok"])
        self.assertEqual(Library(self.directory).load(), {"ok": True, "value": updated})


if __name__ == "__main__":
    unittest.main()
