# Offline PCx86 definition compiler

Use Node 22 and the repository's pnpm, from the EmuCat root. The tool is an offline developer command,
not an HTTP route, background service or installation requirement. Its reusable entry point is
`compilePcx86Definition` in `apps/api/src/browser-construction/compiler.ts`.

```sh
pnpm install --frozen-lockfile
pnpm build:contracts
PCJS=/absolute/path/to/local/pcjs
REV=7461b71afee6af4ff997d65602ef33b9d9ad28f4
pnpm --filter @emucat/api exec tsx src/browser-construction/cli.ts \
  --git "$PCJS" --revision "$REV" --compiler 1.0.0 \
  --root machines/pcx86/ibm/5170/cga/1024kb/rev3/machine.xml
pnpm --filter @emucat/api exec tsx src/browser-construction/cli.ts \
  --git "$PCJS" --revision "$REV" --compiler 1.0.0 \
  --inventory ../../docs/browser-emulation/assessments/b4-r1/native-coverage.csv
pnpm --filter @emucat/api exec tsx src/browser-construction/cli.ts schema
```

Replace `--git "$PCJS"` with `--snapshot "$SNAPSHOT"` for a reviewed snapshot. Its bounded
`pcx86-source.json` is `{repository, revision, xml:[{path,sha256}], assets:[{path,originalSha256?,decoded?}]}`.
Use the canonical repository slug and full commit, paths relative to the snapshot, and SHA-256 over exact
UTF-8 XML bytes. Allowlist only reviewed XML and relevant asset identities; original/decoded metadata is
optional. The snapshot manifest is supplied by the operator and asserts the revision; only a Git tree
reader proves membership in a Git object. Snapshot XML files must be regular, local and not linked outside
the source. No firmware bytes have to be in the snapshot.

The Git adapter reads regular blobs from the exact commit, with replacement objects and lazy promisor/network
fetch disabled. A partial clone must have necessary XML objects staged separately. Modified worktree files are
ignored, and firmware is only tested for exact source tree membership; it is neither read nor decoded.
No B0.3 generator, B3 package, guest disks, HTTP endpoint or private service is used.

## Source semantics

The parser is data-only Saxes; XML 1.0 UTF-8, no DTD, entities other than XML built-ins/numeric escapes,
CDATA, general processing instructions or resource loading. The one exact stock stylesheet marker and the
one exact stock XSLT polyfill are recorded but never loaded. Limits: 128 KiB/file, 64 distinct XML files and
1 MiB closure, 1,024 nodes and 16 levels/file, 24 attributes of at most 8 KiB each, 64 substitutions,
eight nested references and 4,096 expanded nodes. CLI inventory is at most 512 rows/1 MiB; each root runs separately.

The compiler follows the PCx86 v2 embedded `resolveXML` path: lowercase same-tag, `ref` first, double-quoted and
self-closing, with reviewed source-root `/machines/pcx86/...xml` references. A fragment replaces the reference;
referring attributes overwrite or append in supported cases. This happens before the XSL component factory.
Standalone XSL uses `document()` and per-component template accidents/overrides instead; projection does not
pretend those results are identical. Relative references need browser document context not supplied here.
Mismatched lexical cases, nested substitutions with overrides, and case-only collisions are reported rather
than emulating accidental markup splicing. For example, adding lowercase `automount` over the FDC fragment's
mixed-case `autoMount` makes the embedded text algorithm ambiguous; these two source roots are blocked.

Legacy values are confined to integers, booleans, switch strings, short numeric lists, known video notification
forms, a bounded flat disk array and a bounded demo floppy map. JSON5 parses data only; no expression evaluation.
Project relevant ROM role, RAM allocation, monitor/video, keyboard, chipset, controller and peripheral semantics.
The source may configure media, but only controller and slot constraints survive. Record UI controls, debugger
directives, stock stylesheet/polyfill, text typing, startup, demo mounts and menu resource hooks as exclusions
without copying payloads. Reject unexpected HTML/scripts/unknown directives; a machine state directive is
reported as construction-ambiguous, not silently discarded. No generated disk, firmware or software is shipped.

Root output includes parse, reference resolution, structural projection, semantic validation, runtime capability
assessment, initialization and qualification separately. `definition` exists only when the static projection
and semantic checks succeed and all source firmware identities are present. This is not asset verification or
launch eligibility. Single-root failures emit a report and nonzero status; invocation errors emit a safe JSON
diagnostic to stderr. Inventory emits every root, with failures classified rather than failing on the first.
The checked-in [report](hardware-inventory-projection.md) and [vectors](runtime-interoperability.md#test-vectors)
can be regenerated using the pinned source and stripping only reporting fields as documented.
