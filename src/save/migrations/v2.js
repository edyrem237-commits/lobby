// Migration step 1 -> 2.
// App 0.5.0 adds the `flashcards` object type (a study deck). That is additive: old objects are
// unchanged, and schema 1 files would already have kept an unknown type. This step only bumps
// schemaVersion so new saves are marked as v2, and old v1 saves load through the runner.
export default {
  from: 1,
  to: 2,
  description: 'Schema 2: flashcards object type (additive; existing objects unchanged)',
  migrate(doc) {
    const out = { ...doc };
    out.schemaVersion = 2;
    return out;
  },
};
