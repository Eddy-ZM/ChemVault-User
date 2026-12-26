import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

/** In-memory D1 subset for handler tests. No Wrangler, credentials or persistent state. */
export function createAdminDatabase(): D1Database & { close(): void } {
  const db = new DatabaseSync(":memory:");
  const migrations = readdirSync("db/migrations").filter((name) => name.endsWith(".sql")).sort();
  for (const file of ["schema.sql", ...migrations.map((name) => "migrations/" + name)]) {
    db.exec(readFileSync("db/" + file, "utf8"));
  }

  function prepare(sql: string, values: SQLInputValue[] = []) {
    const statement = db.prepare(sql);
    function execute() {
      const before = Number(db.prepare("SELECT total_changes() n").get()?.n);
      const results = statement.all(...values);
      const meta = db.prepare("SELECT total_changes() - ? changes, last_insert_rowid() last_row_id").get(before);
      return { success: true, results, meta };
    }
    return {
      bind: (...args: SQLInputValue[]) => prepare(sql, args),
      async first(column?: string) {
        const row = statement.get(...values);
        return (column ? row?.[column] : row) ?? null;
      },
      async all() { return execute(); },
      async run() { return execute(); },
      execute,
    };
  }

  return {
    prepare,
    async batch(statements: ReturnType<typeof prepare>[]) {
      db.exec("BEGIN");
      try {
        const results = statements.map((statement) => statement.execute());
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    async exec(sql: string) { db.exec(sql); },
    close: () => db.close(),
  } as unknown as D1Database & { close(): void };
}
