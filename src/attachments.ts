// Huriye Kayadelen, 2200005795
import { and, eq, isNull } from "drizzle-orm";
import type { Handler } from "hono";
import type { Env } from "./auth.ts";
import type { Db } from "./db.ts";
import { tasks } from "./schema.ts";
import { z } from "zod";
import { fileField, positiveInteger } from "./validation.ts";

const signatures = {
  "image/png": [137, 80, 78, 71, 13, 10, 26, 10],
  "image/jpeg": [255, 216, 255],
};
const type = z.enum(["image/png", "image/jpeg"]);
export function attachmentHandlers({ db }: Db, folder: string) {
  const own = (id: string, userId: number) => {
    const parsed = positiveInteger.safeParse(id);
    return and(
      eq(tasks.id, parsed.success ? parsed.data : -1),
      eq(tasks.userId, userId),
      isNull(tasks.deletedAt),
    );
  };
  const upload: Handler<Env, "/api/tasks/:id/attachment"> = async (c) => {
    const filter = own(c.req.param("id"), c.get("userId"));
    const task = await db.query.tasks.findFirst({ where: filter });
    if (!task) return c.json({ error: "not found", issues: [] }, 404);
    const fields = await c.req.parseBody().catch(() => ({ file: undefined }));
    const parsedFile = fileField.safeParse(fields.file);
    if (!parsedFile.success) {
      return c.json({ error: "file required", issues: [] }, 400);
    }
    const file = parsedFile.data;
    if (file.size > 1_000_000) {
      return c.json({ error: "file too large", issues: [] }, 413);
    }
    const mime = type.safeParse(file.type);
    if (!mime.success) {
      return c.json({ error: "unsupported image type", issues: [] }, 415);
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!signatures[mime.data].every((byte, i) => bytes[i] === byte)) {
      return c.json({ error: "unsupported image type", issues: [] }, 415);
    }
    const name = crypto.randomUUID() + (mime.data === "image/png" ? ".png" : ".jpg");
    const path = folder + "/" + name;
    await Deno.mkdir(folder, { recursive: true });
    await Deno.writeFile(path, bytes, { createNew: true });
    try {
      const [changed] = await db.update(tasks).set({ attachment: name })
        .where(
          and(
            filter,
            task.attachment
              ? eq(tasks.attachment, task.attachment)
              : isNull(tasks.attachment),
          ),
        ).returning({ id: tasks.id });
      if (!changed) {
        await Deno.remove(path);
        return c.json({ error: "task changed", issues: [] }, 409);
      }
    } catch (error) {
      await Deno.remove(path);
      throw error;
    }
    if (task.attachment) {
      await Deno.remove(folder + "/" + task.attachment).catch(() => {});
    }
    return c.json({ ok: true });
  };
  const download: Handler<Env, "/api/tasks/:id/attachment"> = async (c) => {
    const task = await db.query.tasks.findFirst({
      where: own(c.req.param("id"), c.get("userId")),
    });
    if (!task?.attachment) return c.json({ error: "not found", issues: [] }, 404);
    const bytes = await Deno.readFile(folder + "/" + task.attachment);
    return new Response(bytes, {
      headers: {
        "Content-Type": task.attachment.endsWith(".png") ? "image/png" : "image/jpeg",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  };
  return { upload, download };
}
