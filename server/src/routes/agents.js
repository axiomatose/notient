/**
 * Component: AI agents routes
 * Documentation: documentation/backend/services/agents.md
 *
 * GET /agents; POST /agents {name, app, listIds} -> {agent, key, setup}; PATCH /agents/:id {name?, listIds?}; POST /agents/:id/key
 * -> {agent, key, setup}; DELETE /agents/:id. A person's own agents, on boards they own.
 */
import { Router } from "express";
import { z } from "zod";
import { HttpError } from "../errors.js";
import { setupFor } from "../agents/setup.js";

const APPS = ["claude", "claude-code", "codex", "zcode", "other"];
const COLORS = ["#AF52DE", "#5856D6", "#FF9500", "#34C759", "#FF2D55", "#00C7BE"];
const name = z.string().trim().min(1).max(60);
const listIds = z.array(z.string().trim().min(1)).max(200);

export function createAgentsRouter({ repos, requireAuth, liveHub = null, config }) {
  const router = Router();
  router.use(requireAuth);
  const handle = (fn) => async (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      await fn(req, res);
    } catch (error) {
      next(error instanceof z.ZodError ? new HttpError(400, "Invalid request body", "invalid_body") : error);
    }
  };
  const url = `${config.publicUrl.replace(/\/$/, "")}/mcp`;
  function own(req) {
    const agent = repos.agents.find(req.params.id);
    if (!agent || agent.ownerId !== req.auth.userId) throw new HttpError(404, "Agent not found", "agent_not_found");
    return agent;
  }

  /** The agent is on exactly these of the owner's boards; it leaves the tasks of one it is taken off. */
  function setBoards(agent, ownerId, wanted) {
    for (const id of wanted) {
      const list = repos.taskLists.findByIdOnly(id);
      if (!list || list.deletedAt || list.userId !== ownerId) throw new HttpError(404, "Task list not found", "task_list_not_found");
    }
    for (const id of agent.listIds.filter((x) => !wanted.includes(x))) {
      const share = repos.taskListShares.findByListAndUser(id, agent.id);
      repos.agents.unassign(agent.id, id);
      if (share) repos.taskListShares.delete(share.id);
      liveHub?.listChanged(id, ownerId);
    }
    for (const id of new Set(wanted.filter((x) => !agent.listIds.includes(x)))) {
      repos.taskListShares.create({ listId: id, sharedByUserId: ownerId, sharedWithUserId: agent.id, permission: "edit" });
    }
  }

  router.get("/", handle((req, res) => {
    res.json({ url, agents: repos.agents.list(req.auth.userId) });
  }));

  router.post("/", handle((req, res) => {
    const input = z.object({ name, app: z.enum(APPS), listIds: listIds.default([]) }).parse(req.body ?? {});
    const before = repos.agents.list(req.auth.userId);
    if (before.length >= 20) throw new HttpError(409, "That is as many agents as one person can have. Remove one first.", "too_many_agents");
    const made = repos.agents.create({ ownerId: req.auth.userId, name: input.name, app: input.app, color: COLORS[before.length % COLORS.length] });
    try {
      setBoards(made.agent, req.auth.userId, input.listIds);
    } catch (error) {
      repos.agents.remove(made.agent.id);
      throw error;
    }
    res.status(201).json({ url, agent: repos.agents.find(made.agent.id), key: made.key, setup: setupFor({ app: input.app, url, key: made.key }) });
  }));

  router.patch("/:id", handle((req, res) => {
    const agent = own(req);
    const input = z.object({ name: name.optional(), listIds: listIds.optional() }).parse(req.body ?? {});
    if (input.listIds) setBoards(agent, req.auth.userId, input.listIds);
    if (input.name) repos.agents.rename(agent.id, input.name);
    res.json({ agent: repos.agents.find(agent.id) });
  }));

  router.post("/:id/key", handle((req, res) => {
    const { id, app } = own(req);
    const key = repos.agents.rekey(id);
    res.json({ url, agent: repos.agents.find(id), key, setup: setupFor({ app, url, key }) });
  }));

  router.delete("/:id", handle((req, res) => {
    const agent = own(req);
    repos.agents.remove(agent.id);
    for (const id of agent.listIds) liveHub?.listChanged(id, req.auth.userId);
    res.json({ ok: true });
  }));

  return router;
}
