import { describe, it, expect } from "vitest";
import request from "supertest";
import { createTestContext } from "./helpers/testUtils.js";

// Files shared to Notient from another app (documentation/frontend/sharing.md).
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const ID = "11111111-2222-4333-8444-555555555555";

async function withPeople(run) {
  const context = await createTestContext();
  try {
    const agent = request(context.app);
    const join = async (email) => {
      const { token } = (await agent.post("/auth/register").send({ email, password: "Passw0rd!23" })).body;
      return (id, name, bytes, type = "application/octet-stream") =>
        agent.put(`/uploads/files/${id}?name=${encodeURIComponent(name)}`).set({ Authorization: `Bearer ${token}`, "Content-Type": type }).send(bytes);
    };
    const get = (url) => agent.get(new URL(url).pathname).buffer(true);
    await run(await join("one@example.com"), await join("two@example.com"), get, agent);
  } finally {
    await context.cleanup();
  }
}

describe("shared files", () => {
  it("keep a picture as one, whatever it is called", () =>
    withPeople(async (me, _other, get) => {
      const sent = await me(ID, "Été à la mer.html", PNG);
      expect(sent.status).toBe(200);
      expect(sent.body.file).toMatchObject({ image: true, size: PNG.length });
      expect(sent.body.file.url).toMatch(/\/Ete-a-la-mer\.png$/);
      const got = await get(sent.body.file.url);
      expect(got.headers["content-type"]).toBe("image/png");
      expect(got.headers["content-disposition"]).toBeUndefined();
    }));

  it("have one address when sent twice, and another for somebody else", () =>
    withPeople(async (me, other, get) => {
      const first = (await me(ID, "a.txt", "mine")).body.file.url;
      expect((await me(ID, "a.txt", "mine")).body.file.url).toBe(first);
      expect((await other(ID, "a.txt", "theirs")).body.file.url).not.toBe(first);
      expect((await get(first)).text).toBe("mine");
    }));

  it("are saved, not opened, when they are no picture", () =>
    withPeople(async (me, _other, get) => {
      for (const name of ["page.html", "drawing.svg", "photo.png.html", "noend"]) {
        const { file } = (await me(ID, name, "<script>alert(1)</script>", "text/html")).body;
        expect(file.image).toBe(false);
        const got = await get(file.url);
        expect(got.headers["content-disposition"]).toContain("attachment");
        expect(got.headers["x-content-type-options"]).toBe("nosniff");
      }
      // Called a picture, but none: a browser is told not to guess.
      const fake = (await me(ID, "fake.png", "<script>1</script>")).body.file;
      expect(fake.image).toBe(false);
      expect((await get(fake.url)).headers["x-content-type-options"]).toBe("nosniff");
    }));

  it("take JSON as the file it is", () =>
    withPeople(async (me, _other, get) => {
      const { file } = (await me(ID, "data.json", '{"a":1}')).body;
      expect((await get(file.url)).text).toBe('{"a":1}');
    }));

  it("refuse a bad id, nothing, too much and nobody", () =>
    withPeople(async (me, _other, _get, agent) => {
      expect((await me("short", "a.txt", "x")).status).toBe(400);
      expect((await me("..%2F..%2F..%2Fetc%2Fpasswd-xx", "a.txt", "x")).status).toBe(400);
      expect((await me(ID, "a.txt", "")).status).toBe(400);
      expect((await me(ID, "a.bin", Buffer.alloc(25 * 1024 * 1024 + 1))).status).toBe(413);
      expect((await agent.put(`/uploads/files/${ID}?name=a`).set("Content-Type", "application/octet-stream").send("x")).status).toBe(401);
    }));
});
