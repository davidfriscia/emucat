"""Join pinned PCx86 source metadata, fresh static admission and reviewed EmuCat inputs.

Run on owner-local inputs only. Outputs contain no firmware payload, launch URL,
private evidence path, database export, or user-generated configuration.
"""

import argparse
import csv
import hashlib
import json
from collections import Counter, defaultdict
from pathlib import Path
from xml.etree import ElementTree as ET

from pcx86_firmware_census import BASE, Tree, payload_candidate, references, text_payload_path


def load(path):
    return json.loads(path.read_bytes())


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def groups(rows, key):
    result = defaultdict(list)
    for row in rows:
        result[key(row)].append(row)
    return result


def xml_graph(tree, root):
    files, failed, parts = set(), set(), []

    def walk(node, path, chain, overrides=None):
        attrs = {**node.attrib, **(overrides or {})}
        ref = attrs.pop("ref", None)
        if ref:
            status, target, _ = tree.resolve(path, ref)
            if status != "exact-tree-path" or target in chain or not target.endswith(".xml"):
                failed.add(ref)
                return
            files.add(target)
            try:
                child = ET.fromstring(tree.blob(target))
            except ET.ParseError:
                failed.add(target)
                return
            walk(child, target, (*chain, target), attrs)
            return
        if node.tag in {
            "computer", "cpu", "bus", "chipset", "ram", "rom", "video", "keyboard", "fdc",
            "hdc", "serial", "parallel", "mouse", "sound", "audio", "debugger", "panel",
        }:
            public_keys = {
                "id", "model", "addr", "size", "cycles", "ram", "sw1", "sw2", "chipKBD",
                "monitor", "controller", "type", "drives", "adapter", "ports", "irq", "dma",
            }
            parts.append({"type": node.tag, **{k: v for k, v in attrs.items() if k in public_keys}})
        for child in node:
            walk(child, path, chain)

    walk(ET.fromstring(tree.blob(root)), root, (root,))
    return {"includes": sorted(files), "unresolvedIncludes": sorted(failed), "components": parts}


def follow_up(root, admission, has_preset):
    if "/ibm/4860/" in root:
        return "B5g.5d: resolve exact ROM reference and prove PCjr board/device admission"
    if "/soundblaster/" in root or "/cdrom/" in root:
        return "B5g.5e: match exact device resources and validate with a guest driver"
    if "/fdc-" in root or "/hdd-" in root:
        return "B5g.5c: verify controller, per-slot geometry, guest I/O and persistence bounds"
    if admission != "statically-admitted":
        return "Review exact source/graph blocker before any preset or runtime proposal"
    if has_preset:
        return "Keep existing preset separate from variants; reuse only exact applicable evidence"
    return "B5g.5b candidate: review exact firmware routes and private guest validation before adding a preset"


