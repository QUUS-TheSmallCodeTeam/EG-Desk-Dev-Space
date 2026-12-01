export function openNotesStore(db) {
  db.exec(`
    CREATE TABLE notes (id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS note_revisions (id TEXT);
  `)
}
