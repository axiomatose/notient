/// Component: what was shared to Notient from another app, until the server has it (Android)
/// Documentation: documentation/frontend/sharing.md
///
/// As apple/Inbox.swift, but the sheet (ShareActivity.kt) runs in the app's own process here: one send at a time is enough.
package exact.local.notient

import android.content.Context
import android.net.Uri
import exact.android.ExactModuleContext
import java.io.File
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

internal object Inbox {
    enum class Outcome { SENT, WAITS, REFUSED }

    private fun folder(app: Context) = File(app.noBackupFilesDir, "inbox").apply { mkdirs() }

    private fun home(app: Context, id: String): File = File(folder(app), UUID.fromString(id).toString())

    fun keepPlaces(app: Context, json: String): Boolean = runCatching {
        JSONObject(json)
        replace(File(folder(app), "places.json"), json.toByteArray())
    }.isSuccess

    fun places(app: Context): JSONObject? = runCatching { JSONObject(File(folder(app), "places.json").readText()) }.getOrNull()

    fun forget(app: Context) {
        File(folder(app), "places.json").delete()
    }

    /** An empty folder to put files in; `add` makes a share of it. What was left by a sheet that was cut off goes after a day. */
    fun start(app: Context): File {
        folder(app).listFiles { f -> f.name.startsWith("new-") && f.lastModified() < System.currentTimeMillis() - 86_400_000 }?.forEach { it.deleteRecursively() }
        return File(folder(app), "new-" + UUID.randomUUID()).apply { mkdirs() }
    }

    fun add(app: Context, making: File, item: JSONObject) {
        File(making, "item.json").writeText(item.toString())
        check(making.renameTo(home(app, item.getString("id")))) { "the share could not be kept" }
    }

    fun item(app: Context, id: String): JSONObject? = runCatching { JSONObject(File(home(app, id), "item.json").readText()) }.getOrNull()

    private fun write(app: Context, item: JSONObject) = replace(File(home(app, item.getString("id")), "item.json"), item.toString().toByteArray())

    @Synchronized fun drop(app: Context, id: String) {
        home(app, id).deleteRecursively()
    }

    @Synchronized fun again(app: Context, id: String) {
        val item = item(app, id) ?: return
        write(app, item.put("error", "").put("tries", 0))
    }

    /** This person's shares, oldest first. Another account's stay where they are until it signs in again. */
    fun items(app: Context, server: String, email: String): List<JSONObject> =
        folder(app).list().orEmpty().filter { it.length == 36 }.mapNotNull { item(app, it) }
            .filter { it.optString("server") == server && it.optString("email") == email }.sortedBy { it.optLong("made") }

    private class Answer(val status: Int, val body: JSONObject) {
        val good get() = status in 200..299

        /** No answer of Notient's own: nothing there, a proxy whose server is away, or the page of a Wi-Fi that wants a login. */
        val away get() = status == 0 || status == 401 || status == 429 || (status in 502..504 && !body.has("error")) || (good && body.length() == 0)
    }

