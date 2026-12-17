"""Offline metadata-only PCx86 census. Run with Python 3.10+ and local Git.

py -3.10 pcx86_firmware_census.py --repo C:\\Users\\david\\src\\pcjs --revision HEAD --out .

Reads committed blobs, never the worktree; no network or repo writes.
See the accompanying methodology for scopes and interpretation.
"""

import argparse
import csv
import hashlib
import json
import os
import posixpath as pp
import re
import subprocess
from collections import Counter, defaultdict
from functools import lru_cache
from pathlib import Path
from urllib.parse import unquote, urlsplit
from xml.etree import ElementTree as ET


BASE = "machines/pcx86/"
RELEASE = "pcx86-emucat-abi3-b5f5"
RELEASE_SOURCE = "39729bd4e0ee2070147e4c0e76feb2de1f5f862c"
RELEASE_PROFILE_SHA256 = "02a9dc1b9193bc3f2d806870393c3d457f4eedf5f56683630ca42409a071b4c5"
B3_PACKAGE_SHA256 = "84d5a66f55d34b58f03eeff946f68d636610b0d7740b7ee2db8220b17cbee080"
B3_REVISION = "7461b71afee6af4ff997d65602ef33b9d9ad28f4"
TEST386 = "software/pcx86/test/cpu/bin/test386"
EXTENSIONS = {".bin", ".rom", ".hex", ".json5", ".json"}
JSON_TOKEN = re.compile(
    r'"(?:\\.|[^"\\])*"|//[^\r\n]*|/\*[\s\S]*?\*/|(?<![\w])-?0[xX][0-9a-fA-F]+'
)
DATE = re.compile(r"(?<!\d)(?:19|20)\d\d-\d\d-\d\d(?!\d)")
VERSION = re.compile(r"(?:rev(?:ision)?[ -]?[0-9A-Z]+|v(?:er(?:sion)?)?[ -]?\d+(?:\.\d+)*|"
                     r"(?<!\d)\d{6}-\d{3}[A-Z]?)(?![a-z\d])", re.I)
FW_LINK = re.compile(r"\]\(([^()\s]+\.(?:json5?|rom|bin|hex|txt))(?=[)#\s])|"
                     r"--(file|merge|output)=([^ \t\r\n`]+)", re.I)
NAMED_DUMP = re.compile(r"(?<![\w/.-])([A-Za-z0-9][A-Za-z0-9_./-]*\.(?:bin|rom|hex))(?![\w/.-])", re.I)
HEX_LINE = re.compile(r"^([0-9A-Fa-f]{8})\s+((?:[0-9a-fA-F]{2}\s+){1,16})\|.{1,16}\|$")


def text_payload_path(path):
    return (path.lower().endswith(".txt") and
            (path.startswith(BASE + "scp/rom/") and pp.basename(path).startswith("MON86") or
             path.startswith(BASE + "compaq/portable/rom/bios/")))


class Tree:
    def __init__(self, repo, revision):
        self.repo = repo
        self.rev = self.git("rev-parse", "--verify", "--end-of-options", revision + "^{commit}").decode().strip()
        self.files = {}
        for record in self.git("ls-tree", "-rz", self.rev).split(b"\0"):
            if not record:
                continue
            meta, path = record.split(b"\t", 1)
            mode, typ, oid = meta.decode().split()
            if typ == "blob" and mode != "120000":
                self.files[path.decode()] = oid
        self.case = defaultdict(list)
        for path in self.files:
            self.case[path.casefold()].append(path)
        self.batch = subprocess.Popen(
            ["git", "--no-pager", "-C", repo, "cat-file", "--batch"],
            env=self.env(), stdin=subprocess.PIPE, stdout=subprocess.PIPE
        )

    @staticmethod
    def env():
        return dict(os.environ, GIT_NO_LAZY_FETCH="1", GIT_TERMINAL_PROMPT="0", GIT_OPTIONAL_LOCKS="0")

    def git(self, *args):
        return subprocess.check_output(["git", "--no-pager", "-C", self.repo, *args], env=self.env())

    @lru_cache(maxsize=None)
    def blob(self, path):
        self.batch.stdin.write(self.files[path].encode() + b"\n")
        self.batch.stdin.flush()
        oid, typ, size = self.batch.stdout.readline().split()
        assert typ == b"blob" and oid.decode() == self.files[path]
        data = self.batch.stdout.read(int(size))
        if len(data) != int(size) or self.batch.stdout.read(1) != b"\n":
            raise RuntimeError("truncated Git blob: " + path)
        return data

    def resolve(self, origin, link, base=None):
        url = urlsplit(link)
        if (url.scheme and url.scheme not in {"http", "https"}) or (
            url.netloc and url.netloc.lower() not in {"www.pcjs.org", "pcjs.org"}
        ):
            return "external-unchecked", "", ""
        raw = unquote(url.path)
        if not raw:
            return "invalid-path", "", ""
        path = pp.normpath(raw.lstrip("/") if raw.startswith("/") else
                           pp.join(base if base is not None else pp.dirname(origin), raw))
        if path in self.files:
            return "exact-tree-path", path, ""
        known = self.case.get(path.casefold(), ())
        if known:
            return "case-mismatch", "", " | ".join(known)
        if path.startswith("devices/pcx86/"):
            known = BASE + path[len("devices/pcx86/"):]
            if known in self.files:
                return "legacy-path-missing", "", known
        return "missing-tree-path", "", path

    def close(self):
        self.batch.stdin.close()
        self.batch.stdout.close()
        if self.batch.wait():
            raise RuntimeError("git cat-file failed")


def source_text(data):
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode("cp437")


