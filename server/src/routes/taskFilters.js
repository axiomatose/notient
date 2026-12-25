/**
 * Component: Saved task filters API
 * Documentation: documentation/frontend/pages/tasks/tasks.md
 *
 * A filter is a name and what its tasks have in common, kept in words that stay true ("week", not a date). The app turns
 * those into its own days and asks GET /tasks/find.
 */
import { Router } from "express";
import { z } from "zod";
import { HttpError } from "../errors.js";

const filterSchema = z.object({
  name: z.string().trim().min(1).max(80),
  query: z.object({
    text: z.string().trim().max(200).default(""),
    tag: z.string().trim().max(100).default(""),
    listId: z.string().trim().max(64).default(""),
    priority: z.number().int().min(0).max(3).default(0),
    flagged: z.boolean().default(false),
    assigned: z.enum(["any", "me", "none"]).default("any"),
    due: z.enum(["any", "overdue", "today", "week", "month", "none"]).default("any"),
  }),
});
const LIMIT = 50;

export function createTaskFiltersRouter({ repos, requireAuth }) {
  const router = Router();
  router.use(requireAuth);

  const handle = (run) => (req, res, next) => {
    try {
      run(req, res, req.auth.userId);
    } catch (error) {
      next(error instanceof z.ZodError ? new HttpError(400, "That filter is not valid", "invalid_filter") : error);
    }
  };
  const missing = () => new HttpError(404, "Filter not found", "filter_not_found");

  router.get("/", handle((_req, res, userId) => res.json({ filters: repos.taskFilters.list(userId) })));

  router.post("/", handle((req, res, userId) => {
    const input = filterSchema.parse(req.body ?? {});
    if (repos.taskFilters.list(userId).length >= LIMIT) throw new HttpError(400, `You can keep up to ${LIMIT} filters.`, "too_many_filters");
    res.status(201).json({ filter: repos.taskFilters.create({ userId, ...input }) });
  }));

  router.put("/:id", handle((req, res, userId) => {
    const filter = repos.taskFilters.update({ id: req.params.id, userId, ...filterSchema.parse(req.body ?? {}) });
    if (!filter) throw missing();
    res.json({ filter });
  }));

  router.delete("/:id", handle((req, res, userId) => {
    if (!repos.taskFilters.remove(req.params.id, userId)) throw missing();
    res.json({ ok: true });
  }));

  return router;
}
