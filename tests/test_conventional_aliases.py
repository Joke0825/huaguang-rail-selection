import importlib.util
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / 'geo' / 'build-conventional.py'
spec = importlib.util.spec_from_file_location('build_conventional', SCRIPT)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class ConventionalAliasTests(unittest.TestCase):
    def test_reuses_importer_normalization_and_expands_multiple_suffixes(self):
        self.assertEqual(module.route_aliases(' V1171／4 '), ['V1171', 'V1174'])
        self.assertEqual(module.route_aliases('V814/1/4'), ['V814', 'V811'])
        self.assertEqual(module.route_aliases('G353/G356'), ['G353', 'G356'])


if __name__ == '__main__':
    unittest.main()
