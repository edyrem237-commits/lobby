# Lobby save format (schema version 2)

A save is one UTF-8 JSON file. **Export** writes it pretty-printed as `lobby-save-YYYY-MM-DD.json`.
Autosave keeps a compact copy in the browser (localStorage, or IndexedDB when it is too big for localStorage)
and, if you pick a file with **Save** / *Autosave to a file…*, also writes that file (File System Access API, Chrome/Edge).

The current JSON Schema is in [`schema/lobby-save.v2.schema.json`](schema/lobby-save.v2.schema.json). Schema 1 remains in [`schema/lobby-save.v1.schema.json`](schema/lobby-save.v1.schema.json) for historical fixtures.
Example fixtures are in [`tests/fixtures/`](tests/fixtures/). All data in them is fake.

## Top level

| Field | Type | Meaning |
|---|---|---|
| `schemaVersion` | integer | Format version. Current value is `2`. Bumped when a migration step is added (see below). |
| `appVersion` | string | App that last wrote the file (`0.1.0`). Informational. |
| `createdAt`, `updatedAt` | ISO date-time | When the save was first made / last written. |
| `settings` | object | User settings (mouse, FOV, quality, lighting preset, …). |
| `view` | object | Where the player stands: `{ roomId, player: { position:[x,y,z], yaw, pitch } }`. |
| `rooms` | array | Rooms (layout + ambient). |
| `objects` | array | Every thing in the world: papers, images, whiteboards, pinboards, furniture, lamps. |
| `links` | array | Strings between objects: `{ id, from, to, label, color }`. |
| `assets` | array | Images, stored once and referenced by id. |
| `extensions` | object | Namespaced data from future/third-party features, e.g. `{ "com.example.plugin": {...} }`. |

Settings, content (`objects`, `links`, `assets`) and layout (`rooms`) are separate sections, so a layout change never touches content.

## Rooms

```json
{ "id": "room_lobby", "name": "Lobby",
  "layout": { "x": 0, "z": 0, "width": 12, "depth": 10, "height": 3,
              "floorColor": "#cdbfa8", "wallColor": "#ece6da", "ceilingColor": "#f7f5f0",
              "doors": [ { "wall": "east", "offset": 0, "width": 1.4, "height": 2.3 } ],
              "windows": [ { "wall": "north", "offset": 0, "width": 1.2, "height": 1.2, "sill": 0.9 } ] },
  "ambient": { "level": 0.65, "color": "#fff4e6" } }
```
Units are meters. `x`/`z` is the room center; north is −Z. A doorway is a gap in a wall at `offset` meters from the wall's center. Two rooms that share a doorway list it on both sides. `ceilingColor` and `windows` are optional (app 0.8.0, additive). A window is `{ wall, offset, width, height, sill }` with `sill` the height of the solid wall under the opening (default 0.9 m). Missing fields are filled on load; existing default rooms stay valid. A room may list any number of doorways (and windows), including several on the same wall as long as they do not overlap. A legacy singular `layout.door` / `layout.window` object is copied into the array on load and left in place.

## Objects

Every object has a stable string `id`, a `type`, `title`, `roomId`, `createdAt`, `editedAt` (updated on every saved change), a `transform` and a type-specific `data` record:

```json
{ "id": "pap_x1", "type": "paper", "title": "Food", "roomId": "room_lobby",
  "createdAt": "…", "editedAt": "…",
  "transform": { "position": [-3.25, 0.752, -2.5], "rotation": [-1.5708, 0.15, 0] },
  "data": { … } }
```
`rotation` is Euler radians `[x, y, z]` applied in **YXZ** order (yaw first). A paper lying flat has `x = -π/2`.

| type | `data` |
|---|---|
| `paper` | `{ bodyFormat: "tiptap-json/1", body: <Tiptap/ProseMirror JSON doc>, color, size: [w, h] }` |
| `image` | `{ assetId, caption, size: [w, h] }` |
| `whiteboard` | `{ mount: "wall" \| "stand", size: [w, h] (meters), canvas: { w, h } (drawing units), background, layers: [...] }` |
| `pinboard` | `{ size: [w, h], color }` |
| `furniture` | `{ kind, size: { w, h, d }, color, parts: {...}, light?: {...} }` |
| `flashcards` | `{ color, size: [w, h] (meters, the static 3D stack), cards: [{ id, front, back }] }` |

