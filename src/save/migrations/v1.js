// Migration step 0 -> 1 (the v1 baseline).
// "v0" means a pre-release draft save with no schemaVersion. Drafts kept papers in a top-level
// `papers` array and whiteboard strokes in `whiteboard.strokes`. This step moves them into the
// v1 `objects` list. It is also the reference example for writing future steps.
//
// Rules for every migration step (see SAVEFORMAT.md):
//  - pure function: (doc) => doc, never touches the DOM or storage
//  - only move/rename/convert what changed; copy every other field through untouched
//  - set doc.schemaVersion = to at the end
export default {
  from: 0,
  to: 1,
  description: 'Pre-release draft (no schemaVersion) to v1 objects list',
  migrate(doc) {
    const out = { ...doc };
    out.objects = Array.isArray(doc.objects) ? [...doc.objects] : [];
    if (Array.isArray(doc.papers)) {
      for (const p of doc.papers) {
        const { text, x = 0, y = 0.76, z = 0, ...rest } = p;
        out.objects.push({
          ...rest,
          id: p.id,
          type: 'paper',
          title: p.title || 'Paper',
          roomId: p.roomId || null,
          transform: { position: [x, y, z], rotation: [-Math.PI / 2, 0, 0] },
          data: {
            bodyFormat: 'tiptap-json/1',
            body: { type: 'doc', content: String(text || '').split('\n').map((l) => (l ? { type: 'paragraph', content: [{ type: 'text', text: l }] } : { type: 'paragraph' })) },
          },
        });
      }
      delete out.papers;
    }
    if (doc.whiteboard && Array.isArray(doc.whiteboard.strokes)) {
      const wb = doc.whiteboard;
      out.objects.push({
        id: wb.id || 'wb_legacy',
        type: 'whiteboard',
        title: wb.title || 'Whiteboard',
        transform: { position: wb.position || [0, 1.5, 0], rotation: [0, 0, 0] },
        data: { mount: 'wall', layers: wb.strokes.map((s, i) => ({ type: 'stroke', id: 's' + i, color: s.color || '#222', width: s.width || 4, points: s.points || [] })) },
      });
      delete out.whiteboard;
    }
    out.schemaVersion = 1;
    return out;
  },
};
