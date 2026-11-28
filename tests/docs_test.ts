// Huriye Kayadelen, 2200005795
import { deepStrictEqual, ok, strictEqual } from "node:assert";
import { freshApp } from "./helpers.ts";
Deno.test("documentation describes authenticated routes, task body and errors", async () => {
  using app = await freshApp();
  const res = await app.request("/openapi.json");
  strictEqual(res.status, 200);
  const doc = await res.json();
  deepStrictEqual(Object.keys(doc.paths).sort(), [
    "/api/admin/users",
    "/api/me/summary",
    "/api/tasks",
    "/api/tasks/{id}",
    "/api/tasks/{id}/attachment",
    "/api/tasks/{id}/restore",
    "/auth/login",
    "/auth/register",
    "/docs",
    "/health",
    "/healthz",
    "/openapi.json",
    "/readyz",
    "/ws",
  ]);
  const post = doc.paths["/api/tasks"].post;
  strictEqual(
    post.requestBody.content["application/json"].schema.$ref,
    "#/components/schemas/TaskInput",
  );
  strictEqual(doc.components.schemas.TaskInput.properties.title.maxLength, 100);
  strictEqual(doc.components.securitySchemes.Bearer.scheme, "bearer");
  strictEqual(doc.components.schemas.Attachment.properties.file.format, "binary");
  const limit = doc.paths["/api/tasks"].get.parameters.find(
    (parameter: { name: string }) => parameter.name === "limit",
  );
  deepStrictEqual(limit.schema, {
    type: "integer",
    minimum: 1,
    maximum: 100,
    default: 20,
  });
  ok(post.responses["201"]);
  ok(post.responses["400"]);
  ok(post.responses["401"]);
  ok(post.security[0].Bearer);
  ok(doc.paths["/api/tasks/{id}"].put.responses["404"]);
  ok(
    doc.paths["/readyz"].get.responses["503"].content["application/json"].schema
      .properties.ready,
  );
  ok((await (await app.request("/docs")).text()).includes("/openapi.json"));
});
