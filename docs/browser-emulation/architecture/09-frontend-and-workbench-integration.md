# Frontend and Workbench (WS08)

**S [E5,E6,W1,W3,W4].** Existing `App.tsx`, `navigation.ts`, catalog/detail, auth/theme and VM screenshot paths own shell and permissions. Standalone has its own App, CSS/working tools, local catalog fixture and runtime bridge. Reuse app Layout, Light/Dark/System handling, auth, API client, navigation, official logo, and screenshot components; the work surface retains Compact Motif rather than restyling the main shell. Scope CSS and map accessibility/color tokens where appropriate. Shared app chrome follows existing Lucide/UI conventions; approved Workbench raster-style visual identity is intentionally contained in the Workbench (document this convention exception).

```mermaid
flowchart TD
  Catalog["Existing catalog"] --> Detail["Shared VM detail"]
  Detail -->|Native| Existing["Native management"]
  Detail -->|Browser, authorized| Route["Workbench route host"]
  Detail --> Gallery["Existing screenshot gallery"]
  Route --> Windows["Motif window manager and tools"]
  Route --> Stable["Stable session and iframe host"]
  Windows --> Stable
  Route --> Client["Existing API client"]
  Libraries["EmuCat library admin"] --> Client
```

Catalog shows execution badge, browser engine and relevant filters. Public detail keeps normal gallery, owner projection provides private detail, Open Workbench and browser-only controls. Native archive/version/copy controls never render or fetch for browser VMs. Use a catalog-derived route (e.g. `/vms/:engine/:name/workbench`) behind session + resource gate. Personal Media is an account/workflow route and shared library administration is under contextual Admin; do not add a new top-level navigation tree without design review. Existing public URLs and ADR 0054 management path stay compatible.

Mount guest host once per session; window/dialog toggles, media tools, theme, resolution and fullscreen do not remount; no hiding by tearing down iframe. Accounting for app chrome, use a measured desktop viewport, visual focus outside guest pixels and adapted fullscreen restoration. Guard dirty tab navigation via existing router blocker pattern and best-effort `beforeunload`, not implicit saves or promises after close. Explicit close and account change release input and dispose; reload means new cold boot. Scope shortcuts to focused guest, preserve Escape/host escape and virtual keyboard stuck-key handling.

**Transfer candidates** (not copy whole standalone App): WindowFrame/window layout/menus, keyboard mapping and virtual keyboard, display geometry, stateless Media Browser presentation plus selected test cases. Adapt preference storage to account+VM+schema; session orchestration and runtime origin/bridge must be refactored, `RealPersistence` standalone token UI removed, catalog fixture replaced by typed EmuCat read model, persistence adapted to API/OPFS. Add accessibility and narrow-viewport coverage without changing approved controls. L2 opens Display, Control, Bay by default. Left system icon, no right title-bar controls, hover/cascading overlay with keyboard fallback; preserve Window Manager, Virtual Keyboard, physical input, historical 4:3 default, discrete sizing, Maximum Size and Fullscreen; Machine Control, Removable Media, Media Browser, Personal Media, Session Media Pool and Storage Manager retain their approved roles. Browser browsing/admin tasks remain outside Workbench; no lab simulation in production.

### Creator

Select engine → manufacturer/model → validated revision → allowed clock/RAM/video/device tuple → qualified floppy configuration → template(s) for compatible fixed slots → metadata and confirmation → create private VM → Open Workbench → install OS from authorized guest media. The server verifies everything again; unavailable choices are explained; a changed pinned tuple must return to review, not auto-substitute. No arbitrary CHS or arbitrary hardware combinations. No OS installation on server.

```mermaid
sequenceDiagram
  participant U as Owner
  participant C as Creator
  participant A as API
  participant D as MariaDB
  U->>C: Select engine, model and validated tuple
  C->>A: Read compatible bays and templates
  U->>C: Choose slots and VM metadata
  C->>A: POST private VM with creation key
  A->>D: Validate and commit VM, subtype and slot IDs
  A-->>C: VM identity, no master bytes
  C-->>U: Open Workbench and install in guest
```

### Shared screenshots

Request framebuffer PNG from engine through bounded bridge; raw framebuffer excludes bars, focus borders, keyboard and chrome; no DOM screen capture. Preview/discard in memory, upload explicitly to authorized browser route. Factor shared bounded decoder/storage, digest, thumbnail/full derivatives, main selection, order, deletion, tags and public revalidation (ADR 0019/0036/0050/0051). Actor provenance is browser user separate from native agent; no synthetic version or agent ID. Reuse `vm_media`, gallery and existing publication gate; originals private according to current convention. Validate dimensions, PNG signature and decoded pixel cap; unsafe input rejected. Screenshots never imply a disk or VM-state save.
