"""Prepare the B5g private MARS bundle from pinned Git objects; never place it in either checkout."""

import argparse
import base64
import csv
import hashlib
import json
import os
from pathlib import Path
import subprocess


ROOT = Path(__file__).resolve().parents[1]
CENSUS = ROOT / "docs" / "browser-emulation" / "b5g"
REVISION = "a76ee2e1ef147dffe78f90be99047362f2c7815f"
REPOSITORY = "davidfriscia/pcjs"
ROLE = {
    "system-bios": "system-bios", "video-option": "video-bios",
    "video-font": "character-rom", "disk-option": "controller-rom", "basic": "basic",
}
FORMAT = {
    "raw-bin": "bin", "raw-com": "bin", "raw-rom": "rom",
    "plain-hex-byte-stream": "hex-bytes", "intel-hex": "intel-hex",
    "txt-bytes-8le": "pcjs-text", "txt-hexdump-canonical": "hex-dump",
}
STATUS = {
    "exact-source-use-admitted-statically": "statically-admitted",
    "decoded-equivalent-only": "equivalent-only",
    "not-a-flat-payload": "not-supported",
    "original-container-not-admitted": "not-supported",
    "no-admitted-xml-use-demonstrated": "unverified",
}


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def load_csv(path):
    with path.open(newline="", encoding="utf-8") as file:
        return list(csv.DictReader(file))


def build(pcjs):
    env = dict(os.environ, GIT_NO_LAZY_FETCH="1", GIT_NO_REPLACE_OBJECTS="1", GIT_ALLOW_PROTOCOL="")
    cmd = ["git", "-C", str(pcjs), "cat-file", "--batch"]
    entries = []

    def item(path, representation, status, role="", version=""):
        return {
            "source": {"kind": "repository", "label": path, "repository": REPOSITORY,
                       "revision": REVISION, "runtimeEvidence": status},
            "metadata": {"name": Path(path).name, "kind": ROLE.get(role, "other"),
                         "version": version[:120] or None},
            "representation": representation,
        }

    def rep(git, path, format_, expected_sha, expected_bytes, decoded_sha="", decoded_bytes=""):
        if not path.startswith(("machines/pcx86/", "software/pcx86/test/cpu/bin/")) or "\n" in path:
            raise ValueError(f"Unexpected firmware path: {path}")
        git.stdin.write(f"{REVISION}:{path}\n".encode())
        git.stdin.flush()
        _, kind, size = git.stdout.readline().split()
        if kind != b"blob" or int(size) != int(expected_bytes) or int(size) > 524288:
            raise ValueError(f"Unexpected pinned Git input: {path}")
        data = git.stdout.read(int(size))
        if git.stdout.read(1) != b"\n" or sha256(data) != expected_sha:
            raise ValueError(f"Original integrity mismatch: {path}")
        return {"format": format_, "original": {"sha256": expected_sha, "bytes": len(data)},
                "normalized": {"sha256": decoded_sha, "bytes": int(decoded_bytes)} if decoded_sha else None,
                "base64": base64.b64encode(data).decode("ascii")}

    with subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env) as git:
        try:
            for row in load_csv(CENSUS / "firmware-inventory.csv"):
                if row["revision"] != REVISION:
                    raise ValueError("Unexpected census revision")
                fmt = row["file_format"]
                representation = "archival" if not row["decoded_sha256"] else FORMAT.get(fmt)
                if not representation:
                    # Several historical .json files use PCjs' JSON5 numeric syntax.
                    if fmt.startswith(("json-", "json5-")):
                        representation = "pcjs-json5"
                    else:
                        raise ValueError(f"Unknown normalized format {fmt}")
                asset = rep(git, row["path"], representation, row["file_sha256"], row["file_bytes"],
                            row["decoded_sha256"], row["decoded_bytes"])
                entries.append(item(row["path"], asset, STATUS[row["b5f5_static_evidence"]],
                                    row["role"], row["version_or_part_in_path"]))
            for row in load_csv(CENSUS / "inventory" / "pcx86_firmware_b3_package_join.csv"):
                if row["path"].lower().endswith(".sdf"):
                    asset = rep(git, row["path"], "archival", row["original_sha256"], row["original_bytes"])
                    entries.append(item(row["path"], asset, "not-supported"))
        finally:
            git.stdin.close()
    for row in load_csv(CENSUS / "inventory" / "pcx86_firmware_unresolved_native.csv"):
        entries.append(item(row["raw_reference"].lstrip("/"), None, "not-supported", "system-bios"))
    return {"format": "emucat.firmware-library", "version": 1, "target": "MARS", "entries": entries}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pcjs", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    output = args.output.resolve()
    pcjs = args.pcjs.resolve()
    if output.is_relative_to(ROOT) or output.is_relative_to(pcjs):
        parser.error("The private bundle must be outside both repositories")
    bundle = build(pcjs)
    contents = (json.dumps(bundle, separators=(",", ":"), ensure_ascii=True) + "\n").encode()
    with output.open("xb") as file:
        file.write(contents)
    print(f"{len(bundle['entries'])} records, {len(contents)} bytes, SHA-256 {sha256(contents)}")
