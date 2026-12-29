/// Component: network, login, settings, offline cache, files and live updates for app.ts on Android (Exact 3)
/// Documentation: documentation/frontend/exact3-data.md
///
/// The same as apple/Notient.swift. The login token never leaves this module.
package exact.local.notient

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import exact.android.ExactModule
import exact.android.ExactModuleContext
import exact.android.ExactNativeFactory
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.security.KeyStore
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.FutureTask
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.coroutines.suspendCoroutine
import org.json.JSONArray
import org.json.JSONObject

fun exactModule(context: ExactModuleContext): ExactModule = object : ExactModule(context) {
    override val views = mapOf(
        "lucide-icon" to ExactNativeFactory { module, props, events -> LucideView(module, props, events) },
        "native-pick" to ExactNativeFactory { module, props, events -> PickView(module, props, events) },
    )
}

// --- Work off the main thread. The app's calls take turns on one worker, so nothing may wait on it.

internal val threads = Executors.newCachedThreadPool { Thread(it, "notient").apply { isDaemon = true } }
internal val main = Handler(Looper.getMainLooper())

internal suspend fun <T> away(work: () -> T): T = suspendCoroutine { done ->
    threads.execute {
        runCatching(work).fold({ done.resume(it) }, { done.resumeWithException(it) })
    }
}

internal suspend fun <T> onMain(work: () -> T): T = suspendCoroutine { done ->
    main.post { runCatching(work).fold({ done.resume(it) }, { done.resumeWithException(it) }) }
}

internal fun app(context: ExactModuleContext): Context = checkNotNull(context.androidContext).applicationContext

// --- What is kept: encrypted with a key that stays in the phone's keystore.

internal object Kept {
    private val values = HashMap<String, Map<String, String>>()

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey("notient", null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(
                KeyGenParameterSpec.Builder("notient", KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build(),
            )
            generateKey()
        }
    }

    // noBackupFilesDir: a copy on another phone could not be read there.
    private fun file(app: Context, name: String) = File(app.noBackupFilesDir, "$name.kept")

    @Synchronized fun read(app: Context, name: String): Map<String, String> = values.getOrPut(name) {
        runCatching {
            val bytes = file(app, name).readBytes()
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, 12))
            texts(String(cipher.doFinal(bytes, 12, bytes.size - 12)))
        }.getOrDefault(emptyMap())
    }

    @Synchronized fun write(app: Context, name: String, value: Map<String, String>): Boolean {
        values[name] = value
        return runCatching {
            if (value.isEmpty()) {
                file(app, name).delete()
            } else {
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.ENCRYPT_MODE, key())
                replace(file(app, name), cipher.iv + cipher.doFinal(JSONObject(value).toString().toByteArray()))
            }
        }.isSuccess
    }
}

private fun texts(json: String): Map<String, String> {
    val all = JSONObject(json)
    return all.keys().asSequence().associateWith { all.get(it) as String }
}

internal fun replace(file: File, bytes: ByteArray) {
    val next = File.createTempFile("next", null, file.parentFile)
    next.writeBytes(bytes)
    check(next.renameTo(file))
}

// --- Requests

// Reads for the same address while one is on its way share it. A write empties this before and after, so nobody is handed an
// answer from before the write.
private val reading = ConcurrentHashMap<String, FutureTask<HttpReply>>()

internal fun origin(text: String): String? = runCatching {
    val uri = URI(text)
    val scheme = uri.scheme?.lowercase()
    if ((scheme != "https" && scheme != "http") || uri.host.isNullOrEmpty() || uri.userInfo != null) return null
    "$scheme://${uri.host.lowercase()}" + if (uri.port >= 0) ":${uri.port}" else ""
}.getOrNull()

internal class Ask(val url: URL, val method: String, val token: String, val body: ByteArray?, val type: String, val patience: Int)

