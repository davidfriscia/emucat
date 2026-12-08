# Workbench interaction specification

Version 1.0.0 · normative

## Shell and windows

- When a user opens a tool from a menu, restore its existing window, bring it to the front and give it focus. Clicking an exposed window raises it. Move and resize operations respect Live or Outline preferences independently. In Outline mode preview with a bounded outline and commit on release. The pointer cancellation path restores initial geometry. Resizable tools expose eight handles. Fixed tools have content-derived size. Compatible windows support maximize and restore. Preserve restore bounds. Lower sends a window behind its peers. Keep a recoverable title area visible.
- Minimize keeps the task entry. Close comes from the window system menu and removes the task entry. Neither operation changes guest lifecycle or media. Restore L2 resets geometry, focus and visibility for the current VM with preferences preserved.
- Global anchored menus prefer below, bottom launchers prefer above, context menus adapt to free space, and submenus prefer the right before flipping left. Clamp both axes to the shell. Retain interactive entries in view or allow internal menu scroll when essential. Outside click and Escape dismiss open menus. Keep all chrome visible at reference geometry.
- Persist layout per VM and preference values at their documented scope. Absent or invalid data falls back to defaults. Geometry recreation is independent of session recreation.

## Display and input

- Video scale follows guest frame dimensions and selected scale. Native preserves native pixel dimensions. Corrected uses the guest pixel aspect. Fullscreen preserves the configured scale or selects the largest integer scale that fits; restore the prior window geometry and scale on exit. Clip overflow to a scrollable video region.
- Clicking the running display captures guest keyboard input. The configurable host key returns it to the host without sending the release shortcut to the guest. Release on loss of applicable focus, pause, stop, session close and other loss-of-input boundaries. Reflect physical key state when enabled; clear stuck state on focus loss. Send virtual keys only while the guest accepts input. Momentary modifiers follow physical press/release, Sticky one-shot survives until the next eligible key, and Locked holds until explicitly toggled or released. Lock LEDs reflect guest lock state.

## Machine state and eligibility

| State                      | Start                     | Stop                         | Pause | Resume | Reset                        | Mount/eject | Save          |
| -------------------------- | ------------------------- | ---------------------------- | ----- | ------ | ---------------------------- | ----------- | ------------- |
| Ready (no session)         | Select sources and start  | —                            | —     | —      | —                            | —           | —             |
| Running                    | —                         | With configured confirmation | Yes   | —      | With configured confirmation | When safe   | —             |
| Paused                     | —                         | With configured confirmation | —     | Yes    | With configured confirmation | When safe   | —             |
| Stopping                   | —                         | —                            | —     | —      | —                            | —           | —             |
| Stopped (session retained) | Cold boot retained images | —                            | —     | —      | —                            | When safe   | When I/O idle |
| Saving                     | —                         | —                            | —     | —      | —                            | —           | In progress   |

Stopping ends execution and retains working images and mount state. Resume continues a paused guest. Reset restarts execution with the same media. Start from Stopped continues the session with a cold boot. Screenshot requires a live or paused video source. A transition in progress blocks incompatible operations. Uptime should reflect the current execution lifecycle. Close session remains separate and is available for an active session when no transition is in progress.

## Media

- Validate compatibility by drive capabilities before showing an eligible insertion and at commit, including drag/drop. A rejected or cancelled action keeps the previous mount. Confirm replacement with a different item. Selecting another disk in the same set changes the mount directly. Keep each drive’s I/O state independent. A drive with unsafe I/O blocks conflicting changes.
- Original catalog images are read-only. Personal persistent sources are writable only through a session copy. Select a source per acquired medium. Use the only available source, prefer Local when revisions match, and require explicit selection when they diverge. Reuse an existing working copy on subsequent insertion. Eject removes only the drive association. Cloning creates a separate personal item with original provenance.
- Creating a blank produces an unformatted RAW image. Require a name, format and explicit initial Local, Server or Both. Import validates type and size against supported formats. Rename preserves identity. Confirm deletion and prevent deleting active backing media. Persistent export is the library default. Working export requires a safe stopped and quiescent session.

## Persistence and session closure

- Track working revision, per-destination baseline and committed revisions as separate values. Modified means working state differs from the durable baseline, while Unknown means equivalence cannot be established. Once a working revision is durably saved to at least one requested destination, it is recoverable. Outstanding requested writes remain separately flagged as incomplete even when the working revision is recoverable.
- On entry to a safe stopped state, preselect Modified and Unknown. Select each medium and independently assign one or both destinations. Bulk Local, Server and Both explicitly apply to the selected rows. No destination is implied. Warn to finish guest filesystem writes before persisting a disk image.
- Compare just before each commit. An already matching revision is idempotent. A destination that advanced since the expected revision requires an explicit overwrite or skip. A conflict at one destination never rolls back a successful commit to another. Report progress and per-destination outcome. Retry failed destinations independently and revalidate conflicts. Preserve the working image and successful commits throughout.
- Mirror modified, unknown and incomplete states in relevant tools and the taskbar. Browser unload requests a native warning while unresolved risk exists, subject to browser policies. Close session lists affected items and offers Cancel, Storage Manager and explicit discard. Normal close clears volatile media and execution state, keeps durable copies, and returns to Ready for source selection on subsequent startup.

## Demonstration scenarios

| Scenario                | Initial condition                                           | Review action                                                                 |
| ----------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Clean Startup           | Ready, no active session                                    | Select source and start                                                       |
| Multidisk Installation  | Running with a catalog set in A                             | Move next/previous or select a disk by counter                                |
| Personal Media Workflow | Running, retained personal copy                             | Create or insert a floppy, write, eject, inspect Session Media Pool, reinsert |
| Unsaved Session         | Running with a modified system image                        | Observe the flag across tools and inspect close warning                       |
| Partial Save Failure    | Stopped with dirty disk and next Server write set to fail   | Save to Both and retry Server                                                 |
| Repository Conflict     | Stopped with an externally advanced Server revision         | Select Server and decide whether to overwrite                                 |
| Unknown Media State     | Stopped with a working image of unknown modification status | Inspect preselection and explicitly save or discard                           |
| Window Manager Lab      | Ready with secondary windows open                           | Focus, move, outline-resize, minimize, reopen and reload                      |
