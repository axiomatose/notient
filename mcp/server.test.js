import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildServer } from "./server.js";
import { VaultGate } from "./lib.js";

/** The tools over a stand-in for the API: `answers` is {"GET /path": body}. */
async function connect(answers) {
  const asked = [];
  const api = {
    request: async (method, path, { query, body } = {}) => {
      asked.push({ method, path, query, body });
      const answer = answers[`${method} ${path}`];
      if (answer === undefined) throw new Error(`${method} ${path} -> 404`);
      return answer;
    },
  };
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildServer(api, new VaultGate()).connect(a);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(b);
  const call = async (name, args = {}) => {
    const { content, isError } = await client.callTool({ name, arguments: args });
    return { text: content[0].text, isError: isError === true };
  };
  return { asked, call };
}

const task = { id: "t1", title: "Fix it", listId: "l1", sectionId: "s1", isDone: false };
const board = { sections: [{ id: "s1", name: "In Progress" }, { id: "s2", name: "Done" }], tasks: [task], subtasks: [], members: [] };

test("my_work gives what is assigned, with its board and issue", async () => {
  const { call } = await connect({ "GET /tasks/mine": { tasks: [{ ...task, listName: "Board", issueNumber: 7, url: "https://x/7", pulls: [], blockedBy: [] }] } });
  const [row] = JSON.parse((await call("my_work")).text);
  assert.deepEqual([row.title, row.list, row.issue], ["Fix it", "Board", { number: 7, url: "https://x/7" }]);
});

test("lists shared with the account are listed too", async () => {
  const { call } = await connect({
    "GET /task-lists": { lists: [{ id: "a", name: "Mine" }] },
    "GET /task-list-shares/shared-with-me": { lists: [{ id: "b", name: "Shared", view_mode: "board", permission: "edit", sharedByEmail: "x@example.com" }] },
    "GET /tasklist-folders": { folders: [] },
  });
  const { lists } = JSON.parse((await call("list_task_lists")).text);
  assert.deepEqual(lists.map((l) => [l.name, l.access, l.view]), [["Mine", "owner", undefined], ["Shared", "edit", "board"]]);
});

test("move_task finds a column by name, finishes in Done, and names the columns when there is none", async () => {
  const { call, asked } = await connect({ "GET /tasks/board": board, "PATCH /tasks/t1": { task } });
  await call("move_task", { listId: "l1", id: "t1", column: "done " });
  assert.deepEqual(asked.at(-1).body, { sectionId: "s2", isDone: true });
  const wrong = await call("move_task", { listId: "l1", id: "t1", column: "Review" });
  assert.ok(wrong.isError && wrong.text.includes("In Progress, Done"));
});

test("get_task has the thread, and says when the task is not there", async () => {
  const { call } = await connect({
    "GET /tasks/board": board,
    "GET /tasks/t1/notes": { notes: [{ body: "Do this", createdAt: 0, author: { name: "Sam" } }] },
    "GET /tasks/t2/notes": { notes: [] },
  });
  const got = JSON.parse((await call("get_task", { listId: "l1", id: "t1" })).text);
  assert.deepEqual([got.task.column, got.comments[0].by, got.comments[0].text], ["In Progress", "Sam", "Do this"]);
  assert.ok((await call("get_task", { listId: "l1", id: "t2" })).isError);
});
