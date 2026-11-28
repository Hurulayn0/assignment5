// Huriye Kayadelen, 2200005795
import { and, asc, count, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { OpenAPIHono } from "@hono/zod-openapi";
import { configureDocs } from "./docs.ts";
import { clearFailures, recordFailure, retryAfter } from "./login_limits.ts";
import { requestLog } from "./observability.ts";
import type { TaskCache } from "./cache.ts";
import { attachmentHandlers } from "./attachments.ts";
import { LiveUpdates } from "./live.ts";
import { userIdFromToken } from "./auth.ts";
import { jwtOwner, signToken } from "./jwt.ts";
import { taskSummary } from "./summary.ts";
import {
  checkPassword,
  createSession,
  type Env,
  hashPassword,
  requireAuth,
} from "./auth.ts";
import type { Db } from "./db.ts";
import { tasks, users } from "./schema.ts";
import { credentials, positiveInteger, taskInput } from "./validation.ts";

const notFound = { error: "not found", issues: [] };
const publicTask = {
  estimateMinutes: tasks.estimateMinutes,
  id: tasks.id,
  userId: tasks.userId,
  title: tasks.title,
  status: tasks.status,
  priority: tasks.priority,
  createdAt: tasks.createdAt,
};
const ownedTask = (id: number, userId: number) =>
  and(eq(tasks.id, id), eq(tasks.userId, userId), isNull(tasks.deletedAt));

export function createApp(
  database: Db,
  jwtSecret?: string,
  uploadFolder = "uploads",
  cache?: TaskCache,
  live = new LiveUpdates(),
) {
  const { db } = database;
  const app = new OpenAPIHono<Env>({
    defaultHook(result, c) {
      if (!result.success) {
        return c.json({ error: "validation failed", issues: result.error.issues }, 400);
      }
    },
  });
  app.use("*", requestLog);
  app.use("/api/*", requireAuth(database, jwtSecret));

  const routes = configureDocs(app);
  const { upload, download } = attachmentHandlers(database, uploadFolder);
  app.openapi(routes.upload, upload);
  app.openapi(routes.download, download);
  app.openapi(routes.socket, async (c) => {
    const { token } = c.req.valid("query");
    const userId = jwtSecret
      ? await jwtOwner(token, jwtSecret)
      : await userIdFromToken(database, token);
    if (!userId) return c.json({ error: "unauthorized", issues: [] }, 401);
    if (c.req.header("upgrade")?.toLowerCase() !== "websocket") {
      return c.json({ error: "WebSocket upgrade required", issues: [] }, 400);
    }
    return live.connect(c.req.raw, userId);
  }, (result, c) => {
    if (!result.success) return c.json({ error: "unauthorized", issues: [] }, 401);
  });
  app.openapi(routes.liveness, (c) => c.json({ ok: true }, 200));
  app.openapi(routes.readiness, async (c) => {
    try {
      await database.client.execute("SELECT 1");
      return c.json({ ready: true }, 200);
    } catch {
      return c.json({ ready: false, error: "database unavailable", issues: [] }, 503);
    }
  });
  app.openapi(routes.health, (c) => c.json({ ok: true }, 200));

  app.openapi(routes.register, async (c) => {
    const parsed = credentials.safeParse(
      await c.req.json<unknown>().catch(() => undefined),
    );
    if (!parsed.success) {
      return c.json({ error: "validation failed", issues: parsed.error.issues }, 400);
    }
    const { email, password } = parsed.data;
    const passwordHash = await hashPassword(password);
    const user = await db.transaction(async (tx) => {
      const [created] = await tx.insert(users).values({ email, passwordHash })
        .onConflictDoNothing({ target: users.email }).returning({
          id: users.id,
          email: users.email,
        });
      if (created) {
        await tx.insert(tasks).values({
          userId: created.id,
          title: "Welcome! Plan your first task.",
        });
      }
      return created;
    });
    if (!user) return c.json({ error: "email already registered", issues: [] }, 409);
    return c.json(user, 201);
  });

  app.openapi(routes.login, async (c) => {
    const parsed = credentials.safeParse(
      await c.req.json<unknown>().catch(() => undefined),
    );
    if (!parsed.success) {
      return c.json({ error: "validation failed", issues: parsed.error.issues }, 400);
    }
    const { email, password } = parsed.data;
    const wait = await retryAfter(database, email);
    if (wait) {
      c.header("Retry-After", String(wait));
      return c.json({ error: "too many login attempts", issues: [] }, 429);
    }
    const user = await db.query.users.findFirst({ where: eq(users.email, email) });
    if (!user || !(await checkPassword(password, user.passwordHash))) {
      await recordFailure(database, email);
      return c.json({ error: "invalid email or password", issues: [] }, 401);
    }
    await clearFailures(database, email);
    return c.json({
      token: jwtSecret
        ? await signToken(user.id, jwtSecret)
        : await createSession(database, user.id),
    }, 200);
  });

  app.openapi(
    routes.summary,
    async (c) => c.json(await taskSummary(database, c.get("userId")), 200),
  );
  app.openapi(routes.list, async (c) => {
    const { page, limit, status } = c.req.valid("query");
    const owner = and(eq(tasks.userId, c.get("userId")), isNull(tasks.deletedAt));
    const filter = status === undefined ? owner : and(owner, eq(tasks.status, status));
    const [{ total }] = await db.select({ total: count() }).from(tasks).where(filter);
    const offset = (page - 1) * limit;
    // An empty page needs no SQLite offset, even for very large page numbers.
    const items = offset >= total
      ? []
      : await db.select(publicTask).from(tasks).where(filter)
        .orderBy(asc(tasks.id)).limit(limit).offset(offset);
    return c.json({ items, page, limit, total }, 200);
  });

  app.openapi(routes.create, async (c) => {
    const parsed = taskInput.safeParse(
      await c.req.json<unknown>().catch(() => undefined),
    );
    if (!parsed.success) {
      return c.json({ error: "validation failed", issues: parsed.error.issues }, 400);
    }
    const [task] = await db.insert(tasks)
      .values({
        ...parsed.data,
        userId: c.get("userId"),
        doneAt: parsed.data.status === "done" ? Math.floor(Date.now() / 1000) : null,
      }).returning(publicTask);
    live.send(c.get("userId"), "created", task);
    return c.json(task, 201);
  });

  app.openapi(routes.read, async (c) => {
    const id = positiveInteger.safeParse(c.req.param("id"));
    if (!id.success) return c.json(notFound, 404);
    const owner = c.get("userId");
    const load = async () =>
      (await db.select(publicTask).from(tasks).where(ownedTask(id.data, owner)))[0];
    const task = cache ? await cache.get(owner, id.data, load) : await load();
    return task ? c.json(task, 200) : c.json(notFound, 404);
  });

  app.openapi(routes.update, async (c) => {
    const id = positiveInteger.safeParse(c.req.param("id"));
    if (!id.success) return c.json(notFound, 404);
    const parsed = taskInput.safeParse(
      await c.req.json<unknown>().catch(() => undefined),
    );
    if (!parsed.success) {
      return c.json({ error: "validation failed", issues: parsed.error.issues }, 400);
    }
    const [task] = await db.update(tasks).set({
      ...parsed.data,
      doneAt: parsed.data.status === "done"
        ? sql`coalesce(${tasks.doneAt},unixepoch())`
        : null,
    })
      .where(ownedTask(id.data, c.get("userId"))).returning(publicTask);
    if (task) await cache?.invalidate(c.get("userId"), id.data);
    if (task) live.send(c.get("userId"), "updated", task);
    return task ? c.json(task, 200) : c.json(notFound, 404);
  });

  app.openapi(routes.remove, async (c) => {
    const id = positiveInteger.safeParse(c.req.param("id"));
    if (!id.success) return c.json(notFound, 404);
    const [task] = await db.update(tasks).set({
      deletedAt: Math.floor(Date.now() / 1000),
    }).where(ownedTask(id.data, c.get("userId")))
      .returning({ id: tasks.id });
    if (task) await cache?.invalidate(c.get("userId"), id.data);
    if (task) live.send(c.get("userId"), "deleted", task);
    return task ? c.json({ ok: true }, 200) : c.json(notFound, 404);
  });

  app.openapi(routes.restore, async (c) => {
    const id = positiveInteger.safeParse(c.req.param("id"));
    if (!id.success) return c.json(notFound, 404);
    const [row] = await db.update(tasks).set({ deletedAt: null }).where(
      and(
        eq(tasks.id, id.data),
        eq(tasks.userId, c.get("userId")),
        isNotNull(tasks.deletedAt),
      ),
    ).returning(publicTask);
    if (row) {
      await cache?.invalidate(c.get("userId"), id.data);
      live.send(c.get("userId"), "restored", row);
    }
    return row ? c.json(row, 200) : c.json(notFound, 404);
  });
  app.openapi(routes.adminUsers, async (c) => {
    return c.json(
      await db.select({ id: users.id, email: users.email, role: users.role }).from(users)
        .orderBy(users.id),
      200,
    );
  });
  app.notFound((c) => c.json(notFound, 404));
  app.onError((error, c) => {
    const reason = error.cause instanceof Error ? error.cause : error;
    const code = "code" in reason && typeof reason.code === "string"
      ? reason.code
      : undefined;
    // Driver messages can contain bound SQL parameters.
    console.error(JSON.stringify({ error: reason.name, code }));
    return c.json({ error: "internal server error", issues: [] }, 500);
  });
  return app;
}