internal fun ask(app: Context, server: String, path: String, method: String, body: ByteArray?, type: String, patience: Int): Ask {
    val base = origin(server)
    require(base != null && path.startsWith("/") && !path.startsWith("//")) { "not a web address or path" }
    val login = Kept.read(app, "login")
    // Only the server that gave the token gets it back.
    val token = if (login["server"] == base) login["token"].orEmpty() else ""
    return Ask(URL(base + path), method, token, body, type, patience)
}

private fun open(ask: Ask): HttpURLConnection {
    var url = ask.url
    repeat(6) {
        val http = url.openConnection() as HttpURLConnection
        http.instanceFollowRedirects = false
        http.useCaches = false
        http.connectTimeout = minOf(15_000, ask.patience)
        http.readTimeout = ask.patience
        http.requestMethod = ask.method
        http.setRequestProperty("Content-Type", ask.type)
        if (ask.token.isNotEmpty()) http.setRequestProperty("Authorization", "Bearer ${ask.token}")
        if (ask.body != null) {
            http.doOutput = true
            http.setFixedLengthStreamingMode(ask.body.size)
            http.outputStream.use { it.write(ask.body) }
        }
        val to = if (http.responseCode in 301..308 && ask.method == "GET") http.getHeaderField("Location") else null
        val next = to?.let { runCatching { URL(url, it) }.getOrNull() }
        // The token never follows a redirect to another server.
        if (next == null || next.protocol != url.protocol || next.host != url.host || next.port != url.port) return http
        http.disconnect()
        url = next
    }
    error("too many redirects")
}

internal fun send(ask: Ask): HttpReply = runCatching {
    val http = open(ask)
    try {
        val stream = if (http.responseCode >= 400) http.errorStream else http.inputStream
        HttpReply(body = stream?.use { String(it.readBytes()) }.orEmpty(), status = http.responseCode.toDouble())
    } finally {
        http.disconnect()
    }
}.getOrDefault(HttpReply(body = "", status = 0.0))

/** Nobody is handed an answer from before a write. */
internal fun forgetReads() = reading.clear()

private fun write(ask: Ask): HttpReply {
    reading.clear()
    try {
        return send(ask)
    } finally {
        reading.clear()
    }
}

/** `status` is 0 when the server could not be reached; any answer it gave, errors included, comes back as it is. */
suspend fun request(context: ExactModuleContext, server: String, method: String, path: String, body: String): HttpReply {
    val app = app(context)
    return away {
        val read = method == "GET"
        // The server may sync a whole outside calendar before it answers a write.
        val ask = ask(app, server, path, method, body.takeIf { it.isNotEmpty() }?.toByteArray(), "application/json", if (read) 15_000 else 120_000)
        if (!read) return@away write(ask).also { Today.heard(app, method, path, it) }
        val key = "${ask.token} ${ask.url}"
        val mine = FutureTask {
            // The first requests of a cold start can go out before the network is ready: ask again twice, a moment apart.
            var answer = send(ask)
            for (pause in longArrayOf(700, 1400)) if (answer.status == 0.0) {
                Thread.sleep(pause)
                answer = send(ask)
            }
            answer
        }
        val shared = reading.putIfAbsent(key, mine)
        if (shared != null) return@away shared.get()
        try {
            mine.run()
            mine.get().also { Today.heard(app, method, path, it) }
        } finally {
            reading.remove(key, mine)
        }
    }
}

/** Every kept setting as one JSON object, and `token` as "kept" when there is a login: the token itself stays here. */
suspend fun settings(context: ExactModuleContext): String {
    val app = app(context)
    return away {
        val signedIn = !Kept.read(app, "login")["token"].isNullOrEmpty()
        JSONObject(Kept.read(app, "settings") + if (signedIn) mapOf("token" to "kept") else emptyMap()).toString()
    }
}

/** A JSON object of the settings that changed; an empty text forgets one. */
suspend fun saveSettings(context: ExactModuleContext, changes: String): Boolean {
    val app = app(context)
    return away {
        val fresh = texts(changes)
        require("token" !in fresh) { "the token is not a setting" }
        Kept.write(app, "settings", (Kept.read(app, "settings") + fresh).filterValues { it.isNotEmpty() })
    }
}

