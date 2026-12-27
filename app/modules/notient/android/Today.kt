/// Component: the Today widget on Android's home screen, and ticking a task off there
/// Documentation: documentation/frontend/widgets.md
///
/// Its receiver is named in the app's manifest by build-android.mjs, which also adds what it is drawn with (scripts/android-widget).
/// Exact's build knows neither, so there is no `R` class: a drawing is found by its name.
package exact.local.notient

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.text.format.DateFormat
import android.view.View
import android.widget.RemoteViews
import java.io.File
import java.security.MessageDigest
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.Date
import org.json.JSONArray
import org.json.JSONObject

private const val FINISH = "cc.notient.FINISH"

class TodayWidget : AppWidgetProvider() {
    override fun onUpdate(app: Context, widgets: AppWidgetManager, ids: IntArray) = later(app) {
        Today.draw(app)
        Today.load(app)
    }

    override fun onAppWidgetOptionsChanged(app: Context, widgets: AppWidgetManager, id: Int, options: Bundle) = later(app) { Today.draw(app) }

    override fun onReceive(app: Context, intent: Intent) {
        val task = intent.data?.schemeSpecificPart
        if (intent.action == FINISH && task != null) later(app) { Today.finish(app, task) } else super.onReceive(app, intent)
    }

    /** Off the main thread; the system keeps the app awake until it is done. */
    private fun later(context: Context, work: () -> Unit) {
        val app = context.applicationContext
        val done = goAsync()
        threads.execute {
            try {
                runCatching(work)
            } finally {
                done?.finish()
            }
        }
    }
}

internal object Today {
    private class Task(val row: JSONObject) {
        val id: String = row.getString("id")
        val title: String = row.getString("title")
        val due: Instant? = moment("dueAt")
        val start: Instant? = moment("startAt")
        val clock: Instant? = if (row.optBoolean("dueHasTime", true)) due else null

        private fun moment(name: String) = if (row.isNull(name)) null else Instant.ofEpochMilli(row.getLong(name))
        fun text(name: String): String = if (row.isNull(name)) "" else row.optString(name)
    }

    private fun day(at: Instant?): LocalDate? = at?.atZone(ZoneId.systemDefault())?.toLocalDate()

    /** The app's own rule (loadDue in sources.ts): overdue ones, then what is due or starts today. */
    private fun on(today: LocalDate, tasks: List<Task>): List<Task> {
        val late = tasks.filter { day(it.due)?.isBefore(today) == true }
        return late + tasks.filter { it !in late && (day(it.due) == today || day(it.start) == today) }
    }

    // --- The last answer, and whose it is: another login never sees it.

    private fun file(app: Context) = File(app.noBackupFilesDir, "today.json")

    private fun owner(app: Context): String? {
        val login = Kept.read(app, "login")
        val token = login["token"].orEmpty()
        if (token.isEmpty()) return null
        return MessageDigest.getInstance("SHA-256").digest("${login["server"]} $token".toByteArray()).joinToString("") { "%02x".format(it) }
    }

    private fun kept(app: Context): JSONArray? = runCatching {
        JSONObject(file(app).readText()).takeIf { it.getString("owner") == owner(app) }?.getJSONArray("tasks")
    }.getOrNull()

    @Synchronized private fun keep(app: Context, tasks: JSONArray, owner: String) {
        // Whoever signed out while the answer was on its way leaves nothing behind.
        if (owner == owner(app)) replace(file(app), JSONObject().put("owner", owner).put("tasks", tasks).toString().toByteArray())
    }

    private fun rows(tasks: JSONArray): List<JSONObject> = (0 until tasks.length()).map { tasks.getJSONObject(it) }

    // --- The server

    private fun ask(app: Context, method: String, path: String, body: String? = null): HttpReply =
        send(ask(app, Kept.read(app, "login")["server"].orEmpty(), path, method, body?.toByteArray(), "application/json", 8_000))

    /** Asks for today's tasks and shows them; without an answer, the last ones stay. */
    fun load(app: Context) {
        val owner = owner(app) ?: return draw(app)
        // Tomorrow's too: the widget turns to them after midnight, with or without a connection.
        val before = LocalDate.now().plusDays(2).atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli()
        val got = ask(app, "GET", "/tasks/due?before=$before&starts=1")
        val tasks = runCatching { JSONObject(got.body).getJSONArray("tasks") }.getOrNull()
        if (got.status == 200.0 && tasks != null) keep(app, tasks, owner)
        draw(app, signedOut = got.status == 401.0)
    }

    /**
     * Ticks a task off as the app does: into its list's Done section, and a repeating one only once for each date. Without an
     * answer the task stays as it was.
     */
    fun finish(app: Context, id: String) {
        val owner = owner(app) ?: return draw(app)
        val tasks = rows(kept(app) ?: return draw(app))
        val task = tasks.firstOrNull { it.optString("id") == id } ?: return draw(app)
        draw(app, ticked = id)
        val offset = ZoneId.systemDefault().rules.getOffset(Instant.now()).totalSeconds / 60
        val body = JSONObject().put("isDone", true).put("utcOffset", offset).put("doneFor", if (task.isNull("dueAt")) JSONObject.NULL else task.getLong("dueAt"))
        if (task.isNull("parentId") && !task.isNull("doneSectionId")) body.put("sectionId", task.getString("doneSectionId"))
        val got = ask(app, "PATCH", "/tasks/${Uri.encode(id)}", body.toString())
        forgetReads()
        if (got.status == 200.0 || got.status == 404.0) {
            keep(app, JSONArray(tasks.filter { it !== task }), owner)
            load(app)
        } else draw(app)
    }