def local_json(data):
    """JSON plus the observed PCjs comments, numeric hex and trailing commas; no eval."""
    def token(match):
        s = match[0]
        return s if s.startswith('"') else " " if s.startswith("/") else str(int(s, 16))

    clean = JSON_TOKEN.sub(token, data.decode("utf-8-sig"))
    clean = re.sub(r'"(?:\\.|[^"\\])*"|,\s*(?=[}\]])',
                   lambda match: match[0] if match[0].startswith('"') else "", clean)
    return json.loads(clean)


def intel_hex(text):
    result, base, eof = {}, 0, False
    for line in text.rstrip("\x1a").splitlines():
        if not line.strip():
            continue
        if eof or not line.startswith(":"):
            raise ValueError("bad Intel HEX record sequence")
        rec = bytes.fromhex(line[1:])
        n, hi, lo, kind = rec[:4]
        if len(rec) != n + 5 or (sum(rec) & 255):
            raise ValueError("bad Intel HEX record length or checksum")
        payload = rec[4:-1]
        if kind == 1 and n == 0:
            eof = True
        elif kind == 0 and n == 0 and not hi and not lo:
            eof = True  # Legacy SCP zero-length data EOF; followed by CP/M padding.
        elif kind == 0:
            for i, value in enumerate(payload, base + (hi << 8) + lo):
                if i in result:
                    raise ValueError("overlapping Intel HEX records")
                result[i] = value
        elif kind in (2, 4) and n == 2:
            base = int.from_bytes(payload, "big") << (4 if kind == 2 else 16)
        elif kind not in (3, 5) or n != 4:
            raise ValueError("unsupported Intel HEX record")
    if not result or not eof:
        raise ValueError("empty or incomplete Intel HEX")
    return result