suspend fun signedIn(context: ExactModuleContext, server: String, token: String): Boolean {
    val app = app(context)
    val base = requireNotNull(origin(server)) { "not a web address" }
    return away {
        reading.clear()
        Kept.write(app, "login", mapOf("server" to base, "token" to token)).also { Today.forget(app) }
    }
}

suspend fun signedOut(context: ExactModuleContext): Boolean {
    val app = app(context)
    return away {
        reading.clear()
        Inbox.forget(app)
        Kept.write(app, "login", emptyMap()).also { Today.forget(app) }
    }
}

/** Launchers count posted notifications only, and Notient posts none yet. */
suspend fun setBadge(context: ExactModuleContext, count: Double): Boolean = false

/** AppKit's blur only. */
suspend fun softenBlur(context: ExactModuleContext): Boolean = false

private fun cacheFile(app: Context, name: String): File {
    require(name.matches(Regex("[A-Za-z0-9-]+"))) { "letters, digits and hyphens only" }
    return File(File(app.noBackupFilesDir, "cache").apply { mkdirs() }, "$name.json")
}

private val cacheLock = Any()

suspend fun saveCache(context: ExactModuleContext, name: String, text: String): Boolean {
    val file = cacheFile(app(context), name)
    return away { synchronized(cacheLock) { replace(file, text.toByteArray()) }; true }
}

/** Writes `text` only over `before`, in one step: false when something else was written since it was read (see Notient.swift). */
suspend fun swapCache(context: ExactModuleContext, name: String, before: String, text: String): Boolean {
    val file = cacheFile(app(context), name)
    return away {
        synchronized(cacheLock) {
            val same = (if (file.exists()) file.readText() else "") == before
            if (same) replace(file, text.toByteArray())
            same
        }
    }
}

/** app.ts has no random numbers. */
suspend fun newId(context: ExactModuleContext): String = UUID.randomUUID().toString()

suspend fun loadCache(context: ExactModuleContext, name: String): String {
    val file = cacheFile(app(context), name)
    return away { runCatching { file.readText() }.getOrDefault("") }
}

// --- Files. app.ts knows a picked file by an id and its name; it never sees or names a path.

private val files = ConcurrentHashMap<String, Uri>()

internal fun nameOf(app: Context, uri: Uri): String = runCatching {
    app.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
}.getOrNull() ?: "image"

private class Picked(val resultCode: Int, val data: Intent?)

/** Exact opens a picker only for what a press calls directly; these come by way of app.ts. So the answer goes to a fragment of ours. */
@Suppress("DEPRECATION")
class PickFragment : android.app.Fragment() {
    internal var ask: Intent? = null
    internal var answer: ((Int, Intent?) -> Unit)? = null

    override fun onCreate(saved: android.os.Bundle?) {
        super.onCreate(saved)
        // Android made it again after closing the app behind the picker: nobody waits for it any more.
        val intent = ask ?: return leave()
        runCatching { startActivityForResult(intent, 1) }.onFailure { tell(Activity.RESULT_CANCELED, null) }
    }

    override fun onActivityResult(code: Int, result: Int, data: Intent?) = tell(result, data)

    private fun tell(result: Int, data: Intent?) {
        answer?.invoke(result, data)
        answer = null
        leave()
    }

    private fun leave() {
        fragmentManager?.beginTransaction()?.remove(this)?.commitAllowingStateLoss()
    }
}

@Suppress("DEPRECATION")
private suspend fun choose(context: ExactModuleContext, intent: Intent): Picked = suspendCoroutine { done ->
    main.post {
        val activity = context.androidContext as? Activity
        if (activity == null || activity.isFinishing) {
            done.resume(Picked(Activity.RESULT_CANCELED, null))
        } else {
            val fragment = PickFragment()
            fragment.ask = intent
            fragment.answer = { result, data -> done.resume(Picked(result, data)) }
            activity.fragmentManager.beginTransaction().add(fragment, "notient-pick").commitAllowingStateLoss()
        }
    }
}

