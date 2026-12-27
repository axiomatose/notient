/// Component: the page that opens when something is shared to Notient on Android
/// Documentation: documentation/frontend/sharing.md
///
/// build-android.mjs names it in the app's manifest: Exact lets a module bring no activity of its own.
package exact.local.notient

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.text.Editable
import android.text.InputType
import android.text.TextUtils
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.Window
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.ProgressBar
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import java.io.File
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import org.json.JSONArray
import org.json.JSONObject

class ShareActivity : Activity() {
    private class Place(val id: String, val name: String) {
        override fun toString() = name
    }

    private class Taken(val id: String, val name: String, val image: Boolean, val small: Bitmap?)

    private val most = 25 * 1024 * 1024
    private var making: File? = null
    private var kept = false
    private var link = ""
    private var linkTitle = ""
    private var text = ""
    private var taken = emptyList<Taken>()
    private var missed = 0
    private var kind = "note"
    private var list: Place? = null
    private var note: Place? = null

    private lateinit var page: LinearLayout
    private lateinit var save: Button
    private lateinit var title: EditText
    private lateinit var choice: Button

    private fun dp(n: Int) = (n * resources.displayMetrics.density).toInt()

    override fun onCreate(saved: Bundle?) {
        requestWindowFeature(Window.FEATURE_NO_TITLE)
        super.onCreate(saved)
        page = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(8), dp(20), dp(20))
        }
        val scroll = ScrollView(this).apply {
            isFillViewport = true
            clipToPadding = false
            addView(page, MATCH_PARENT, WRAP_CONTENT)
            setOnApplyWindowInsetsListener { view, insets ->
                if (Build.VERSION.SDK_INT >= 30) {
                    val room = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
                    view.setPadding(room.left, room.top, room.right, room.bottom)
                } else {
                    @Suppress("DEPRECATION")
                    view.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop, insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
                }
                insets
            }
        }
        setContentView(scroll)
        // Dark icons on a light page.
        if (Build.VERSION.SDK_INT >= 30) {
            val bars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            window.insetsController?.setSystemBarsAppearance(if (isDark(this)) 0 else bars, bars)
        }
        busy("Reading…")
        val app = applicationContext
        threads.execute {
            val places = Inbox.places(app)
            val login = Kept.read(app, "login")
            val trouble = when {
                login["token"].isNullOrEmpty() || places == null -> "Open Notient and sign in first. Then share this again."
                else -> { runCatching { read() }; if (link.isEmpty() && text.isEmpty() && taken.isEmpty()) "Notient can’t read what was shared." else null }
            }
            main.post { if (!isDestroyed) if (trouble != null) say(trouble) else ask(places!!, login["server"].orEmpty()) }
        }
    }

    override fun onDestroy() {
        // What was read stays only if it was saved.
        if (!kept) making?.let { left -> threads.execute { left.deleteRecursively() } }
        super.onDestroy()
    }

    // --- What the other app handed over

    @Suppress("DEPRECATION")
    private fun read() {
        val given = (intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT) ?: intent.getStringExtra(Intent.EXTRA_TITLE))?.toString()?.trim().orEmpty()
        linkTitle = given
        text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.trim().orEmpty()
        val last = text.split(Regex("\\s+")).last()
        if (web(last)) {
            // Browsers hand over a page as text: its address, with words before it or in the subject.
            link = last
            text = text.dropLast(last.length).trim()
            if (linkTitle.isEmpty() && text.length <= 200 && '\n' !in text) linkTitle = text
            if (text == linkTitle) text = ""
        }
        val folder = Inbox.start(applicationContext).also { making = it }
        val uris = if (intent.action == Intent.ACTION_SEND_MULTIPLE) intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM).orEmpty() else listOfNotNull(intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))
        val files = ArrayList<Taken>()
        for (uri in uris.take(20)) {
            // Only what another app offers: a path could name a file of Notient's own.
            val one = if (uri.scheme == "content") runCatching { take(uri, folder) }.getOrNull() else null
            if (one != null) files += one
        }
        missed = uris.size - files.size
        taken = files
    }

    private fun web(s: String): Boolean = (s.startsWith("https://") || s.startsWith("http://")) && !Uri.parse(s).host.isNullOrEmpty()

    private fun take(uri: Uri, folder: File): Taken? {
        val id = UUID.randomUUID().toString()
        val name = nameOf(this, uri)
        val held = File(folder, id)
        if (contentResolver.getType(uri).orEmpty().startsWith("image/")) {
            val image = webImage(this, uri, false)
            if (image != null) {
                held.writeBytes(image.data)
                val small = runCatching {
                    ImageDecoder.decodeBitmap(ImageDecoder.createSource(held)) { decoder, info, _ ->
                        val long = maxOf(info.size.width, info.size.height)
                        decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                        if (long > 200) decoder.setTargetSize(maxOf(1, info.size.width * 200 / long), maxOf(1, info.size.height * 200 / long))
                    }
                }.getOrNull()
                return Taken(id, name.substringBeforeLast('.') + "." + image.ext, true, small)
            }
        }
        checkNotNull(contentResolver.openInputStream(uri)).use { from ->
            held.outputStream().use { to ->
                val part = ByteArray(64 * 1024)
                var size = 0L
                while (true) {
                    val n = from.read(part)
                    if (n < 0) break
                    size += n
                    // One byte too many is enough for the server's answer to be known already.
                    if (size > most) { held.delete(); return null }
                    to.write(part, 0, n)
                }
            }
        }
        return Taken(id, name, false, null)
    }

    // --- The page

    private fun label(words: String, size: Float = 16f, faint: Boolean = false) = TextView(this).apply {
        text = words
        textSize = size
        if (faint) alpha = 0.7f
    }

    private fun space(top: Int) = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(top) }

    private fun busy(words: String) {
        page.removeAllViews()
        page.gravity = Gravity.CENTER
        page.addView(ProgressBar(this).apply { indeterminateTintList = ColorStateList.valueOf(accentOf(this@ShareActivity)) }, WRAP_CONTENT, WRAP_CONTENT)
        page.addView(label(words, faint = true).apply { gravity = Gravity.CENTER }, space(12))
    }

    private fun say(words: String) {
        page.removeAllViews()
        page.gravity = Gravity.CENTER
        page.addView(label(words, 18f).apply { gravity = Gravity.CENTER }, space(0))
        page.addView(flat("Done") { finish() }, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { topMargin = dp(16) })
    }

    private fun flat(words: String, press: () -> Unit) = Button(this, null, android.R.attr.borderlessButtonStyle).apply {
        text = words
        isAllCaps = false
        textSize = 16f
        minWidth = 0
        minimumWidth = dp(48)
        setPadding(dp(4), 0, dp(4), 0)
        setTextColor(ColorStateList(arrayOf(intArrayOf(-android.R.attr.state_enabled), intArrayOf()), intArrayOf(0xff888888.toInt(), accentOf(this@ShareActivity))))
        setOnClickListener { press() }
    }

    private fun rows(places: JSONObject, name: String): List<Place> {
        val all = places.optJSONArray(name) ?: JSONArray()
        return (0 until all.length()).map { all.getJSONObject(it) }.map { Place(it.getString("id"), it.getString("name")) }
    }

    private fun ask(places: JSONObject, server: String) {
        val (lists, notes) = rows(places, "lists") to rows(places, "notes")
        list = lists.firstOrNull()
        page.removeAllViews()
        page.gravity = Gravity.TOP
        save = flat("Save") { keep(server, places.optString("email")) }
        page.addView(
            LinearLayout(this).apply {
                gravity = Gravity.CENTER_VERTICAL
                addView(flat("Cancel") { finish() }, WRAP_CONTENT, WRAP_CONTENT)
                addView(label("Notient", 18f).apply { gravity = Gravity.CENTER; if (Build.VERSION.SDK_INT >= 28) isAccessibilityHeading = true }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
                addView(save, WRAP_CONTENT, WRAP_CONTENT)
            },
            space(0),
        )
        val kinds = RadioGroup(this)
        fun kindOf(id: String, words: String) = kinds.addView(
            RadioButton(this).apply {
                text = words
                textSize = 16f
                minHeight = dp(48)
                this.id = View.generateViewId()
                buttonTintList = ColorStateList.valueOf(accentOf(this@ShareActivity))
                setOnCheckedChangeListener { _, on -> if (on) { kind = id; show() } }
                isChecked = id == "note"
            },
        )
        val line = if (text.isEmpty()) "" else text.lineSequence().first().trim()
        title = EditText(this).apply {
            hint = "Title"
            contentDescription = "Title"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
            setText(
                when {
                    link.isNotEmpty() -> linkTitle.ifEmpty { Uri.parse(link).host.orEmpty() }
                    linkTitle.isNotEmpty() -> linkTitle
                    line.isNotEmpty() -> line
                    taken.size == 1 && !taken[0].image -> taken[0].name.substringBeforeLast('.')
                    taken.all { it.image } -> if (taken.size == 1) "Picture" else "${taken.size} pictures"
                    else -> "${taken.size} files"
                }.take(200),
            )
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
                override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
                override fun afterTextChanged(s: Editable?) = show()
            })
        }
        choice = flat("") { if (kind == "task") choose("List", lists) { list = it } else choose("Add to Note", notes) { note = it } }.apply {
            gravity = Gravity.START or Gravity.CENTER_VERTICAL
            setPadding(0, 0, 0, 0)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
        }
        kindOf("note", "New note")
        if (lists.isNotEmpty()) kindOf("task", "New task")
        if (notes.isNotEmpty()) kindOf("add", "Add to a note")
        page.addView(kinds, space(4))
        page.addView(title, space(8))
        page.addView(choice, space(4))
        if (link.isNotEmpty()) page.addView(label(link, 14f, true).apply { maxLines = 2; ellipsize = TextUtils.TruncateAt.END }, space(16))
        if (text.isNotEmpty()) page.addView(label(text, 14f).apply { maxLines = 8; ellipsize = TextUtils.TruncateAt.END }, space(16))
        for (file in taken) {
            page.addView(
                LinearLayout(this).apply {
                    gravity = Gravity.CENTER_VERTICAL
                    if (file.small != null) addView(ImageView(this@ShareActivity).apply { setImageBitmap(file.small); scaleType = ImageView.ScaleType.CENTER_CROP }, LinearLayout.LayoutParams(dp(48), dp(48)).apply { marginEnd = dp(12) })
                    addView(label(file.name, 14f).apply { maxLines = 1; ellipsize = TextUtils.TruncateAt.MIDDLE })
                },
                space(12),
            )
        }
        if (missed > 0) page.addView(label(if (missed == 1) "One file could not be read, or is larger than 25 MB." else "$missed files could not be read, or are larger than 25 MB.", 14f, true), space(12))
        show()
    }

    /** What the chosen kind needs, and whether it can be saved. */
    private fun show() {
        if (!::choice.isInitialized || !::title.isInitialized) return
        title.visibility = if (kind == "add") View.GONE else View.VISIBLE
        choice.visibility = if (kind == "note") View.GONE else View.VISIBLE
        choice.text = if (kind == "task") "List: ${list?.name ?: "choose"}" else "Note: ${note?.name ?: "choose"}"
        save.isEnabled = if (kind == "add") note != null else title.text.isNotBlank() && (kind != "task" || list != null)
    }

    private fun choose(words: String, places: List<Place>, chosen: (Place) -> Unit) {
        val shown = ArrayAdapter(this, android.R.layout.simple_list_item_1, ArrayList(places))
        val rows = ListView(this).apply { adapter = shown }
        val find = EditText(this).apply {
            hint = "Search"
            inputType = InputType.TYPE_CLASS_TEXT
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
                override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
                override fun afterTextChanged(s: Editable?) {
                    shown.setNotifyOnChange(false)
                    shown.clear()
                    shown.addAll(places.filter { it.name.contains(s.toString().trim(), ignoreCase = true) })
                    shown.notifyDataSetChanged()
                }
            })
        }
        val body = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(8), dp(20), 0)
            if (places.size > 8) addView(find, MATCH_PARENT, WRAP_CONTENT)
            addView(rows, MATCH_PARENT, WRAP_CONTENT)
        }
        val dialog = AlertDialog.Builder(this).setTitle(words).setView(body).setNegativeButton("Cancel", null).create()
        rows.setOnItemClickListener { _, _, at, _ -> shown.getItem(at)?.let(chosen); dialog.dismiss(); show() }
        dialog.show()
    }

    // --- Saving

    private fun keep(server: String, email: String) {
        val folder = making ?: return
        val name = title.text.toString().trim()
        // A task has a field of its own for its link; a note that is one line long is its title.
        val shown = if (link.isEmpty() || kind == "task") "" else "[${Inbox.plain(linkTitle.ifEmpty { link })}](${link.replace("(", "%28").replace(")", "%29")})"
        val body = if (kind != "add" && text == name) "" else text
        val files = JSONArray()
        for (file in taken) files.put(JSONObject().put("id", file.id).put("name", file.name).put("image", file.image).put("url", ""))
        val id = UUID.randomUUID().toString()
        val item = JSONObject().put("id", id).put("server", server).put("email", email).put("made", System.currentTimeMillis()).put("kind", kind)
            .put("target", if (kind == "task") list!!.id else if (kind == "add") note!!.id else "")
            .put("title", name.ifEmpty { "Untitled" }).put("text", listOf(shown, body).filter { it.isNotEmpty() }.joinToString("\n\n"))
            .put("link", link).put("files", files).put("out", false).put("tries", 0).put("error", "")
        val app = applicationContext
        val added = runCatching { Inbox.add(app, folder, item) }.isSuccess
        if (!added) return say("It could not be saved. Is there room left on this device?")
        kept = true
        busy("Saving…")
        val told = AtomicBoolean(false)
        fun tell(outcome: Inbox.Outcome) {
            if (!told.compareAndSet(false, true)) return
            when (outcome) {
                Inbox.Outcome.SENT -> { Toast.makeText(app, "Saved to Notient", Toast.LENGTH_SHORT).show(); finish() }
                Inbox.Outcome.WAITS -> { Toast.makeText(app, "Saved on this device. It is sent when you open Notient with a connection.", Toast.LENGTH_LONG).show(); finish() }
                Inbox.Outcome.REFUSED -> {
                    val why = Inbox.item(app, id)?.optString("error").orEmpty()
                    if (isDestroyed) Toast.makeText(app, why, Toast.LENGTH_LONG).show() else say("$why\n\nIt is kept in Notient, under Settings ▸ Server, where you can try again.")
                }
            }
        }
        threads.execute {
            val outcome = runCatching { Inbox.send(app, id) }.getOrDefault(Inbox.Outcome.WAITS)
            main.post { tell(outcome) }
        }
        // The app takes over what is not sent by then.
        main.postDelayed({ tell(Inbox.Outcome.WAITS) }, 25_000)
    }
}
