import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { nanoid } from "nanoid";
import { createTestContext } from "./helpers/testUtils.js";

describe("markdown import", () => {
  let context;
  let agent;

  beforeEach(async () => {
    context = await createTestContext();
    agent = request(context.app);
  });

  afterEach(() => context.cleanup());

  it("takes the whole first heading as the title and leaves the rest as the body", async () => {
    const reg = await agent.post("/auth/register").send({ email: `imp-${nanoid(6)}@example.com`, password: "Passw0rd!23", deviceName: "test" });
    const auth = { Authorization: `Bearer ${reg.body.token}` };

    const res = await agent.post("/notes/import").set(auth).attach("file", Buffer.from("# Trip plan\n\nPack"), "trip.md");

    expect(res.status).toBe(200);
    const notes = (await agent.get("/notes").set(auth)).body.notes;
    const note = notes.find((n) => n.title === "Trip plan");
    expect(note?.bodyMarkdown ?? note?.body).toBe("Pack");
  });
});
