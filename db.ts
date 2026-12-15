export function createDatabase(sql: SqlStorage) {
  sql.exec(`CREATE TABLE IF NOT EXISTS notifications (
    prNumber INTEGER PRIMARY KEY,
    messageId INTEGER NOT NULL UNIQUE,
    text TEXT NOT NULL
  )`);
  sql.exec(`CREATE TABLE IF NOT EXISTS deliveries (
    id TEXT PRIMARY KEY,
    completedAt INTEGER NOT NULL
  )`);
  sql.exec(
    "CREATE INDEX IF NOT EXISTS deliveries_completed ON deliveries(completedAt)",
  );

  return {
    createNotification(prNumber: number, messageId: number, text: string) {
      sql.exec(
        `INSERT INTO notifications (prNumber, messageId, text) VALUES (?, ?, ?)
        ON CONFLICT(prNumber) DO UPDATE SET messageId = excluded.messageId, text = excluded.text`,
        prNumber,
        messageId,
        text,
      );
    },
    getNotification(prNumber: number) {
      return sql
        .exec<{ prNumber: number; messageId: number; text: string }>(
          "SELECT prNumber, messageId, text FROM notifications WHERE prNumber = ?",
          prNumber,
        )
        .toArray()[0];
    },
    updateNotification(messageId: number, text: string) {
      sql.exec(
        "UPDATE notifications SET text = ? WHERE messageId = ?",
        text,
        messageId,
      );
    },
    deleteNotification(prNumber: number) {
      sql.exec("DELETE FROM notifications WHERE prNumber = ?", prNumber);
    },
    hasDelivery(id: string) {
      return (
        sql.exec("SELECT id FROM deliveries WHERE id = ?", id).toArray()
          .length > 0
      );
    },
    completeDelivery(id: string) {
      sql.exec(
        "INSERT OR REPLACE INTO deliveries (id, completedAt) VALUES (?, ?)",
        id,
        Date.now(),
      );
      // Retain retry protection for 30 days without accumulating IDs forever.
      sql.exec(
        "DELETE FROM deliveries WHERE completedAt < ?",
        Date.now() - 30 * 86400_000,
      );
    },
  };
}
