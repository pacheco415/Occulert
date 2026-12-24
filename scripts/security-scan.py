"""Run pinned tools against the checkout without uploading source or findings."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile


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
    hits = opengrep(tools / "opengrep", files)
    print(f"OpenGrep scanned {len(files)} source files. Findings: {len(hits)}.")
    for hit in hits[:25]:
        print("Review:", json.dumps([hit["check_id"], hit["path"], hit["start"]["line"]]))
    secrets = subprocess.run([tools / "gitleaks", "dir", "--no-banner", "--redact=100",
                              "--exit-code=23", "."], capture_output=True)
    if secrets.returncode == 23:
        raise SystemExit("Gitleaks flagged potential credentials. Inspect privately before proceeding.")
    if secrets.returncode:
        raise SystemExit(f"Gitleaks failed (exit {secrets.returncode}).")
    print("Gitleaks completed with no findings in the checkout.")
    if hits:
        raise SystemExit("OpenGrep findings require review.")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
