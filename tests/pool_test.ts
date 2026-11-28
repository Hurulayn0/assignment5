// Huriye Kayadelen, 2200005795
import { ok, rejects, strictEqual } from "node:assert";
import { createDb, type Db, migrate } from "../src/db.ts";
import { Pool } from "../src/pool.ts";
Deno.test("20 jobs finish on three SQLite connections including release after failure", async () => {
  const file = await Deno.makeTempFile({ suffix: ".db" });
  const connections = Array.from({ length: 3 }, () => createDb(`file:${file}`));
  try {
    await migrate(connections[0]);
    for (const { client } of connections) {
      await client.execute("PRAGMA journal_mode=WAL");
      await client.execute("PRAGMA busy_timeout=5000");
    }
    const pool = new Pool(connections);
    const active = new Set<Db>();
    let peak = 0;
    await rejects(
      pool.use(() => {
        throw Error("fixture");
      }),
      { message: "fixture" },
    );
    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        pool.use(async (connection) => {
          ok(!active.has(connection));
          active.add(connection);
          peak = Math.max(active.size, peak);
          try {
            await connection.client.execute({
              sql: "INSERT INTO users (email, password_hash) VALUES (?, ?)",
              args: [`pool-${index}@example.com`, "pool fixture"],
            });
          } finally {
            active.delete(connection);
          }
        })),
    );
    strictEqual(peak, 3);
    const result = await connections[0].client.execute(
      "SELECT COUNT(*) AS count FROM users",
    );
    strictEqual(result.rows[0].count, 20);
  } finally {
    for (const { client } of connections) client.close();
  }
});
