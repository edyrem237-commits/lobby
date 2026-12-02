// Every user action in the app, its default bindings and where it applies. Pure data (no DOM).
//
// Binding strings:  "KeyW"  "Ctrl+KeyF"  "Ctrl+Shift+KeyZ"  "Shift+Slash"  "ControlLeft"
//                   "Mouse0" (left) "Mouse1" (middle) "Mouse2" (right) "Mouse3"/"Mouse4" (side buttons)
//                   "WheelUp" (scroll forward)  "WheelDown" (scroll backward)
// Keys are physical KeyboardEvent.code values (layout independent). Ctrl also matches Cmd on macOS.
// kind: 'hold'  = active while held (movement, carry, free cursor).
//       'press' = fires once on press.
// ctx:  where the action is live. Two actions only conflict when their contexts overlap.

export const ACTIONS = [
  // movement (walk)
  { id: 'forward', label: 'Move forward', group: 'Movement', kind: 'hold', ctx: ['walk'], def: ['KeyW', 'ArrowUp'] },
  { id: 'back', label: 'Move back', group: 'Movement', kind: 'hold', ctx: ['walk'], def: ['KeyS', 'ArrowDown'] },
  { id: 'left', label: 'Strafe left', group: 'Movement', kind: 'hold', ctx: ['walk'], def: ['KeyA', 'ArrowLeft'] },
  { id: 'right', label: 'Strafe right', group: 'Movement', kind: 'hold', ctx: ['walk'], def: ['KeyD', 'ArrowRight'] },
  { id: 'jump', label: 'Jump', group: 'Movement', kind: 'hold', ctx: ['walk'], def: ['Space', null] },
  { id: 'sprint', label: 'Sprint / run', group: 'Movement', kind: 'hold', ctx: ['walk'], def: ['ShiftLeft', 'ShiftRight'] },
  { id: 'freeCursor', label: 'Free the mouse cursor (hold)', group: 'Movement', kind: 'hold', ctx: ['walk'], def: ['AltLeft', 'AltRight'] },
  // objects (walk)
  { id: 'interact', label: 'Open / edit what you look at', group: 'Objects', kind: 'press', ctx: ['walk'], def: ['KeyE', null] },
  { id: 'carry', label: 'Carry (hold) / click lamps', group: 'Objects', kind: 'hold', ctx: ['walk'], def: ['Mouse0', null] },
  { id: 'contextMenu', label: 'Object menu', group: 'Objects', kind: 'press', ctx: ['walk'], def: ['Mouse2', null] },
  { id: 'newPaper', label: 'New paper', group: 'Objects', kind: 'press', ctx: ['walk'], def: ['KeyN', null] },
  { id: 'importImage', label: 'Import image', group: 'Objects', kind: 'press', ctx: ['walk'], def: ['KeyI', null] },
  { id: 'delete', label: 'Delete (with Undo)', group: 'Objects', kind: 'press', ctx: ['walk', 'build', 'board'], def: ['Delete', 'Backspace'] },
  { id: 'duplicate', label: 'Duplicate', group: 'Objects', kind: 'press', ctx: ['walk', 'build'], def: ['Ctrl+KeyD', null] },
  { id: 'lockObject', label: 'Lock / unlock a model', group: 'Objects', kind: 'press', ctx: ['walk', 'build'], def: ['KeyL', null] },
  // app
  { id: 'find', label: 'Find (Ctrl+F search)', group: 'App', kind: 'press', ctx: ['walk', 'build', 'search'], def: ['Ctrl+KeyF', null] },
  { id: 'build', label: 'Build mode on / off', group: 'App', kind: 'press', ctx: ['walk', 'build'], def: ['KeyB', null] },
  { id: 'help', label: 'Help', group: 'App', kind: 'press', ctx: ['walk', 'build'], def: ['KeyH', 'Shift+Slash'] },
  { id: 'save', label: 'Save now', group: 'App', kind: 'press', ctx: ['walk', 'build'], def: ['Ctrl+KeyS', null] },
  { id: 'perfOverlay', label: 'FPS / draw-call overlay', group: 'App', kind: 'press', ctx: ['walk', 'build'], def: ['F3', null] },
  // build mode
  { id: 'rotate', label: 'Rotate 15° (Shift = other way)', group: 'Build mode', kind: 'press', ctx: ['build'], def: ['KeyR', null], anyShift: true },
  { id: 'focus', label: 'Focus selection', group: 'Build mode', kind: 'press', ctx: ['build'], def: ['KeyF', null] },
  { id: 'selectAll', label: 'Select all furniture in room', group: 'Build mode', kind: 'press', ctx: ['build'], def: ['Ctrl+KeyA', null] },
  { id: 'snapGrid', label: 'Toggle grid snap', group: 'Build mode', kind: 'press', ctx: ['build'], def: ['KeyG', null] },
  { id: 'snapSurface', label: 'Toggle surface snap', group: 'Build mode', kind: 'press', ctx: ['build'], def: ['KeyU', null] },
  { id: 'undo', label: 'Undo', group: 'App', kind: 'press', ctx: ['walk', 'build', 'board'], def: ['Ctrl+KeyZ', null] },
  { id: 'redo', label: 'Redo', group: 'App', kind: 'press', ctx: ['walk', 'build', 'board'], def: ['Ctrl+Shift+KeyZ', 'Ctrl+KeyY'] },
  // whiteboard editor
  { id: 'toolPen', label: 'Whiteboard: pen', group: 'Whiteboard', kind: 'press', ctx: ['board'], def: ['KeyP', null] },
  { id: 'toolEraser', label: 'Whiteboard: eraser', group: 'Whiteboard', kind: 'press', ctx: ['board'], def: ['KeyX', null] },
  { id: 'toolSelect', label: 'Whiteboard: select', group: 'Whiteboard', kind: 'press', ctx: ['board'], def: ['KeyV', null] },
  { id: 'toolLine', label: 'Whiteboard: line', group: 'Whiteboard', kind: 'press', ctx: ['board'], def: ['KeyL', null] },
  { id: 'toolText', label: 'Whiteboard: text box', group: 'Whiteboard', kind: 'press', ctx: ['board'], def: ['KeyT', null] },
  { id: 'layerForward', label: 'Whiteboard: bring forward', group: 'Whiteboard', kind: 'press', ctx: ['board'], def: ['Ctrl+BracketRight', null] },
  { id: 'layerBackward', label: 'Whiteboard: send backward', group: 'Whiteboard', kind: 'press', ctx: ['board'], def: ['Ctrl+BracketLeft', null] },
  { id: 'layerFront', label: 'Whiteboard: bring to front', group: 'Whiteboard', kind: 'press', ctx: ['board'], def: ['Ctrl+Shift+BracketRight', null] },
  { id: 'layerBack', label: 'Whiteboard: send to back', group: 'Whiteboard', kind: 'press', ctx: ['board'], def: ['Ctrl+Shift+BracketLeft', null] },
];
export const ACTION_BY_ID = Object.fromEntries(ACTIONS.map((a) => [a.id, a]));