def report(args):
    tree = Tree(str(args.repo), args.revision)
    try:
        native, warnings = references(tree)
        native = groups(native, lambda row: row["context"])
        xml = {
            path for path in tree.files
            if path.startswith(BASE) and path.endswith(".xml")
            and ET.fromstring(tree.blob(path)).tag == "machine"
        }
        json_roots = {
            path for path in tree.files if path.startswith(BASE) and path.endswith("/machine.json")
        }
        admission = {}
        with args.admission.open(encoding="utf-8", newline="") as stream:
            for row in csv.DictReader(stream):
                if row["source_revision"] != tree.rev or row["root"] in admission:
                    raise ValueError("Admission input must uniquely describe the pinned revision")
                admission[row["root"]] = row
        if set(admission) != {path for path in xml if path.endswith("/machine.xml")}:
            raise ValueError("Admission input does not cover the exact committed machine.xml roots")
        firmware = load(args.firmware)["entries"]
        firmware_by_path = {row["source"]["label"]: row for row in firmware}
        if len(firmware_by_path) != len(firmware):
            raise ValueError("Expected distinct source paths in the system firmware package")
        hardware = groups(
            (row for path in args.hardware
             for row in load(path)["inventory"]["hardware-configurations"]),
            lambda row: row["source"],
        )
        recipes = load(args.presets)["seeds"]
        recipe_roots = groups(recipes, lambda row: row["evidence"]["root"])
        recipe_firmware = {
            asset["sourcePath"] for recipe in recipes for asset in recipe["firmware"]
        } | {"machines/pcx86/ibm/5150/rom/bios/1982-10-27/PCBIOS-REV3.json5"}
        imports = defaultdict(list)
        imported_firmware = set()
        for path in args.construction:
            package = load(path)
            attachments = {row["definitionDigest"]: row.get("attach") for row in package["crosswalk"]}
            for definition in package["definitions"]:
                imports[definition["source"]["root"]].append({
                    "digest": definition["digest"],
                    "sourceRevision": definition["source"]["revision"],
                    "attachment": attachments.get(definition["digest"]),
                })
                if attachments.get(definition["digest"]):
                    imported_firmware.update(use["sourcePath"] for use in definition["firmware"])
        qualification = load(args.qualification)
        if qualification["archiveSha256"] != args.archive_sha or qualification["profileSha256"] != args.profile_sha:
            raise ValueError("Qualification scope refers to a different runtime archive/profile")
        reviewed = groups(qualification["entries"], lambda row: row["definitionDigest"])
        seen_firmware = set()

        def state(path):
            row = firmware_by_path.get(path)
            if not row:
                return "uncataloged-local" if path in tree.files else "uncataloged-unresolved"
            original = row.get("representation")
            return (
                "unresolved" if not original else
                "available" if original.get("normalized") else "archival"
            )

        rows = []
        for root in sorted(xml | json_roots):
            segments = root.removeprefix(BASE).split("/")
            admitted = admission.get(root)
            attached = imports[root]
            scopes = [
                {key: scope[key] for key in ("profileId", "revision", "tupleId", "definitionDigest",
                                             "diskTemplateId", "level", "result", "evidenceSha256")}
                for definition in attached for scope in reviewed[definition["digest"]]
            ]
            observed = hardware[root]
            source_uses = []
            for ref in native[root]:
                if ref["field"] not in {"file", "fontROM", "rom", "bios"}:
                    continue
                target = ref["target"] or ref["path_candidate"]
                if target:
                    seen_firmware.add(target)
                source_uses.append({
                    "role": ref["field"], "component": ref["component_type"],
                    "from": ref["declaration"], "path": target,
                    "reference": ref["resolution"], "library": state(target),
                })
            roots_presets = [row["id"] for row in recipe_roots[root]]
            if root == "machines/pcx86/ibm/5150/mda/256kb/rev3/machine.xml":
                roots_presets.append("ibm-pc-mda-rev3")
            graph = xml_graph(tree, root) if root in xml else None
            admission_status = (admitted or {}).get("result", "outside-xml-compiler-census")
            disk_scopes = sorted({scope["diskTemplateId"] for scope in scopes if scope["diskTemplateId"]})
            rows.append({
                "source": root,
                "familyPath": "/".join(segments[:2]),
                "variantPath": "/".join(segments[2:-1]),
                "historicalIdentity": [
                    {key: row.get(key) for key in ("manufacturer", "model", "revision", "display_name")}
                    for row in observed
                ],
                "topology": graph,
                "firmware": source_uses,
                "projectedFirmware": (admitted or {}).get("firmware_paths", "").split(" | ")
                if (admitted or {}).get("firmware_paths") else [],
                "inventoryTupleIds": sorted({row["id"] for row in observed}),
                "compilerDigest": (admitted or {}).get("definition_digest") or None,
                "staticAdmission": admission_status,
                "blocker": (admitted or {}).get("reason") or None,
                "reviewedImports": attached,
                "presetSeeds": sorted(set(roots_presets)),
                "configurator": "exact source seed; graph/profile/route constraints apply"
                if roots_presets else "no exact seed source match; overlapping components do not constitute a preset",
                "qualificationScopes": scopes,
                "launchEvidence": "historical-L2-or-L3-on-exact-import" if scopes else "unverified",
                "guestEvidence": "historical-L3-exact-scope-only"
                if any(scope["level"] == "L3" for scope in scopes) else "not-established",
                "persistence": {
                    "reviewedDiskTemplates": disk_scopes,
                    "verification": "see exact media and guest reports; not inferred from admission",
                },
                "nextAction": follow_up(root, admission_status, bool(roots_presets)),
            })
        firmware_candidates = {
            path for path in tree.files if path.startswith(BASE)
            and (payload_candidate(path) or text_payload_path(path))
        }
        firmware_rows = []
        for path in sorted(firmware_candidates | seen_firmware | set(firmware_by_path)):
            row = firmware_by_path.get(path) or {}
            representation = row.get("representation") or {}
            normalized = representation.get("normalized") or {}
            original = representation.get("original") or {}
            firmware_rows.append({
                "path": path, "state": state(path), "referencedByMachine": path in seen_firmware,
                "committedBlob": tree.files.get(path), "format": representation.get("format"),
                "originalSha256": original.get("sha256"), "normalizedSha256": normalized.get("sha256"),
                "declaredPresetSource": path in recipe_firmware,
                "reviewedConstructionSource": path in imported_firmware,
                "corpusSourceRevision": (row.get("source") or {}).get("revision"),
            })
        return {
            "sourceRevision": tree.rev,
            "runtimeArchiveSha256": args.archive_sha,
            "runtimeProfileSha256": args.profile_sha,
            "inputs": {
                "systemFirmwareSha256": digest(args.firmware),
                "qualificationSha256": digest(args.qualification),
                "hardwarePackageSha256": [digest(path) for path in args.hardware],
                "constructionPackageSha256": [digest(path) for path in args.construction],
            },
            "counts": {
                "xmlMachineElements": len(xml), "machineJsonPaths": len(json_roots),
                "admission": dict(sorted(Counter(row["result"] for row in admission.values()).items())),
                "firmwareRows": dict(sorted(Counter(row["state"] for row in firmware_rows).items())),
                "qualification": dict(sorted(Counter(row["level"] for row in qualification["entries"]).items())),
            },
            "machineSources": rows,
            "firmwareSources": firmware_rows,
            "sourceScanWarnings": sorted(set(warnings)),
        }
    finally:
        tree.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("repo", "admission", "firmware", "qualification", "presets", "out"):
        parser.add_argument(f"--{name}", type=Path, required=True)
    for name in ("revision", "archive-sha", "profile-sha"):
        parser.add_argument(f"--{name}", required=True)
    for name in ("hardware", "construction"):
        parser.add_argument(f"--{name}", type=Path, nargs="+", required=True)
    options = parser.parse_args()
    result = report(options)
    with options.out.open("x", encoding="utf-8", newline="\n") as output:
        json.dump(result, output, ensure_ascii=True, separators=(",", ":"), sort_keys=True)
        output.write("\n")
    print(result["counts"])
