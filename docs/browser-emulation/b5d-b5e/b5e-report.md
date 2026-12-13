# B5e technical report — Software Library and Workbench UX

The administrative page uses the full physical and logical hierarchy, with one-form
registration for the common case. Missing optional levels default to `Unspecified`, `Standard`
and `Installation Disks`. More branches can be added independently. Descriptive edits remain
optional; changing a directory name or a media item's repository filename is an actual rename.
Normal upload no longer asks for format, CHS, publication status or an editorial action.

The overview reports the real catalog totals, path and repository availability, current scan,
previous scheduled attempt, next run, and bounded error details. In-flight operations are read
back from the API after refresh. The separate settings editor controls daily time, IANA zone and
enablement. The media view offers availability, format and type filters; the catalog adds
publisher, year, language and search. Set order and labels can be saved or discarded.

Available originals require explicit physical deletion confirmation; orphan catalog cleanup is
separate. Modified files are reviewed explicitly, and potential ambiguous moves are resolved
with a verified matching file. Advanced exact-byte RAW geometry remains optional and does not
enable a new runtime capability.

The Workbench collapses single releases, distributions and sets into context labels, and exposes
collapsible choices only where the current result contains branches. It keeps paginated lookups,
exact set ordinals and drive-specific compatibility. Missing, changed, unknown and incompatible
media are refused; personal clones and Local/Server/Both persistence keep their existing storage
semantics. No runtime, qualification or Windows Agent changes are included.

See the [integrated rollout and acceptance procedure](rollout.md). Evidence for deployed
application verification and recovery is in the [integrated validation report](integrated-validation.md).
Seven focused Windows web tests passed, and the uncached managed Docker web verification ran
all 723 web tests. The browser integration exercised the protected Workbench path with pinned
ABI2 and ABI3 runtimes and separates this from owner acceptance on MARS.