Whiteboard layers, drawn in order (later = on top), in `canvas` units:
- `{ "type": "stroke", "id", "color", "width", "points": [x0, y0, x1, y1, …] }` (flat array, 0.1 precision)
- `{ "type": "image", "id", "assetId", "x", "y", "w", "h", "rotation" }` (x/y = top-left before rotation; rotation in radians around the center)
- `{ "type": "line", "id", "color", "width", "x1", "y1", "x2", "y2", "arrow"? }` (straight segment; `arrow` draws an arrowhead at x2,y2). Added in app 0.7.0.

Any layer may also have optional `hidden` and `locked` booleans (app 0.7.0). Unknown layer types are kept in the file and skipped when drawing.

Furniture `kind`: `desk`, `table`, `chair`, `shelf`, `bed`, `cabinet`, `typewriter` (set furniture that sits on a desk or table; app 0.7.0), and lamps `floorLamp`, `deskLamp`, `ceilingLight`, `wallSconce`, `stringLights`, `lantern`.
Lamps have `light: { on, color, intensity, range, type: "point" | "spot", angle, flicker }`.
Furniture origin is the bottom center; the front faces local +Z.

**Paper body** is the editor's own JSON (Tiptap / ProseMirror), e.g.
```json
{ "type": "doc", "content": [
  { "type": "heading", "attrs": { "level": 2 }, "content": [ { "type": "text", "text": "Tasks" } ] },
  { "type": "paragraph", "content": [ { "type": "text", "text": "Ship it", "marks": [ { "type": "bold" } ] } ] } ] }
```
Marks used: `bold`, `italic`, `underline`, `strike`, `code`. Nodes: `paragraph`, `heading`, `bulletList`, `orderedList`, `listItem`, `blockquote`, `codeBlock`, `hardBreak`, `horizontalRule`. It is easy for a script or a local LLM to read and write.

## Assets

```json
{ "id": "ast_ab12", "name": "photo.jpg", "mime": "image/webp", "width": 1600, "height": 1067,
  "bytes": "<base64, no data: prefix>", "size": 223000, "hash": "<sha-256 of the original file>" }
```
On import, images are downscaled to at most 1600 px on the long side and re-encoded (WebP ~0.82, JPEG fallback; PNG kept when the image has transparency). The `hash` of the original file is used to store an image only once, however many cards or boards use it. The app shows the save size in the top bar and warns above 25 MB.

## Compatibility rules (how old saves keep working)

1. **Every save has `schemaVersion`.** On load the app runs the migration chain from the file's version up to the current one (`src/save/migrations/index.js`). A save is never opened without being migrated first.
2. **One small, pure migration function per step** (`v1.js` is step 0→1, for pre-release drafts without a version). Each step copies everything it does not change and sets `schemaVersion` at the end. The runner checks the chain has no gaps.
3. **Additive changes don't bump the version.** New fields get defaults on load (`normalizeDoc` only *adds* missing fields, it never deletes or renames). Old fields are never reused for a new meaning. Removing a feature keeps its data until a migration moves it.
4. **Unknown fields are preserved.** Anything the app doesn't know, at any level (top level, settings, rooms, objects, `data`), is kept and written back. **Unknown object types** are kept and shown as a grey placeholder box.
5. **Newer files open read-only.** If `schemaVersion` is newer than the app understands, it opens read-only with a warning banner; nothing is autosaved and Export writes the original file back byte-for-byte. It is never silently downgraded.
6. **Stable ids + `type`.** Each object type has its own `data` record, so adding a type never touches existing ones.
7. **Big things are separate:** rich text in `data.body`, strokes as arrays, images in `assets` by id.
8. **Backups:** before an import (and when restoring), the previous state is saved to a backup slot; *Settings → Restore backup* swaps it back. If an import fails, the previous state stays loaded.
9. **Tests:** every old fixture in `tests/fixtures` is loaded through the migration runner and validated against the latest JSON Schema (`node tests/run.mjs`).

