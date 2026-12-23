/// Component: an icon whose lines the app only learns while it runs (Exact's own SVG on Android takes none)
/// Documentation: documentation/frontend/exact3-data.md
package exact.local.notient

import android.content.Context
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.view.MotionEvent
import android.view.View
import exact.android.ExactModule
import exact.android.ExactNativeEvents
import exact.android.ExactNativeInstance
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.acos
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

internal class LucideView(module: ExactModule, props: Map<String, String>, events: ExactNativeEvents) : ExactNativeInstance(events) {
    private val drawing = Drawing(module.androidContext)
    override val view: View = drawing

    init { setProps(props) }

    override fun setProps(props: Map<String, String>) {
        drawing.show(props["d"].orEmpty(), props["color"].orEmpty(), props["filled"] == "yes")
    }

    private class Drawing(context: Context) : View(context) {
        private var d = ""
        private var color = ""
        private var path = Path()
        private val scaled = Path()
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }

        init { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO }

        fun show(d: String, color: String, filled: Boolean) {
            paint.style = if (filled) Paint.Style.FILL else Paint.Style.STROKE
            if (d != this.d) path = runCatching { svgPath(d) }.getOrDefault(Path())
            this.d = d
            this.color = color
            invalidate()
        }

        // A tap is for the button the icon is on.
        override fun onTouchEvent(event: MotionEvent) = false
        override fun onConfigurationChanged(newConfig: Configuration) = invalidate()

        override fun onDraw(canvas: Canvas) {
            val by = minOf(width, height) / 24f
            path.transform(Matrix().apply { setScale(by, by) }, scaled)
            paint.strokeWidth = 2 * by
            paint.color = colorOf(context, color)
            canvas.drawPath(scaled, paint)
        }
    }
}

private fun colorOf(context: Context, name: String): Int {
    val dark = isDark(context)
    fun pick(light: Long, night: Long) = (if (dark) night else light).toInt()
    if (name.startsWith("#")) return runCatching { Color.parseColor(name) }.getOrDefault(Color.GRAY)
    return when (name) {
        "-exact-secondary-label" -> pick(0x993C3C43, 0x99EBEBF5)
        "-exact-tertiary-label" -> pick(0x4D3C3C43, 0x4DEBEBF5)
        "-exact-system-red" -> pick(0xFFFF3B30, 0xFFFF453A)
        "AccentColor" -> accentOf(context)
        else -> pick(0xFF000000, 0xFFFFFFFF)
    }
}

/** An SVG path's `d`: every command, arcs included. */
internal fun svgPath(d: String): Path {
    val path = Path()
    var at = 0
    var x = 0f; var y = 0f; var startX = 0f; var startY = 0f
    var pullX = 0f; var pullY = 0f; var last = ' '
    fun skip() { while (at < d.length && (d[at].isWhitespace() || d[at] == ',')) at++ }
    fun more(): Boolean { skip(); return at < d.length && (d[at].isDigit() || d[at] in "+-.") }
    fun number(): Float {
        skip()
        val from = at
        if (d[at] in "+-") at++
        while (at < d.length && d[at].isDigit()) at++
        if (at < d.length && d[at] == '.') { at++; while (at < d.length && d[at].isDigit()) at++ }
        if (at < d.length && d[at] in "eE") { at++; if (d[at] in "+-") at++; while (at < d.length && d[at].isDigit()) at++ }
        return d.substring(from, at).toFloat()
    }
    // An arc's flags may stand against the number after them: "a2 2 0 012 2".
    fun flag(): Boolean { skip(); return d[at++] == '1' }
    while (true) {
        skip()
        if (at >= d.length) return path
        var command = d[at++]
        require(command.isLetter())
        do {
            val near = command.isLowerCase()
            fun nx() = number() + if (near) x else 0f
            fun ny() = number() + if (near) y else 0f
            when (command.uppercaseChar()) {
                'M' -> { x = nx(); y = ny(); path.moveTo(x, y); startX = x; startY = y; last = 'M'; command = if (near) 'l' else 'L' }
                'L' -> { x = nx(); y = ny(); path.lineTo(x, y); last = 'L' }
                'H' -> { x = nx(); path.lineTo(x, y); last = 'H' }
                'V' -> { y = ny(); path.lineTo(x, y); last = 'V' }
                'C', 'S' -> {
                    val smooth = command.uppercaseChar() == 'S'
                    val ax = if (!smooth) nx() else if (last == 'C') 2 * x - pullX else x
                    val ay = if (!smooth) ny() else if (last == 'C') 2 * y - pullY else y
                    val bx = nx(); val by = ny(); val cx = nx(); val cy = ny()
                    path.cubicTo(ax, ay, bx, by, cx, cy)
                    pullX = bx; pullY = by; x = cx; y = cy; last = 'C'
                }
                'Q', 'T' -> {
                    val smooth = command.uppercaseChar() == 'T'
                    val ax = if (!smooth) nx() else if (last == 'Q') 2 * x - pullX else x
                    val ay = if (!smooth) ny() else if (last == 'Q') 2 * y - pullY else y
                    val bx = nx(); val by = ny()
                    path.quadTo(ax, ay, bx, by)
                    pullX = ax; pullY = ay; x = bx; y = by; last = 'Q'
                }
                'A' -> {
                    val rx = number(); val ry = number(); val turn = number(); val large = flag(); val sweep = flag()
                    val bx = nx(); val by = ny()
                    arc(path, x, y, rx, ry, turn, large, sweep, bx, by)
                    x = bx; y = by; last = 'A'
                }
                'Z' -> { path.close(); x = startX; y = startY; last = 'Z' }
                else -> error("no such command")
            }
        } while (command.uppercaseChar() != 'Z' && more())
    }
}

