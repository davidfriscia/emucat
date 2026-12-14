# D11-R1 — Classic Motif Visual Fidelity Refinement

**Status:** B5e.2 visual direction accepted by the owner on MARS. The B5e.3
taskbar and system button revision is implemented and pending owner acceptance.

This revision supplements [D11](README.md) and its [implementation addendum](implementation-addendum.md).
It changes shared Workbench chrome only. D1's square, compact chrome and palette, D2's shell
layout, D3's window interactions, ADD-03's left-only system menu and ADD-07's exact video
geometry remain in force. It does not revise the B5e.1 Media Browser or its floppy artwork.

## Shared conventions

| Element                | Convention                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Window frame           | Keep the existing 2 CSS px on each side and the 3 px cast shadow. The outer 1 px rail is raised: light on top/left, shadow on bottom/right. The inner 1 px rail reverses direction to form a recessed lip around the entire client. Use border joins at square corners. The inner rail paints over the existing frame, not over client pixels, and never intercepts the resize handles. |
| Title bar              | Keep the 20 px height, centered title, current font, active blue (`#49678d`) and inactive warm gray (`#96958a`). The upper highlight sits inside the outer frame. The lower edge is a one-pixel shadow followed by a one-pixel highlight, separating the title from the client without increasing the height.                                                                           |
| System menu control    | Keep one left control only. B5e.3 uses a 21 × 15 px surface in the existing 25 px column. At 100% zoom one exposed title-surface pixel separates its bevel from the inner frame at left, the title highlight above, and the two-pixel groove below. Preserve the one-pixel raised edge, centered dash, recessed open state, dotted keyboard focus and existing commands.                |
| Desktop menu bar       | Keep the 30 px bar, group order, entry spacing and opening geometry. Use a single warm-gray surface with a fine top highlight and a two-pixel bottom groove. At rest the text entries have transparent borders and background. Hover may raise the edge; pressed/open uses the recessed edge. Keyboard focus is indicated independently of open/hover state.                            |
| Popup menu             | Use one raised pixel on the perimeter and the existing cast shadow. Normal rows are flat; enabled hovered or focused rows use the existing active blue; press recesses the row; keyboard focus uses an inset dotted outline. Do not highlight disabled rows. The global Window menu opens downward. The B5e.2 upward taskbar popup is retired.                                          |
| Actions and separators | Ordinary actions keep the existing two-pixel raised border and recessed pressed border. Inset lists and panels share the recessed convention. Horizontal status/note seams paint a shadow above a highlight. The Media Browser's vertical grip retains its adjacent light/shadow strokes, size and pointer/keyboard behavior.                                                           |

## Implementation inventory

`Workbench.tsx` still provides the shared `ToolWindow` and `Menu` markup and event handlers.
`apps/web/src/workbench/workbench.css` defines the rendering centrally:

- `--wb-raised-edge` and `--wb-recessed-edge` compose the existing `--wb-light` and
  `--wb-shadow` colors for opposite bevel directions. No palette values changed.
- `--wb-groove-bottom` shares the one-pixel shadow/highlight seam between the title and
  global menu bar. `--wb-active-title` names the existing blue shared by active titles
  and popup row highlights.
- `.wb-window::before` paints the recessed rail without affecting client geometry, stacking,
  overflow or hit-testing. The shared `.wb-title`, `.wb-global` and `.wb-menu` selectors
  implement the control, focus and popup states; no tool needs its own frame override.

Use integer CSS pixels for both rails and seams. At 100% zoom, keep the existing content
box and resize hit areas, do not introduce a second client border, and do not place a
wrapper around the emulator or change its mount point. Native and browser runtime semantics
are not part of this revision.

## B5e.3 taskbar and Window menu

The top **Window** menu is the centralized entry point for all available tools and
**Restore Default Geometry** where supported. The bottom **Tools** button and popup are
removed; they did not provide any commands missing from **Window**. This supersedes
only the bottom launcher provisions of D2, D10-021 and ADD-04 for the shipped Workbench.
Context-specific controls and the Window menu's keyboard and pointer behavior are unchanged.

The bottom taskbar lists open and minimized windows only. Pressed styling identifies
the focused window. Activating a window button raises it or restores it if minimized;
closed windows are absent. Session actions and status remain independent. Keep the 30 px
single-row height where the windows fit. Wrap complete buttons to another row on narrow
viewports rather than hiding or truncating labels.

Every window button uses a decorative original 16 × 16 SVG before its accessible text.
Use filled surfaces, compact strokes and B5e.1's bevel and shadow vocabulary:

| Window                  | Artwork                                    |
| ----------------------- | ------------------------------------------ |
| Display                 | Beveled CRT with a green prompt            |
| Machine Control         | Operator panel with a readout and switches |
| Media Bay               | Drive face with a slot and activity light  |
| Virtual Keyboard        | Beige keyboard with compact key marks      |
| Media Browser           | Existing folder                            |
| Personal Floppy Library | Existing 3.5-inch floppy                   |
| Session Media Pool      | Existing media set                         |
| Storage Manager         | Fixed-disk enclosure with a status light   |

