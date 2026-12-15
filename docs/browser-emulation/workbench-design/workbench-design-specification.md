# EmuCat Workbench design specification

Version 1.0.0 · D11

## Architecture

A workspace operates one VM and hosts a single instance of each tool. The host interface has its own identity independent of the guest OS and engine. The shell owns tool discovery, session indicators and bar navigation. The window manager owns focus, stacking, geometry and visibility. Engine adapters expose lifecycle, video, input and media capabilities to tools. Closing a tool leaves machine execution and media untouched.

The standalone prototype uses simulated adapters and fixtures. Production shall use engine-specific adapters, OPFS for Local persistent images and the EmuCat service for Server persistent images. The live backing image is a session working copy. There is no guest auto-save or CPU/RAM snapshot in the persistence workflow. Changes become durable only through explicit media operations.

## Visual system

Use EmuCat Compact Motif, a compact 1990s UNIX workstation vocabulary with warm-gray bevels, square corners and a finely stippled teal desktop. Use the tokens for quantitative values. Keep active and inactive title bars distinct. The system menu provides Close. Use geometric controls, legended groups and full-color raster-style pictograms. Distinguish desktop, raised chrome, inset document surfaces and graphite industrial instrument surfaces. Use diamond radio affordances where applicable. Keep controls consistent across a reusable component library. Industrial surfaces carry readable status text alongside LED color.

## Classic Desktop Shell

Keep the global menu bar and taskbar visible. The menu groups are EmuCat, Machine, Tools, Windows, View and Help. The taskbar lists open and minimized tools, presents the Tools launcher, exposes machine state, and links unsaved or incomplete work to Storage Manager. A desktop context menu provides tool access and layout restoration. The desktop has no icons. In default L2, Display, Machine Control and Removable Media are visible with Display focused. Secondary tools start closed and retain their geometry when reopened.

At 1440 × 900 CSS px the shell fills the viewport. The layout JSON defines reference placement and integration dimensions. Fixed-size operator tools derive height from content. Menus, commands and status remain visible. Lists and the display video viewport own functional overflow. The global and local menu anchors, lower taskbar launchers, context menus and submenus follow the adaptive rules in the interaction specification. The simulation panel and log sit outside the shell.

## Tools

### Emulator Display

The engine produces frames, the display adapter exposes frame dimensions and pixel aspect, the renderer applies presentation and the window manager positions the shell. Windowed scale is discrete (1×, 2× and 4×), default 1×. Native aspect and nearest-neighbor are defaults. Offer corrected aspect and optional linear filtering. Overflow belongs to the video viewport. Fullscreen offers Preserve scale (default) and Maximum integer scale. General preferences expose a configurable host key. Display preferences persist per VM. CRT effects are deferred.

### Virtual Keyboard

Provide the full IBM Enhanced 101-key US ANSI layout with F1–F12 separated in groups of four, navigation block, numpad and separate left/right modifiers. Include Caps Lock, Num Lock and Scroll Lock indicators. Use industrial keycaps inside standard chrome. Provide Compact, Standard and Large profiles with Standard default, command and status bars, optional physical-key reflection and three modifier modes. Keyboard preferences are global and geometry is per VM. The keyboard begins closed, with initial placement near the bottom of the workspace. It participates in normal stacking.

The [B5f.3 D5 extension](../b5f/b5f3/keyboard-model-and-layout-support.md) keeps ANSI as default
and adds an ISO deck preference on an exact Enhanced ISO102 construction. The layout preference
does not select the guest's national keyboard map. Neither deck overrides emulated model limits.

### Machine Control

The Industrial Operator Panel displays lifecycle state, uptime and status indicators, with separate Start, Stop, Pause, Resume and Reset controls. Provide Screenshot, Fullscreen and Storage Manager shortcuts. Put Close session in a dedicated Session group. Stop and Reset confirmations default enabled and are configurable. Machine Control delegates source selection and storage operations to their workflows.

### Media Browser and Removable Media

Media Browser uses the Workstation Media Library appearance. The catalog hierarchy is Software Product → Software Release → ordered Media Set → Media Images. Media Set can be a logical grouping. Release metadata and cover art support selection. Details is the default with Icons as an alternative. Originals are immutable and mount read-only. Browsing can originate at a target drive, defaults to compatible filtering, supports drag-to-drive insertion, and remains open after insertion.

Removable Media uses the Industrial Drive Bay appearance with per-drive format, capacity, mounted identity, I/O state and eject. Icons distinguish 3.5-inch and 5.25-inch formats at both list and drive sizes. Previous, next and direct selection appear for a mounted multi-disk set. Intra-set navigation is direct. Replacing with an external item asks for confirmation.

### Personal Floppy Library and Session Media Pool

The Workstation Floppy Library manages persistent personal media reusable across VMs. Details is the default with Icons available. Create an unformatted RAW image with explicit initial repository selection, import RAW, clone an original while retaining release and image provenance, rename, delete and export. Default export uses a persistent image. Source selection follows repository rules. Insertion supports drag and drop.

The Industrial Media Rack lists all personal working copies acquired in the active session, mounted or ejected. Drive insertion reuses the existing copy. Stop retains copies. Session close discards volatile copies after review where necessary. Main tool regions use bounded lists.

### Storage Manager

Hybrid Storage Workstation combines industrial state readouts with a tabular media list, properties pane, local and server revision visibility, and command/status bars. It operates on both writable hard disks and personal floppies. Model modification knowledge separately from per-destination save outcomes. Unknown and Modified default to selected. Explicitly choose destinations per selected medium, with bulk controls. Show per-destination progress and results, preserve partial successes, retry failed destinations, detect divergent source copies, and ask before overwriting conflicts. Support safe working-image export. Show guest filesystem consistency and incomplete-save warnings at the relevant decision points.