/** The images the person chose, as lines of "id<TAB>file name"; empty when they chose none. */
suspend fun pickImages(context: ExactModuleContext, many: Boolean): String {
    val pick = if (Build.VERSION.SDK_INT >= 33) {
        Intent(MediaStore.ACTION_PICK_IMAGES).setType("image/*").apply { if (many) putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, 50) }
    } else {
        Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("image/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, many)
    }
    val answer = choose(context, pick)
    if (answer.resultCode != Activity.RESULT_OK) return ""
    val clip = answer.data?.clipData
    val chosen = if (clip != null) (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri } else listOfNotNull(answer.data?.data)
    val app = app(context)
    return away {
        chosen.joinToString("\n") { uri ->
            val id = UUID.randomUUID().toString()
            files[id] = uri
            id + "\t" + nameOf(app, uri).replace(Regex("[\\t\\r\\n]"), " ")
        }
    }
}

internal class WebImage(val data: ByteArray, val type: String, val ext: String)

/** The file as it is when the server takes its type, else as JPEG. A profile photo over the server's 2 MB is made smaller. */
internal fun webImage(app: Context, uri: Uri, photo: Boolean): WebImage? = runCatching {
    val data = checkNotNull(app.contentResolver.openInputStream(uri)).use { it.readBytes() }
    var type = ""
    val image = ImageDecoder.decodeBitmap(ImageDecoder.createSource(java.nio.ByteBuffer.wrap(data))) { decoder, info, _ ->
        type = info.mimeType
        decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        val long = maxOf(info.size.width, info.size.height)
        // Only a photo is made smaller; anything else is decoded at full size when it has to become a JPEG.
        val most = if (photo) 1024 else 8192
        if (long > most) decoder.setTargetSize(maxOf(1, info.size.width * most / long), maxOf(1, info.size.height * most / long))
    }
    val ext = mapOf("image/png" to "png", "image/jpeg" to "jpg", "image/webp" to "webp", "image/gif" to "gif")[type]
    if (ext != null && !(photo && (type == "image/gif" || data.size > 2 * 1024 * 1024))) return WebImage(data, type, ext)
    val made = ByteArrayOutputStream()
    check(image.compress(Bitmap.CompressFormat.JPEG, 90, made))
    WebImage(made.toByteArray(), "image/jpeg", "jpg")
}.getOrNull()

/** Without asking the server: 415 when it is no image that can be read, 413 when it is over the server's 10 MB. */
suspend fun upload(context: ExactModuleContext, server: String, path: String, field: String, noteId: String, file: String): HttpReply {
    val app = app(context)
    val uri = requireNotNull(files[file]) { "not a file that was picked" }
    return away {
        val image = webImage(app, uri, field == "avatar") ?: return@away HttpReply(body = "", status = 415.0)
        if (image.data.size > 10 * 1024 * 1024) return@away HttpReply(body = "", status = 413.0)
        val line = "notient-" + UUID.randomUUID()
        val name = nameOf(app, uri).substringBeforeLast('.').replace(Regex("[^A-Za-z0-9 _.-]"), "_")
        val body = ByteArrayOutputStream()
        if (noteId.isNotEmpty()) body.write("--$line\r\nContent-Disposition: form-data; name=\"noteId\"\r\n\r\n$noteId\r\n".toByteArray())
        body.write("--$line\r\nContent-Disposition: form-data; name=\"$field\"; filename=\"$name.${image.ext}\"\r\nContent-Type: ${image.type}\r\n\r\n".toByteArray())
        body.write(image.data)
        body.write("\r\n--$line--\r\n".toByteArray())
        write(ask(app, server, path, "POST", body.toByteArray(), "multipart/form-data; boundary=$line", 120_000))
    }
}

/** Files are only dropped on a desktop. */
suspend fun findNotes(context: ExactModuleContext, files: String): String =
    JSONObject().put("files", JSONArray()).put("skipped", 0).toString()