The [B5e.3 completion report](../b5d-b5e/b5e3-completion-report.md) links the new
before/after pairs and documents the system-button raster measurements.

## B5e.2 visual comparison (historical)

The pairs were captured from the real Vite-built Workbench in Chrome at 1440 × 900 CSS px,
device scale 1 and default 100% browser zoom. Both passes used the same synthetic catalog and
initial state. The historical [Open Motif data sheet](https://archive.opengroup.org/openmotif/datasheet.html)
could not be loaded in the cloud; the owner's screenshot is the historical visual reference
actually reviewed. Its continuous relief, compact title/control join and flat menu entries
inform the details, not EmuCat's colors, content or layout.

| Scenario                   | Before                                                             | After                                                             | What to compare                                                                                  |
| -------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Desktop, menus closed      | [PNG](../b5d-b5e/b5e2-visuals/before/01-desktop-closed.png)        | [PNG](../b5d-b5e/b5e2-visuals/after/01-desktop-closed.png)        | Same desktop and placements; global menus no longer look like actions.                           |
| Menu bar detail            | [PNG](../b5d-b5e/b5e2-visuals/before/02-menu-bar.png)              | [PNG](../b5d-b5e/b5e2-visuals/after/02-menu-bar.png)              | One surface and a fine bottom groove instead of permanently raised entries.                      |
| Display and frame corners  | [PNG](../b5d-b5e/b5e2-visuals/before/03-emulator-display.png)      | [PNG](../b5d-b5e/b5e2-visuals/after/03-emulator-display.png)      | Opposed rails meet at all four corners; black video stays 640 × 480.                             |
| Machine Control            | [PNG](../b5d-b5e/b5e2-visuals/before/04-machine-control.png)       | [PNG](../b5d-b5e/b5e2-visuals/after/04-machine-control.png)       | Precise seams at the title and note; Start and other action buttons retain their original depth. |
| Media Bay                  | [PNG](../b5d-b5e/b5e2-visuals/before/05-media-bay.png)             | [PNG](../b5d-b5e/b5e2-visuals/after/05-media-bay.png)             | Same readouts and disabled actions within the new shared frame.                                  |
| Desktop, menu open         | [PNG](../b5d-b5e/b5e2-visuals/before/06-desktop-open.png)          | [PNG](../b5d-b5e/b5e2-visuals/after/06-desktop-open.png)          | Window entry recesses while open; popup still opens down from its anchor.                        |
| Popup detail               | [PNG](../b5d-b5e/b5e2-visuals/before/07-popup-menu.png)            | [PNG](../b5d-b5e/b5e2-visuals/after/07-popup-menu.png)            | Raised perimeter, flat rows and distinct keyboard focus on the selected row.                     |
| Overlapping windows        | [PNG](../b5d-b5e/b5e2-visuals/before/08-overlap.png)               | [PNG](../b5d-b5e/b5e2-visuals/after/08-overlap.png)               | Unchanged overlap and active/inactive colors; both visible frames share the same relief.         |
| Active title detail        | [PNG](../b5d-b5e/b5e2-visuals/before/09-active-title.png)          | [PNG](../b5d-b5e/b5e2-visuals/after/09-active-title.png)          | Blue title and centered text stay; top and bottom lines connect it to the frame.                 |
| Inactive title detail      | [PNG](../b5d-b5e/b5e2-visuals/before/10-inactive-title.png)        | [PNG](../b5d-b5e/b5e2-visuals/after/10-inactive-title.png)        | Same gray active contrast and the same border geometry.                                          |
| System-button focus detail | [PNG](../b5d-b5e/b5e2-visuals/before/11-focused-system-button.png) | [PNG](../b5d-b5e/b5e2-visuals/after/11-focused-system-button.png) | Thinner inset control, centered glyph and a visible focus ring.                                  |
| Media Browser              | [PNG](../b5d-b5e/b5e2-visuals/before/12-media-browser.png)         | [PNG](../b5d-b5e/b5e2-visuals/after/12-media-browser.png)         | Same tree, Inspector, action area and floppy artwork.                                            |
| Resized Media Browser      | [PNG](../b5d-b5e/b5e2-visuals/before/13-media-browser-resized.png) | [PNG](../b5d-b5e/b5e2-visuals/after/13-media-browser-resized.png) | Even rails and clean corners after the same corner drag; no client layout change.                |
| Virtual Keyboard           | [PNG](../b5d-b5e/b5e2-visuals/before/14-virtual-keyboard.png)      | [PNG](../b5d-b5e/b5e2-visuals/after/14-virtual-keyboard.png)      | New shared chrome only; key deck and controls unchanged.                                         |
| Storage Manager            | [PNG](../b5d-b5e/b5e2-visuals/before/15-storage-manager.png)       | [PNG](../b5d-b5e/b5e2-visuals/after/15-storage-manager.png)       | Same list and action layout inside the new frame.                                                |

See the [B5e.2 completion report](../b5d-b5e/b5e2-completion-report.md) for reproduction,
regression results and owner acceptance.
