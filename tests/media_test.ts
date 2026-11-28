// Huriye Kayadelen, 2200005795
import { deepStrictEqual, strictEqual } from "node:assert";
import { freshApp } from "./helpers.ts";
import { createSession } from "../src/auth.ts";
import { createApp } from "../src/app.ts";
import { tasks, users } from "../src/schema.ts";
Deno.test("attachments enforce owner, size and type and preserve bytes", async () => {
  using fixture = await freshApp();
  const folder = await Deno.makeTempDir();
  try {
    const app = createApp(fixture.database, undefined, folder);
    const [owner, other] = await fixture.database.db.insert(users).values(
      ["one", "two"].map((n) => ({ email: n + "@example.com", passwordHash: "fixture" })),
    ).returning();
    const [task] = await fixture.database.db.insert(tasks).values({
      title: "Photo",
      userId: owner.id,
    }).returning();
    const headers = {
      Authorization: "Bearer " + await createSession(fixture.database, owner.id),
    };
    const path = "/api/tasks/" + task.id + "/attachment";
    const png = Uint8Array.from(
      atob(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aE2UAAAAASUVORK5CYII=",
      ),
      (char) => char.charCodeAt(0),
    );
    const image = new File([png], "original.png", { type: "image/png" });
    for (
      const [file, status, error] of [
        [null, 400, "file required"],
        [new File(["text"], "x", { type: "text/plain" }), 415, "unsupported image type"],
        [
          new File(["text"], "x.png", { type: "image/png" }),
          415,
          "unsupported image type",
        ],
        [
          new File([new Uint8Array(1_000_001)], "x", { type: "image/png" }),
          413,
          "file too large",
        ],
        [image, 200, undefined],
      ] as const
    ) {
      const body = new FormData();
      if (file) body.set("file", file);
      const response = await app.request(path, { method: "POST", headers, body });
      strictEqual(response.status, status);
      deepStrictEqual(
        await response.json(),
        error ? { error, issues: [] } : { ok: true },
      );
    }
    const queryError = await app.request(path + "?unexpected=1", { headers });
    strictEqual(queryError.status, 400);
    strictEqual((await queryError.json()).error, "validation failed");

    const otherHeaders = {
      Authorization: "Bearer " + await createSession(fixture.database, other.id),
    };
    const body = new FormData();
    body.set("file", image);
    for (const options of [{}, { method: "POST", body }]) {
      const response = await app.request(path, { ...options, headers: otherHeaders });
      strictEqual(response.status, 404);
      strictEqual((await response.json()).error, "not found");
    }

    const result = await app.request(path, { headers });
    strictEqual(result.status, 200);
    strictEqual(result.headers.get("content-type"), "image/png");
    deepStrictEqual(new Uint8Array(await result.arrayBuffer()), png);
  } finally {
    await Deno.remove(folder, { recursive: true });
  }
});
Deno.test("WebSocket handshake rejects a bad token", async () => {
  using app = await freshApp();
  const response = await app.request("/ws?token=unknown");
  strictEqual(response.status, 401);
  deepStrictEqual(await response.json(), { error: "unauthorized", issues: [] });
});
