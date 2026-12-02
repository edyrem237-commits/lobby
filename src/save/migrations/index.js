// Migration runner. Every save goes through here before it is opened.
import { SCHEMA_VERSION } from '../schema.js';
import v1 from './v1.js';
import v2 from './v2.js';

// Ordered list of steps. Each step goes from `from` to `from + 1`.
export const MIGRATIONS = [v1, v2];

export function checkChain(list = MIGRATIONS, target = SCHEMA_VERSION) {
  for (let i = 0; i < list.length; i++) {
    if (list[i].from !== i || list[i].to !== i + 1) throw new Error(`Migration chain broken at index ${i}`);
  }
  if (list.length !== target) throw new Error(`Expected ${target} migration steps, found ${list.length}`);
}

/**
 * @returns {{doc, readOnly:boolean, warning:string|null, fromVersion:number, steps:string[]}}
 */
export function runMigrations(raw, list = MIGRATIONS, target = SCHEMA_VERSION) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Save file is not a JSON object');
  checkChain(list, target);
  let v = raw.schemaVersion;
  if (v === undefined || v === null) v = 0;
  if (!Number.isInteger(v) || v < 0) throw new Error(`Invalid schemaVersion: ${JSON.stringify(raw.schemaVersion)}`);
  if (v > target) {
    return {
      doc: raw, readOnly: true, fromVersion: v, steps: [],
      warning: `This save uses schema version ${v}, which is newer than this app understands (version ${target}). It is opened read-only so nothing is lost or downgraded. Update the app to edit it.`,
    };
  }
  let doc = JSON.parse(JSON.stringify(raw));
  const steps = [];
  for (const m of list) {
    if (m.from < v) continue;
    doc = m.migrate(doc);
    if (doc.schemaVersion !== m.to) throw new Error(`Migration ${m.from}->${m.to} did not set schemaVersion`);
    steps.push(`${m.from}->${m.to}`);
  }
  return { doc, readOnly: false, warning: null, fromVersion: v, steps };
}
