"""Run pinned tools against the checkout without uploading source or findings."""
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile


# Review only exact statements in tooling and tests. A changed statement or a
# second copy must be reviewed again. Never exempt a file or a whole rule.
REVIEWED = {
    # Compile-only syntax checks, never invoked.
    ("dynamic-code", "scripts/audit-assets.mjs", "c870869cc2f0e988701d8ee5980dc67811e755c7ae7b5d13a67c97faf2890cce"),
    ("dynamic-code", "scripts/audit-site.mjs", "2243603da4919d014a2e4bcf96aaac76089afc6c5b2f740e3b3d8b516ac81d0c"),
    ("dynamic-code", "scripts/audit-site.mjs", "bd0034e98de5dd776a180db553af6d8f14aa91c1f39864885717b2fc30e433f5"),
    ("dynamic-code", "scripts/bump-asset.mjs", "46ab0fc08a2394d91655218865eb44d4044ab2835d4b4aa63a3b9b9be81551d2"),
    # Native auth test harness and the intentional CSP enforcement probe.
    ("dynamic-code", "scripts/test-native-cloud-sync.mjs", "e598b012e479fef9c5230ce985e54f83d65cd27666e871034df17d3e568fadab"),
    ("dynamic-code", "scripts/test-native-cloud-sync.mjs", "c0898e3a437f2c22b377fbd4db2d33b34869f071ff1fe7f5722c2e5f228fcf8a"),
    ("dynamic-code", "tests/fixtures/csp-eval-probe.js", "b3b56c10ab5b4007fe24cf8a4972b0d15ecebd25089f74357b3be94af5c666d9"),
    # Local database fixture. Include the preceding column allowlist assertion.
    ("untrusted-backend-input", "scripts/test-tenant-rls.mjs", "0c6c4d92272bedfd0811c558e98d782b426d6add4837dd3aad6bee949ceb6605"),
}


def unreviewed(hits):
    remaining = REVIEWED.copy()
    for hit in hits:
        path = Path(hit["path"])
        rule = hit["check_id"]
        start = hit["start"]["line"] - 1
        if rule == "untrusted-backend-input":
            start = max(0, start - 1)
        lines = path.read_text().splitlines()[start:hit["end"]["line"]]
        key = (rule, str(path), hashlib.sha256("\n".join(lines).encode()).hexdigest())
        if key in remaining:
            remaining.remove(key)
        else:
            yield hit


def opengrep(binary, files):
    result = subprocess.run([
        binary, "scan", "--config", ".github/security/occulert.yml",
        "--disable-nosem", "--no-rewrite-rule-ids", "--strict", "--error",
        "--json", "--", *files
    ], capture_output=True)
    if result.returncode not in (0, 1):
        raise SystemExit(f"OpenGrep failed (exit {result.returncode}). Check the rules and scanner version.")
    report = json.loads(result.stdout)
    if report["errors"]:
        raise SystemExit(f'OpenGrep reported {len(report["errors"])} analysis errors.')
    scanned = {Path(name).resolve() for name in report["paths"]["scanned"]}
    missing = {path.resolve() for path in files} - scanned
    if missing or not files:
        raise SystemExit(f"OpenGrep coverage incomplete ({len(missing)} missing of {len(files)}).")
    if result.returncode != int(bool(report["results"])):
        raise SystemExit("OpenGrep results disagree with the exit code.")
    return report["results"]


# Synthetic JWT, public key sample and storage name from the native auth tests.
# The Stripe test strings exercise the shape of a key, never a live account.
FIXTURES = {
    ("generic-api-key", "scripts/test-native-cloud-sync.mjs", "97049cd4f50bfc1d59c4e29b923603157f9b49c9230aa83a01d15f90f8b777f6"),
    ("jwt", "scripts/test-native-cloud-sync.mjs", "97049cd4f50bfc1d59c4e29b923603157f9b49c9230aa83a01d15f90f8b777f6"),
    ("generic-api-key", "scripts/test-native-cloud-sync.mjs", "800b3c130f6ad545f8c9571144e496499259cfa8754b3e6575e4f9fb866913c0"),
    ("generic-api-key", "scripts/test-native-cloud-sync.mjs", "b51ba969b7baf287886ad66b089b9771ea3348ed6a4a16ca0c717c3b7f34e17d"),
    ("stripe-access-token", "scripts/test-fleet-ask.mjs", "8d98f15c0933694d4e30982da8ec3840d4115b8659cc03c9104c7fa2a9e14c8e"),
    ("stripe-access-token", "scripts/test-account-deletion.mjs", "865914bcad127f9ec38a2c3cdec19efedadf90704d37d7f3dbc895bc7833de48"),
    ("stripe-access-token", "scripts/test-account-deletion.mjs", "11c86784caef4658d6b3a041b18527cef70486f114303040ab7a4efc1b95fc0e"),
}


