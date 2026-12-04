import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { nanoid } from "nanoid";
import { createTestContext } from "./helpers/testUtils.js";

describe("public share links", () => {
  let context;
  let agent;

  beforeEach(async () => {
    context = await createTestContext();
    agent = request(context.app);
  });

  afterEach(() => context.cleanup());

  it("points a note's link at the server's own address and the app's public viewer", async () => {
    const reg = await agent.post("/auth/register").send({ email: `link-${nanoid(6)}@example.com`, password: "Passw0rd!23", deviceName: "test" });
    const auth = { Authorization: `Bearer ${reg.body.token}` };
    const note = await agent.post("/notes").set(auth).send({ title: "Trip plan", body: "Pack" });

    const res = await agent.post("/shareable-links").set(auth).send({ resourceType: "note", resourceId: note.body.note.id });

    expect(res.status).toBe(201);
    expect(res.body.url).toBe(`${context.config.publicUrl}/public/${res.body.link.slug}`);
    const open = await agent.get(`/public/notes/${res.body.link.slug}`);
    expect(open.status).toBe(200);
  });
});
