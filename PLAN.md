# Lobby: a walkable 3D space for papers and ideas (plan; first version built, see "Build status" at the end)

## Goal
A light, single-file browser app. You walk around a lobby in first person (WASD + mouse look) and organize digital papers, a whiteboard and pinboards. Fake example data only until the user says otherwise.

## Controls
- WASD move, mouse look (pointer lock), Shift run, Space jump (optional), Esc releases the mouse / closes editors.
- Crosshair in the center. Left click selects or picks up. Hold click to carry, release to drop. Right click: object menu (rename, delete, duplicate).
- E to open (zoom a paper or the whiteboard flat for editing).

## Objects
1. Paper: title, rich text body, created, edited (date edited updates on every save), position, rotation, parent (desk/shelf/wall/floor).
2. Whiteboard: fixed to a wall; stores drawing as strokes (color, width, points).
3. Pinboard: papers pinned with optional strings linking related papers.
4. Shelf / folder: groups papers; optional.
5. Room: a topic or project; doors or open archways link rooms.

## Editing a paper
- Select + E: paper zooms flat in front of the camera and becomes an editor.
- Library decision: Tiptap (built on ProseMirror), bundled into the single HTML file at build time with esbuild (same build.mjs approach as the other projects). Starter kit gives bold, italic, underline, strike, headings, lists, undo/redo, copy/paste. Reasons: its document is stored as clean JSON with a defined schema, which fits the backwards-compatibility goal and lets a local LLM read and edit it; extensions can add features later without changing old saves. Fallback if bundle size or complexity is a problem: Quill 2.
- Required: type, erase, delete text, bold, italic, underline. Nice to have: headings, lists, strikethrough, undo/redo.
- Esc saves, updates the edited date, returns to walking. The paper's 3D face shows a rendered picture of its text.
- Delete paper: via right-click menu, with a short Undo toast.

## Hover tooltip
- Raycast from the crosshair each frame (cheap).
- Over any object: small label with title and "Edited <date, time>".

## Whiteboard
- Select + E: board zooms flat. Draw with the mouse.
- Tools: pen, 4-6 colors, thickness, eraser, undo, clear.
- Saved as vector strokes; redrawn onto a canvas texture.

## Physics (decided: no real physics engine)
- Papers just move: carry in front of the camera, release onto the nearest surface (desk, shelf, floor, wall) and animate flat onto it like a board falling flat. No stacking simulation, no collisions between papers. Papers on a surface are nudged by a tiny height offset so they do not overlap visually.

### Old notes (superseded by the decision above)
- Player: capsule vs. axis-aligned boxes for walls and furniture (no engine).
- Papers: gravity when dropped, rest on surfaces, simple stacking offsets, snap to board/wall when released near it.
- If heavier piling is wanted later: add Rapier or cannon-es for dropped papers only.

## Performance plan
- Flat cards, shared geometry, instancing for repeated furniture.
- Baked/soft lighting, no real-time shadows by default (toggle).
- Text rendered to textures only when a paper changes; mipmaps; texture atlas if there are hundreds of papers.
- Target 60 fps on a laptop with ~300 papers; cap pixel ratio at 2; quality toggle.

## UI (2D overlay on the 3D scene)
- Top bar: room name, search, save/export/import, help.
- Search results list jumps/teleports you to the paper.
- Settings: mouse sensitivity, invert Y, FOV, quality.
- Help overlay with the controls.

## Data and saving
- One JSON file: schemaVersion, rooms, objects (papers, whiteboards, pinboards, shelves), links, settings.
- Save via File System Access API with import/export fallback; localStorage cache.
- Rich text stored as simple HTML or ProseMirror JSON; strokes as arrays of points.
- Documented schema + LLM guide, like the planner, so a local LLM (Ollama) can later help organize.

## Milestones
1. Lobby room, WASD + mouse look, collision, crosshair.
2. Papers: create, pick up, drop, hover tooltip with title + edited date.
3. Paper editor (flat zoom) with bold/italic/erase/delete, save + edited date.
4. Whiteboard drawing.
5. Save/load JSON, search, 2D UI.
6. Extra rooms, pinboards with strings, shelves.
7. Optional: Ollama "Ask AI" organizer, physics polish.