export function defaultKeybinds() {
  return { binds: Object.fromEntries(ACTIONS.map((a) => [a.id, [...a.def]])) };
}

export const PRESETS = {
  Default: { label: 'Default', describe: 'WASD + arrows, Shift run, Space jump, Alt to free the cursor.', make: () => defaultKeybinds() },
};

// Keys a web page cannot take from the browser / OS (honest list, Chromium + Firefox, outside fullscreen keyboard lock)
export const RESERVED_HARD = ['Ctrl+KeyW', 'Ctrl+KeyT', 'Ctrl+KeyN', 'Ctrl+Shift+KeyN', 'Ctrl+Shift+KeyT', 'Ctrl+Shift+KeyW', 'Ctrl+Tab', 'Ctrl+Shift+Tab', 'Alt+F4', 'Alt+Tab', 'MetaLeft', 'MetaRight', 'Escape', 'F11'];
// Browser shortcuts the app calls preventDefault() on; this usually works while the page has focus, but not in every browser.
export const RESERVED_SOFT = ['F1', 'F3', 'F5', 'F6', 'F7', 'F12', 'Ctrl+KeyR', 'Ctrl+Shift+KeyR', 'Ctrl+KeyP', 'Ctrl+KeyL', 'Ctrl+KeyH', 'Ctrl+KeyJ', 'Ctrl+KeyK', 'Ctrl+KeyO', 'Ctrl+KeyU', 'Ctrl+KeyG', 'Ctrl+Shift+KeyI', 'Ctrl+Shift+KeyJ', 'Ctrl+Equal', 'Ctrl+Minus', 'Ctrl+Digit0', 'Alt+ArrowLeft', 'Alt+ArrowRight', 'Alt+KeyF', 'Alt+KeyE', 'Alt+KeyD', 'Mouse3', 'Mouse4', 'Tab', 'ContextMenu'];