// From end points to a centre, as SVG 2 writes it (appendix B.2.4).
private fun arc(path: Path, x0: Float, y0: Float, rx0: Float, ry0: Float, turn: Float, large: Boolean, sweep: Boolean, x: Float, y: Float) {
    if (x0 == x && y0 == y) return
    var rx = abs(rx0).toDouble(); var ry = abs(ry0).toDouble()
    if (rx == 0.0 || ry == 0.0) return path.lineTo(x, y)
    val phi = turn * PI / 180
    val dx = (x0 - x) / 2.0; val dy = (y0 - y) / 2.0
    val px = cos(phi) * dx + sin(phi) * dy
    val py = -sin(phi) * dx + cos(phi) * dy
    val over = px * px / (rx * rx) + py * py / (ry * ry)
    if (over > 1) { rx *= sqrt(over); ry *= sqrt(over) }
    val under = rx * rx * py * py + ry * ry * px * px
    val k = (if (large == sweep) -1 else 1) * sqrt(maxOf(0.0, (rx * rx * ry * ry - under) / under))
    val qx = k * rx * py / ry; val qy = -k * ry * px / rx
    val cx = cos(phi) * qx - sin(phi) * qy + (x0 + x) / 2.0
    val cy = sin(phi) * qx + cos(phi) * qy + (y0 + y) / 2.0
    fun angle(ux: Double, uy: Double, vx: Double, vy: Double): Double {
        val a = acos(((ux * vx + uy * vy) / (sqrt(ux * ux + uy * uy) * sqrt(vx * vx + vy * vy))).coerceIn(-1.0, 1.0))
        return if (ux * vy - uy * vx < 0) -a else a
    }
    val from = angle(1.0, 0.0, (px - qx) / rx, (py - qy) / ry)
    var by = angle((px - qx) / rx, (py - qy) / ry, (-px - qx) / rx, (-py - qy) / ry)
    if (!sweep && by > 0) by -= 2 * PI else if (sweep && by < 0) by += 2 * PI
    // As curves of a quarter turn at most, so the outline stays one line that `Z` can close.
    val parts = kotlin.math.ceil(abs(by) / (PI / 2) - 1e-9).toInt().coerceAtLeast(1)
    val step = by / parts
    val reach = 4.0 / 3.0 * kotlin.math.tan(step / 4)
    fun put(u: Double, v: Double) = Pair((cos(phi) * u * rx - sin(phi) * v * ry + cx).toFloat(), (sin(phi) * u * rx + cos(phi) * v * ry + cy).toFloat())
    for (n in 0 until parts) {
        val a = from + n * step
        val b = a + step
        val (ax, ay) = put(cos(a) - reach * sin(a), sin(a) + reach * cos(a))
        val (bx, byy) = put(cos(b) + reach * sin(b), sin(b) - reach * cos(b))
        val (ex, ey) = if (n == parts - 1) Pair(x, y) else put(cos(b), sin(b))
        path.cubicTo(ax, ay, bx, byy, ex, ey)
    }
}
