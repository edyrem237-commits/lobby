# Lobby

A light, single-file 3D space for papers and ideas. Walk around rooms in first person, open papers to edit them, study flashcard decks, draw on whiteboards (including a line tool and a layers panel), type at a desk typewriter, pin things to walls and pinboards, find anything with Ctrl+F, and rearrange furniture and lamps in a Sims-style build mode. Everything is saved to one versioned JSON file.

All data that ships with it is **fake example data**.

## Run it

- **Easiest:** open `index.html` in Chrome, Edge or Firefox (double-click it). It is fully offline: three.js, the Tiptap editor and all code are inlined. No internet or CDN is needed.
- **Or serve it** (any static server):
  ```
  python3 -m http.server 8000      # Windows: python -m http.server 8000
  ```
  then open <http://localhost:8000>.

Desktop browser with keyboard and mouse only. Your work autosaves in the browser. Use **Export** to keep a file.

Useful URL options: `?fresh` (ignore the autosave and load the example), `?stress=200` (load a generated 200-paper test save).

## Controls

These are the **default** bindings. Every one of them can be changed in **Settings (⚙) → Controls** (see *Keybinds* below), and the Help overlay (`H`) always lists your current binds.

| Key / mouse | Action |
|---|---|
| Click the view | Capture the mouse and walk (the big welcome card only appears on first load) |
| `W A S D` / arrows | Move · `Shift` run · `Space` jump |
| Mouse | Look |
| Hold `Alt` | Free the mouse cursor to click UI. Movement keys keep working. Release `Alt` to re-lock. If the browser refuses to re-lock without a click, a small hint at the bottom edge asks for one click on the view. |
| `Esc` | Closes the open editor, search or dialog (an editor saves). While walking, the browser releases the mouse (pages can't block that). You get only a small hint at the bottom edge, and the next click on the view re-locks. |
| Wheel | Zooms in build mode and scrolls in editors and menus. While walking it is left alone. |
| Look at an object | Tooltip with its title and the date it was edited |
| `E` | Open: edit a paper, study a flashcard deck, draw on a whiteboard, view (and draw on) an image |
| Click | Turn a lamp on or off · select |
| Hold left click | Carry a paper, image, flashcard deck or stand whiteboard. Release to drop. It glides flat onto the surface you aim at (desk, shelf, floor) or onto a wall or board. |
| Right click | Menu: open, rename, duplicate, connect string, remove strings, delete |
| `Delete` | Delete what you look at (an **Undo** toast appears for 6 s) |
| `N` | New paper |
| `I` | Import an image. Drag-and-drop and `Ctrl+V` paste also work. |
| `Ctrl+F` | Find by title, paper text, flashcard sides or caption. `↑ ↓` choose · `Enter` teleport · `Shift+Enter` highlight only · `Esc` close |
| `Ctrl+Z` / `Ctrl+Y` | Undo / redo a deleted world object (paper, image, deck, furniture). Does not override text or whiteboard undo while an editor is focused. |
| Flashcard deck (open with `E`) | One card at a time. Click the card or `Space` / `F` to flip (animated). `←` `→` previous/next. Counter shows `n / total`. `+ New card` adds a card (plain front and back text). Edit in place; Delete card offers Undo. Shuffle is optional. `Esc` closes. Movement keys do not walk while the deck is open. The 3D stack itself stays a static deck. |
| `B` | Build mode (press again to walk) |
| `H` or `?` | Help |

**Paper editor:** bold `Ctrl+B`, italic `Ctrl+I`, underline `Ctrl+U`, strike, inline code, H1 to H3, bullet and numbered lists, quote, clear formatting, erase the selection, undo `Ctrl+Z` and redo `Ctrl+Shift+Z`. Click **Done** or press `Esc` to save. Saving updates the edited date. **Draw** overlays a pen, line, and eraser on the sheet (same color wheel and recent colors as the whiteboard); strokes are stored on the paper and baked into its 3D face, including when it is on a desk, carried, or fed into a typewriter.

**Whiteboard** (wall or freestanding): pen `P`, eraser `X` (removes the strokes and lines it touches), line `L` (click-drag a straight line; `Shift` snaps to 15°; optional arrowhead toggle), text box `T` (click or drag a box, then type; double-click to re-edit), select `V`, 7 colors plus a color wheel (hue ring, saturation/value square, hex) and a recent-colors history, size slider, undo and redo, clear. **Add image** places a stored or new image (you can also paste or drop one while the board is open). In select mode, click to select one layer, `Shift`-click or `Ctrl`/`Cmd`-click to toggle layers in or out of a multi-selection (same in the Layers panel), or drag an empty area for a marquee. Drag moves every selected layer together; a combined box is drawn around them. Use the corner square to resize a single image, the round handle to rotate (`Shift` still snaps to 15° while you drag a handle or a line), drag a line's endpoints, and press `Del` to delete the selection (one undo step). Hide, lock, and z-order commands (`Ctrl+[` / `Ctrl+]`, and `Ctrl+Shift+[` / `Ctrl+Shift+]` for back/front) apply to the whole selection and keep relative order. The **Layers** panel lists every stroke, line, text box and image (top of the list is in front). Wheel / Ctrl+wheel / pinch zooms toward the cursor; middle-drag or Space+drag pans; Fit (or `0` / `Ctrl+0`) resets. A standalone stand board uses a tight oriented collider so you can walk up behind and beside it. Eye and lock buttons hide or lock a layer. Layer order is saved in the board.

**Typewriter** (build catalog; also portable): hold the carry key (same as papers) to pick it up and set it down on a desk, table or the floor (it follows smoothly, pulls back from walls, and never pins to a wall — aim at a wall and it drops to the surface below). Walk up to a placed typewriter and press `E` (rebindable) to zoom into a close-up typing view, like a terminal. Type in 3D: each keycap depresses, the matching typebar swings up and strikes the platen, ink appears on a sheet curled around the roller, and the carriage steps left. Full QWERTY punctuation and digits are supported, including shifted symbols; unmapped characters are ignored. `Enter` returns the carriage and advances a line (with a lever motion and a bell five characters before the right margin). Typing stops at the margin except via return; at the end of the page you are prompted to feed a new paper. `Backspace` steps the carriage back and deletes (and steps to the previous line at the start of a line). `Esc` zooms back out and keeps the text. Movement is blocked while you type. Mechanical typewriter sounds (typebar tack at the strike, a softer key-down clack, carriage ratchet, space-bar thunk, return clunk and zip, and a margin bell) unlock on the first gesture and honor the Sound toggle in the slim HUD. The paper's body is normal Tiptap text, so it shows in the paper editor and in search.

Drag a jpg, png, webp or gif onto the window (or paste with `Ctrl+V`) to place a paper-image card where the cursor or crosshair is pointing. A ghost preview follows the cursor while you drag. Text paste inside a paper or text box is left alone.

**Build mode:** left-drag on empty space orbits, right-drag pans, the wheel zooms. Click to select, `Shift`+click to select more, and drag to move. Grid snap (default 0.25 m, plus 15° rotation) and surface snap (sit on floors and tabletops, flush to walls, align edges) each have a toggle in the catalog and in Settings; `G` and `U` flip them, and `Alt` bypasses both while you drag. Papers and lamps on a desk move with it. `R` / `Shift+R` rotate by 15°, `Ctrl+D` duplicates, `Del` deletes (with Undo), `F` focuses, and `Esc` deselects. The side panel edits name, room, size (math works: `1.22m / 2`, `50cm + 3in`, `2ft 6in`), color, position, rotation and parts. For lamps it also edits on/off, bulb color and presets, brightness, range, type, cone angle and flicker. With nothing selected, it edits the room: name, ambient level and color, floor and wall color, and time of day. The catalog on the left places desks, tables, chairs, shelves, beds, cabinets, typewriters, six lamp types, stand whiteboards, pinboards, papers and flashcard decks. In a flashcard deck you can draw on the front or back of each card (strokes are stored on that card; the same color wheel and recent-color history as the whiteboard). The same Draw tool works on papers and on standalone image cards; strokes are stored on the object and baked into its texture. A typewriter snaps onto a nearby desk or table when you place it.

**Settings (⚙):** three tabs. *General*: mouse sensitivity, invert Y, FOV, time of day, room ambient, grid snap, surface snap, *Fullscreen + key lock*, *Autosave to a file…*, *Restore backup*, a 200-paper test save, and reset to the example. *Performance*: quality (Low: no real lights, glow only; Medium: 4 real lights; High: 8; Auto: adjusts the light pool from frame time), shadows (High/Auto, one nearby light, modest resolution, not updated every frame), room/doorway culling, max real lights, pixel-ratio cap (default 1.5), adaptive resolution when FPS drops, and the FPS / draw-call overlay (also toggled with `F3`, which is rebindable). *Controls*: every keybind (next section).

## Keybinds

**Performance:** the renderer skips frames when nothing is moving, animating, or changing (idle has no WebGL redraws). Only the current room plus rooms visible through a doorway are drawn (turned off in build mode, and rooms with a search highlight stay visible). Paper text textures drop to a solid color in the distance and use a lower-resolution texture in the mid range. Room walls are merged into a few meshes. Real lights stay capped; lamps past the cap keep their glow. These settings live in the save file under `settings.performance`.

Settings → **Controls** lists every action (movement, objects, app, build mode, whiteboard), each with a primary and a secondary binding. A binding can be a key, a key with `Ctrl` / `Shift` / `Alt`, a mouse button (left, middle, right, back, forward), or a wheel direction.

- Click a binding, then press a key, click a mouse button or scroll. `Esc` cancels. `Backspace` / `Delete` clears the slot.
- If another action in an overlapping context already uses it (e.g. `E` for both New paper and Open), a bar asks **Swap** (the other action gets your old key) or **Cancel**. Actions that never run at the same time do not conflict: `R` (rotate, build mode) and `N` (new paper, walking) can share a key.
- `↺` resets one action. **Reset all to defaults** resets everything. There is a **Default** preset (the bindings in the table above).
- Hold actions (move, jump, sprint, carry, free cursor) ignore extra modifiers, so you can sprint and still press `E`. Press actions need their exact `Ctrl`; extra `Shift` / `Alt` is allowed, and the most specific bind wins (`Ctrl+Shift+Z` is redo, not undo).
- `Esc` cannot be rebound (browsers use it to release the mouse).
- **Reserved keys, honestly:** the page cannot stop `Ctrl+W`, `Ctrl+T`, `Ctrl+N`, `Ctrl+Shift+N/T/W`, `Ctrl+Tab`, `Alt+F4`, `Alt+Tab`, `F11` or the OS key. You can bind them, but you get a red warning. Softer browser keys (`F5`, `F12`, `Ctrl+R`, `Ctrl+P`, `Ctrl+L`, mouse back/forward, `Tab`…) get a yellow note: the app calls `preventDefault()`, which usually works while the page has focus. *Fullscreen + key lock* (Chromium) gets around most of this.
- **Where binds are stored:** in this browser (`localStorage` key `lobby.keybinds`), so they follow you across saves, imports and reloads. Each save also carries a copy in `settings.keybinds`. A browser with no binds of its own adopts the custom binds from the first save it opens. Importing a save never overwrites the binds you already set in this browser.
- **Not rebindable:** the paper editor's own text shortcuts (`Ctrl+B/I/U/Z`, from Tiptap), the search box keys, the build-mode mouse (orbit, pan, zoom) and `Alt` for snap-off while dragging. The whiteboard toolbar tooltips still say "Pen (P)" and so on, even after you rebind those keys.

**Browser caveats.** Browsers may refuse to re-lock the mouse when you release `Alt` without a click. Then the small hint shows, and one click re-locks. Holding `Alt` keeps `W A S D` working, but mouse look pauses because the cursor is free.

## Saving

- Autosave is about 1 s after each change. It goes to localStorage, or to IndexedDB if the save is too big.
- **Save** picks a file on disk (File System Access API, Chrome/Edge), and every autosave also writes there for the rest of the session. Browsers without the API export instead.
- **Export** downloads `lobby-save-YYYY-MM-DD.json`. **Import** loads any save from this or an older version. You can also drop a `.json` file onto the window.
- The current state is backed up before every import. The top bar shows the save size and warns above 25 MB.
- See [SAVEFORMAT.md](SAVEFORMAT.md) for the format and the backwards-compatibility rules.

## Rebuild

```
npm install
node build.mjs        # writes index.html (minified, everything inlined)
node build.mjs --dev  # same, unminified with an inline source map
node tests/run.mjs    # headless tests (needs Google Chrome at /usr/bin/google-chrome, or set CHROME=...)
ONLY="WASD|keybinds" node tests/run.mjs   # run a subset by name (regex)
```

## Layout

```
index.html                 built app (the only file you need)
build.mjs                  esbuild bundler -> one self-contained index.html
src/
  main.js                  boot, render loop, input, top bar, settings, window.__lobby test API
  player.js                walk / run / jump, collision (including standing on furniture)
  state.js util.js interact.js saveio.js
  world/                   rooms, objects, furniture + lamps, lighting, paper/board texture rendering
  ui/                      paper editor (Tiptap), flashcard overlay, notebook overlay, whiteboard editor, image viewer, Ctrl+F search, build mode, assets
  save/                    schema defaults, storage, example data, migrations/ (runner, v1.js, _template.js)
  index.template.html styles.css
schema/lobby-save.v1.schema.json
tests/run.mjs              Playwright tests · tests/fixtures (v0 draft, v1, future v2, big PNG) · tests/out (artifacts)
shots/                     screenshots from the tests
```

## App 0.8.0

F3 is a profiler (FPS, frame-time graph, per-system CPU, draw calls, triangles, textures/geometries, pixel ratio, quality tier, on-demand vs continuous). Quality presets: Auto / Low / Medium / High / Ultra. High and Ultra raise the pixel-ratio cap and enable shadows; Low stays software-GPU friendly. An optional continuous / benchmark toggle keeps rendering every frame (still vsync-limited by the browser).

Build mode can create rooms (drag a rectangle or type W × D × H), resize, move and delete them with undo, and cut doorways (snapped to shared walls) and windows. Each room has a name and floor / wall / ceiling colors. Colliders, room culling, lighting and surface snap update with the new rooms. A top-down orthographic plan view is available. Saves stay on schema v2 (additive `ceilingColor` and `windows`).

## App 0.8.1

A wall can border several rooms (a hallway with rooms side by side, an L-shaped arrangement, partial overlaps). Every neighbour is tracked with its own shared segment (`src/world/adjacency.js`). A doorway connects to the room actually behind its exact span: the mate is cut in that room at that room's own offset. A doorway that would cross into the next room, or run past the end of the shared segment, is slid inside the one room behind its centre (and narrowed if it must); a click with no room behind it, or a segment under 0.9 m, is rejected with a message. Moving or resizing a room re-resolves its connections: stale mates are removed from the neighbours, doorways keep their world position on resize, and a fresh mate is cut in whichever room now backs each doorway. Deleting a room removes only its own mates. Culling portals keep every room behind an opening. Plan view draws doorways (green) and windows (blue).

## App 0.8.2 (candidate): notebook

A **notebook** is a small 3D object (15 × 21 cm) with a colored cover, a title label, an elastic band and a block of pages. Place one with **＋ Notebook** in the top bar or **＋ Notebook** in the Build catalog. It is a normal portable object: hold the carry key to pick it up, release to drop it on a desk or the floor, `E` or the right-click menu opens it, Delete removes it, and `Ctrl+Z` brings it back (`Ctrl+Y` / `Ctrl+Shift+Z` delete it again).

Opening it shows two facing pages. Turn pages with `←` `→` (or `PageUp` / `PageDown`), the ‹ › buttons, or by clicking or dragging a page corner; the page turns with a short flip. Tools: `T` text box (click or drag to place, click a box to edit, drag it to move), `P` pen, `L` line (hold `Shift` to snap the angle), `E` eraser (strokes, lines and text boxes). Text uses the whiteboard's font picker (including imported fonts), size and color. `+ Page` inserts a blank page after the highlighted page, `Delete page` removes it (with an Undo button; the last page is cleared instead). The title field is the cover title and the swatches change the cover color; both show on the 3D object. Paper can be ruled, grid or plain. `Ctrl+Z` / `Ctrl+Y` undo and redo on the highlighted page while the notebook is open.

Page content is drawn only while the notebook is open; a closed notebook costs one small cover texture and a few meshes, and the cover texture hides beyond 7 m like flashcard decks do. Format notes are in `SAVEFORMAT.md` (additive, schema version stays 2). Tests: `LOBBY_HTML=versions/lobby-v0.8.2-notebook.html node tests/notebook.mjs`.

## Releases

Approved versions get a git tag (for example `v0.7.6`). `index.html` on `main` is the live build, and GitHub Pages serves it from the repository root.