def canonical_hexdump(raw):
    lines = raw.decode("ascii").splitlines()
    end = int(lines.pop(), 16)
    result = bytearray()
    repeated = False
    for line in lines:
        if line == "*" and len(result) >= 16 and not repeated:
            repeated = True
            continue
        match = HEX_LINE.fullmatch(line)
        if not match:
            raise ValueError("unexpected hexdump line")
        offset = int(match[1], 16)
        if repeated:
            gap = offset - len(result)
            if gap < 16 or gap % 16:
                raise ValueError("invalid repeated hexdump span")
            result.extend(bytes(result[-16:]) * (gap // 16))
            repeated = False
        if len(result) != offset:
            raise ValueError("unexpected hexdump offset or line")
        result.extend(bytes.fromhex(match[2]))
    if repeated:
        gap = end - len(result)
        if gap < 16 or gap % 16:
            raise ValueError("invalid terminal repeated hexdump span")
        result.extend(bytes(result[-16:]) * (gap // 16))
    if not result or len(result) != end:
        raise ValueError("hexdump end offset is inconsistent")
    return bytes(result)


def decode(path, raw):
    ext = pp.splitext(path)[1].lower()
    if ext in {".bin", ".rom"} or path == TEST386 + ".com":
        return "raw-" + ext[1:], raw, {}, ""
    if ext == ".hex":
        text = raw.decode("ascii").strip()
        if text.startswith(":"):
            records = intel_hex(text)
            lo, hi = min(records), max(records)
            if hi - lo + 1 != len(records):
                return "intel-hex-sparse", None, {"sparseRecords": records}, hex(lo)
            return "intel-hex", bytes(records[i] for i in range(lo, hi + 1)), {}, hex(lo)
        if not re.fullmatch(r"(?:[0-9a-fA-F]{2}\s+)*[0-9a-fA-F]{2}", text):
            raise ValueError("unrecognized plain HEX layout")
        return "plain-hex-byte-stream", bytes.fromhex(text), {}, ""
    if ext == ".txt":
        if "/scp/rom/" in path:
            return "txt-hexdump-canonical", canonical_hexdump(raw), {}, "0x0"
        raw = b"{" + raw + b"}" if not raw.lstrip().startswith(b"{") else raw
    obj = local_json(raw)
    if isinstance(obj, dict) and obj.get("class") in {"rom", "video", "ram"}:
        return "json-component", None, obj, ""
    if isinstance(obj, dict):
        widths = {"bytes": 8, "words": 16, "longs": 32, "values": obj.get("width")}
        for key, width in widths.items():
            if key in obj:
                values = obj[key]
                if width not in (8, 16, 32) or not isinstance(values, list) or not values:
                    raise ValueError("unsupported PCjs value width or shape")
                if any(type(x) is not int or not -(1 << (width - 1)) <= x < (1 << width) for x in values):
                    raise ValueError("invalid PCjs integer range")
                mask = (1 << width) - 1
                data = b"".join((x & mask).to_bytes(width // 8, "little") for x in values)
                return ext[1:] + f"-{key}-{width}le", data, obj, ""
    raise ValueError("unrecognized firmware container")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def joined(items):
    return " | ".join(sorted({str(item) for item in items if item is not None and item != ""}))


def value(obj):
    if isinstance(obj, (list, dict)):
        return json.dumps(obj, separators=(",", ":"))
    return "" if obj is None else str(obj)


def number(s):
    try:
        return int(s, 0)
    except (TypeError, ValueError):
        return None


def area(path):
    rel = path.removeprefix(BASE)
    p = rel.split("/")
    marker = next((i for i, part in enumerate(p) if part in {"rom", "video"}), None)
    if marker is None:
        marker = len(p) - 1
    if p[marker] == "video" or (p[0] == "devices" and len(p) >= 4):
        marker += 1
    return BASE + "/".join(p[:marker + 1])


def payload_candidate(path):
    if path == TEST386 + ".com":
        return True
    if not path.startswith(BASE):
        return False
    parts = path.removeprefix(BASE).split("/")
    return text_payload_path(path) or (pp.splitext(path)[1].lower() in EXTENSIONS and
            (bool({"rom", "video"} & set(parts[:-1])) or parts[0] == "devices"))


def role(path):
    low = path.lower()
    if low.startswith(TEST386 + "."):
        return "diagnostic-rom-synthetic"
    if "/scp/rom/" in low:
        return "monitor"
    if "/basic/" in low:
        return "basic"
    if "/rom/hdc/" in low:
        return "disk-option"
    if "/video/none/" in low:
        return "video-option-synthetic"
    if any(f"/video/{x}/" in low for x in ("cga", "mda")):
        return "video-font"
    if "/video/" in low or "/devices/" in low:
        return "video-option"
    return "system-bios"


def representation(path, format_, data):
    if data is None:
        if format_ == "intel-hex-sparse":
            return "textual-dump-sparse-no-flat-image"
        return "descriptor" if format_ == "json-component" else "unparsed-candidate"
    if role(path) == "video-option-synthetic":
        return "synthetic-test-rom"
    if role(path) == "diagnostic-rom-synthetic":
        return "synthetic-diagnostic-rom-conversion" if format_.startswith("json") else "synthetic-diagnostic-rom-binary"
    if "/1986-09-04/" in path and "/deskpro386/" in path:
        return "memory-dump-low-rejected" if "-LO." in path else "memory-dump-high-not-chip"
    if format_.startswith(("json", "txt-")):
        return "pcjs-converted-image"
    if format_.endswith("hex") or "hex-" in format_:
        return "textual-dump-or-conversion"
    if pp.splitext(path)[1].lower() == ".bin":
        return "raw-dump"
    if "/5170/" in path or "/deskpro386/rom/1986-08-19/" in path:
        return "raw-combined-rom"
    if pp.basename(path) == "test.rom":
        return "local-test-image-provenance-unconfirmed"
    return "raw-rom-origin-see-evidence"


def source_files(tree, path):
    if path.startswith(TEST386 + "."):
        return ["software/pcx86/test/cpu/README.md", "software/pcx86/test/cpu/80386/test386.asm"]
    directory, root = pp.dirname(path), area(path)
    found = []
    while directory.startswith(BASE):
        for name in ("README.md", "README.TXT", "MD5SUM", "SHA256SUM", "makefile"):
            loc = pp.join(directory, name)
            if loc in tree.files:
                found.append(loc)
        if directory == root:
            break
        directory = pp.dirname(directory)
    return found


def provenance_note(path):
    if path.startswith(TEST386 + "."):
        return "Synthetic 80386 test program mapped as custom ROM in tools/pc/test386.json"
    notes = {
        "att/6300/rom/": "AT&T 6300 Shrine; two chip dumps, interleaved",
        "cdp/mpc1600/rom/": "minuszerodegrees.net; three 4 KiB chips, concatenated",
        "cdp/video/cga/": "CDP CGA character-generator ROM, documented v1.0",
        "olivetti/m24/rom/": "minuszerodegrees.net; two chip dumps, interleaved",
        "zenith/z150/rom/": "Vintage Computer Federation forum; two 16 KiB dumps, concatenated",
        "compaq/lte286/rom/": "EPROM-reader dumps; paired lanes; original chip digests in manifests",
        "compaq/portable/rom/": "Portable ROM revisions; see README for archived chip sources",
        "compaq/portable3/rom/": "Portable III ROM rev K; paired U89/U72, per revision table",
        "compaq/deskpro386/rom/1986-08-19/": "bitslasher physical Rev E EPROM dumps; paired lanes",
        "compaq/deskpro386/rom/1986-09-04/": "Rev F DOS DEBUG memory capture, not direct EPROM; LO fails ROM check",
        "compaq/deskpro386/rom/1988-01-28/": "Rev J.4 board ROMs dumped with EEPROM reader; paired lanes",
        "compaq/deskpro386/rom/1988-05-10/": "Rev K.2 from DeskPro 386/25; paired archival HEX lanes",
        "compaq/deskpro386/rom/1989-04-14/": "Rev N.1 reconstructed from two Al Kossow 16 KiB files",
        "compaq/video/ega/000412-001B/": "Bitsavers archive",
        "compaq/video/ega/000412-001E/": "Monty McGraw contributed adapter ROM",
        "compaq/video/ega/000412-001G/": "README attributes Rev G to Monty McGraw but its link points at Rev E",
        "devices/ati/vga/": "OS/2 Museum; interleaved chip dumps then extracted upper 32 KiB",
        "devices/paradise/vga/": "Physical EPROM dumps, two HEX byte lanes",
        "ibm/5170/rom/bios/": "IBM AT paired even/odd chip dumps; combined ROM and PCjs conversion",
        "ibm/video/none/": "Synthetic PCjs serial/headless option ROM; not a historical video adapter",
        "scp/rom/v15/": "SCP-DOS/MS-DOS copies and distinct hardware EPROM revisions; see archival README",
    }
    return next((note for prefix, note in notes.items() if path.startswith(BASE + prefix)), "")


def references(tree):
    xml, objects, warnings = {}, {}, []
    for path in tree.files:
        ext = pp.splitext(path)[1].lower()
        if ext == ".xml" and (path.startswith(BASE) or path.startswith("tools/pc/")):
            try:
                xml[path] = ET.fromstring(tree.blob(path))
            except ET.ParseError as err:
                warnings.append((path, "xml-parse-error", str(err)))
        elif ext == ".json" and (path.startswith(BASE) or re.fullmatch(r"tools/pc/[^/]+\.json", path)) and (
            not payload_candidate(path) and path not in {"tools/pc/files.json", "tools/pc/state386.json"}
        ):
            if set(path.split("/")) & {"diskettes", "discs", "releases"} and not path.endswith("/machine.json"):
                continue
            try:
                objects[path] = local_json(tree.blob(path))
            except (ValueError, UnicodeError) as err:
                warnings.append((path, "json-parse-error", type(err).__name__))

    for path in tree.files:
        if payload_candidate(path) and path.lower().endswith(".json"):
            try:
                obj = local_json(tree.blob(path))
            except (ValueError, UnicodeError):
                continue  # The payload census reports invalid containers.
            if isinstance(obj, dict) and obj.get("class") in {"rom", "video", "ram"}:
                objects[path] = obj

    rows = []
    def add(ctx, kind, decl, chain, tag, attrs, field, ref):
        status, target, candidate = tree.resolve(decl, ref)
        rows.append(dict(context=ctx, context_kind=kind, declaration=decl, inherited_via=" -> ".join(chain),
                         component_type=tag, component_id=value(attrs.get("id")), field=field,
                         raw_reference=ref, resolution=status, target=target, path_candidate=candidate,
                         address=value(attrs.get("addr")), load=value(attrs.get("load")),
                         exec_address=value(attrs.get("exec")), declared_size=value(attrs.get("size")),
                         address_aliases=value(attrs.get("alias")), notify=value(attrs.get("notify")),
                         model=value(attrs.get("model"))))
        return status, target

    def xml_walk(node, decl, ctx, kind, chain=(), override=None):
        tag = node.tag
        attrs = dict(node.attrib)
        attrs.update(override or {})
        if "ref" in attrs:
            ref = attrs.pop("ref")
            context_sensitive = tag in {"machine", "rom", "video", "ram"}
            status, next_path, _ = tree.resolve(decl, ref)
            if context_sensitive:
                add(ctx, kind, decl, chain, tag, attrs, "ref", ref)
            if status == "exact-tree-path" and next_path in xml and next_path not in (*chain, decl):
                xml_walk(xml[next_path], next_path, ctx, kind, (*chain, decl), attrs)
            elif next_path in (*chain, decl):
                warnings.append((ctx, "xml-ref-cycle", next_path))
            return
        for field in ("file", "fontROM", "rom", "bios"):
            ref = attrs.get(field)
            if ref and (tag in {"rom", "video"} or field in {"fontROM", "rom", "bios"} or
                        pp.splitext(urlsplit(ref).path)[1].lower() in {".rom", ".bin", ".json5", ".hex"}):
                add(ctx, kind, decl, chain, tag, attrs, field, ref)
        for child in node:
            xml_walk(child, decl, ctx, kind, chain)

    def json_walk(obj, decl, ctx, kind, chain=(), override=None):
        if isinstance(obj, str):
            status, next_path, _ = tree.resolve(decl, obj)
            target = objects.get(next_path, {})
            if isinstance(target, dict) and target.get("class") in {"rom", "video", "ram"}:
                tag = target["class"]
                add(ctx, kind, decl, chain, tag, target, "config", obj)
            elif re.search(r"/(?:rom|video)/", obj) and status != "exact-tree-path":
                add(ctx, kind, decl, chain, "unknown", {}, "config", obj)
            if status == "exact-tree-path" and next_path in objects and next_path not in (*chain, decl):
                json_walk(target, next_path, ctx, kind, (*chain, decl))
            elif next_path in (*chain, decl):
                warnings.append((ctx, "json-config-cycle", next_path))
            return
        if not isinstance(obj, dict):
            return
        attrs = {**obj, **(override or {})}
        tag = attrs.get("class", "")
        if isinstance(attrs.get("config"), str):
            ref = attrs.pop("config")
            status, next_path, _ = tree.resolve(decl, ref)
            if tag in {"rom", "video", "ram"} or (
                isinstance(objects.get(next_path), dict) and objects[next_path].get("class") in {"rom", "video", "ram"}
            ):
                add(ctx, kind, decl, chain, tag, attrs, "config", ref)
            if status == "exact-tree-path" and next_path in objects and next_path not in (*chain, decl):
                json_walk(objects[next_path], next_path, ctx, kind, (*chain, decl), attrs)
            elif next_path in (*chain, decl):
                warnings.append((ctx, "json-config-cycle", next_path))
            return
        for field in ("file", "fontROM", "rom", "bios"):
            if tag in {"rom", "video", "ram"} and isinstance(attrs.get(field), str):
                add(ctx, kind, decl, chain, tag, attrs, field, attrs[field])
        for child in attrs.get("components", []):
            json_walk(child, decl, ctx, kind, chain)
        if not tag and isinstance(attrs.get("machine"), dict) and attrs["machine"].get("type") == "pcx86":
            for component in ("rom", "video", "ram"):
                children = attrs.get(component, [])
                for child in children if isinstance(children, list) else [children]:
                    json_walk(child, decl, ctx, kind, chain, {"class": component})

    for path, node in xml.items():
        if node.tag == "machine" or path.endswith("/machine.xml"):
            kind = "xml-tool-root" if path.startswith("tools/") else "xml-machine"
        elif node.tag in {"rom", "video", "ram"} or any(n.tag == "rom" for n in node.iter()):
            kind = "xml-fragment"
        else:
            continue
        xml_walk(node, path, path, kind)
    for path, obj in objects.items():
        if isinstance(obj, dict) and ("components" in obj or "machine" in obj or
                                      obj.get("class") in {"rom", "video", "ram"}):
            kind = ("json-tool-root" if path.startswith("tools/") else
                    "json-machine" if "components" in obj or "machine" in obj else "json-fragment")
            json_walk(obj, path, path, kind)
    return rows, warnings


def documentation(tree, assets):
    edges, claims = [], []
    docs = {doc for path in assets for doc in source_files(tree, path)}
    for doc in sorted(docs):
        base = pp.dirname(doc)
        location = base
        for line_no, line in enumerate(source_text(tree.blob(doc)).splitlines(), 1):
            if pp.basename(doc) in ("SHA256SUM", "MD5SUM"):
                m = re.fullmatch(r"([a-fA-F0-9]{32}|[a-fA-F0-9]{64})\s+\*?(.+)", line.strip())
                if m:
                    name = m[2]
                    equivalent = next((p for p in assets if pp.dirname(p) == base and
                                       pp.splitext(pp.basename(p))[0] == pp.splitext(name)[0] and
                                       p.lower().endswith(".hex")), "")
                    claims.append((doc, line_no, name, m[1].lower(), equivalent))
                continue
            cd = re.search(r"^\s*cd\s+([A-Za-z0-9/._-]+)\s*$", line)
            if cd:
                location = pp.normpath(pp.join(base, cd[1]))
            matches = list(FW_LINK.finditer(line))
            for m in matches:
                ref = m[1] or m[3]
                if (pp.splitext(urlsplit(ref).path)[1].lower() not in EXTENSIONS and
                    not text_payload_path(pp.normpath(pp.join(base, ref)))):
                    continue
                status, target, candidate = tree.resolve(doc, ref, location if m[2] else base)
                kind = "conversion-" + m[2] if m[2] else "documentation-link"
                edges.append((doc, line_no, kind, ref, status, target, candidate))
            if matches:
                continue
            for m in NAMED_DUMP.finditer(line):
                ref = m[1]
                status, target, candidate = tree.resolve(doc, ref, location if line.startswith(("\t", "    ")) else base)
                edges.append((doc, line_no, "documented-filename", ref, status, target, candidate))
    return edges, claims


def write_csv(out, name, fields, rows):
    with (out / name).open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fields, lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


def load_b3(path):
    if path is None:
        return None
    if path.stat().st_size != 16901622:
        raise ValueError("B3 package size does not match the exact approved original")
    raw = path.read_bytes()
    if sha(raw) != B3_PACKAGE_SHA256:
        raise ValueError("B3 package SHA-256 does not match the exact approved original")
    package = json.loads(raw)
    if (package.get("kind"), package.get("version"), package.get("source")) != (
        "emucat-pcjs-hardware-library", 1, {"repository": "davidfriscia/pcjs", "commit": B3_REVISION}
    ):
        raise ValueError("B3 package identity does not match the approved inventory")
    # Use structured inventory metadata only. Never decode the package's payloads.
    inventory = package["inventory"]
    assets = inventory["firmware-assets"]
    rows = {asset["path"]: {key: asset[key] for key in (
        "availability", "original_sha256", "original_bytes", "decoded_sha256", "decoded_bytes", "format", "referenced",
    )} for asset in assets}
    if len(rows) != len(assets):
        raise ValueError("unexpected duplicate B3 firmware source paths")
    for row in rows.values():
        row["package_payload_key_present"] = row["original_sha256"] in package["payloads"]
    return rows, Counter(path for row in inventory["hardware-configurations"] for path in row["firmware"])


def b3_status(b3, current_sha, current_decoded_sha, supplied):
    if not supplied:
        return "package-not-supplied", ""
    if b3 is None:
        return "not-evidenced-in-b3", ""
    old_sha, old_decoded = b3["original_sha256"], b3["decoded_sha256"]
    if b3["availability"] == "missing":
        return "recorded-missing-in-b3", ""
    if not current_sha:
        return "b3-recorded-no-current-blob", ""
    if current_sha != old_sha:
        return "same-path-different-original", ""
    decoded = ("both-not-flat-decoded" if not old_decoded and not current_decoded_sha else
               "not-flat-decoded-in-b3" if not old_decoded else
               "not-flat-decoded-in-current-census" if not current_decoded_sha else
               "exact-decoded-sha256" if old_decoded == current_decoded_sha else "different-decoded-sha256")
    return "exact-path-and-original-sha256", decoded


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True)
    parser.add_argument("--revision", default="HEAD")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--b3-package", type=Path, help="optional exact original local B3 package; checked before writing")
    parser.add_argument("--admission-csv", type=Path, help="optional exact B5f.5 firmware-admission.mts report")
    args = parser.parse_args()
    out = args.out.resolve()
    if out.is_relative_to(Path(args.repo).resolve()):
        parser.error("--out must be outside the PCjs repository")
    try:
        b3 = load_b3(args.b3_package)
    except (ValueError, OSError) as err:
        parser.error(str(err))
    tree = Tree(args.repo, args.revision)
    try:
        admission = load_admission(tree, args.admission_csv)
        out.mkdir(parents=True, exist_ok=True)
        census(tree, out, b3, admission)
    except (ValueError, OSError) as err:
        parser.error(str(err))
    finally:
        tree.close()


def load_admission(tree, path):
    if path is None:
        return None
    if tree.git("diff", "--name-only", RELEASE_SOURCE, tree.rev,
                "--", "machines/pcx86", "devices/pcx86"):
        raise ValueError("the census source differs from the release PCx86 tree")
    with path.open(newline="", encoding="utf-8") as file:
        rows = list(csv.DictReader(file))
    expected = {p for p in tree.files if p.startswith(BASE) and p.endswith("/machine.xml")}
    if len(rows) != len(expected) or {r.get("root") for r in rows} != expected or any(
        r.get("source_revision") != RELEASE_SOURCE or r.get("result") not in
        {"statically-admitted", "projection-blocked", "profile-blocked", "firmware-blocked"}
        for r in rows
    ):
        raise ValueError("expected one admission result per exact release-source machine XML")
    uses = defaultdict(set)
    for row in rows:
        if row["result"] == "statically-admitted":
            paths = row["firmware_paths"].split(" | ")
            if not all(p in tree.files for p in paths):
                raise ValueError("admission CSV names an absent firmware path")
            for name in paths:
                uses[name].add(row["root"])
    return uses


def census(tree, out, historical, admission):
    refs, warns = references(tree)
    firmware_refs = {"file", "fontROM", "rom", "bios"}
    named = {r["target"] for r in refs if r["field"] in firmware_refs and r["target"]}
    assets, images, sparse = {}, {}, {}
    raw_groups, digest_groups = defaultdict(list), defaultdict(list)
    b3_assets, b3_associations = historical if historical is not None else ({}, Counter())
    root_kinds = {"xml-machine", "xml-tool-root", "json-machine", "json-tool-root"}
    for path in sorted({p for p in tree.files if payload_candidate(p)} | named):
        raw = tree.blob(path)
        try:
            format_, data, meta, origin = decode(path, raw)
            error = ""
        except (ValueError, UnicodeError) as err:
            format_, data, meta, origin = "unparsed", None, {}, ""
            error = str(err).splitlines()[0]
        docs = source_files(tree, path)
        raw_digest = sha(raw)
        data_digest = sha(data) if data is not None else ""
        raw_groups[raw_digest].append(path)
        if data is not None:
            images[path] = data
            digest_groups[data_digest].append(path)
        records = meta.get("sparseRecords", {})
        if records:
            sparse[path] = records
        dates = DATE.findall(path)
        date_tail = re.fullmatch(rb"\d\d/\d\d/\d\d", data[-11:-3]) if data else None
        option = bool(data and len(data) >= 3 and data.startswith(b"\x55\xaa") and data[2])
        option_size = data[2] * 512 if option else 0
        name = pp.basename(path)
        version = VERSION.findall(path)
        if name in {"BASIC100.rom", "BASIC100.json5", "BASIC110.rom", "BASIC110.json5"}:
            version = ["C1.00" if "100" in name else "C1.10"]
        if name.startswith("BIOS-143."):
            version = ["1.43"]
        elif name.startswith("BIOS-434."):
            version = ["4.34"]
        elif name.startswith("MPC_VID-"):
            version = ["1.0"]
        elif name.startswith("VGA_Wonder_V3-"):
            version = ["V3-1.02"]
        elif "/portable3/rom/" in path:
            version = ["Rev K"]
        desk_revs = {"1986-08-19": "Rev E", "1986-09-04": "Rev F", "1988-01-28": "Rev J.4",
                     "1988-05-10": "Rev K.2", "1989-04-14": "Rev N.1"}
        if "/deskpro386/rom/" in path and dates:
            version = [desk_revs[dates[0]], *version] if dates[0] in desk_revs else version
        docs_hits = []
        for doc in docs:
            if pp.basename(doc).lower() == "readme.md":
                rel = pp.relpath(path, pp.dirname(doc))
                for i, line in enumerate(source_text(tree.blob(doc)).splitlines(), 1):
                    if rel.lower() in line.lower() or name.lower() in line.lower():
                        docs_hits.append(f"{doc}:{i}")
        assets[path] = dict(revision=tree.rev, path=path, role=role(path), file_format=format_,
                            representation=representation(path, format_, data), git_blob=tree.files[path],
                            file_bytes=len(raw), file_sha256=raw_digest,
                            decoded_bytes=len(data) if data is not None else "", decoded_sha256=data_digest,
                            decoded_md5=hashlib.md5(data, usedforsecurity=False).hexdigest() if data is not None else "",
                            decoded_sum8=f"0x{sum(data) % 256:02x}" if data is not None else "",
                            date_in_path=joined(dates), bios_date_at_end_minus_11=date_tail[0].decode() if date_tail else "",
                            version_or_part_in_path=joined(version), hex_record_origin=origin,
                            hex_sparse_present_bytes=len(records) if records else "",
                            hex_sparse_span_bytes=max(records) - min(records) + 1 if records else "",
                            hex_sparse_same_stem_bin="", hex_sparse_comparable_bytes="", hex_sparse_matching_bytes="",
                            option_header_size=option_size or "",
                            option_declared_sum8=f"0x{sum(data[:option_size]) % 256:02x}" if option and
                            option_size <= len(data) else "",
                            source_docs=joined(docs), source_doc_mentions=joined(docs_hits),
                            provenance_note=provenance_note(path),
                            parse_error=error)

    for ref in refs:
        target = ref["target"] or ref["path_candidate"]
        asset = assets.get(target, {}) if ref["field"] in firmware_refs else {}
        observed = asset.get("decoded_bytes")
        expected = number(ref["declared_size"])
        ref["decoded_bytes_at_target_or_candidate"] = observed if observed is not None else ""
        ref["size_matches"] = str(observed == expected).lower() if observed not in (None, "") and expected else ""
        addr = number(ref["address"])
        if ref["component_type"] == "rom" and addr is not None and expected:
            aliased = bool(ref["address_aliases"]) and ref["address_aliases"] != "[]"
            alignment = 4096 if aliased else 1024
            ref["abi3_rom_alignment_only"] = str(addr % alignment == 0 and expected % alignment == 0).lower()
        else:
            ref["abi3_rom_alignment_only"] = ""
    by_asset, by_context = defaultdict(list), defaultdict(list)
    for row in refs:
        if row["field"] in firmware_refs:
            if row["target"] or row["path_candidate"] in assets:
                by_asset[row["target"] or row["path_candidate"]].append(row)
            if row["context_kind"] in root_kinds:
                by_context[row["context"]].append(row)

    docs, claims = documentation(tree, assets)
    for path, asset in assets.items():
        raw_group = raw_groups[asset["file_sha256"]]
        decoded_group = digest_groups[asset["decoded_sha256"]]
        uses = by_asset[path]
        exact_uses = [r for r in uses if r["target"]]
        stale = [r for r in uses if not r["target"]]
        old = b3_assets.get(path)
        status, decoded_status = b3_status(old, asset["file_sha256"], asset["decoded_sha256"], historical is not None)
        asset.update(file_duplicate_paths=joined(p for p in raw_group if p != path),
                     decoded_equivalent_paths=joined(p for p in decoded_group if p != path),
                     native_machine_uses=len({r["context"] for r in exact_uses if
                                              r["context_kind"] in root_kinds}),
                     native_component_ids=joined(r["component_id"] for r in exact_uses),
                     mapped_addresses=joined(r["address"] for r in exact_uses),
                     mapped_aliases=joined(r["address_aliases"] for r in exact_uses),
                     notify_routes=joined(r["notify"] for r in exact_uses),
                     unresolved_candidate_for=joined(r["raw_reference"] for r in stale),
                     same_machine_fw_paths=joined(other["target"] for r in exact_uses
                                                  for other in by_context.get(r["context"], ())
                                                  if other["target"] != path and other["target"]),
                     release_container_extension_ok=str(pp.splitext(path)[1] in
                                                        {".rom", ".bin", ".json", ".json5"}).lower()
                     if asset["decoded_sha256"] else "",
                     b3_status=status, b3_decoded_status=decoded_status,
                     b3_original_sha256=(old or {}).get("original_sha256"),
                     b3_decoded_sha256=(old or {}).get("decoded_sha256"),
                     b3_package_payload_key_present=value((old or {}).get("package_payload_key_present")),
                     b3_tuple_firmware_associations=b3_associations[path] if old is not None else "")
        admitted = admission.get(path, set()) if admission is not None else set()
        if not asset["decoded_sha256"]:
            runtime_status = "not-a-flat-payload"
        elif admission is None:
            runtime_status = "admission-report-not-supplied"
        elif admitted:
            runtime_status = "exact-source-use-admitted-statically"
        elif any(admission.get(other) for other in decoded_group):
            runtime_status = "decoded-equivalent-only"
        elif asset["release_container_extension_ok"] == "false":
            runtime_status = "original-container-not-admitted"
        else:
            runtime_status = "no-admitted-xml-use-demonstrated"
        asset.update(availability="present-in-git", b5f5_static_evidence=runtime_status,
                     b5f5_static_admitted_root_count=len(admitted) if admission is not None else "")

    relationships = []
    for big, data in images.items():
        for small, subset in images.items():
            if len(subset) >= len(data) or len(subset) < 512:
                continue
            if area(big) != area(small) and not ("/ibm/5160/rom/" in big and
                                                  "/ibm/5160/rom/basic/" in small):
                continue
            if (offset := data.find(subset)) >= 0:
                relationships.append((big, small, "embedded-contiguous", hex(offset)))
            if len(data) == 2 * len(subset):
                for lane in (0, 1):
                    if data[lane::2] == subset:
                        relationships.append((big, small, "interleaved-byte-lane", str(lane)))
    for path, records in sparse.items():
        raw_path = pp.splitext(path)[0] + ".BIN"
        if raw_path in images:
            lo = min(records)
            binary = images[raw_path]
            compared = sum(0 <= i - lo < len(binary) for i in records)
            matches = sum(0 <= i - lo < len(binary) and binary[i - lo] == byte
                          for i, byte in records.items())
            asset = assets[path]
            asset["hex_sparse_same_stem_bin"] = raw_path
            asset["hex_sparse_comparable_bytes"] = compared
            asset["hex_sparse_matching_bytes"] = matches
            if matches == len(records):
                relationships.append((raw_path, path, "equals-present-hex-records-relative-to-origin", hex(lo)))
    companion = []
    for path in sorted(tree.files):
        if not path.startswith(BASE) or path in assets or not (
            "/rom/" in path or "/video/" in path or path.startswith(BASE + "devices/")
        ):
            continue
        name = pp.basename(path)
        ext = pp.splitext(path)[1].lower()
        if ext in {".asm", ".inc", ".src", ".mac", ".txt", ".lst", ".sdf", ".map", ".com"} or name in {
            "makefile", "EXE2BIN", "ATLINK", "XTLINK", "MD5SUM", "SHA256SUM"
        }:
            typ = ("build-tool-not-ROM" if ext == ".com" or name in {"EXE2BIN", "ATLINK", "XTLINK"} else
                   "checksum-manifest" if name in {"MD5SUM", "SHA256SUM"} else "source-listing-or-build-metadata")
            raw = tree.blob(path)
            companion.append((path, typ, len(raw), sha(raw)))

    write_csv(out, "pcx86_firmware_census.csv", list(next(iter(assets.values()))), assets.values())
    write_csv(out, "pcx86_firmware_native_refs.csv", list(refs[0]), refs)
    unresolved = []
    for ref in refs:
        if ref["target"]:
            continue
        url = urlsplit(ref["raw_reference"])
        historical_path = unquote(url.path.lstrip("/"))
        old = b3_assets.get(historical_path)
        status, _ = b3_status(old, "", "", historical is not None)
        unresolved.append(dict(ref, b3_path=historical_path, b3_status=status,
                               b3_tuple_firmware_associations=b3_associations[historical_path] if old else ""))
    write_csv(out, "pcx86_firmware_unresolved_native.csv",
              list(refs[0]) + ["b3_path", "b3_status", "b3_tuple_firmware_associations"], unresolved)
    b3_matches = []
    for path, old in sorted(b3_assets.items()):
        current = assets.get(path)
        file_sha = current["file_sha256"] if current else sha(tree.blob(path)) if path in tree.files else ""
        status, decoded_status = b3_status(old, file_sha, (current or {}).get("decoded_sha256"), True)
        b3_matches.append(dict(path=path, **old, historical_tuple_firmware_associations=b3_associations[path],
                               current_scope="main-census" if current else "other-tracked-file" if file_sha else "absent",
                               current_file_sha256=file_sha, b3_status=status, b3_decoded_status=decoded_status))
    b3_fields = ("path availability original_sha256 original_bytes decoded_sha256 decoded_bytes format referenced "
                 "package_payload_key_present historical_tuple_firmware_associations current_scope "
                 "current_file_sha256 b3_status b3_decoded_status").split()
    write_csv(out, "pcx86_firmware_b3_package_join.csv", b3_fields, b3_matches)
    for name, fields, rows in (
        ("pcx86_firmware_relations.csv", "container member relation offset_or_lane", relationships),
        ("pcx86_firmware_provenance_refs.csv", "document line kind raw_reference resolution target path_candidate", docs),
        ("pcx86_firmware_companions.csv", "path class file_bytes file_sha256", companion),
        ("pcx86_firmware_scan_warnings.csv", "path category detail", sorted(set(warns))),
    ):
        cols = fields.split()
        write_csv(out, name, cols, (dict(zip(cols, row)) for row in rows))
    cols = "manifest line named_raw_dump claimed_digest tracked_hex_equivalent decoded_match".split()
    write_csv(out, "pcx86_firmware_declared_checksums.csv", cols, (dict(zip(cols, (
        doc, line, name, claimed, candidate,
        str(assets[candidate]["decoded_md5" if len(claimed) == 32 else "decoded_sha256"] == claimed).lower()
        if candidate else "",
    ))) for doc, line, name, claimed, candidate in claims))
    tags = tree.git("tag", "--points-at", tree.rev).decode().splitlines()
    release_local_tags = tree.git("tag", "--list", RELEASE).decode().splitlines()
    abi_profile = "tools/emucat-runtime/abi3/profile.schema.json"
    release_profile = json.loads(tree.git("show", f"{RELEASE_SOURCE}:{abi_profile}"))
    profile = {key: item["const"] if "const" in item else item["enum"][-1]
               for key, item in release_profile["properties"].items()
               if "const" in item or "enum" in item}
    profile_sha = sha(json.dumps(profile, sort_keys=True, separators=(",", ":")).encode())
    if profile_sha != RELEASE_PROFILE_SHA256:
        raise RuntimeError("release source ABI 3 schema profile does not match the pinned digest")
    profile["sha256"] = profile_sha
    b3_path = "tools/emucat-runtime/construction/b3-inventory-coverage.json"
    b3 = json.loads(tree.git("show", f"{RELEASE_SOURCE}:{b3_path}"))
    b3_rows = []
    for prior in b3["rows"]:
        root = prior["source"]
        live = by_context.get(root, ())
        prior_assets = prior.get("assets", [])
        b3_rows.append(dict(source_root=root, b3_source_revision=b3["revision"], b3_projection=prior["projection"],
                            b3_definition_digest=prior["digest"], b3_admitted=value((prior.get("b3") or {}).get("admitted")),
                            b3_observed_synthetic_run=prior.get("constructionEvidence"),
                            b3_asset_requirements=len(prior_assets),
                            census_native_target_paths=joined(row["target"] for row in live),
                            census_unresolved_native_reference=joined(row["raw_reference"] for row in live
                                                                     if not row["target"]),
                            scope_note="path join only; historical B3 evidence, not ABI3 qualification"))
    write_csv(out, "pcx86_firmware_b3_crosswalk.csv", list(b3_rows[0]), b3_rows)
    tree_diff = tree.git("diff", "--name-only", RELEASE_SOURCE, tree.rev, "--",
                         "machines/pcx86", "tools/pc", "tools/emucat-runtime").decode().splitlines()
    report = dict(revision=tree.rev, tags_at_revision=tags, release_label=RELEASE,
                  release_tag_local=bool(release_local_tags), release_source=RELEASE_SOURCE,
                  release_to_census_changed_files=tree_diff, abi3_release_schema_profile=profile,
                  b3_package=dict(supplied=historical is not None,
                                  sha256=B3_PACKAGE_SHA256 if historical is not None else None,
                                  revision=B3_REVISION if historical is not None else None,
                                  matches=dict(Counter(v["b3_status"] for v in b3_matches)),
                                  decoded=dict(Counter(v["b3_decoded_status"] for v in b3_matches
                                                       if v["b3_decoded_status"])),
                                  main_census=dict(Counter(v["b3_status"] for v in assets.values())),
                                  tuple_firmware_associations=sum(b3_associations.values())),
                  counts=dict(
                      census_rows=len(assets), decoded_artifacts=len(images),
                      decoded_unique=len(digest_groups) - int("" in digest_groups),
                      duplicate_file_groups=sum(len(g) > 1 for g in raw_groups.values()),
                      duplicate_decoded_groups=sum(len(g) > 1 for k, g in digest_groups.items() if k),
                      native_reference_rows=len(refs), native_root_contexts=len(by_context),
                      native_root_types=dict(Counter(v[0]["context_kind"] for v in by_context.values())),
                      native_firmware_use_rows=sum(r["field"] in firmware_refs for r in refs),
                      native_firmware_exact_paths=len({r["target"] for r in refs if r["target"] and
                                                      r["field"] in firmware_refs}),
                      native_firmware_by_resolution=dict(Counter(r["resolution"] for r in refs
                                                                 if r["field"] in firmware_refs)),
                      all_native_by_resolution=dict(Counter(r["resolution"] for r in refs)),
                      formats=dict(Counter(a["file_format"] for a in assets.values())),
                      provenance_refs=len(docs), declared_checksum_rows=len(claims),
                      provenance_resolution=dict(Counter(row[4] for row in docs)),
                      b3_crosswalk_rows=len(b3_rows),
                      composition_edges=len(relationships), companion_rows=len(companion),
                      warnings=len(set(warns))))
    (out / "pcx86_firmware_census_summary.json").write_text(
        json.dumps(report, indent=2) + "\n", encoding="utf-8", newline="\n"
    )
    print(json.dumps(report["counts"], indent=2))


if __name__ == "__main__":
    main()