    // --- From the app

    /** The widgets placed; none on a device that knows no widgets, which has no manager for them either. */
    private fun ids(app: Context): IntArray =
        runCatching { AppWidgetManager.getInstance(app).getAppWidgetIds(ComponentName(app, TodayWidget::class.java)) }.getOrDefault(IntArray(0))

    /** Everything the app asks the server for passes here; it is not kept waiting. */
    fun heard(app: Context, method: String, path: String, got: HttpReply) {
        if (got.status !in 200.0..299.0 || listOf("/tasks", "/task-lists", "/task-sections", "/sync").none { path.startsWith(it) }) return
        val read = method == "GET"
        if (read && !path.startsWith("/tasks/due?") || ids(app).isEmpty()) return
        val owner = owner(app) ?: return
        threads.execute {
            runCatching {
                if (!read) return@execute load(app)
                keep(app, JSONObject(got.body).getJSONArray("tasks"), owner)
                draw(app)
            }
        }
    }

    fun forget(app: Context) {
        synchronized(this) { file(app).delete() }
        if (ids(app).isNotEmpty()) threads.execute { runCatching { load(app) } }
    }

    // --- Drawing

    private fun res(app: Context, kind: String, name: String) = app.resources.getIdentifier(name, kind, app.packageName)

    private fun open(app: Context, path: String): PendingIntent {
        val page = Intent(Intent.ACTION_VIEW, Uri.parse("https://notient.invalid$path"))
            .setComponent(app.packageManager.getLaunchIntentForPackage(app.packageName)?.component)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        return PendingIntent.getActivity(app, 0, page, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun tick(app: Context, id: String): PendingIntent {
        val intent = Intent(FINISH, Uri.fromParts("task", id, null), app, TodayWidget::class.java)
        return PendingIntent.getBroadcast(app, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    @Synchronized fun draw(app: Context, signedOut: Boolean = false, ticked: String = "") {
        val placed = ids(app)
        if (placed.isEmpty()) return
        val widgets = AppWidgetManager.getInstance(app)
        val tasks = kept(app)?.let { all -> rows(all).map { Task(it) } }
        val today = LocalDate.now()
        val shown = on(today, tasks.orEmpty())
        val away = signedOut || owner(app) == null
        val upright = app.resources.configuration.orientation == Configuration.ORIENTATION_PORTRAIT
        for (id in placed) {
            val views = RemoteViews(app.packageName, res(app, "layout", "today"))
            val size = widgets.getAppWidgetOptions(id)
            val high = size.getInt(if (upright) AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT else AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 110)
            val room = ((high - 58) / 40).coerceIn(1, 20)
            val left = if (away) 0 else shown.size
            views.setTextViewText(res(app, "id", "today_head"), if (left == 0) "Today" else "Today  $left")
            views.setOnClickPendingIntent(android.R.id.background, open(app, if (away) "/" else "/due"))
            views.setOnClickPendingIntent(res(app, "id", "today_new"), open(app, if (away) "/" else "/new-task"))
            views.setViewVisibility(res(app, "id", "today_words"), if (left == 0) View.VISIBLE else View.GONE)
            views.setViewVisibility(res(app, "id", "today_rows"), if (left == 0) View.GONE else View.VISIBLE)
            val next = on(today.plusDays(1), tasks.orEmpty()).size
            views.setTextViewText(
                res(app, "id", "today_words"),
                if (away) "Open Notient to sign in" else if (tasks == null) "No connection yet" else if (next == 0) "Nothing due today" else "Nothing due today\nTomorrow: $next",
            )
            views.removeAllViews(res(app, "id", "today_rows"))
            if (left > 0) for (task in shown.take(room)) views.addView(res(app, "id", "today_rows"), row(app, task, today, task.id == ticked))
            widgets.updateAppWidget(id, views)
        }
    }

    private fun row(app: Context, task: Task, today: LocalDate, ticked: Boolean): RemoteViews {
        val row = RemoteViews(app.packageName, res(app, "layout", "today_row"))
        val circle = res(app, "id", "today_tick")
        val late = (task.clock ?: day(task.due)?.plusDays(1)?.atStartOfDay(ZoneId.systemDefault())?.toInstant())?.isAfter(Instant.now()) == false
        val at = if (day(task.due)?.isBefore(today) == true) DateFormat.format("MMM d", Date.from(task.due)) else if (task.clock != null && day(task.due) == today) DateFormat.getTimeFormat(app).format(Date.from(task.clock)) else ""
        row.setImageViewResource(circle, res(app, "drawable", if (ticked) "today_done" else "today_open"))
        // As the app: a list without a colour is blue.
        row.setInt(circle, "setColorFilter", runCatching { Color.parseColor(task.text("listColor")) }.getOrDefault(Color.parseColor("#007AFF")))
        row.setContentDescription(circle, "Check off ${task.title}")
        row.setTextViewText(res(app, "id", "today_title"), task.title)
        row.setTextViewText(res(app, "id", "today_when"), at)
        if (late) row.setTextColor(res(app, "id", "today_when"), app.getColor(res(app, "color", "today_late")))
        row.setOnClickPendingIntent(circle, tick(app, task.id))
        // A subtask is on its parent's page.
        row.setOnClickPendingIntent(res(app, "id", "today_open"), open(app, "/task-in/${Uri.encode(task.text("listId"))}/${Uri.encode(task.text("parentId").ifEmpty { task.id })}"))
        return row
    }
}
