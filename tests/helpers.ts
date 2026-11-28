// Huriye Kayadelen, 2200005795
import { ok, strictEqual } from "node:assert";
import { createApp } from "../src/app.ts";
import { createDb, migrate } from "../src/db.ts";

/**
 * Every test gets a fresh, empty database in its own temporary file.
 * (An in-memory database loses its tables after a transaction with libSQL,
 * so a temporary file is the safe choice.)
 */
export async function freshApp() {
  const file = await Deno.makeTempFile({ suffix: ".db" });
  const db = createDb(`file:${file}`);
  const dispose = () => {
    db.client.close();
    // libSQL can hold the native file handle after close() on Windows.
  };
  try {
    await migrate(db);
    return Object.assign(createApp(db), { database: db, [Symbol.dispose]: dispose });
  } catch (error) {
    dispose();
    throw error;
  }
}

export async function signIn(app: Awaited<ReturnType<typeof freshApp>>, email: string) {
  const options = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: "tasks-test-123" }),
  };
  const registered = await app.request("/auth/register", options);
  strictEqual(registered.status, 201);
  const user = await registered.json();
  const login = await app.request("/auth/login", options);
  strictEqual(login.status, 200);
  const { token } = await login.json();
  ok(typeof token === "string" && token.length > 0);
  return {
    id: user.id,
    request(path: string, method = "GET", body?: unknown) {
      return app.request(path, {
        method,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    },
  };
}

export async function createTask(
  user: Awaited<ReturnType<typeof signIn>>,
  body: unknown,
) {
  const response = await user.request("/api/tasks", "POST", body);
  strictEqual(response.status, 201);
  return await response.json();
}