### Adding a breaking change (checklist)
1. Copy a real save of the current version into `tests/fixtures/v<N>-*.json` **before** changing code.
2. Copy `src/save/migrations/_template.js` to `v<N+1>.js`, write the step, add it to `MIGRATIONS`.
3. Bump `SCHEMA_VERSION` in `src/save/schema.js` and add `schema/lobby-save.v<N+1>.schema.json`.
4. Make the tests load every old fixture and validate against the new schema.

## Additions in app 0.2.0 (still schema version 1, additive only)

- `settings.movement`: `{ mode: "normal" | "apex", showHud: bool, tuning: { groundSpeed?, airAccel?, gravity?, jumpHeight?, stimMult? } }`. `tuning` holds only the Settings-slider overrides. Every other movement constant lives in code (`MOVE` in `src/player.js`). Older saves get the defaults on load. (0.2.0 also wrote `stimKey` and `crouchCtrl` here. Since 0.3.0 these are legacy: on load they are carried into `settings.keybinds` once, if the save has no keybinds, and then ignored. They are kept in the file untouched.)
- `settings.practiceRoomAdded`: set once the Movement Practice room is added, so it is never added again.
- New furniture kinds: `block` (a solid box you can stand on: pillars, boxes, ledges, walls) and `jumpPad` (`data.pad: { up, forward }` in m/s, where `null` means the movement default). Older app versions show unknown kinds as a grey box and keep their data.
- Furniture colliders now have a height, so you can jump onto desks, tables and blocks. This is runtime only and changes nothing in the file.
- On startup, an autosave made from the example layout (it has a `room_lobby` and no `room_practice`) gets the `room_practice` room plus a west doorway in the Lobby, once. Nothing is removed or renamed. Imported files are never changed this way. Settings → *Add practice room* does it on demand.

## Additions in app 0.3.0 (still schema version 1, additive only)

- `settings.keybinds`: `{ binds: { <actionId>: [primary, secondary] }, tapMode: "apex" | "always" | "off" }`.
  - Each slot is a binding string or `null`. A binding string is either a `KeyboardEvent.code` with optional modifiers (`"KeyW"`, `"Space"`, `"Ctrl+KeyF"`, `"Ctrl+Shift+KeyZ"`; modifiers always in the order `Ctrl+Shift+Alt+`), `"Mouse0"`…`"Mouse4"` (`MouseEvent.button`), or `"WheelUp"` / `"WheelDown"`.
  - Action ids are listed in `src/input/actions.js` (`forward`, `back`, `left`, `right`, `jump`, `crouch`, `sprint`, `tapForward`, `tapJump`, `stim`, `moveMode`, `freeCursor`, `interact`, `carry`, `contextMenu`, `newPaper`, `importImage`, `delete`, `duplicate`, `find`, `build`, `help`, `save`, `rotate`, `focus`, `selectAll`, `undo`, `redo`, `toolPen`, `toolEraser`, `toolSelect`).
  - On load, missing actions are filled with their defaults, so a save without `keybinds`, or with only a few, still gets a full set. Unknown action ids (from a newer app) are kept as they are.
  - The live binds belong to the browser (`localStorage` `lobby.keybinds`). The save holds a copy. A browser without its own binds adopts a save's custom binds, and importing never overwrites binds the browser already has.
  - Example fixture: `tests/fixtures/v1-keybinds.json` (partial binds plus an unknown `futureAction`).

## Changes in app 0.4.0 (still schema version 1)

Apex movement was removed. This is not a breaking schema change: older fields stay in the file, validate, and are ignored.

- `settings.movement.mode`, `showHud` and `tuning` are still filled with defaults if missing. A saved `mode` of `"apex"` does not change walking; the app only walks in the original calm style (`WASD`, Shift run, Space jump).
- `settings.movement.stimKey` and `crouchCtrl` (legacy from 0.2.0) are no longer copied into keybinds. They stay in the file untouched.
- `settings.keybinds.tapMode` (`"apex"` / `"always"` / `"off"`) and binds for removed actions (`stim`, `moveMode`, `tapForward`, `tapJump`, `crouch`) are kept if present and are not used. Missing current actions are still filled with defaults. Unknown action ids are still kept.
- `settings.practiceRoomAdded` is no longer written or read. An autosave is never given a new Movement Practice room. If a save already has `room_practice` or `block` / `jumpPad` furniture, those objects load as ordinary rooms and furniture.

