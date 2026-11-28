// Huriye Kayadelen, 2200005795
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import type { MiddlewareHandler } from "hono";
import { type Env, requireRole } from "./auth.ts";
import { taskPriorities, taskStatuses } from "./schema.ts";
import {
  credentials,
  fileField,
  listQuery,
  noQuery,
  taskInput,
  websocketQuery,
} from "./validation.ts";
const message = z.object({
  error: z.string(),
  issues: z.array(z.unknown()),
  requestId: z.string().optional(),
});
const ok = z.object({ ok: z.boolean() });
const id = z.number().int();
const account = z.object({ id, email: z.email() });
const task = z.object({
  estimateMinutes: z.number().int().nullable(),
  id,
  userId: id,
  title: z.string(),
  status: z.enum(taskStatuses),
  priority: z.enum(taskPriorities),
  createdAt: id,
});
const json = (schema: z.ZodType) => ({ "application/json": { schema } });
export function configureDocs(app: OpenAPIHono<Env>) {
  app.openAPIRegistry.registerComponent("securitySchemes", "Bearer", {
    type: "http",
    scheme: "bearer",
  });
  app.openAPIRegistry.register("Credentials", credentials);
  app.openAPIRegistry.register("TaskInput", taskInput);
  app.openAPIRegistry.register(
    "Attachment",
    z.object({ file: fileField.openapi({ type: "string", format: "binary" }) }),
  );
  const reference = (name: string) => ({ $ref: "#/components/schemas/" + name });
  const idParam = z.object({ id: z.string().openapi({ pattern: "^0*[1-9][0-9]*$" }) });
  const uploadPath = "/api/tasks/{id}/attachment";
  const png = z.string().openapi({ format: "binary" });
  function operation<P extends string>(
    method: "get" | "post" | "put" | "delete",
    path: P,
    success: z.ZodType,
    errors: number[],
    body?: "Credentials" | "TaskInput",
    status = 200,
    middleware: MiddlewareHandler<Env>[] = [noQuery],
  ) {
    const responses: Record<
      number,
      { description: string; content: ReturnType<typeof json> }
    > = {
      [status]: { description: "Success", content: json(success) },
    };
    for (const code of [...errors, 500]) {
      const error = code === 503 ? message.extend({ ready: z.literal(false) }) : message;
      responses[code] = { description: "Request failed", content: json(error) };
    }
    return createRoute({
      method,
      path,
      middleware,
      responses,
      security: path.startsWith("/api/") ? [{ Bearer: [] }] : [],
      request: {
        // References keep our shared parsers in charge of malformed and headerless bodies.
        ...(body
          ? {
            body: {
              required: true,
              content: { "application/json": { schema: reference(body) } },
            },
          }
          : {}),
        ...(path.includes("{id}") ? { params: idParam } : {}),
      },
    });
  }
  const list = operation(
    "get",
    "/api/tasks",
    z.object({ items: z.array(task), page: id, limit: id, total: id }),
    [400, 401],
    undefined,
    200,
    [],
  );
  const failures = Object.fromEntries(
    [400, 401, 404, 500].map(
      (n) => [n, { description: "Request failed", content: json(message) }],
    ),
  );
  const upload = createRoute({
    method: "post",
    path: uploadPath,
    middleware: [noQuery],
    security: [{ Bearer: [] }],
    request: {
      params: idParam,
      body: {
        required: true,
        content: { "multipart/form-data": { schema: reference("Attachment") } },
      },
    },
    responses: {
      200: { description: "Stored", content: json(ok) },
      409: { description: "Task changed during upload", content: json(message) },
      413: { description: "File exceeds 1 MB", content: json(message) },
      415: { description: "Unsupported image type", content: json(message) },
      ...failures,
    },
  });
  const download = createRoute({
    method: "get",
    path: uploadPath,
    middleware: [noQuery],
    security: [{ Bearer: [] }],
    request: { params: idParam },
    responses: {
      200: {
        description: "Image bytes",
        content: {
          "image/png": { schema: png },
          "image/jpeg": { schema: png },
        },
      },
      ...failures,
    },
  });
  const socket = createRoute({
    method: "get",
    path: "/ws",
    request: { query: websocketQuery },
    responses: {
      101: { description: "WebSocket connection" },
      400: { description: "Upgrade required", content: json(message) },
      401: { description: "Invalid token", content: json(message) },
      500: { description: "Request failed", content: json(message) },
    },
  });
  app.openAPIRegistry.registerPath(createRoute({
    method: "get",
    path: "/openapi.json",
    responses: {
      200: {
        description: "OpenAPI document",
        content: json(z.looseObject({ openapi: z.string() })),
      },
      400: { description: "Request failed", content: json(message) },
    },
  }));
  app.get("/openapi.json", noQuery);
  app.doc("/openapi.json", {
    openapi: "3.0.0",
    info: { title: "Assignment 5 Tasks API", version: "1.0.0" },
  });
  app.openapi(
    createRoute({
      method: "get",
      path: "/docs",
      middleware: [noQuery],
      responses: {
        200: {
          description: "Swagger UI",
          content: { "text/html": { schema: z.string() } },
        },
        400: { description: "Request failed", content: json(message) },
      },
    }),
    (c) =>
      c.html(
        '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Tasks API</title><link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui.css"></head><body><main id="docs"></main><script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui-bundle.js"></script><script>SwaggerUIBundle({url:"/openapi.json",dom_id:"#docs"})</script></body></html>',
      ),
  );
  return {
    health: operation("get", "/health", ok, [400]),
    liveness: operation("get", "/healthz", ok, [400]),
    readiness: operation("get", "/readyz", z.object({ ready: z.boolean() }), [400, 503]),
    register: operation(
      "post",
      "/auth/register",
      account,
      [400, 409],
      "Credentials",
      201,
    ),
    login: operation("post", "/auth/login", z.object({ token: z.string() }), [
      400,
      401,
      429,
    ], "Credentials"),
    list: createRoute({ ...list, request: { query: listQuery } }),
    create: operation("post", "/api/tasks", task, [400, 401], "TaskInput", 201),
    read: operation("get", "/api/tasks/{id}", task, [400, 401, 404]),
    update: operation("put", "/api/tasks/{id}", task, [400, 401, 404], "TaskInput"),
    remove: operation("delete", "/api/tasks/{id}", ok, [400, 401, 404]),
    restore: operation("post", "/api/tasks/{id}/restore", task, [400, 401, 404]),
    summary: operation(
      "get",
      "/api/me/summary",
      z.object({ todo: id, "in-progress": id, done: id }),
      [400, 401],
    ),
    adminUsers: operation(
      "get",
      "/api/admin/users",
      z.array(account.extend({ role: z.enum(["user", "admin"]) })),
      [400, 401, 403],
      undefined,
      200,
      [noQuery, requireRole("admin")],
    ),
    upload,
    download,
    socket,
  };
}