suspend fun readText(context: ExactModuleContext, file: String): String {
    val app = app(context)
    val uri = requireNotNull(files[file]) { "not a file that was picked" }
    return away { checkNotNull(app.contentResolver.openInputStream(uri)).use { String(it.readBytes()) } }
}

/**
 * Downloads an export, then asks where to keep it. `status` as in `request`, or -1 when the file could not be written; not
 * `saved` with a good status means the person cancelled.
 */
suspend fun saveExport(context: ExactModuleContext, server: String, path: String, name: String): SavedExport {
    val app = app(context)
    val held = File(app.cacheDir, "export-" + UUID.randomUUID())
    fun answer(status: Int, count: Int = 0, skipped: Int = 0, saved: Boolean = false) =
        SavedExport(count = count.toDouble(), saved = saved, skipped = skipped.toDouble(), status = status.toDouble())
    try {
        val got = away {
            runCatching {
                val http = open(ask(app, server, path, "GET", null, "application/json", 120_000))
                try {
                    if (http.responseCode == 200) http.inputStream.use { from -> held.outputStream().use { from.copyTo(it) } }
                    answer(http.responseCode, http.getHeaderFieldInt("x-notes-exported", 1), http.getHeaderFieldInt("x-vault-skipped", 0))
                } finally {
                    http.disconnect()
                }
            }.getOrDefault(answer(0))
        }
        if (got.status != 200.0) return got
        val type = if (name.endsWith(".zip")) "application/zip" else "text/markdown"
        val place = choose(context, Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(type).putExtra(Intent.EXTRA_TITLE, name))
        val to = place.data?.data
        if (place.resultCode != Activity.RESULT_OK || to == null) return got
        return away {
            runCatching {
                checkNotNull(app.contentResolver.openOutputStream(to, "wt")).use { out -> held.inputStream().use { it.copyTo(out) } }
                got.copy(saved = true)
            }.getOrDefault(got.copy(status = -1.0))
        }
    } finally {
        held.delete()
    }
}

suspend fun fileDrops(context: ExactModuleContext, emit: suspend (DroppedFiles) -> Unit): DroppedFiles =
    DroppedFiles(images = "", notes = "", status = "away", ticks = 0.0)

suspend fun titlebar(context: ExactModuleContext, emit: suspend (Titlebar) -> Unit): Titlebar = Titlebar(left = 0.0)

// --- Live updates

private class Live(val server: String, val ticket: String)
@Volatile private var live: Live? = null
@Volatile private var liveTicks = 0.0

/** The next `liveEvents` opens the server's socket with this single-use ticket. */
suspend fun prepareLive(context: ExactModuleContext, server: String, ticket: String): Boolean {
    live = Live(requireNotNull(origin(server)) { "not a web address" }, ticket)
    return true
}

suspend fun liveEvents(context: ExactModuleContext, emit: suspend (LiveEvent) -> Unit): LiveEvent {
    val next = live
    live = null
    if (next != null) {
        val socket = runCatching { away { LiveSocket(next.server, "/live?ticket=" + Uri.encode(next.ticket)) } }.getOrNull()
        if (socket != null) {
            try {
                emit(LiveEvent(status = "open", text = "", ticks = liveTicks))
                while (true) {
                    val text = away { socket.next() } ?: break
                    reading.clear()
                    liveTicks += 1
                    emit(LiveEvent(status = "open", text = text, ticks = liveTicks))
                }
            } catch (_: Exception) {
                // The screen that listened is gone, or the line is.
            } finally {
                socket.close()
            }
        }
    }
    return LiveEvent(status = "close", text = "", ticks = liveTicks)
}

// --- The Markdown fields: Exact tells the app nothing of a caret here, and cannot move it. The fields are Android's own.

private fun fields(context: ExactModuleContext): android.view.View? = (context.androidContext as? Activity)?.window?.decorView

/** Exact names a field to screen readers by its testId, which for these is the id app.contract uses. */
private fun idOf(field: android.widget.EditText): String =
    field.createAccessibilityNodeInfo()?.viewIdResourceName.orEmpty().substringAfter(":id/", "")

