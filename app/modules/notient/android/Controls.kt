/// Component: switch, list, date and time to pick from, which Exact accepts on Android but does not draw yet
/// Documentation: documentation/frontend/exact3-data.md
package exact.local.notient

import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.content.Context
import android.content.res.Configuration
import android.text.TextUtils
import android.text.format.DateFormat
import android.view.ContextThemeWrapper
import android.view.Gravity
import android.view.View
import android.widget.ArrayAdapter
import android.widget.ListPopupWindow
import android.widget.Switch
import android.widget.TextView
import exact.android.ExactModule
import exact.android.ExactNativeEvents
import exact.android.ExactNativeInstance
import java.time.LocalDate
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

// The app's window keeps a light theme; what Android draws itself follows the system.
private fun themed(context: Context) = ContextThemeWrapper(
    context,
    if (isDark(context)) android.R.style.Theme_DeviceDefault else android.R.style.Theme_DeviceDefault_Light,
)

internal fun isDark(context: Context) =
    context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES

/** The colour Exact calls AccentColor: the one the person's wallpaper gives, from Android 12. */
internal fun accentOf(context: Context): Int =
    if (android.os.Build.VERSION.SDK_INT >= 31) {
        context.getColor(if (isDark(context)) android.R.color.system_accent1_200 else android.R.color.system_accent1_600)
    } else {
        android.util.TypedValue().let { themed(context).theme.resolveAttribute(android.R.attr.colorAccent, it, true); it.data }
    }

internal class SwitchView(module: ExactModule, props: Map<String, String>, events: ExactNativeEvents) : ExactNativeInstance(events) {
    private val toggle = Switch(themed(module.androidContext))
    override val view: View = toggle
    private var setting = false

    init {
        setProps(props)
        toggle.setOnCheckedChangeListener { _, on -> if (!setting) events.event("changed", on) }
    }

    override fun setProps(props: Map<String, String>) {
        setting = true
        toggle.isChecked = props["on"] == "true" || props["on"] == "1"
        toggle.contentDescription = props["label"]
        setting = false
    }

    override fun destroy() = toggle.setOnCheckedChangeListener(null)
}

/** `kind` is "list" (`choices`: lines of "words<TAB>value"), "date" (yyyy-mm-dd) or "time" (hh:mm). */
internal class PickView(module: ExactModule, props: Map<String, String>, events: ExactNativeEvents) : ExactNativeInstance(events) {
    private val context = themed(module.androidContext)
    private val face: TextView = TextView(context).apply {
        gravity = Gravity.CENTER_VERTICAL or Gravity.END
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
        textSize = 16f
        isClickable = true
        isFocusable = true
        setPadding(0, 0, dp(4), 0)
        setTextColor(accentOf(context))
        setOnClickListener { open() }
    }
    override val view: View = face
    private var kind = ""
    private var value = ""
    private var choices = emptyList<Pair<String, String>>()
    private var close: (() -> Unit)? = null

    init { setProps(props) }

    private fun dp(n: Int) = (n * context.resources.displayMetrics.density).toInt()

    override fun setProps(props: Map<String, String>) {
        kind = props["kind"].orEmpty()
        value = props["value"].orEmpty()
        choices = props["choices"].orEmpty().split("\n").filter { '\t' in it }.map { it.substringBeforeLast('\t') to it.substringAfterLast('\t') }
        val words = when (kind) {
            "date" -> runCatching { LocalDate.parse(value).format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)) }.getOrDefault("Choose a date")
            "time" -> runCatching { LocalTime.parse(value).format(DateTimeFormatter.ofPattern(if (DateFormat.is24HourFormat(context)) "HH:mm" else "h:mm a")) }.getOrDefault("Choose a time")
            else -> choices.firstOrNull { it.second == value }?.first ?: value
        }
        face.text = if (kind == "list") "$words  ▾" else words
        face.contentDescription = listOfNotNull(props["label"], words).joinToString(", ")
    }

    private fun tell(picked: String) {
        events.event("picked", picked)
        events.event("left")
    }

    private fun open() = when (kind) {
        "date" -> {
            val day = runCatching { LocalDate.parse(value) }.getOrDefault(LocalDate.now())
            val dialog = DatePickerDialog(context, { _, y, m, d -> tell(LocalDate.of(y, m + 1, d).toString()) }, day.year, day.monthValue - 1, day.dayOfMonth)
            close = dialog::dismiss
            dialog.show()
        }
        "time" -> {
            val at = runCatching { LocalTime.parse(value) }.getOrDefault(LocalTime.of(9, 0))
            val dialog = TimePickerDialog(context, { _, h, m -> tell("%02d:%02d".format(java.util.Locale.ROOT, h, m)) }, at.hour, at.minute, DateFormat.is24HourFormat(context))
            close = dialog::dismiss
            dialog.show()
        }
        else -> {
            val list = ListPopupWindow(context)
            list.anchorView = face
            list.isModal = true
            list.width = maxOf(face.width, dp(240))
            list.setDropDownGravity(Gravity.END)
            list.setAdapter(ArrayAdapter(context, android.R.layout.simple_list_item_single_choice, choices.map { it.first }))
            list.setOnItemClickListener { _, _, at, _ ->
                list.dismiss()
                choices.getOrNull(at)?.let { if (it.second != value) tell(it.second) }
            }
            close = list::dismiss
            list.show()
            list.listView?.run {
                choiceMode = android.widget.ListView.CHOICE_MODE_SINGLE
                val now = choices.indexOfFirst { it.second == value }
                if (now >= 0) { setItemChecked(now, true); setSelection(now) }
            }
            Unit
        }
    }

    override fun destroy() {
        close?.invoke()
        face.setOnClickListener(null)
    }
}
