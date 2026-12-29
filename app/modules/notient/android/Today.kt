/// Component: the widget on Android's home screen (today's tasks, or one list's), choosing what it shows, and ticking a task off there
/// Documentation: documentation/frontend/widgets.md
///
/// Its receiver and the page to choose on are named in the app's manifest by build-android.mjs, which also adds what it is drawn with (scripts/android-widget).
/// Exact's build knows neither, so there is no `R` class: a drawing is found by its name.
package exact.local.notient

import android.app.Activity
import android.app.AlertDialog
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
import android.view.ContextThemeWrapper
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

    override fun onDeleted(app: Context, ids: IntArray) = Today.dropped(app, ids)

    // A restored device gives its widgets new numbers.
    override fun onRestored(app: Context, before: IntArray, after: IntArray) = Today.renumbered(app, before, after)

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

/** Opens when a person changes the widget (hold it, then its settings), and before Android 12 also when they add it. */
class TodayChoice : Activity() {
    private var asked: AlertDialog? = null

    override fun onCreate(saved: Bundle?) {
        super.onCreate(saved)
        val id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        val result = Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)
        setResult(RESULT_CANCELED, result)
        if (id == AppWidgetManager.INVALID_APPWIDGET_ID) return finish()
        val app = applicationContext
        threads.execute {
            val rows = runCatching { Today.choices(app) }.getOrDefault(listOf("" to "Today"))
            main.post {
                if (isDestroyed || isFinishing) return@post
                val look = if (isDark(this)) android.R.style.Theme_DeviceDefault_Dialog_Alert else android.R.style.Theme_DeviceDefault_Light_Dialog_Alert
                asked = AlertDialog.Builder(ContextThemeWrapper(this, look))
                    .setTitle("Show")
                    .setSingleChoiceItems(rows.map { it.second }.toTypedArray(), rows.indexOfFirst { it.first == Today.shown(app, id).first }) { dialog, at ->
                        Today.choose(app, id, rows[at])
                        setResult(RESULT_OK, result)
                        dialog.dismiss()
                    }
                    .setNegativeButton(android.R.string.cancel, null)
                    .setOnDismissListener { finish() }
                    .show()
            }
        }
    }

    override fun onDestroy() {
        asked?.setOnDismissListener(null)
        asked?.dismiss()
        super.onDestroy()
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

    /** `list`: "" is today's tasks, across every list. */
    private fun file(app: Context, list: String) = File(app.noBackupFilesDir, if (list.isEmpty()) "today.json" else "list-${list.filter { it.isLetterOrDigit() || it == '-' || it == '_' }}.json")

    private fun files(app: Context): List<File> = app.noBackupFilesDir.listFiles().orEmpty().filter { it.name == "today.json" || it.name.startsWith("list-") && it.name.endsWith(".json") }

    private fun owner(app: Context): String? {
        val login = Kept.read(app, "login")
        val token = login["token"].orEmpty()
        if (token.isEmpty()) return null
        return MessageDigest.getInstance("SHA-256").digest("${login["server"]} $token".toByteArray()).joinToString("") { "%02x".format(it) }
    }

    private fun kept(app: Context, file: File): JSONArray? = runCatching {
        JSONObject(file.readText()).takeIf { it.getString("owner") == owner(app) }?.getJSONArray("tasks")
    }.getOrNull()

    @Synchronized private fun keep(app: Context, file: File, tasks: JSONArray, owner: String) {
        // Whoever signed out while the answer was on its way leaves nothing behind.
        if (owner == owner(app)) replace(file, JSONObject().put("owner", owner).put("tasks", tasks).toString().toByteArray())
    }

    private fun rows(tasks: JSONArray): List<JSONObject> = (0 until tasks.length()).map { tasks.getJSONObject(it) }

    // --- What each widget shows: a list's id and name, or "" for today's tasks

    private fun choice(app: Context) = app.getSharedPreferences("widgets", Context.MODE_PRIVATE)

    fun shown(app: Context, widget: Int): Pair<String, String> = choice(app).run { getString("$widget", "").orEmpty() to getString("$widget.name", "Today").orEmpty() }

    fun choose(app: Context, widget: Int, what: Pair<String, String>) {
        put(app, widget, what)
        threads.execute { runCatching { draw(app); load(app) } }
    }

    fun dropped(app: Context, widgets: IntArray) = choice(app).edit().apply { widgets.forEach { remove("$it").remove("$it.name") } }.apply()

    fun renumbered(app: Context, before: IntArray, after: IntArray) {
        val was = before.map { shown(app, it) }
        dropped(app, before)
        after.forEachIndexed { i, id -> was.getOrNull(i)?.let { choose(app, id, it) } }
    }

    /** Without an answer, the lists the app last told the share page. */
    fun choices(app: Context): List<Pair<String, String>> {
        val today = listOf("" to "Today")
        if (owner(app) == null) return today
        return today + (lists(app) ?: named(Inbox.places(app)?.optJSONArray("lists") ?: JSONArray()))
    }

    private fun named(lists: JSONArray) = rows(lists).map { it.getString("id") to it.getString("name") }

    private fun lists(app: Context): List<Pair<String, String>>? {
        val got = ask(app, "GET", "/task-lists")
        return if (got.status == 200.0) runCatching { named(JSONObject(got.body).getJSONArray("lists")) }.getOrNull() else null
    }

    /** A list that is gone, or another person's, gives way to today's tasks; a renamed one gets its new name. */
    private fun settle(app: Context) {
        val chosen = ids(app).associateWith { shown(app, it) }.filterValues { it.first.isNotEmpty() }
        val lists = (if (chosen.isEmpty()) null else lists(app)) ?: return
        for ((widget, was) in chosen) {
            val now = lists.firstOrNull { it.first == was.first } ?: ("" to "Today")
            if (now != was) put(app, widget, now)
        }
    }

    private fun put(app: Context, widget: Int, what: Pair<String, String>) = choice(app).edit().putString("$widget", what.first).putString("$widget.name", what.second).apply()

    // --- The server

    private fun ask(app: Context, method: String, path: String, body: String? = null): HttpReply =
        send(ask(app, Kept.read(app, "login")["server"].orEmpty(), path, method, body?.toByteArray(), "application/json", 8_000))

    /** Asks for what the widgets show and shows it; without an answer, the last ones stay. */
    fun load(app: Context) {
        val owner = owner(app) ?: return draw(app)
        settle(app)
        val status = ids(app).map { shown(app, it).first }.distinct().map { load(app, it, owner) }
        draw(app, signedOut = 401.0 in status)
    }

    private fun load(app: Context, list: String, owner: String): Double {
        // Tomorrow's too: the widget turns to them after midnight, with or without a connection.
        val before = LocalDate.now().plusDays(2).atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli()
        val got = ask(app, "GET", if (list.isEmpty()) "/tasks/due?before=$before&starts=1" else "/tasks/find?listId=${Uri.encode(list)}")
        val tasks = runCatching { JSONObject(got.body).getJSONArray("tasks") }.getOrNull()
        // A list's subtasks are on their parents' pages, as in the app.
        if (got.status == 200.0 && tasks != null) keep(app, file(app, list), if (list.isEmpty()) tasks else JSONArray(rows(tasks).filter { it.isNull("parentId") }), owner)
        return got.status
    }

    /**
     * Ticks a task off as the app does: into its list's Done section, and a repeating one only once for each date. Without an
     * answer the task stays as it was.
     */
    fun finish(app: Context, id: String) {
        val owner = owner(app) ?: return draw(app)
        val task = files(app).firstNotNullOfOrNull { file -> kept(app, file)?.let { rows(it) }?.firstOrNull { it.optString("id") == id } } ?: return draw(app)
        draw(app, ticked = id)
        val offset = ZoneId.systemDefault().rules.getOffset(Instant.now()).totalSeconds / 60
        val body = JSONObject().put("isDone", true).put("utcOffset", offset).put("doneFor", if (task.isNull("dueAt")) JSONObject.NULL else task.getLong("dueAt"))
        if (task.isNull("parentId") && !task.isNull("doneSectionId")) body.put("sectionId", task.getString("doneSectionId"))
        val got = ask(app, "PATCH", "/tasks/${Uri.encode(id)}", body.toString())
        forgetReads()
        if (got.status == 200.0 || got.status == 404.0) {
            for (file in files(app)) kept(app, file)?.let { tasks -> keep(app, file, JSONArray(rows(tasks).filter { it.optString("id") != id }), owner) }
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
                keep(app, file(app, ""), JSONObject(got.body).getJSONArray("tasks"), owner)
                draw(app)
            }
        }
    }

    fun forget(app: Context) {
        synchronized(this) { files(app).forEach { it.delete() } }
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
        val today = LocalDate.now()
        val away = signedOut || owner(app) == null
        val upright = app.resources.configuration.orientation == Configuration.ORIENTATION_PORTRAIT
        for (id in placed) {
            val (list, name) = shown(app, id)
            val tasks = kept(app, file(app, list))?.let { all -> rows(all).map { Task(it) } }
            val shown = if (list.isEmpty()) on(today, tasks.orEmpty()) else tasks.orEmpty()
            val views = RemoteViews(app.packageName, res(app, "layout", "today"))
            val size = widgets.getAppWidgetOptions(id)
            val high = size.getInt(if (upright) AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT else AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 110)
            val room = ((high - 58) / 40).coerceIn(1, 20)
            val left = if (away) 0 else shown.size
            val head = if (away) "Today" else name
            views.setTextViewText(res(app, "id", "today_head"), if (left == 0) head else "$head  $left")
            views.setOnClickPendingIntent(android.R.id.background, open(app, if (away) "/" else if (list.isEmpty()) "/due" else "/tasks/${Uri.encode(list)}"))
            views.setOnClickPendingIntent(res(app, "id", "today_new"), open(app, if (away) "/" else if (list.isEmpty()) "/new-task" else "/new-task-in/${Uri.encode(list)}"))
            views.setViewVisibility(res(app, "id", "today_words"), if (left == 0) View.VISIBLE else View.GONE)
            views.setViewVisibility(res(app, "id", "today_rows"), if (left == 0) View.GONE else View.VISIBLE)
            val next = on(today.plusDays(1), tasks.orEmpty()).size
            views.setTextViewText(
                res(app, "id", "today_words"),
                if (away) "Open Notient to sign in" else if (tasks == null) "No connection yet" else if (list.isNotEmpty()) "Nothing to do" else if (next == 0) "Nothing due today" else "Nothing due today\nTomorrow: $next",
            )
            views.removeAllViews(res(app, "id", "today_rows"))
            if (left > 0) for (task in shown.take(room)) views.addView(res(app, "id", "today_rows"), row(app, task, today, task.id == ticked, anyDay = list.isNotEmpty()))
            widgets.updateAppWidget(id, views)
        }
    }

    private fun row(app: Context, task: Task, today: LocalDate, ticked: Boolean, anyDay: Boolean): RemoteViews {
        val row = RemoteViews(app.packageName, res(app, "layout", "today_row"))
        val circle = res(app, "id", "today_tick")
        val late = (task.clock ?: day(task.due)?.plusDays(1)?.atStartOfDay(ZoneId.systemDefault())?.toInstant())?.isAfter(Instant.now()) == false
        val due = day(task.due)
        val at = when {
            due == null || due.isAfter(today) && !anyDay -> ""
            due != today -> DateFormat.format("MMM d", Date.from(task.due))
            task.clock != null -> DateFormat.getTimeFormat(app).format(Date.from(task.clock))
            else -> if (anyDay) "Today" else ""
        }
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
