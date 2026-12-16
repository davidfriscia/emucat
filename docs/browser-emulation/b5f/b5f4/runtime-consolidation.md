# B5f.4 — ABI 3 consolidation

EmuCat entered B5f.4 at `da130820ba09df985d8a0230dafbaa513010c095`; the existing
application ABI 3 pin is B5c.2 (`36f55c30a791f3260c77ba0c55698a70097c4552`).
The immutable B5f.3 prerelease remains at `543da2f04cdbb48fbf718045b20ada4f22128557`,
which is also the fork's consolidated master. The exact successor source
`66bf9c592e9384d2c14482b197c2a63bd6c1d482` adds the twelve R1 XML roots;
there is no alternate engine or hardware-binding rewrite. It retains the 720 KiB
capabilities, selective NVRAM, DMA evidence fix and model-gated ISO scan from the
earlier work. No ABI 4 is necessary.

Two independent Windows builds of `pcx86-emucat-abi3-b5f4.tar` produced identical
686,080-byte archives. EmuCat's production verifier validated the exact manifest,
engine baseline, profile and six-file allowlist. The archive contains no proprietary
firmware, media, or validation evidence.
The [immutable experimental prerelease](https://github.com/davidfriscia/pcjs/releases/tag/pcx86-emucat-abi3-b5f4)
contains only the archive and checksum sidecar. `gh release verify
pcx86-emucat-abi3-b5f4 -R davidfriscia/pcjs` confirmed the attestation and exact target.

| Identity                        | SHA-256                                                            |
| ------------------------------- | ------------------------------------------------------------------ |
| Archive                         | `dccc9c4951f77e75f5b9985a1cf634d6a008216431f3b243a01e1e73e51a7ab4` |
| Manifest                        | `9a33a01d9c62c7d07a16a55c9bd635215987691d20c1aaaf3f27136799e9adf5` |
| Capability profile              | `8afbed0d1bccc1284b5a4b5e0de68d658bb53b0b54bcc50bcf18df47e8040c31` |
| Engine/bridge JS                | `152a3a3dc381ce6df680623f9fb4f5ef377f4c351d3dbc9babbb92baf36a2c36` |
| Archive checksum sidecar (file) | `b02601594328ead645e3c382c225196f6559eb7ae6e0e0c8b28d4554ba516ccc` |

Run the build in a clean fork checkout at the source SHA above using Node 22.22.3,
npm 10.9.8, Java 21.0.11, Windows x64 and the fork's lockfile. Use a different new
output directory for `$out` in each repetition:

```powershell
fnm exec --using=22.22.3 npm.cmd --prefix tools\emucat-runtime run build -- --abi3-release pcx86-emucat-abi3-b5f4 $out
fnm exec --using=22.22.3 node tools\emucat-runtime\abi3\verify.mjs $out dccc9c4951f77e75f5b9985a1cf634d6a008216431f3b243a01e1e73e51a7ab4 686080
```

With `PCJS_ABI3_TEST_DIR` set to the verified output and `PCJS_CHROMIUM_PATH` set to
the local Edge executable, the following reported 150 passed and three skipped:

```powershell
fnm exec --using=22.22.3 node --test --test-reporter=tap `
  tools\emucat-runtime\abi3\browser.test.mjs `
  tools\emucat-runtime\abi3\contract.test.mjs `
  tools\emucat-runtime\abi3\nvram.test.mjs `
  tools\emucat-runtime\construction\definition.test.mjs `
  tools\emucat-runtime\construction\prepare.test.mjs
```

The optional COMPAQ/IBM diagnostics setup fixtures and the B1 differential validator
oracle were not configured. These skips are not passes. The direct exact-ROM NVRAM
checks described in the qualification matrix were run separately. The pinned ABI2
archive was independently verified and both tests in `tools\emucat-runtime\runtime.test.mjs`
passed with `PCJS_RUNTIME_TEST_DIR` set to its verified extracted directory.

The application keyboard correction is independently usable with the installed B5c.2.
The tracked pin now selects B5f.4 for the owner-managed rollout. Old qualifications
remain scoped to their own archive and profile; they were not copied, relabeled, or
inferred from unchanged engine files. No live runtime was activated by this work.
