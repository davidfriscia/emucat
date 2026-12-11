# B5b HDD capacity assessment

## Finding and decision

**21,411,840 bytes (20.42 MiB) is the B5a product persistence ceiling, not a PCx86 or OPFS limit.**
It is the exact size of the original IBM AT reference drive, `615 × 4 × 17 × 512`. B5a copied
that operating envelope into `MAX_LOCAL_IMAGE_BYTES`, the on-disk manifest schema, the Local writer,
and admission in `hardDiskIdentity`. Above the limit the existing VM can still run with a volatile disk
if its exact hardware binding is launchable. The limit did not originate in terminal capture,
`postMessage`, a browser quota, MariaDB, or a generic 20 MiB disk model.

[WS06](../../architecture/07-browser-storage-and-persistence.md#capacity-gate) set that initial
per-image envelope pending paired capacity evidence. The approved B5b extension raises the
shared Local/Server ceiling to **49,090,560 RAW bytes (46.82 MiB)**, the exact COMPAQ type 5
geometry `940/6/17/512`, not the runtime maximum. `BROWSER_PERSISTENT_IMAGE_BYTES` applies to
identity admission, OPFS manifests, upload admission, revision decoding and backup verification;
the unreleased `0032` CHECK uses the same ceiling. No OPFS format or identity migration is
needed. This policy does not replace exact geometry or runtime validation. A server transfer streams RAW bytes
under backpressure, has a 60-second application transfer deadline, and allows at most two concurrent
transfers per account and four per API instance. Browser transfer/reconciliation has a 90-second
deadline. Moving 49,090,560 bytes in 60 seconds needs at least about 0.82 MB/s of sustained
payload throughput even before filesystem verification and response time. This is a lower bound,
not an SLA or measured WAN rate. The larger body raises disk I/O and wall-clock exposure, but no
extra transfer concurrency is enabled. No larger unqualified disk, new ABI, runtime build, bridge command, or deployment topology
is authorized by this finding.

## Independent capacity gates

| Layer                                 | Exact bound and evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Nature / consequence of raising it                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PCx86 disk model                      | `Disk.buildDisk` builds a track/sector representation from RAW and `Disk.encodeAsBinary` exports bytes; not a single geometry or a 20 MiB buffer cap. Source: PCjs `machines/pcx86/modules/v2/disk.js`. The `hdc.js` controller chooses from `driveinfo.js` tables. XT uses DMA, AT and COMPAQ use the AT PIO controller families. Controller/firmware/guest must agree on exact sectors, not just byte length.                                                                                                                                                                                                                                                                       | Table entries are modeled hardware capabilities, not proof of BIOS, partitioning, guest or Workbench compatibility. COMPAQ 25 and 35 have equal byte lengths with different CHS; the table explicitly warns about early DOS and 34 sectors per track.                                                                                                                                                                                            |
| ABI 1                                 | `PCJS_REFERENCE_BYTES.disk = 21,411,840`; only the historical 615/4/17/512 IBM AT reference disk. B5a's `compatibleFloppy` refuses writable personal media on protocol 1.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Fixed historical launch contract, not an original PC hardware limitation. No ABI 1 writable floppy or larger HDD is enabled by B5b.                                                                                                                                                                                                                                                                                                              |
| ABI 2                                 | PCjs fork `tools/emucat-runtime/runtime.mjs` `profiles` and `validInitialize`: IBM PC no HDD; XT type 3, 10,653,696 bytes; AT type 2, 21,411,840 bytes. `pcx86-adapter.ts` requires the same exact disk length at capture, and ABI 2 bays accept 360/1,200 KiB only where their profile permits.                                                                                                                                                                                                                                                                                                                                                                                      | Mandatory wire/profile constraints of the pinned historical release. Larger disks in ABI 2 require a changed qualified runtime contract, not a server configuration change.                                                                                                                                                                                                                                                                      |
| ABI 3 construction                    | Pinned `pcx86-emucat-abi3-b41`, source `2aecac98c856c9de56567b8a1e8ffee1f9bcf906`. `tools/emucat-runtime/abi3/profile.schema.json`: one selectable HDD (position 0), 134,529,024 HDD bytes / 262,752 512-byte sectors, 2,949,120 floppy bytes, 137,478,144 selected/capture bytes and 143,785,984 initialize transfer bytes including firmware. The profile fixes XT types 0/1/2/3, AT 1/2/4/5/10, COMPAQ 1/2/4/5/10/25/35.                                                                                                                                                                                                                                                           | Profile/implementation bounds. `construction-resolution.ts` intersects the profile, exact immutable disk constraint, template inventory and published runtime-scoped qualification. Raising the number in EmuCat would not make other drive types or definitions launchable.                                                                                                                                                                     |
| Terminal capture                      | PCjs `engine-hooks.js` refuses controller-busy and aborted writes, validates track/sector shape and allocates one complete RAW output. ABI 3 `abi3/bridge.js` checks aggregate capture size and transfers buffers after terminal capture; app `pcx86-abi3-adapter.ts` validates completeness, size, shape, controller, slot and media identity. ABI 1/2 `pcx86-adapter.ts` validate expected complete length.                                                                                                                                                                                                                                                                         | Producer/consumer contract, not a block-level protocol. More disk means more synchronous capture work and transient RAM. Do not relax completeness, paused-only capture, nonce/correlation or one in-flight request.                                                                                                                                                                                                                             |
| MessagePort and application transport | `pcx86-abi3-initialization.ts`, `pcx86-abi3-transport.ts` and legacy `pcx86-adapter.ts` use `postMessage` with transfer lists; the sender's buffers detach rather than being cloned by the structured-clone algorithm. Adapters make deliberate copies of retained RAM bytes before transferring initialization; the runtime still builds its own sector representation. No separate 20 MiB transport constant was found.                                                                                                                                                                                                                                                             | Transferables are already in use. They do not remove the retained source, runtime object/sector overhead, temporary SHA/OPFS verification allocations, or the full capture. Changing to chunked runtime capture would require a separate review; browser/process-specific ArrayBuffer ceilings are not a product budget.                                                                                                                         |
| Local persistence                     | B5a 21,411,840 bytes; B5b 49,090,560. `apps/web/src/workbench/local-media.ts` still enforces 4,096-byte manifests, 1 Mi-character ledger string and 256 entries including tombstones. OPFS keeps current/prior slots plus temporary writer allocation.                                                                                                                                                                                                                                                                                                                                                                                                                                | Application bounds plus variable browser/profile quota. Web Locks and verification must stay; neither `navigator.storage.estimate()` nor granted persistence defines a portable quota.                                                                                                                                                                                                                                                           |
| Server persistence                    | `browser-persistence.ts` and `0032`: exact eligible CHS and length up to 49,090,560 RAW bytes. Fastify's generic 1,048,576-byte buffered parser limit is not the disk limit; this route streams and counts bytes. MariaDB stores metadata only.                                                                                                                                                                                                                                                                                                                                                                                                                                       | A publication stages a full image on the same filesystem, then hard-links that file without another full copy. Four full uploads can stage up to 196,362,240 logical bytes per API instance; allow space for current and displaced masters until offline GC, filesystem overhead and backups separately. ENOSPC/EDQUOT return 507.                                                                                                               |
| Proxy and WAN                         | Repository `deploy/nginx/emucat.example.conf` and `deploy/docker/web/emucat.conf`: `client_max_body_size 80m` (83,886,080 bytes), `proxy_request_buffering off`, `proxy_read_timeout 1h`. [Cloudflare 413](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/4xx-client-error/error-413/) lists 100 MB Free/Pro, 200 MB Business and up to 5 GB Enterprise, subject to a lower zone setting. [Cloudflare connection limits](https://developers.cloudflare.com/fundamentals/reference/connection-limits/) list 30-second origin proxy write and 125-second read timeout (from the documented connection-limit table, not a measured wall-clock upload time). | The effective active zone cap, active VPS vhost and WireGuard latency/throughput were not inspected. The proxy on the public path can reject a request before Nginx or Fastify. An 80.19 MiB image already exceeds the repository Nginx example; 128.30 MiB exceeds both that example and the published Free/Pro upload default. Verify effective limits and slow/aborted transfers in the owner window, not by assuming a plan or changing DNS. |

## Geometry and measurement matrix

| Target             | Actual representative geometry                                                                                               | Evidence and admission                                                                                                                                                                            |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ~20 MiB            | AT 2: `615/4/17/512`, 21,411,840; AT 10: `820/3/17/512`, same size                                                           | AT 2 is the known IBM AT baseline, already proven by the B5a real guest campaign. AT 10 is a different geometry, not a substitute for AT 2.                                                       |
| ~40–47 MiB         | COMPAQ 10: `980/5/17/512`, 42,649,600; AT/COMPAQ 5: `940/6/17/512`, 49,090,560                                               | COMPAQ 5 is the extension fixture. The approved proposal contains exact AT/COMPAQ 5 attachments; the cap does not itself qualify them. COMPAQ 10 is profile-only in that proposal.                |
| ~62–80 MiB         | AT 4: `940/8/17/512`, 65,454,080; COMPAQ 4: `1023/8/17/512`, 71,233,536; COMPAQ 27: `966/10/17/512`, 84,080,640              | Types 4 are modeled by ABI 3 but absent from the reviewed crosswalk examined here. COMPAQ 27 is an engine table geometry, outside the pinned ABI 3 profile; no guest or persistence test claimed. |
| ~120 MiB           | COMPAQ 25: `966/16/17/512`; COMPAQ 35: `966/8/34/512`; both 134,529,024                                                      | Both are the pinned runtime envelope, not an attached/published B5.6 acceptance scenario. No guest or persistent resource measurements claimed for either.                                        |
| ~200 MiB and above | COMPAQ 39: `1023/11/33/512`, 190,130,688; COMPAQ 40: `1023/13/33/512`, 224,699,904; COMPAQ 42: `1023/16/34/512`, 284,934,144 | Engine table entries only, not supported by the pinned profile or the immutable launch inventory. Not run, and no arbitrarily sized fixture was used as a substitute.                             |

The reviewed proposal's actual attached primary disk geometries were XT 3, AT 1/2/5, and COMPAQ 5.
Neither an attachment nor an evidence record is a substitute for a published qualification and the exact
immutable launch binding. No production inventory was imported, changed, or requalified for this assessment.
The exact DeskPro root is `machines/pcx86/compaq/deskpro386/cga/640kb/machine.xml`,
profile `profile-27f08fa4880680c89bbc` revision `1`, tuple `config-9079d37a7a78cdae6827`,
definition `b9dab88ea3768d788dbac6feaa95b29f1610291742b0fc7e8fdcab99cdb46b2f`.
The existing approved B5.6 package records L3 PASS for `compaq-type-5` against archive SHA-256
`f31da9d0b3590088cca104ab41b07178b9064c8f8ab4cf71ea56944ba301e7ad` and the exact profile digest.
The disposable acceptance test uses that exact reviewed entry, not fabricated qualification.
Computing the largest non-optical entries actually represented in the fork's `DRIVE_TYPES` gives
XT type 1: **26,112,000** bytes; AT type 9: **117,504,000** bytes; COMPAQ type 42: **284,934,144**
bytes. These are maxima of the shipped controller tables, not maxima of all physical controllers,
custom geometries, guest filesystems, pinned runtime profiles or deployable EmuCat bindings.

**B5b disposable COMPAQ check:** one real PC-DOS 3.30 install on pinned ABI 3 with CHS `940/6/17/512`
(49,090,560 bytes) passed in Chromium/Edge 158.0.4370.61. The exact verified historical attachment was
recreated only in the disposable database. The guest initialized, booted, partitioned/formatted, wrote
and read a marker, then validated terminal capture and read the marker after cold restart from the
retained RAM image. First guest prompt (after Start click): **18,162 ms**; terminal capture from the
Stop click through Workbench Stopped: **186 ms**; cold restart from retained media to DOS prompt:
**14,171 ms**. This is a single volatile observation; neither repository was enabled for that larger
image and browser/server memory was not independently measured for this case.

**B5b disposable IBM AT check:** one real PC-DOS 3.30 install on pinned ABI 3 and one on pinned ABI 2
passed Save Server, full reload and cold boot at `615/4/17/512` (21,411,840 bytes). In the ABI 3
run, the active Workbench also saved an ejected guest-formatted floppy to Both and kept the excluded
media unchanged. Restoring matched MariaDB data and verified browser bytes into a new disposable
database and fresh profile left both HDD and floppy markers readable in the guest. On Edge
158.0.4370.61 the ABI 3 sample measured **11,967 ms** to first DOS prompt, **193 ms** Stop-to-Stopped,
**857 ms** for verified Server HDD save, **10,843 ms** from cold Start to DOS after page reload,
**6,068 ms** for disposable SQL/file backup plus restore, and **10,473 ms** from Start to DOS after
restore. The app page target reported **31,250,308 B** used JS heap and the shared Vitest/API Node
process reported **203,141,120 B** RSS at the recorded post-reload checkpoint. These are point
measurements, not browser-process/iframe RSS, server-only process RSS, production WAN measurements
or peak memory. Capture time includes browser coordination and UI, not a separate MessagePort
microbenchmark. See the [completion report](b5b-completion-report.md#f-test-evidence).

### Comparative hybrid-storage observations

The table uses the first completed end-to-end run per geometry on Windows, Edge 158.0.4370.61,
the same pinned ABI 3 release and disposable MariaDB 11.8.9. There was one IBM AT run and a
second completed COMPAQ run. Runs share the test workstation;
these values are samples, not percentiles or regressions by themselves. `Start → Running`
includes source/firmware acquisition and bridge initialization. Capture means Stop click to
verified Stopped. Save ends at the selected destination's verified UI receipt. The Server restart
includes confirmation of a divergent source in UI. Fresh profile readback includes the guest marker
command; restored restart ends at the DOS prompt and is followed by marker verification.
The DOS partition and marker exercise do not by themselves qualify guest filesystems or accesses
at every CHS address; the full RAW geometry, length and SHA-256 are verified separately.

| Metric                                             |   IBM AT 21,411,840 B |   COMPAQ 49,090,560 B |
| -------------------------------------------------- | --------------------: | --------------------: |
| Start to Running                                   |                426 ms |                715 ms |
| First DOS prompt (after Running)                   |             11,580 ms |             18,672 ms |
| Terminal capture                                   |                196 ms |                251 ms |
| Save Local                                         |                280 ms |                409 ms |
| Save Server                                        |                353 ms |                882 ms |
| Save Both                                          |                600 ms |              1,248 ms |
| Cold restart using Local (sample after Both)       |             11,294 ms |             14,986 ms |
| Cold restart using Server after explicit selection |             11,692 ms |             15,500 ms |
| Fresh Profile Server marker readback               |             11,963 ms |             16,136 ms |
| Cold restart after paired restore                  |             10,831 ms |             14,506 ms |
| Origin storage estimate after first Local save     |          21,413,241 B |          49,091,961 B |
| Origin storage estimate after Both                 |          42,825,774 B |          98,183,214 B |
| Reachable RAW media in verified backup inventory   |          21,411,840 B |          49,090,560 B |
| Browser archive / compressed SQL                   | 2,942,859 / 491,454 B | 2,969,870 / 491,472 B |
| Backup / restore                                   |       941 / 14,560 ms |      4,586 / 5,448 ms |
| Application page JS heap, after cold readback      |          37,246,628 B |          25,082,668 B |
| Shared API/Vitest Node RSS, same phase             |         215,171,072 B |         231,698,432 B |

Origin `estimate()` is origin-wide usage, not filesystem blocks. The fixture archive contains
compressible private DOS data and immutable firmware/library; it excludes gallery/notes (included
by the deployment tooling) and OPFS. Archive ratios do not predict produced backups. At the maximum
size one server in-flight candidate is a further 49,090,560 logical bytes; the hard link does not
duplicate it. Keep headroom for lifecycle-displaced files until `gc-browser-media`. Real ENOSPC on
the Linux production image's bounded private tmpfs was recoverable with the same attempt after freeing
space. A separate production API RSS peak, runtime-iframe-only RSS, whole browser peak, OPFS temporary
writer peak and production filesystem allocation/WAN timings were not captured by this test harness.
For the IBM AT and second COMPAQ runs, CDP reported the process IDs and Windows sampled their
working sets. AT: **1,159,622,656 B** for the browser family, **545,345,536 B** for renderers.
COMPAQ: **1,264,369,664 B** for the browser family, **593,670,144 B** for renderers; the page
target JS heap was **19,892,304 B** and the shared Node process RSS was **429,764,608 B**.
These are point-in-time sums (shared pages can be counted more than once), not exclusive process
memory or an attributable runtime-frame peak. The second COMPAQ run measured **422 / 864 / 695 ms**
for Local / Server / Both, the same post-Both OPFS estimate, **818 / 5,232 ms** for backup /
restore, and **14,665 ms** from post-restore Start to DOS prompt. Compression, caches, Windows
scheduling and shared test processes are not controlled benchmarks.

Earlier WS06 prototype evidence (not B5b measurements): 4.455 s Local, 5.670 s Server HDD, 9.514 s Both
with a real 21,411,840-byte disk and floppy; Chromium target heap ~47,750 KiB used / ~95,272 KiB allocated.
That is JavaScript heap, not browser-process RSS or a portable budget. [B5a evidence](b5a-completion-report.md)
separately proves real ABI 2/3 cold-boot marker persistence. Current B5b evidence and its limitations are
listed in the [completion report](b5b-completion-report.md); do not substitute either historical dataset
for the current deployment transfer gate.

## Other limits and follow-up

- **360/1,200/1,440 KiB** are the explicit ABI 3 floppy geometries, not a general PCx86 disk limit. B5b
  accepts those exact RAW CHS values for personal storage, independent of a VM. Attachment still checks
  the selected bay and runtime. ABI 2 and ABI 1 are not silently extended.
- **16 copies per Workbench session** is an application RAM bound, not a server master inventory limit.
  **256 Local ledger entries** is an OPFS metadata policy; Server discovery is paginated and does not
  impose that inventory cap. The separate Server bound is 256 unexpired receipt records per account,
  retained at most 24 hours; this limits attempt metadata/rate, not the number of server media.
- Keep the measured 46.82 MiB envelope. Next verify real authenticated public-path transfers and
  contention, leaf Nginx/Cloudflare bounds, peak browser memory/renderer attribution on target
  hardware, and free-space growth under repeated publications. If the proxy is the bottleneck,
  bounded staged application-origin chunks with the same immutable final digest/CAS are an
  alternative for a separate decision, not part of B5b.
- To go beyond 134,529,024 bytes (or beyond the corresponding admitted drive type), the minimum
  intervention includes a changed PCjs construction profile, verified release and exact qualification.
  Dropping only the EmuCat bound cannot work. Alternatives are retaining the current cap, widening
  only within the existing pinned profile after evidence, or a separately approved runtime/profile
  release. No such release or ABI change was made here; Windows 3.1/95 are not qualified by this assessment.
