export function openItemStore(db) {
  db.exec('CREATE TABLE items (id TEXT PRIMARY KEY)')
  return db
}