## Open questions for the user
- Desktop browser only, or touch/phone support too?
- Style: realistic, low-poly, or minimal and clean?
- Should rooms be separate maps (doors) or one big hall?
- Any size limits for papers (short notes vs long documents)?
- Should the AI organizer be included from the start?

## Save file and backwards compatibility (added)
Export/import
- Export button downloads `lobby-save-YYYY-MM-DD.json`. Import loads any save made by any earlier version. Autosave to localStorage and, when allowed, to a chosen file (File System Access API).
- Exports are plain, human-readable JSON (pretty-printed), so a local LLM or the user can read them.
- Before importing or migrating, the app keeps a backup copy of the previous state, so nothing is lost if a migration fails.

Format rules (so it stays scalable)
1. Every save has `schemaVersion` (integer, starts at 1) and `appVersion`, plus `createdAt` and `updatedAt`.
2. Migrations: one small function per version step (v1 to v2, v2 to v3, ...). On load, the app runs all steps from the file's version up to the current one. A save is never opened without being migrated first.
3. Additive changes only where possible: new fields get defaults on load; old fields are never reused for a new meaning; removed features keep their data until a migration moves it.
4. Unknown fields are preserved on load and written back on save, so a newer file opened in an older app does not lose data. A file with a newer `schemaVersion` than the app understands opens read-only with a clear warning (never silently downgraded).
5. Objects have a stable string `id` and a `type` field. Each object type has its own versionable record, so adding a new type (e.g. "sticky note", "image") does not touch existing ones.
6. Big things are stored separately and referenced by id: rich text as its own body field, whiteboard strokes as arrays, images as references to an `assets` table (embedded base64 or an exported folder).
7. Settings, content and layout are separate top-level sections, so a layout change doesn't touch content.
8. A JSON Schema per version is kept in the repo, with fixture saves for every old version. Tests load each old fixture, migrate it, and check it validates against the latest schema.

Top-level shape (draft)
```
{
  "schemaVersion": 1,
  "appVersion": "0.1.0",
  "createdAt": "...", "updatedAt": "...",
  "settings": {...},
  "rooms": [ { "id", "name", "layout": {...} } ],
  "objects": [ { "id", "type": "paper|whiteboard|pinboard|shelf|...", "roomId", "title", "editedAt", "transform": {...}, "data": {...} } ],
  "links": [ { "id", "from", "to", "label" } ],
  "assets": [ ... ],
  "extensions": {}
}
```
`extensions` holds data from future or third-party features, so they never collide with core fields.


## Save size (decided)
Goal: 10 saves should never be near 100 MB. Text and strokes are small (KB to low MB). Images, if added, are downscaled on import (max about 1600 px, compressed JPEG/WebP) and stored once in `assets`. Show the save size in the UI and warn above about 25 MB.

## Decisions log (added)
- Ollama organizer: deferred, not part of the first versions.
- Audience: just the user for now (single-user, no accounts or sharing). Save-format compatibility rules still apply.

