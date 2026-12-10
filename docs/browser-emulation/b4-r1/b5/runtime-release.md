# ABI 3 production candidate

| Field                                                 | Verified value                                                                                                 |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| PCjs revision                                         | `2aecac98c856c9de56567b8a1e8ffee1f9bcf906`                                                                     |
| B4.1 delivery / engine baseline ancestors             | `660628bb906a76501f5f2c8600b75e2516441e55` / `3f4b8fb08c8552256623b9ab93916beda1fa375c`                        |
| Candidate release ID / archive                        | `pcx86-emucat-abi3-b41` / `pcx86-emucat-abi3-b41.tar`                                                          |
| Archive                                               | 680,960 bytes; SHA-256 `f31da9d0b3590088cca104ab41b07178b9064c8f8ab4cf71ea56944ba301e7ad`                      |
| Manifest SHA-256                                      | `1c4a592525ea6f4fd3846a72f95791072ac6f554fadf760b7abac1825f4ececb`                                             |
| Engine / build / bridge / adapter / definition schema | PCx86 `2.30` / `production` / `3` / `3` / `1`                                                                  |
| Capability profile                                    | `pcx86-2.30-construction-abi3`, v1, SHA-256 `d93512f30266fdce4af71865965d63ad5b8f09251d9d79be9e8e26915575bbed` |
| Recipe                                                | `pcjs-emucat-gulp-advanced-v3`, SHA-256 `38b408a24e8462b089dafeeebf2dd7ed9ee98c9f17def8d400ebaa32f050264d`     |
| Publication URL / tag                                 | [pcx86-emucat-abi3-b41](https://github.com/davidfriscia/pcjs/releases/tag/pcx86-emucat-abi3-b41), immutable    |

Both independent Windows x64 runs used Node 22.22.3, npm 10.9.8, Java 21.0.11+9-LTS-211,
Gulp 5.0.1, and Java Closure Compiler 20260128.0.0 ADVANCED. Isolated sparse clean checkouts,
npm caches, dependency installs, temporary Gulp staging, and output directories were used.
All eight output files were byte-identical. An independent tar/hash/schema audit checked
the exact allowlist, each length and digest, the recipe and upstream Git inputs, the
embedded profile, and the notices. The six shipped members are `LICENSE.txt`, `NOTICE.txt`,
`manifest.json`, `pcx86.js`, `runtime.css`, and `runtime.html`. No firmware or disk images
are bundled. This is same-host, same-toolchain repeatability only.

In each clean fork checkout, with the pinned Java available:

```powershell
npm.cmd --prefix tools\emucat-runtime ci --ignore-scripts --no-audit --no-fund
npm.cmd --prefix tools\emucat-runtime run build -- --abi3-release pcx86-emucat-abi3-b41 $BuildOutput
node tools\emucat-runtime\abi3\verify.mjs $BuildOutput f31da9d0b3590088cca104ab41b07178b9064c8f8ab4cf71ea56944ba301e7ad 680960
```

The two outputs and `artifact-audit.json` are under the local PCjs qualification session
`fc4f6a65-44b6-411e-b6bb-2b0e739887d0`, `files\b52`. Its `qualification-evidence.md`
(SHA-256 `684262e3c23f66ca7be1caff08dae20f9da6eff75338e1c80ffe195129846d53`) records exact test
commands and input hashes. `abi3-production-sweep.json` (SHA-256
`562ed835c7b05f4327d3c2c6743afe432d4ed252576eab24a09eb5c00f8f2fe3`) records the per-root
runtime results. ABI 3 passed 111/111 synthetic/runtime cases; B3, the independent contract
oracle, and ABI 2 passed 326/326; separate upstream ABI 1 and ABI 2 bundle tests passed 2/2
each. Upstream runtime tests do not establish that a legacy EmuCat VM boots.

EmuCat ran `node deploy\bin\browser-runtime.mjs verify $Pin $Cache` with the local candidate
pin and digest-addressed cache; the API also independently checked the same bytes, manifest,
profile and runtime URL in cross-origin Chromium tests. The local test pin is not a
deployable release reference. Once the qualification gates pass, publish a new versioned
PCjs release at the verified source revision with this archive and sidecar. Download it
back, recheck length/hash and run the EmuCat verifier before adopting its HTTPS URL in a
trusted pin. Never replace an existing tag, asset, or cache entry; keep the legacy pin.

## B5.3 staging and B5.5 publication

The staged candidate was published in B5.5 without changing bytes. See the
[publication report](release-publication-report.md) for final verification and pin,
and the [production handoff](production-handoff.md) for owner-operated activation.

Private session `1a5acdcd-bc61-44ab-865d-fda34975412b`, `files\b53-final\runtime-release`,
contains the exact tar, `.tar.sha256`, standalone manifest for inspection, inactive
`browser-construction-runtime-pin.json`, and release notes. Both verifier commands were
rerun without rebuilding. The staged pin file SHA-256 is
`f4b542f33f8054dfa08493010c8aa0f3c282589133004bb45faa9a253310d587`.
The sidecar file SHA-256 is `f9ea33b1855f491c726425ecb71378c2f08a355048a75070b3d17b0b0e8aadb6`.
Only the tar and checksum sidecar are release attachments; the manifest is already in the tar.

The B5.3 preflight confirmed the exact source SHA was reachable on PCjs `master`, the operator had
repository push and admin permission, and neither the release nor the tag exists. GitHub's
repository setting for immutable releases is **disabled**. The owner must enable it before
publication; this work did not change the repository setting. Confirm the target census and
intended rollout first. No pin is installed or checked into deployment defaults.

The following records the publication procedure; **do not repeat it for this
already published immutable release**:

```powershell
$Tag = 'pcx86-emucat-abi3-b41'
$Source = '2aecac98c856c9de56567b8a1e8ffee1f9bcf906'
$Repo = 'davidfriscia/pcjs'
gh api "repos/$Repo/immutable-releases" --jq .enabled
git ls-remote --exit-code --tags "https://github.com/$Repo.git" "refs/tags/$Tag"
gh release view $Tag --repo $Repo
# Require enabled immutability and confirmed absence of both tag and release before continuing.
gh release create $Tag $Archive $Sidecar --draft --repo $Repo --target $Source --title $Tag --notes-file $ReviewedReleaseNotes
gh release view $Tag --repo $Repo --json isDraft,targetCommitish,assets
# Inspect the approved commit and both staged assets. Publish only after owner authorization.
gh release edit $Tag --repo $Repo --draft=false
gh release view $Tag --repo $Repo --json isImmutable,isDraft,url
git ls-remote --tags "https://github.com/$Repo.git" "refs/tags/$Tag" "refs/tags/$Tag^{}"
New-Item -ItemType Directory -Path $FreshCache -ErrorAction Stop
fnm exec --using=22.22.3 node deploy\bin\browser-runtime.mjs acquire $StagedPin $FreshCache
fnm exec --using=22.22.3 node deploy\bin\browser-runtime.mjs verify $StagedPin $FreshCache
```

Require `isImmutable=true`, the exact resolved PCjs source commit, and the expected archive
digest from both verifier calls before adopting the pin. `acquire` on the empty cache
downloads from the exact release URL and verifies length, digest, manifest and file allowlist
before staging. B5.5 performed publication and the final download checks; a private
candidate or a disposable managed rehearsal does not substitute for those checks.