    /** Sends one share, step by step, and keeps how far it got. `error` in the item says why it was refused. */
    @Synchronized fun send(app: Context, id: String): Outcome {
        val item = item(app, id) ?: return Outcome.SENT
        if (item.optString("error").isNotEmpty()) return Outcome.REFUSED
        val login = Kept.read(app, "login")
        if (login["server"] != item.getString("server") || login["token"].isNullOrEmpty()) return Outcome.WAITS

        fun ask(method: String, path: String, body: ByteArray? = null, type: String = "application/json"): Answer {
            val got = send(ask(app, item.getString("server"), path, method, body, type, 20_000))
            return Answer(got.status.toInt(), runCatching { JSONObject(got.body) }.getOrDefault(JSONObject()))
        }

        /** What becomes of the share after an answer that was not a good one. */
        fun failed(answer: Answer, words: String? = null): Outcome {
            if (answer.away) return Outcome.WAITS
            val tries = item.optInt("tries") + 1
            item.put("tries", tries)
            if (answer.status < 500 || tries >= 5) {
                val said = answer.body.optString("message").takeIf { answer.status < 500 && it.length in 1..119 }
                item.put("error", words ?: said ?: "The server had a problem.")
            }
            write(app, item)
            return if (item.optString("error").isEmpty()) Outcome.WAITS else Outcome.REFUSED
        }

        fun sent(): Outcome {
            home(app, id).deleteRecursively()
            forgetReads()
            return Outcome.SENT
        }

        val files = item.getJSONArray("files")
        val shown = ArrayList<String>()
        for (i in 0 until files.length()) {
            val file = files.getJSONObject(i)
            val name = file.getString("name")
            if (file.optString("url").isEmpty()) {
                val held = File(home(app, id), file.getString("id"))
                val bytes = runCatching { held.readBytes() }.getOrNull() ?: return failed(Answer(400, JSONObject()), "“$name” could not be read any more.")
                val answer = ask("PUT", "/uploads/files/${file.getString("id")}?name=${Uri.encode(name)}", bytes, "application/octet-stream")
                val got = answer.body.optJSONObject("file")
                if (!answer.good || got == null) {
                    return failed(
                        answer,
                        when (answer.status) {
                            404 -> "Update your Notient server: this version takes no shared files."
                            413 -> "“$name” is larger than 25 MB."
                            else -> null
                        },
                    )
                }
                file.put("url", got.getString("url")).put("image", got.optBoolean("image"))
                write(app, item)
                held.delete()
            }
            shown += (if (file.optBoolean("image")) "!" else "") + "[${plain(name)}](${file.getString("url")})"
        }
        val text = (listOf(item.optString("text")) + shown).filter { it.isNotEmpty() }.joinToString("\n\n")

        if (item.getString("kind") == "add") {
            val path = "/notes/" + Uri.encode(item.getString("target"))
            var gone = false
            for (turn in 0 until 4) {
                val there = ask("GET", path)
                gone = there.status == 404 || there.status == 403
                if (gone) break
                val note = there.body.optJSONObject("note")
                if (!there.good || note == null) return failed(there)
                val old = note.optString("bodyMarkdown")
                if (item.optBoolean("out") && old.contains(text)) return sent()
                val body = if (old.isBlank()) text else old.trimEnd() + "\n\n" + text
                write(app, item.put("out", true))
                val answer = ask("PATCH", path, JSONObject().put("bodyMarkdown", body).put("baseMarkdown", JSONArray().put(old)).toString().toByteArray())
                if (answer.good && !answer.away) return sent()
                // It changed in the meantime: read it again.
                if (answer.status == 409) continue
                gone = answer.status == 404 || answer.status == 403
                if (gone) break
                return failed(answer)
            }
            if (!gone) return Outcome.WAITS
            // The note is gone, or not to be changed: what was shared becomes a note of its own.
            write(app, item.put("kind", "note").put("out", false))
        }

        val task = item.getString("kind") == "task"
        val body = JSONObject().put("id", id).put("title", item.getString("title"))
        if (task) {
            body.put("listId", item.getString("target"))
            if (text.isNotEmpty()) body.put("notes", text)
            if (item.optString("link").length in 1..2000) body.put("url", item.getString("link"))
        } else {
            body.put("bodyMarkdown", text)
        }
        val answer = ask("POST", if (task) "/tasks" else "/notes", body.toString().toByteArray())
        if (answer.good && !answer.away) return sent()
        return failed(answer, if (answer.status == 404) "The list is gone, or not shared with you any more." else null)
    }

    /** A name between the brackets of a Markdown link. */
    fun plain(name: String) = name.replace(Regex("[\\[\\]\\\\\\r\\n]"), " ")
}

/** What the share sheet offers, as `{server, email, notes, lists}`. */
suspend fun tellShare(context: ExactModuleContext, places: String): Boolean {
    val app = app(context)
    // Never so. Only Android itself makes the share page and the widget, by build-android.mjs's manifest, which Exact's shrinker
    // does not see: it would take them, or how they are made, out as unused.
    if (places.isEmpty()) onMain {
        ShareActivity::class.java.getDeclaredConstructor().newInstance()
        TodayWidget::class.java.getDeclaredConstructor().newInstance()
        TodayChoice::class.java.getDeclaredConstructor().newInstance()
    }
    return away { Inbox.keepPlaces(app, places) }
}

/** This person's shares the server does not have yet, as `[{id, title, error}]`. */
suspend fun shared(context: ExactModuleContext, server: String, email: String): String {
    val app = app(context)
    return away {
        val rows = JSONArray()
        for (item in Inbox.items(app, origin(server).orEmpty(), email)) {
            rows.put(JSONObject().put("id", item.getString("id")).put("title", item.getString("title")).put("error", item.optString("error")))
        }
        rows.toString()
    }
}

/** Sends them, oldest first, until the server is away; how many it settled. */
suspend fun sendShared(context: ExactModuleContext, server: String, email: String): Double {
    val app = app(context)
    return away {
        var settled = 0.0
        for (item in Inbox.items(app, origin(server).orEmpty(), email)) {
            if (item.optString("error").isNotEmpty()) continue
            if (Inbox.send(app, item.getString("id")) == Inbox.Outcome.WAITS) break
            settled += 1
        }
        settled
    }
}

/** A refused share is sent once more ("again") or given up ("drop"). */
suspend fun settleShared(context: ExactModuleContext, id: String, what: String): Boolean {
    val app = app(context)
    return away {
        if (what == "again") Inbox.again(app, id) else Inbox.drop(app, id)
        true
    }
}