## Ctrl+F object search (added)
- Ctrl+F opens a search bar over the 3D view (and captures the browser's own find). Esc closes it and returns to walking.
- Searches object titles first (e.g. "desk 1", paper titled "food"), then paper text, and image captions/names. Matching is case-insensitive and partial; results list shows type, title, room and edited date.
- Matching objects get a glowing highlight outline in the 3D scene, visible through nearby clutter, and an on-screen marker/arrow when they are out of view. Enter or Up/Down cycles through matches; selecting a result turns you toward it (and optionally teleports you next to it).
- Highlight clears when the search closes.

## Image importing (added)
- Import by file picker, drag-and-drop onto the window, or paste (Ctrl+V).
- Each image becomes a movable image card (a paper-like object) with a title and edited date, like any other object; it can also be placed on a whiteboard.
- On import, images are downscaled (max about 1600 px on the long side) and compressed (WebP/JPEG, PNG kept for line art/transparency). Stored once in the save's `assets` table and referenced by id, so the same image reused in many places is saved once.
- Supported: PNG, JPEG, WebP, GIF (first frame). Show the save size and warn above about 25 MB.

## Freestanding whiteboard (added)
- A whiteboard on a stand that can be placed anywhere in the room (wheeled or fixed), alongside the wall-mounted one. Both are the same object type with a `mount` field ("wall" or "stand"), so one code path and one save format.
- Select + E zooms it flat like the wall board. Tools: pen, colors, thickness, eraser, undo, clear, plus an image tool: place imported images on the board, then move, resize, rotate and delete them. Images and strokes are layered objects in the board's data (strokes by points, images by asset id plus transform).
- The board can be picked up and moved like other objects (stand glides flat on the floor), and has a title and edited date shown on hover.

## Save format changes (backwards compatible)
- `assets`: id, mime, width, height, bytes (base64 or exported alongside), name.
- Whiteboard `data`: `{ "mount": "wall|stand", "layers": [ {type:"stroke",...}, {type:"image", assetId, x, y, w, h, rotation} ] }`.
- Image card `data`: `{ "assetId": "...", "caption": "" }`.
- All new, additive, no existing fields change, so schemaVersion stays 1 until a real breaking change.

## Milestones update
- Milestone 5 gains Ctrl+F search with highlight.
- New milestone between 4 and 5: image import (picker, drag-drop, paste) and image cards; whiteboard image layer and freestanding board.

## Ctrl+F teleport (added)
- With a search result selected, pressing Enter (or a "Go to" button) teleports the player to that object's coordinates: placed in front of it, facing it, about 1.2 m away, never inside walls or furniture. If the object is in another room, the player moves to that room.
- A short fade or quick glide hides the jump. Shift+Enter highlights without teleporting. The object stays highlighted until the search closes.
- Each object's world position comes from its `transform` in the save; a "Copy coordinates" option in the results shows x, y, z and room.

## Build mode and furniture editing (added)
- Press B to toggle Build mode (Sims-style). The camera can switch to a free top-down/orbit view, and the cursor selects, moves, rotates and deletes furniture and structure. Press B again to return to first-person.
- Furniture and structure share the object system. Select an object to open a side panel: name, size (width/height/depth, with the math inputs from the household planner such as "1.22m / 2"), color/material, position, rotation, parts (e.g. desk legs, drawers), and room.
- Reuse ideas from the earlier household planner: Shift-click multi-select, move/rotate/duplicate/delete, wall and room tools, doors, snapping to a grid or to walls, and a catalog panel of furniture to place.
- Everything saved as `type: "furniture"` objects with a `data.kind` (desk, shelf, lamp...) so new furniture types are additive.

## Lighting (added)
Light furniture
- Lamps as placeable furniture: floor lamp, desk lamp, ceiling light, wall sconce, string lights, candle/lantern. Each has an on/off switch (click in first person, or a toggle in the build panel).
- Each light has: color (color picker plus bulb presets such as warm white, cool white, daylight, amber, red, green, blue, purple), brightness, range, optional cone angle for spot lamps, and an optional soft flicker.
- Room settings: ambient light level and color, and a global day/evening/night preset. Lights are saved in `data.light`: { on, color, intensity, range, type: point|spot, angle }.

Performance (the app must stay light)
- Real-time lights are expensive, so only a limited number are real at once (for example up to 8 nearest or brightest), and the rest fake the glow with additive halo sprites and baked-looking floor/wall glow.
- Shadows are off by default; an optional quality setting allows shadows for one or two key lights.
- Lighting settings (quality low/medium/high) are in the Settings overlay; low turns off real lights and uses ambient plus glows only.

Save format
- All additive: `settings.lighting` (ambient, preset, quality), light fields under each object's `data.light`. Old saves open with defaults, so schemaVersion stays 1.

## Milestones update
- New milestone after 3: build mode with furniture catalog, select/edit panel, move/rotate/delete.
- New milestone after that: lamps and colored bulbs, room ambient presets, performance cap on real lights.

## Build status: v0.1.0, first working version (2026-11-09)
Built as one offline file, `index.html` (about 1.1 MB). three.js r187 and Tiptap 3 are bundled with esbuild (`build.mjs`). Source is in `src/`. See README.md for how to run it and SAVEFORMAT.md for the format. Defaults used for the open questions: desktop only, about 200 papers, clean low-poly look, separate rooms linked by doorways (Lobby, Studio, Archive), and a single offline file. Only fake example data is included.

Done, in milestone order:
1. Lobby with WASD, pointer-lock mouse look, Shift to run, Space to jump, crosshair, circle-vs-box collision, Esc to release, a help overlay and a "click to walk" screen.
2. Papers: create (N), hover tooltip (title and edited date), hold to carry, drop that glides and falls flat onto the surface or wall you aim at, delete with an Undo toast, and a right-click menu (open, rename, duplicate, connect string, remove strings, delete).
3. Tiptap paper editor: bold, italic, underline, strike, code, H1 to H3, lists, quote, clear formatting, erase, undo and redo. Esc saves and updates the edited date. The 3D face is redrawn from the document.
4. Build mode with an orbit camera, a catalog (desk, table, chair, shelf, bed, cabinet, 6 lamps, stand board, pinboard, paper), select, Shift multi-select, drag to move with grid snap (0.25 m) and surface snap, R to rotate, Ctrl+D to duplicate, Delete with Undo, and a side panel. The panel edits name, room, size with math inputs, color, position, rotation and parts. With nothing selected, it edits the room.
5. Lighting: 6 lamp kinds with on/off (click in first person or use the panel), bulb color picker, 8 presets, brightness, range and flicker. Per-room ambient level and color, plus a day/evening/night preset. The real point-light pool is capped (Low 0, Medium 4, High 8). Other lamps use additive halo sprites and floor glow decals. Shadows are off by default.
6. Whiteboards, mounted on the wall or on a stand, with the same type and code path: pen, 7 colors, thickness, eraser, undo/redo, clear, and an image layer (place, move, resize, rotate, delete). Saved as vector strokes and image layers.
7. Image import by file picker, drag-drop or paste. Images are downscaled to 1600 px and compressed (WebP, JPEG fallback, PNG kept for transparency), deduplicated by SHA-256, and stored once in `assets`. Image cards have a viewer for title and caption.
8. Save/load: versioned JSON, a migration runner with a v1 step (0→1 for drafts) and a template, unknown fields and object types preserved, newer files read-only, `extensions`, `assets`, Export/Import, autosave (localStorage with IndexedDB fallback, plus an optional File System Access file), a backup before import, and save size shown with a warning above 25 MB. JSON Schema v1 and fixtures (v0, v1, future v2) are included.
9. Ctrl+F: matches titles first, then paper text and captions. Matches get pulsing outlines drawn through walls (the selected one in yellow) and an off-screen arrow. Enter teleports you about 1.2 m in front of the object, facing it, even in another room, with a fade. Shift+Enter turns toward it and highlights. There is a Copy coordinates button.
10. Pinboard with pinned papers and red strings between linked objects. Shelves are surfaces you can drop papers on.

Simplified or missing in this version:
- Spot lamps (`type: "spot"`, cone `angle`) are stored and editable but are lit with point lights. There are no real spotlight cones yet.
- Shadows only work on High quality, for a single point light, and are untuned. Turning anti-aliasing on or off (via quality) only takes effect after a reload.
- The whiteboard eraser removes whole strokes it touches, not individual pixels.
- The "zoom flat" is a CSS zoom-in of a flat editor overlay, not a 3D camera fly-to.
- The Ctrl+F "glow" is a pulsing box outline that draws through walls, not a post-processing glow. Only the selected match gets an off-screen arrow.
- Build mode has no wall, room or door editing tools. Rooms come from the save; you can change a room's name, colors and ambient light. Grid snap defaults to 0.25 m (plus 15° yaw). Surface snap sits objects on floors and tabletops, flushes them to room walls, and aligns neighbouring AABB edges. Both are toggles; there is still no wall / room / door editing tool. Furniture parts are limited to legs, drawers, shelves, back, headboard, pillows, doors, round top and bulb count.
- Papers and lamps on furniture move with it when dragged, but not when it is rotated. Deleting furniture leaves the things on it floating in the air.
- Lamps and furniture cannot be carried in first person; move them in build mode. Stand whiteboards can be carried.
- Strings have a `label` field, but labels are not shown in 3D. There are no folder objects; shelves are only surfaces.
- GIFs import as their first frame only. There is no image tool inside the paper editor.
- The File System Access save file is not remembered after a reload; pick it again.
- Paper textures use simple LOD: 256×336 for all papers and 640×840 for the nearest 6 within 2.2 m. There is no texture atlas.
- Performance was only measured in headless software WebGL (SwiftShader on the CPU), which reads about 85 ms per frame at 1280×800 with 200 papers. The app's own per-frame logic took about 0.4 ms, with about 224 draw calls and 4.4k triangles. Real GPU frame rates are not measured; use Settings, then Show FPS.
- Not started: Ollama organizer (deferred), heavier physics, and touch/phone controls.

## v0.2.0 (2026-11-09): mouse release + Apex-style movement practice

- Pointer lock: hold Alt to free the cursor (WASD keeps working) and release it to re-lock. The Alt default is prevented, so the browser menu bar never opens. Esc only frees the cursor and shows a small hint at the bottom edge; the next click re-locks. The big welcome card appears on first load only (the H/? help is unchanged). Esc still closes editors, search and dialogs, even when focus has left the editor.
- Movement mode: Normal / Apex (`M` key, or Settings). Apex is an approximation of Source/Apex-style movement: ground accel and friction, air-strafe with a wish-speed cap, bunny hop with a jump buffer and grace window, slide boost, tap-strafe redirect, Octane stim and jump pads. All constants are in MOVE (src/player.js), and five have sliders.
- New furniture kinds `block` and `jumpPad`, plus the Movement Practice room (40 × 14 m) through the Lobby's west doorway.
- Collision: colliders have a vertical extent (stand on blocks and furniture; door lintels block your head), with sub-stepping and velocity clipping.
- Tests: 35 total (25 old + 10 new).

## v0.3.0 (2026-11-09): rebindable keybinds + wheel tap-strafe / scroll-jump

- One action layer (`src/input/input.js`, actions in `src/input/actions.js`). Movement, walk, build mode, whiteboard, search and tooltips all read actions, not key codes. `stepPlayer` receives action ids.
- Settings → Controls tab: primary and secondary bind per action (key, key with modifiers, mouse button, wheel). Press to set, `Esc` cancels, `Backspace` clears. Conflicts across overlapping contexts offer Swap or Cancel. Per-action reset, Reset all, presets Default and Apex-style. Tap-mode select. Honest reserved-key warnings, including the `Ctrl`-crouch + `W` = `Ctrl+W` combo.
- Wheel forward = W tap (one frame per notch, tap-strafe), wheel back = jump tap. Both are live in Apex mode only by default. The wheel is captured only while walking with the mouse locked.
- Help overlay and start card are generated from the binds.
- Save: additive `settings.keybinds`, filled with defaults on load. The 0.2.0 `stimKey` / `crouchCtrl` carry over once. Binds are kept in localStorage across saves and imports.
- Tests: 7 new (rebind, wheel in Apex / Normal, wheel not captured in build / editor, conflicts, resets / presets / warnings, persistence + fixtures), and the v1 fixture test now checks default binds. Screenshot `shots/keybinds.png`.

## v0.4.0 (2026-11-30): remove Apex movement

- Removed Apex movement mode (air-strafe, bunny hop, slide, tap-strafe, stim, jump-pad launches), the Normal/Apex toggle and `M` bind, movement sliders, the speed HUD, Octane stim, and the scroll-wheel tap-forward / scroll-jump binds and tap queue.
- Settings → Controls no longer has an Apex-style preset or a "tap binds live in" setting. Crouch / stim / move-mode / tap-forward / tap-jump actions are gone.
- The Movement Practice room is no longer part of the example data and is not auto-added to old saves. Existing saves that already contain that room (or `block` / `jumpPad` furniture) still load; those objects are ordinary furniture. The catalog no longer offers them.
- Scroll wheel is back to zoom in build mode and scrolling in editors. Walking does not capture it.
- Older saves that still have `settings.movement.mode`, `showHud`, `tuning`, `stimKey`, `crouchCtrl`, or `settings.keybinds.tapMode` (and leftover binds for removed actions) load without crashing. Those fields are kept in the file and ignored.
- Tests: Apex movement / practice-room / wheel-tap cases removed or rewritten. 34 tests. Screenshot `shots/keybinds.png`.

## v0.5.0 (2026-11-30): flashcard decks

- New placeable object type `flashcards`: a static 3D stacked deck (appearance does not change as cards are added or flipped). Place, move, rotate, duplicate, delete, rename like other objects. Hover tooltip shows the title and card count. Ctrl+F matches the deck title and card text.
- Press E to open a study overlay: one card at a time, click / Space / F flips with a CSS 3D animation, arrows and ← → change cards, `n / total` counter, + New card, in-place edit, delete with Undo, optional Shuffle. Esc closes. Movement keys do not walk while the overlay is open.
- Save schema version 2 with an additive 1→2 migration. Documented in SAVEFORMAT.md and `schema/lobby-save.v2.schema.json`. Example data includes a five-card "Cloud types" deck. Candidate build: `versions/index-v0.5.0-flashcards-candidate.html`.

## v0.6.0 (2026-11-30): rendering performance

- Room / portal culling: draw the current room plus rooms visible through a doorway (frustum test on the opening). Build mode shows everything; search highlights and a carried object stay visible. Night lamps in visible rooms still get the real-light pool and glows.
- On-demand rendering: skip WebGL redraws when the camera, input, animations, lighting lerp, flicker, and highlights are idle.
- Distance LOD for papers (hi / lo / untextured far), flashcard title planes, and lamp glow sprites. Paper / board / deck textures still regenerate only when content or LOD level changes.
- Merged wall and trim geometry per room. Shared geometries for repeated paper/image/deck sizes. Per-object InstancedMesh was not used: papers and decks each have a unique texture, and furniture is multi-part with few identical copies.
- Pixel ratio cap (default 1.5) with optional adaptive scaling when frame time stays high. Improved disposal of room and object resources.
- Shadows: High/Auto only, one nearby light, 512 map, `autoUpdate = false` and occasional updates when the caster or camera moves.
- Settings → Performance tab (quality Low/Medium/High/Auto, shadows, culling, max lights, pixel cap, adaptive res, FPS overlay). `F3` toggles the overlay and is rebindable.
- Schema stays at 2 (additive `settings.performance`). Candidate: `versions/index-v0.6.0-perf-candidate.html`. Benchmarks are SwiftShader (CPU) and only useful as a before/after comparison.

## v0.7.0 (2026-11-30): whiteboard layers, line tool, typewriter

- Whiteboard z-order: layers panel, bring forward/back and to front/to back, optional hide/lock, right-click and toolbar, shortcuts `Ctrl+[` / `Ctrl+]`. Images still come from the existing asset picker / paste / drop path (stored in `assets` by id).
- Line tool (`L`): click-drag straight lines, `Shift` snaps to 15°, color and thickness from the pen settings, optional arrowhead. Lines are selectable, movable, deletable, and part of the layer stack, with undo.
- Typewriter: new set furniture kind (catalog + example on Desk 1 in the lobby). `E` opens typewriter mode (walk blocked). Feed a nearby or new paper; typing writes monospaced text into the paper body (3D sheet on the carriage + overlay). `Enter` / `Backspace` / `Esc`. Optional WebAudio key click (default on, low volume, toggle in the overlay).
- Schema stays at 2 (additive line layers, `hidden`/`locked`, furniture kind `typewriter`, `settings.typewriter.click`). Candidate: `versions/index-v0.7.0-candidate.html`. Approved; live `index.html` is this build.

## v0.7.1 (2026-11-30): portable typewriter, terminal zoom, mechanical animation

- Typewriter is portable: hold-to-carry like papers, drop upright onto desks, tables or the floor. Still placeable from the build catalog and can rest on a desk (and ride with it in build mode).
- `E` zooms the camera into a close-up over the machine and paper (Fallout terminal-style), with a warm vignette and a slim HUD (paper picker, New paper, Eject, Key clicks, Done/Esc). `Esc` zooms back out.
- Mechanical typing: keycaps depress, typebars swing from the basket to a fixed strike point, ink stamps on a sheet curled around the platen at impact (slight randomness), carriage steps left, Enter returns the carriage and rolls the platen, bell near the margin, space advances without a typebar, Backspace steps back. Fast typing queues/overlaps. Feed and eject animate with a platen roll.
- Schema stays at 2. Candidate: `versions/index-v0.7.1-candidate.html`. Live `index.html` stays at v0.7.0 until this is approved.

## v0.7.2 (2026-11-30): typewriter QA + whiteboard multi-select

- Typewriter draw-call batching: static body colors merged down, keycaps and typebars (plus contrasting slugs) as `InstancedMesh` with per-instance matrix animation. Example-load draw calls should land back near the v0.7.0 ~97–105 range (v0.7.1 had blown this to ~230).
- Typebars use brighter metal plus gold slugs; the terminal camera is framed 3/4-front so the swing is readable.
- Carry lerps toward a collision-aware hold point; wall aim always downward-rays to a horizontal surface (no wall pin).
- Full QWERTY including shifted punctuation; hard right margin + bell; page-end feed prompt; paper texture mapped so the current line sits at the strike (no double advance).
- Audio unlocks on the first gesture; key-repeat is throttled; mid-animation Esc/feed/eject/switch/carry settle as one write-back.
- Whiteboard multi-select: `Shift`-click (and `Ctrl`/`Cmd`-click) toggles on the board and in the Layers panel; optional marquee in the select tool; combined bounding box; group move, delete, hide/lock, and z-order with relative order preserved; one undo step. `Shift` still snaps lines and rotation while dragging a handle or drawing a line.
- Schema stays at 2. Candidate: `versions/index-v0.7.2-candidate.html`. Live `index.html` stays at v0.7.0 until this is approved.

## v0.7.3 (2026-11-30): mechanical typewriter SFX

- Replace the soft WebAudio click with a procedural mechanical typewriter voice: a sharp typebar tack (2–4 kHz noise burst + 150–250 Hz body thud + short metallic ring, ~30–60 ms) fired at the typebar strike, not on key down; a softer key-down clack; a carriage ratchet on each advance; a space-bar thunk (no tack); a return lever clunk plus carriage zip/ratchet run; and a bright margin bell. Per-strike pitch and volume variation; overlapping strikes are allowed. No external samples.
- The overlay toggle is renamed Sound; it still writes `settings.typewriter.click` (default on). Audio still unlocks on the first gesture.
- Schema stays at 2. Candidate: `versions/index-v0.7.3-candidate.html`. Live `index.html` stays at v0.7.0 until this is approved.

## v0.7.4 (2026-12-01): whiteboard colliders, zoom, text boxes, card art, world undo, color wheel

- Stand whiteboard collision uses oriented boxes fitted to the thin board panel (width + posts, ~12 cm deep) and the two feet, rotated with the board, so you can walk up behind and beside it. Other furniture still uses the yaw-swept AABB in `footprint()` (tight at 0°/90°, looser at arbitrary yaw); only the whiteboard was switched.
- Whiteboard editor: wheel / Ctrl+wheel / pinch zooms toward the cursor; middle-drag or Space+drag pans; a zoom % readout and Fit button (0 / Ctrl+0) reset the view. Pen, line, select, and marquee map in board space at any zoom.
- Opening a board also frames the 3D camera in front of it (typewriter-style close-up behind the overlay); closing restores the walk camera immediately.
- Text box tool (T): click or drag to place, type inline, double-click to re-edit. Font size and color, move/resize, layers, multi-select, hide/lock/z-order, undo/redo. Stored as `{ type: "text", x, y, w, h, text, color, fontSize }` (schema 2, additive).
- Flashcards: each card can store `frontLayers` / `backLayers` (same stroke/text layer format). Draw mode in the study overlay; art persists with the save.
- World-level Ctrl+Z restores deleted world objects (papers, images, decks/cards, furniture, typewriters) with full state; Ctrl+Y / Ctrl+Shift+Z redo. Does not steal undo from Tiptap, text boxes, or the whiteboard editor. Toast Undo uses the same stack.
- Shared HSV color wheel (hue ring + SV square + hex input) and a recent-colors history (last 12, click to reuse) for the whiteboard pen/line/text tools and card drawing. History is stored in `settings.drawing.recentColors` and mirrored to localStorage. Papers and standalone image cards do not have a doodle tool, so the picker is not shown there.
- Schema stays at 2. Candidate: `versions/index-v0.7.4-candidate.html`.


## v0.7.5 (2026-12-01): draw on papers and images

- Papers (desk, carried, and typewritten) and standalone world image cards get a Draw tool with pen, straight line (Shift snaps to 15°), eraser, size, the shared HSV color wheel and recent-color history, and undo/redo (Ctrl+Z / Ctrl+Y).
- Strokes are stored per object as optional `data.layers` (same layer objects as a whiteboard / card art). Schema stays at 2, additive. Images may also store `data.canvas` `{w,h}` as the canonical doodle size.
- Doodles are baked into the object's existing 2D texture (paper canvas, composited image canvas, typewriter sheet canvas). No extra 3D meshes, so example-load draw calls stay in the existing cap (≤ 120).
- Candidate: `versions/index-v0.7.5-candidate.html`.

## v0.7.6 (2026-12-02): stutter and black-frame fixes

- Adaptive pixel ratio and other `setPixelRatio`/`setSize` calls used to run *after* `renderer.render` (or without a redraw). Resizing a WebGL canvas clears the back buffer to transparent black; on-demand rendering then skipped the next frame, so a black frame flashed on screen. Size/PR is now applied only when it actually changes, *before* render, and resize/adaptive paths redraw in the same turn.
- Adaptive scale has a 1.5s cooldown and wider thresholds so one hitch does not hunt resolution every 30 frames.
- Paper distance LOD uses hysteresis (hi/lo/far) so walking near the 2.2 m / 8 m bands does not repeatedly allocate and upload 640×840 textures.
- `setQuality` no longer disposes and rebuilds the light pool (and flags every material) when the pool size is unchanged. Auto-quality is slower to jump.
- Autosave yields (`requestIdleCallback` / timeout) before `JSON.stringify` + `localStorage` so the write does not land on the same turn as a frame submit.
- Schema stays at 2. Candidate: `versions/index-v0.7.6-candidate.html`. Live is not replaced until approved.


## v0.7.7 (2026-12-02): flashcards always editable, text-box reflow, fonts

- Flashcard front and back stay editable at any time. After a flip, pointer events go to the visible face so you can type and doodle on the back (the front face used to sit on top and eat the clicks). Edits apply to the side you can see and persist on the card.
- Whiteboard text boxes: dragging the resize handle changes the box width and wraps the same glyphs; height grows to fit. Font size does not change unless you use the Text size control, or hold Shift while dragging (that scales width, height, and font size together). Existing text layers migrate additively (schema stays at 2): an old `scale` field, if present, is baked into `fontSize`.
- Font picker on whiteboard text boxes and on paper (Tiptap): common system fonts, four bundled offline latin-subset woff2 faces (Inter, Lora, JetBrains Mono, Caveat), and user-imported `.ttf`/`.otf`/`.woff`/`.woff2` files stored as save assets (and cached in IndexedDB). `document.fonts.load` runs before paper / board / card canvases are baked so glyphs are not frozen in a fallback face.
- Schema stays at 2. Candidate: `versions/index-v0.7.7-candidate.html`. Live `index.html` is not replaced until this branch is approved.
- Follow-up: text-box resize is Google Docs-like. The bottom-right handle maps mouse X to width and mouse Y to height independently, with the top-left corner anchored. `fontSize` does not change on a plain drag; text rewraps to the new width. Height is `max(mouseHeight, contentHeight)` so the box cannot be shorter than its wrapped text, but can be taller. Shift+drag is kept as a typographic (proportional) scale of width, height, and font size. 3D board textures use a uniform scale and match the plane aspect so glyphs are not stretched if the board is resized in Build mode.

App 0.7.9 adds STL/3MF import (kind `model` assets), a close-up vertex-colour paint studio (orbit/zoom view controls), a tank armor-plate calculator (best-fit plane, effective thickness), a uniform size multiplier with a live W×D×H readout, per-model lock, and optional lightweight rigid-body physics (off by default; a global `settings.physics` switch is on). Schema version stays 2; all fields are additive.
