"""Offline negative tests for the runner. No scanner download or network."""
import importlib.util
import json
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("scanner", Path(__file__).with_name("security-scan.py"))
scanner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scanner)


class ScanTests(unittest.TestCase):
    def test_review_is_single_use_and_bound_to_source(self):
        probe = {"path": "tests/fixtures/csp-eval-probe.js", "check_id": "dynamic-code",
                 "start": {"line": 2}, "end": {"line": 2}}
        self.assertEqual(list(scanner.unreviewed([probe, probe])), [probe])
        with patch.object(Path, "read_text", return_value="\nchanged statement"):
            self.assertEqual(list(scanner.unreviewed([probe])), [probe])

    def test_checksums_require_matching_bytes_and_expected_manifest(self):
        filename = "asset-integrity.json"
        digest = scanner.hashlib.sha256(Path("SECURITY.md").read_bytes()).hexdigest()
        line = f'  "SECURITY.md": "{digest}",'
        self.assertTrue(scanner.verified_checksum(filename, line))
        self.assertFalse(scanner.verified_checksum("other.json", line))
        with patch.object(Path, "read_bytes", return_value=b"changed bytes"):
            self.assertFalse(scanner.verified_checksum(filename, line))

    def test_opengrep_fails_on_missing_coverage_errors_and_inconsistent_status(self):
        for code, files, errors in [(0, [], []), (0, ["a.js"], [1]), (1, ["a.js"], []), (2, [], [])]:
            report = {"results": [], "errors": errors, "paths": {"scanned": files}}
            result = subprocess.CompletedProcess([], code, json.dumps(report))
            with patch.object(subprocess, "run", return_value=result), self.assertRaises(SystemExit):
                scanner.opengrep("opengrep", [Path("a.js")])

    def test_gitleaks_requires_consistent_results_and_rejects_new_credentials(self):
        def run(code, flags):
            def fake(args, **kwargs):
                Path(args[args.index("--report-path") + 1]).write_text(json.dumps(flags))
                return subprocess.CompletedProcess(args, code)
            with patch.object(subprocess, "run", fake):
                scanner.check_credentials("gitleaks")

        run(0, [])
        native = "scripts/test-native-cloud-sync.mjs"
        lines = Path(native).read_text().splitlines()
        number = next(i for i, line in enumerate(lines, 1) if line.startswith("const anonKey = "))
        reviewed = {"RuleID": "jwt", "File": native, "StartLine": number, "EndLine": number}
        run(23, [reviewed])
        sample = next(i for i, line in enumerate(lines, 1)
                      if line.startswith("assert.equal(pinnedSupabaseConfig") and "sb_publishable_" in line)
        match = {"RuleID": "generic-api-key", "File": native, "StartLine": sample, "EndLine": sample}
        run(23, [{**match, "StartColumn": 1}, {**match, "StartColumn": 2}])
        with patch.object(Path, "read_text", side_effect=[
                json.dumps([match, {**match, "StartLine": sample+1, "EndLine": sample+1}]),
                "\n".join(lines), "\n".join(lines[:sample] + lines[sample-1:])]):
            with self.assertRaises(SystemExit):
                run(23, [match])
        with self.assertRaises(SystemExit):
            run(23, [reviewed, {**reviewed, "EndLine": number + 1}])
        flag = {"RuleID": "generic-api-key", "File": native,
                "StartLine": 1, "EndLine": 1}
        for code, flags in [(23, [flag]), (0, [flag]), (23, []), (2, [])]:
            with self.assertRaises(SystemExit):
                run(code, flags)


if __name__ == "__main__":
    unittest.main()