private fun fieldNamed(view: android.view.View, id: String): android.widget.EditText? = when (view) {
    is android.widget.EditText -> view.takeIf { idOf(it) == id }
    is android.view.ViewGroup -> (0 until view.childCount).firstNotNullOfOrNull { fieldNamed(view.getChildAt(it), id) }
    else -> null
}

/** Replaces `from` to `to` (nothing when `from` is below 0), then selects `start` to `end`. */
suspend fun editField(context: ExactModuleContext, id: String, text: String, from: Double, to: Double, start: Double, end: Double): Boolean = onMain {
    val field = fields(context)?.let { fieldNamed(it, id) } ?: return@onMain false
    field.requestFocus()
    // A word the keyboard is still working on hides every change from the app until it is done.
    android.view.inputmethod.BaseInputConnection.removeComposingSpans(field.text)
    if (from >= 0) field.text.replace(from.toInt().coerceIn(0, field.length()), to.toInt().coerceIn(0, field.length()), text)
    field.setSelection(start.toInt().coerceIn(0, field.length()), end.toInt().coerceIn(0, field.length()))
    field.context.getSystemService(android.view.inputmethod.InputMethodManager::class.java)?.restartInput(field)
    true
}

/** Where the caret is, or was last, in a Markdown field. */
suspend fun caretAt(context: ExactModuleContext, emit: suspend (Caret) -> Unit): Caret {
    val none = Caret(end = 0.0, id = "", start = 0.0)
    val root = fields(context) ?: return none
    val watch = CaretWatch(root)
    onMain { root.viewTreeObserver.addOnPreDrawListener(watch) }
    try {
        while (true) emit(watch.changes.next())
    } finally {
        main.post { root.viewTreeObserver.removeOnPreDrawListener(watch) }
    }
}

/** The app's size, again each time it changes (turned round, or beside another app). */
suspend fun screenSize(context: ExactModuleContext, emit: suspend (Screen) -> Unit): Screen {
    val root = fields(context) ?: return Screen(height = 0.0, width = 0.0)
    val changes = Changes<Screen>()
    fun tell() = root.resources.displayMetrics.density.let { changes.offer(Screen(height = (root.height / it).toDouble(), width = (root.width / it).toDouble())) }
    val watch = android.view.View.OnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> tell() }
    onMain { root.addOnLayoutChangeListener(watch); if (root.width > 0) tell() }
    try {
        while (true) emit(changes.next())
    } finally {
        main.post { root.removeOnLayoutChangeListener(watch) }
    }
}

/** Keeps the newest value that is not the one already told, until it is asked for. */
private class Changes<T : Any> {
    private var told: T? = null
    private var fresh: T? = null
    private var waiting: kotlin.coroutines.Continuation<T>? = null

    fun offer(value: T) {
        val next = synchronized(this) {
            if (value == told) return
            told = value
            waiting.also { waiting = null; if (it == null) fresh = value }
        }
        next?.resume(value)
    }

    suspend fun next(): T = suspendCoroutine { done ->
        val ready = synchronized(this) { fresh.also { fresh = null; if (it == null) waiting = done } }
        if (ready != null) done.resume(ready)
    }
}

private val markdown = setOf("note-body", "task-notes", "event-notes")

private class CaretWatch(private val root: android.view.View) : android.view.ViewTreeObserver.OnPreDrawListener {
    private var field: android.widget.EditText? = null
    private var id = ""
    val changes = Changes<Caret>()

    override fun onPreDraw(): Boolean {
        val now = root.findFocus() as? android.widget.EditText ?: return true
        if (now !== field) { field = now; id = idOf(now) }
        val caret = Caret(end = now.selectionEnd.toDouble(), id = id, start = now.selectionStart.toDouble())
        // Only the Markdown fields: typing a link's address must not lose the words the link is for.
        if (id in markdown) changes.offer(caret)
        return true
    }
}
