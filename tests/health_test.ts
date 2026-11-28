// Huriye Kayadelen, 2200005795
import { deepStrictEqual as assertEquals } from "node:assert";
import { freshApp } from "./helpers.ts";

Deno.test("GET /health answers 200 and { ok: true }", async () => {
  using app = await freshApp();
  const res = await app.request("/health");
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { ok: true });
});

Deno.test("unknown routes use the shared error shape", async () => {
  using app = await freshApp();
  const response = await app.request("/missing");
  assertEquals(response.status, 404);
  const requestId = response.headers.get("x-request-id");
  assertEquals(typeof requestId, "string");
  assertEquals(await response.json(), { error: "not found", issues: [], requestId });
});

Deno.test("request logs correlate responses without recording credentials", async () => {
  using app = await freshApp();
  const logs: string[] = [];
  const log = console.log;
  console.log = (line) => logs.push(String(line));
  const password = "log-fixture-password";
  const token = "log-fixture-token";
  try {
    const login = await app.request("/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "missing@example.com", password }),
    });
    const socket = await app.request(`/ws?token=${token}`);
    assertEquals(logs.length, 2);
    const failures = [[login, "invalid email or password"], [
      socket,
      "unauthorized",
    ]] as const;
    for (const [index, [response, error]] of failures.entries()) {
      const record = JSON.parse(logs[index]);
      assertEquals(response.status, 401);
      assertEquals((await response.json()).error, error);
      assertEquals(record.status, response.status);
      assertEquals(typeof record.requestId, "string");
      assertEquals(record.requestId, response.headers.get("x-request-id"));
      assertEquals(typeof record.ms, "number");
      assertEquals(logs[index].includes(password) || logs[index].includes(token), false);
    }
    assertEquals(JSON.parse(logs[1]).path, "/ws");
  } finally {
    console.log = log;
  }
});