## Changes in app 0.5.0 (schema version 2)

Schema version is **2**. The `1→2` migration (`src/save/migrations/v2.js`) is additive: it only sets `schemaVersion` to `2`. Existing objects are unchanged. Old schema-1 saves load and then save as schema 2.

This bump exists so flashcard decks are a documented, versioned step (even though a new object type would also have been compatible as an additive schema-1 change — unknown types were already kept as placeholders).

New object type `flashcards`. `data.cards` is an array of `{ id, front, back }` with plain multiline strings (no rich text). UI state (current index, which side is showing, shuffle) is not saved. The 3D mesh is a fixed stacked deck; card count does not change how it looks. `normalizeDoc` fills a missing `cards` array and gives each card an `id` / `front` / `back` if needed. Export and import include decks like any other object.

A file with `schemaVersion` newer than 2 still opens read-only.

## Additions in app 0.6.0 (still schema version 2, additive only)

New optional `settings.performance` object, filled with defaults on load if missing:

```json
{ "culling": true, "maxLights": null, "pixelRatioCap": 1.5, "adaptiveRes": true }
```

`maxLights` is `null` (use the quality preset's pool: Low 0, Medium 4, High 8, Auto starts at 4) or an integer 0–8. `settings.quality` may also be `"auto"`. `settings.showFps` and `settings.lighting.shadows` are unchanged. The keybind action `perfOverlay` (default `F3`) is added to `settings.keybinds` like any other action; older saves get the default bind when loaded.

## Additions in app 0.7.0 (still schema version 2, additive only)

Whiteboard `line` layers, optional `hidden` / `locked` flags on any layer, and furniture kind `typewriter`. Typed text is stored in the fed paper's existing `data.body` (Tiptap JSON), so it shows in the normal paper view and in search. Optional `settings.typewriter.click` (default `true`) toggles the typewriter's key-click sound. New keybind actions (`toolLine`, `layerForward`, `layerBackward`, `layerFront`, `layerBack`) are filled with defaults on load like any other action. Older app versions keep unknown furniture as a grey box and skip unknown layer types when drawing.

## Additions in app 0.7.1 (still schema version 2, additive only)

No schema change. The typewriter remains furniture kind `typewriter`; it is now portable (its `transform` is saved like any other object when you carry and place it). Typing still writes into the fed paper's `data.body`.

## Additions in app 0.7.2 (still schema version 2, additive only)

No schema change. Typewriter furniture and paper `data.body` are unchanged. Whiteboard multi-select is editor-only (layer array, hidden/locked, and z-order were already in 0.7.0); a group z-order or hide/lock still writes the same layer fields.

## Additions in app 0.7.3 (still schema version 2, additive only)

No schema change. The typewriter sound toggle remains `settings.typewriter.click` (default `true`); the overlay label is now Sound. The stored document is otherwise unchanged.

## Additions in app 0.7.4 (still schema version 2, additive only)

No schema version bump. New optional whiteboard layer `{ "type": "text", "id", "x", "y", "w", "h", "text", "color", "fontSize", "font?" }`. Older app versions skip unknown layer types when drawing.

Flashcard objects may include `frontLayers` and `backLayers` on each card (arrays of the same layer objects as a whiteboard: stroke, line, text, image). Missing arrays mean no art. `normalizeDoc` leaves these fields intact.

World-object deletion undo is editor state only (not saved). The Sound / typewriter click flag and other 0.7.3 fields are unchanged.

`settings.drawing.recentColors` is an optional newest-first array of `#rrggbb` strings (up to 12) shared by drawing tools. Missing or empty is fine; the app also mirrors the list to `localStorage` key `lobby-recent-colors`.


## Additions in app 0.7.5 (still schema version 2, additive only)

No schema version bump. Paper `data.layers` and image-card `data.layers` are optional arrays of the same layer objects used on whiteboards and flashcard sides (stroke, line, text, image). Missing arrays mean no doodles. Image cards may also include `data.canvas` `{ "w", "h" }` recording the canonical doodle coordinate space (typically the source image, long side capped at 1600). Older app versions ignore these fields. Doodles are composited into the object's texture at render time and are not a separate 3D object.

## Additions in app 0.7.6 (still schema version 2)

No schema change. This is a rendering / hitch fix only (adaptive pixel ratio, paper LOD hysteresis, autosave scheduling). The save document is unchanged.


## Additions in app 0.7.7 (still schema version 2, additive only)

No schema version bump.

Text layers may include `font` (a catalog id such as `"georgia"`, `"inter"`, or `"user:<assetId>"`, or a raw CSS `font-family` stack). Font size is always `fontSize` in CSS pixels. Resizing a text box changes `w` and refits `h`; it does not store a glyph scale. If an older layer has a numeric `scale`, load bakes it into `fontSize` and drops `scale`.

Paper `data.font` is an optional default font id. Individual characters may also carry a Tiptap mark `{ "type": "fontFamily", "attrs": { "font": "<css family>" } }`. Missing means the app default (system UI).

Font files the user imports are regular entries in `assets` with `kind: "font"`, `mime` like `font/woff2`, optional `family`, `bytes` (base64), `hash`, and `width`/`height` of 0. Text layers and paper marks refer to them by `"user:<id>"` or the family name. The app also caches the binary in IndexedDB under `font:<hash>` (same `lobby` / `kv` store as oversized autosaves). Bundled faces (Inter, Lora, JetBrains Mono, Caveat) are compiled into the app and are not saved as assets.

## Additions in app 0.7.8 (still schema version 2, additive only)

No schema version bump. `settings.build` is an optional object with `grid` (boolean), `gridSize` (meters, default 0.25), `rotateStep` (degrees, default 15), `surface` (boolean), and `surfaceThreshold` (meters, default 0.15). Missing object is filled on load. `settings.snap` stays as a boolean mirror of `settings.build.grid` so older app versions still see a snap flag. If a pre-0.7.8 save had `snap: false` and no `settings.build`, load keeps grid snap off.


## Additions in app 0.8.0 (still schema version 2, additive only)

No schema version bump. Room `layout` may include `ceilingColor` (hex, default `#f7f5f0`) and `windows` (array of `{ wall, offset, width, height, sill }`). Missing fields are filled on load; older saves without them keep working. Settings may include `performance.qualityPreset` (`auto` | `low` | `medium` | `high` | `ultra`), which is the bundled quality preset (pixel-ratio cap, adaptive resolution, shadows). `settings.quality` may also be `ultra`. Unknown fields are still preserved. Door and window openings may include an additive `id` so a pair of mated openings can be deleted together. A legacy singular `layout.door` or `layout.window` is normalized into the `doors` / `windows` array.


## Notes for app 0.8.1 (no format change)

No new fields. A door or window that faces another room is a **mate pair**: the two openings sit on opposite walls, line up in world space (centre and width within 0.15 m), and lie inside the segment the two rooms share. New pairs get the same `id` on both sides, but saves from before that (the default Lobby / Studio / Archive doors, or any opening with independent ids) pair by geometry, so nothing is rewritten on load. A wall may border several rooms, each over its own segment; every opening is mated with the room behind it, at that room's own `offset` (measured from that room's wall center).


## Additions in app 0.8.2 (still schema version 2, additive only)

No schema version bump. New object type `notebook`. `title` is the cover title. `data` is `{ "color": "#rrggbb" (cover), "size": [w, h] (closed cover in meters, default [0.15, 0.21]), "ruling": "ruled" | "grid" | "plain", "pages": [ { "id", "layers": [...] } ] }`. A page's `layers` use the same objects as whiteboard layers (`stroke`, `line`, `text` with `x y w h text color fontSize font`) in a canonical **600 × 800** page canvas. `normalizeDoc` fills missing fields and guarantees at least one page. Which pages are showing is UI state and is not saved. An older app (0.8.1 and before) shows an unknown-type placeholder cube for a notebook and keeps its data untouched through load / save.
