// Huriye Kayadelen, 2200005795
import { deepStrictEqual, strictEqual } from "node:assert";
import { freshApp } from "./helpers.ts";
import { createSession } from "../src/auth.ts";
import { users } from "../src/schema.ts";
Deno.test("two owner clients see the same live change; another owner sees none", async () => {
  using app = await freshApp();
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen() {} }, app.fetch);
  const sockets: WebSocket[] = [];
  async function connect(token: string) {
    const socket = new WebSocket(
      "ws://127.0.0.1:" + server.addr.port + "/ws?token=" + token,
    );
    sockets.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.onopen = () => resolve();
      socket.onerror = () => reject(Error("upgrade failed"));
    });
    return socket;
  }
  try {
    const [first, second] = await app.database.db.insert(users).values(
      ["a", "b"].map((n) => ({ email: n + "@example.com", passwordHash: "fixture" })),
    ).returning();
    const token = await createSession(app.database, first.id);
    const left = await connect(token),
      right = await connect(token),
      other = await connect(await createSession(app.database, second.id));
    const observe = (socket: WebSocket) =>
      new Promise<unknown>((resolve, reject) => {
        const timeout = setTimeout(() => reject(Error("missing owner event")), 3000);
        socket.onmessage = (e) => {
          clearTimeout(timeout);
          resolve(JSON.parse(e.data));
        };
      });
    const otherEvents: unknown[] = [];
    const ownEvent = observe(other);
    other.addEventListener("message", (e) => otherEvents.push(JSON.parse(e.data)));
    const request = (bearer: string, method: string, path: string, title?: string) =>
      app.request(path, {
        method,
        headers: {
          Authorization: "Bearer " + bearer,
          "Content-Type": "application/json",
        },
        body: title ? JSON.stringify({ title }) : undefined,
      });
    const list = "/api/tasks";
    let path = list;
    let taskId: number | undefined;
    for (
      const [method, type, status, title] of [
        ["POST", "created", 201, "Live check"],
        ["PUT", "updated", 200, "Updated live"],
        ["DELETE", "deleted", 200, undefined],
      ] as const
    ) {
      const events = Promise.all([observe(left), observe(right)]);
      const response = await request(token, method, path, title);
      strictEqual(response.status, status);
      const body = await response.json();
      if (method === "POST") {
        taskId = body.id;
        path = `${list}/${taskId}`;
      }
      const expected = { type, task: method === "DELETE" ? { id: taskId } : body };
      deepStrictEqual(await events, [expected, expected]);
    }

    const response = await request(
      await createSession(app.database, second.id),
      "POST",
      list,
      "Other user's own event",
    );
    strictEqual(response.status, 201);
    const expected = { type: "created", task: await response.json() };
    deepStrictEqual(await ownEvent, expected);
    deepStrictEqual(otherEvents, [expected]);
  } finally {
    await Promise.all(sockets.map((socket) =>
      new Promise<void>((resolve) => {
        if (socket.readyState === WebSocket.CLOSED) return resolve();
        socket.addEventListener("close", () => resolve(), { once: true });
        socket.close();
      })
    ));
    await server.shutdown();
  }
});
