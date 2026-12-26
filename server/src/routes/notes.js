import { Router } from "express";
import { z } from "zod";
import { nanoid } from "nanoid";
import { ZipArchive } from "archiver";
import { HttpError } from "../errors.js";

const querySchema = z.object({
  includeDeleted: z
    .string()
    .transform((value) => value.toLowerCase() === "true")
    .optional(),
  since: z
    .string()
    .transform((value) => Number(value))
    .pipe(z.number().nonnegative())
    .optional(),
});

const folderSchema = z.union([z.string().max(120), z.null()]).optional();

function normalizeFolder(value) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

const createSchema = z.object({
  id: z.string().trim().min(1).max(64).optional(),
  title: z.string().trim().min(1),
  body: z.string().optional(),
  bodyMarkdown: z.string().optional(),
  isPinned: z.boolean().optional(),
  tags: z.array(z.string().trim()).optional(),
  folder: folderSchema,
});

const updateSchema = z
  .object({
    title: z.string().optional(),
    body: z.string().optional(),
    bodyMarkdown: z.string().optional(),
    isPinned: z.boolean().optional(),
    tags: z.array(z.string().trim()).optional(),
    deletedAt: z.number().nonnegative().nullable().optional(),
    folder: folderSchema,
    // Sent with a change that waited on a device: the texts it may replace. Refused when the note says something else by now.
    baseMarkdown: z.array(z.string()).max(50).optional(),
  })
  .refine(
    ({ baseMarkdown, ...data }) =>
      Object.values(data).some(
        (value) => value !== undefined,
      ),
    {
      message: "No changes provided",
    },
  );

// What can stand between [[ and ]].
const linkTitle = z.string().trim().min(1).max(500).regex(/^[^[\]|\\\n]+$/);
const dailySchema = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d)),
  title: z.string().trim().min(1).max(500),
  bodyMarkdown: z.string().max(200000).default(""),
  folder: folderSchema,
});

