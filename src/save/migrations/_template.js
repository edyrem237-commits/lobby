// TEMPLATE for the next migration step. Copy to v2.js, fill in, and add it to MIGRATIONS in index.js.
// Also: bump SCHEMA_VERSION in ../schema.js, add schema/lobby-save.v2.schema.json,
// and save a real v1 file as tests/fixtures/v1-*.json BEFORE changing anything.
export default {
  from: 1,
  to: 2,
  description: 'Describe the breaking change here',
  migrate(doc) {
    const out = { ...doc };
    // Example: rename objects[].data.color -> objects[].data.paperColor for papers only
    // out.objects = doc.objects.map((o) => o.type !== 'paper' ? o : { ...o, data: { ...o.data, paperColor: o.data.color } });
    out.schemaVersion = 2;
    return out;
  },
};
