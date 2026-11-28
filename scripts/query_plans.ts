// Huriye Kayadelen, 2200005795
import { createDb, migrate } from "../src/db.ts";
import { taskSummary } from "../src/summary.ts";
import * as schema from "../src/schema.ts";
import { tasks, taskStatuses, users } from "../src/schema.ts";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/libsql";
const database = createDb("file::memory:");
try {
  await migrate(database);
  const { db, client } = database;
  for (let u = 1; u <= 20; u++) {
    const [owner] = await db.insert(users).values({
      email: "bench" + u + "@example.com",
      passwordHash: "benchmark",
    }).returning();
    for (let batch = 0; batch < 10; batch++) {
      await db.insert(tasks).values(
        Array.from(
          { length: 100 },
          (_, i) => ({
            userId: owner.id,
            title: "Benchmark " + i,
            status: taskStatuses[(batch * 100 + i) % 3],
          }),
        ),
      );
    }
  }
  await client.execute("DROP INDEX IF EXISTS idx_tasks_user_status");
  const query = "SELECT * FROM tasks WHERE user_id = ? AND status = ?";
  for (const label of ["before", "after"]) {
    if (label === "after") {
      await client.execute("CREATE INDEX idx_tasks_user_status ON tasks(user_id,status)");
    }
    const plan = await client.execute({
      sql: "EXPLAIN QUERY PLAN " + query,
      args: [2, "done"],
    });
    const start = performance.now();
    for (let i = 0; i < 20; i++) await client.execute({ sql: query, args: [2, "done"] });
    console.log(
      label,
      plan.rows[0].detail,
      ((performance.now() - start) / 20).toFixed(3),
      "ms per query",
    );
  }
  const queryCounts = new Map<string, number>();
  const measured = drizzle(client, {
    schema,
    logger: {
      logQuery(sql) {
        queryCounts.set(sql, (queryCounts.get(sql) ?? 0) + 1);
      },
    },
  });
  const report = (label: string, counts: Record<string, number>) => {
    const total = [...queryCounts.values()].reduce((sum, count) => sum + count, 0);
    console.log(label, total, "queries; totals", JSON.stringify(counts));
    for (const [sql, count] of queryCounts) console.log(`${count} × ${sql}`);
    queryCounts.clear();
  };

  const ids = await measured.select({ id: tasks.id }).from(tasks).where(
    eq(tasks.userId, 2),
  );
  const totals = { todo: 0, "in-progress": 0, done: 0 };
  for (const { id } of ids) {
    const [row] = await measured.select({ status: tasks.status }).from(tasks).where(
      eq(tasks.id, id),
    );
    totals[row.status]++;
  }
  report("Naive:", totals);
  report("GROUP BY:", await taskSummary({ client, db: measured }, 2));
} finally {
  database.client.close();
}