def verified_checksum(path, line):
    # Gitleaks matches "auth" in filenames. Recalculate the actual file digest.
    if path not in {"asset-integrity.json", "vendor/supabase-2.112.3/upstream.json"}:
        return False
    pair = re.fullmatch(r'\s*"([a-zA-Z0-9./_-]+)": "([a-f0-9]{64})",?', line)
    if not pair:
        return False
    asset = Path(pair[1])
    if asset.is_absolute() or ".." in asset.parts or asset.resolve() != Path.cwd() / asset:
        return False
    return asset.is_file() and hashlib.sha256(asset.read_bytes()).hexdigest() == pair[2]


def check_credentials(binary):
    if any(Path(name).exists() for name in (".gitleaksignore", ".gitleaks.toml")):
        raise SystemExit("Unexpected Gitleaks override in the checkout.")
    with tempfile.TemporaryDirectory() as tmp:
        report = Path(tmp, "redacted.json")
        result = subprocess.run([binary, "dir", "--no-banner", "--redact=100",
                                 "--ignore-gitleaks-allow", "--report-path", report,
                                 "--exit-code=23", "."], capture_output=True)
        if result.returncode not in (0, 23):
            raise SystemExit(f"Gitleaks failed (exit {result.returncode}).")
        flags = json.loads(report.read_text())
    if not isinstance(flags, list) or bool(flags) != (result.returncode == 23):
        raise SystemExit("Gitleaks results disagree with the exit code.")
    reviewed_lines = {}
    checksums = 0
    unknown = 0
    for item in flags:
        rule, path, number = item["RuleID"], item["File"], item["StartLine"]
        manifest = path in {"asset-integrity.json", "vendor/supabase-2.112.3/upstream.json"}
        fixture = any((rule, path) == entry[:2] for entry in FIXTURES)
        if (manifest or fixture) and item["EndLine"] == number and number >= 1:
            line = Path(path).read_text().splitlines()[number - 1]
            if rule == "generic-api-key" and verified_checksum(path, line):
                checksums += 1
                continue
            key = (rule, path, hashlib.sha256(line.encode()).hexdigest())
            # A single assertion can contain the same literal as input and expected output.
            # Match that exact statement once, even if the tool reports both columns.
            if key in FIXTURES and reviewed_lines.setdefault(key, number) == number:
                continue
        unknown += 1
    print(f"Gitleaks verified {checksums} checksums and {len(flags)-unknown-checksums} fixture matches. "
          f"Unreviewed: {unknown}.")
    if unknown:
        raise SystemExit("Inspect the Gitleaks report locally before proceeding.")


def main(tools):
    # Check both parsers with synthetic violations outside the source tree.
    with tempfile.TemporaryDirectory() as tmp:
        probes = [Path(tmp, "probe.js"), Path(tmp, "probe.ts")]
        for probe in probes:
            probe.write_text("const options = { rejectUnauthorized: false };\n")
        hits = opengrep(tools / "opengrep", probes)
        detected = {Path(hit["path"]).resolve() for hit in hits
                    if hit["check_id"] == "disabled-tls-verification"}
        if detected != {path.resolve() for path in probes}:
            raise SystemExit("OpenGrep did not detect both synthetic violations.")

    tracked = subprocess.check_output(["git", "ls-files", "-z"]).decode().split("\0")
    files = [Path(name) for name in tracked
             if name.endswith((".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".mts", ".cts"))
             and not name.startswith("vendor/") and not name.endswith(".d.ts")]
    if any(path.is_symlink() or not path.is_file() for path in files):
        raise SystemExit("Expected a regular file for each tracked source path.")
    # Never print the report, source snippets or secret values into the Actions log.
    raw = opengrep(tools / "opengrep", files)
    hits = list(unreviewed(raw))
    print(f"OpenGrep scanned {len(files)} source files. Reviewed: {len(raw)-len(hits)}. New: {len(hits)}.")
    for hit in hits[:25]:
        print("Review:", json.dumps([hit["check_id"], hit["path"], hit["start"]["line"]]))
    check_credentials(tools / "gitleaks")
    if hits:
        raise SystemExit("OpenGrep findings require review.")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
