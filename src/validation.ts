// Huriye Kayadelen, 2200005795
import { z } from "@hono/zod-openapi";
import type { MiddlewareHandler } from "hono";
import type { Env } from "./auth.ts";
import { taskPriorities, taskStatuses } from "./schema.ts";

export const credentials = z.strictObject({
  email: z.email().transform((email) => email.toLowerCase()),
  password: z.string().min(8).refine(
    (value) => new TextEncoder().encode(value).length <= 72,
    { message: "Password must fit within 72 UTF-8 bytes" },
  ),
});

export const taskInput = z.strictObject({
  estimateMinutes: z.number().int().min(1).max(1440).nullable().default(null),
  title: z.string().trim().min(1).max(100),
  status: z.enum(taskStatuses).default("todo"),
  priority: z.enum(taskPriorities).default("medium"),
});

export const positiveInteger = z.string().regex(/^\d+$/, "Expected a positive integer")
  .transform(Number).pipe(z.int().min(1));

const defaultPage = 1;
const defaultLimit = 20;
const maxLimit = 100;
export const listQuery = z.strictObject({
  page: positiveInteger.default(defaultPage).openapi({
    type: "integer",
    minimum: 1,
    default: defaultPage,
  }),
  limit: positiveInteger.pipe(z.int().max(maxLimit)).default(defaultLimit).openapi({
    type: "integer",
    minimum: 1,
    maximum: maxLimit,
    default: defaultLimit,
  }),
  status: z.enum(taskStatuses).optional(),
});

export const websocketQuery = z.strictObject({ token: z.string().min(1) });
export const fileField = z.instanceof(File);

const emptyQuery = z.strictObject({});
export const noQuery: MiddlewareHandler<Env> = async (c, next) => {
  const parsed = emptyQuery.safeParse(c.req.queries());
  if (!parsed.success) {
    return c.json({ error: "validation failed", issues: parsed.error.issues }, 400);
  }
  await next();
};