// Export: a note as "# Title" plus its body, so the title survives a round trip through import.
const safeName = (value, fallback) => {
  const n = String(value ?? "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "")
    .slice(0, 100);
  return n === "" || n === "." || n === ".." ? fallback : n;
};
const exportText = (note) => {
  const title = String(note.title ?? "").trim();
  const body = String(note.bodyMarkdown ?? "");
  return title === "" ? body : `# ${title}\n\n${body.replace(/^\n+/, "")}`;
};
// A note tagged `vault` hides its secrets in the app; a library or folder export leaves those out unless asked.
const isVault = (note) => Array.isArray(note.tags) && note.tags.includes("vault");
const inFolder = (folder, root) => {
  const f = String(folder ?? "");
  return f === root || f.startsWith(`${root}/`);
};

export function createNotesRouter({ repos, requireAuth }) {
  const router = Router();

  router.use(requireAuth);

  router.get("/", (req, res, next) => {
    try {
      const query = querySchema.parse(req.query ?? {});
      const { userId } = req.auth;

      if (query.since !== undefined) {
        const notes = repos.notes.listSince({
          userId,
          since: query.since,
        });
        res.json({ notes, since: query.since, count: notes.length });
        return;
      }

      const notes = repos.notes.list({
        userId,
        includeDeleted: query.includeDeleted ?? false,
      });
      res.json({ notes, count: notes.length });
    } catch (error) {
      if (error instanceof z.ZodError) {
        next(new HttpError(400, "Invalid query parameters", "invalid_query"));
        return;
      }
      next(error);
    }
  });

  // Export: the library or one folder (with its subfolders) as a zip laid out like the folders, or one note as a file.
  router.get("/export", (req, res, next) => {
    try {
      const { userId } = req.auth;
      const folder = typeof req.query.folder === "string" ? req.query.folder.trim() : "";
      const mine = repos.notes.list({ userId, includeDeleted: false }).filter((n) => n.userId === userId);
      const withVaults = req.query.includeVaults === "1" || req.query.includeVaults === "true";
      const inScope = folder === "" ? mine : mine.filter((n) => inFolder(n.folder, folder));
      const picked = inScope.filter((n) => withVaults || !isVault(n));
      res.setHeader("x-notes-exported", String(picked.length));
      res.setHeader("x-vault-skipped", String(inScope.length - picked.length));
      const label = safeName(folder === "" ? "Notient notes" : folder.split("/").at(-1), "Notient notes");
      res.setHeader("content-type", "application/zip");
      res.setHeader("content-disposition", `attachment; filename="${label}.zip"`);
      const zip = new ZipArchive({ zlib: { level: 6 } });
      zip.on("error", next);
      zip.pipe(res);
      const used = new Set();
      let failed = 0;
      for (const n of picked) {
        try {
          const dir = String(n.folder ?? "")
            .split("/")
            .map((p) => safeName(p, ""))
            .filter((p) => p !== "")
            .join("/");
          const base = `${isVault(n) ? "vault-" : ""}${safeName(n.title, "Untitled")}`;
          let name = `${dir === "" ? "" : `${dir}/`}${base}`;
          for (let k = 2; used.has(name.toLowerCase()); k++) name = `${dir === "" ? "" : `${dir}/`}${base} (${k})`;
          used.add(name.toLowerCase());
          const when = new Date(n.updatedAt);
          zip.append(exportText(n), { name: `${name}.md`, ...(Number.isNaN(when.getTime()) ? {} : { date: when }) });
        } catch (e) {
          failed++;
          console.error("export: skipped a note", n.id, e);
        }
      }
      zip.finalize();
    } catch (error) {
      next(error);
    }
  });

  // The note of a day, made the first time it is asked for. The day is the person's own, so it comes with the request.
  router.post("/daily", (req, res, next) => {
    try {
      const { userId, deviceId } = req.auth;
      const input = dailySchema.parse(req.body ?? {});
      const { note, made } = repos.notes.daily({ userId, deviceId, ...input, folder: normalizeFolder(input.folder) });
      res.status(made ? 201 : 200).json({ note, made });
    } catch (error) {
      next(error instanceof z.ZodError ? new HttpError(400, "That day is not valid", "invalid_body") : error);
    }
  });

  router.post("/rename-links", (req, res, next) => {
    try {
      const { userId, deviceId } = req.auth;
      const input = z.object({ id: z.string().max(64).default(""), from: z.string().trim().min(1).max(500), to: linkTitle }).parse(req.body ?? {});
      const notes = repos.notes.renameLinks({ userId, deviceId, ...input });
      res.json({ changed: notes.length, notes });
    } catch (error) {
      next(error instanceof z.ZodError ? new HttpError(400, "That title cannot be linked to", "invalid_body") : error);
    }
  });

  // Earlier versions: for whoever may change the note.
  const versioned = (req) => {
    const note = repos.notes.editable({ userId: req.auth.userId, id: req.params.id });
    if (!note) throw new HttpError(404, "Note not found", "note_not_found");
    return note;
  };
  const versionOf = (req) => {
    const version = repos.notes.versions.find(versioned(req).id, req.params.versionId);
    if (!version) throw new HttpError(404, "Version not found", "version_not_found");
    return version;
  };
  const answer = (made) => (req, res, next) => {
    try {
      res.json(made(req));
    } catch (error) {
      next(error);
    }
  };
  router.get("/:id/versions", answer((req) => ({ versions: repos.notes.versions.list(versioned(req).id) })));
  router.get("/:id/versions/:versionId", answer((req) => ({ version: versionOf(req) })));
  // The text of now becomes a version first, so this can be undone.
  router.post("/:id/versions/:versionId/restore", answer((req) => {
    const { title, body } = versionOf(req);
    const { userId, deviceId } = req.auth;
    return { note: repos.notes.update({ userId, id: req.params.id, deviceId, data: { title, bodyMarkdown: body, keepVersion: true } }) };
  }));
  // Such as after taking a password out of a note. Its owner's to do.
  router.delete("/:id/versions", answer((req) => {
    const note = versioned(req);
    if (note.userId !== req.auth.userId) throw new HttpError(403, "Only the note's owner can do that", "forbidden");
    return { deleted: repos.notes.versions.clear(note.id) };
  }));

  router.get("/:id/export", (req, res, next) => {
    try {
      const { userId } = req.auth;
      const note = repos.notes.findById({ userId, id: req.params.id });
      if (!note) {
        next(new HttpError(404, "Note not found", "note_not_found"));
        return;
      }
      res.setHeader("content-type", "text/markdown; charset=utf-8");
      res.setHeader("content-disposition", `attachment; filename="${isVault(note) ? "vault-" : ""}${safeName(note.title, "Untitled")}.md"`);
      res.send(exportText(note));
    } catch (error) {
      next(error);
    }
  });

  router.get("/:id", (req, res, next) => {
    try {
      const { userId } = req.auth;
      const note = repos.notes.findById({ userId, id: req.params.id });
      if (!note) {
        next(new HttpError(404, "Note not found", "note_not_found"));
        return;
      }
      res.json({ note });
    } catch (error) {
      next(error);
    }
  });

  router.post("/", (req, res, next) => {
    (async () => {
      const { userId, deviceId } = req.auth;
      const input = await createSchema.parseAsync(req.body ?? {});

      // The same note again, by an app that never got the answer: it stays as it is by now.
      const there = input.id ? repos.notes.findByIdOnly(input.id) : null;
      if (there) {
        if (there.userId !== userId) throw new HttpError(409, "That id is taken", "id_taken");
        res.json({ note: repos.notes.findById({ userId, id: there.id }) });
        return;
      }

      const timestamp = Date.now();
      const data = {
        ...input,
        folder: normalizeFolder(input.folder),
        id: input.id ?? nanoid(),
        createdAt: timestamp,
        updatedAt: timestamp,
        version: 1,
      };

      const note = repos.notes.create({
        userId,
        deviceId,
        data,
      });

      res.status(201).json({ note });
    })().catch((error) => {
      if (error instanceof z.ZodError) {
        console.error("Notes POST validation error:", JSON.stringify(error.format(), null, 2));
        next(new HttpError(400, `Invalid request body: ${JSON.stringify(error.format())}`, "invalid_body"));
        return;
      }
      next(error);
    });
  });

  router.patch("/:id", (req, res, next) => {
    (async () => {
      const { userId, deviceId } = req.auth;
      const { baseMarkdown, ...input } = await updateSchema.parseAsync(req.body ?? {});

      if (baseMarkdown !== undefined && input.bodyMarkdown !== undefined) {
        const now = repos.notes.editable({ userId, id: req.params.id }) && repos.notes.findByIdOnly(req.params.id);
        if (now && !baseMarkdown.includes(now.bodyMarkdown) && now.bodyMarkdown !== input.bodyMarkdown) {
          throw new HttpError(409, "The note was changed elsewhere", "note_changed");
        }
      }

      const note = repos.notes.update({
        userId,
        id: req.params.id,
        deviceId,
        data: {
          ...input,
          folder: input.folder === undefined ? undefined : normalizeFolder(input.folder),
          updatedAt: input.deletedAt !== undefined ? Date.now() : undefined,
        },
      });

      if (!note) {
        throw new HttpError(404, "Note not found", "note_not_found");
      }

      res.json({ note });
    })().catch((error) => {
      if (error instanceof HttpError) {
        next(error);
        return;
      }
      if (error instanceof z.ZodError) {
        console.error("Notes PATCH validation error:", JSON.stringify(error.format(), null, 2));
        next(new HttpError(400, `Invalid request body: ${JSON.stringify(error.format())}`, "invalid_body"));
        return;
      }
      next(error);
    });
  });

  router.delete("/:id", (req, res, next) => {
    try {
      const { userId } = req.auth;
      const success = repos.notes.deletePermanently({
        userId,
        id: req.params.id,
      });

      if (!success) {
        throw new HttpError(404, "Note not found", "note_not_found");
      }

      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  return router;
}
