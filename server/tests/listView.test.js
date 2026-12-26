import { describe, it, expect } from "vitest";
import request from "supertest";
import { createTestContext } from "./helpers/testUtils.js";

describe("a list's view", () => {
  it("is a list, a board or a timeline, and nothing else", async () => {
    const context = await createTestContext();
    try {
      const agent = request(context.app);
      const { token } = (await agent.post("/auth/register").send({ email: "view@example.com", password: "Passw0rd!23" })).body;
      const auth = { Authorization: `Bearer ${token}` };
      const { id } = (await agent.post("/task-lists").set(auth).send({ name: "Roof", viewMode: "timeline" })).body.list;
      const view = async () => (await agent.get("/task-lists").set(auth)).body.lists.find((l) => l.id === id).viewMode;
      expect(await view()).toBe("timeline");
      for (const viewMode of ["board", "timeline", "list"]) {
        expect((await agent.patch(`/task-lists/${id}`).set(auth).send({ viewMode })).status).toBe(200);
        expect(await view()).toBe(viewMode);
      }
      expect((await agent.patch(`/task-lists/${id}`).set(auth).send({ viewMode: "map" })).status).toBe(400);
      expect(await view()).toBe("list");
    } finally {
      await context.cleanup();
    }
  });
});
