package com.logiinx.syncr

import android.annotation.SuppressLint
import android.app.Dialog
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

// The purifier's mini remote (mockup .claude/mockups/air-purifier-tile.html: M1 with one row
// "Auto 1 2 3" and the one-row timer T1), opened by a tap on its quick settings tile, with SyncR
// closed and the phone locked too. Air ring + power, fan speed, timer, the reading's age and
// "Open SyncR". Shows the tile's last reading at once, then reads. Changes show at once and are
// sent in order; refused: back as before with a message (as the PC remote, purifierLive.ts).
// Off: grayed, still usable (a speed or a timer turns it on first). SyncR's dark colors.
class PurifierRemote(private val tile: PurifierTile, private val link: Vesync.Link) :
  Dialog(tile, android.R.style.Theme_DeviceDefault_Dialog_NoActionBar) {

  private sealed class Change {
    data class Power(val on: Boolean) : Change()
    object Auto : Change()
    data class Level(val level: Int) : Change()
    data class Timer(val seconds: Int) : Change()
  }

  // A change shown before a reading does: kept until one shows it, or HOLD after it was sent
  private class Pending(val change: Change, var sentAt: Long = Long.MAX_VALUE)

  private val main = Handler(Looper.getMainLooper())
  private val worker = Executors.newSingleThreadExecutor() // VeSync requests, one at a time
  private var read: Vesync.Status? = null
  private var readAt = 0L
  private var reads = 0 // reads under way
  private var problem: String? = null // the last read's
  private var failed: String? = null // the last refused change, for the user
  private val pending = mutableListOf<Pending>()

  private lateinit var ring: TextView
  private lateinit var air: TextView
  private lateinit var power: ImageView
  private lateinit var problemLine: TextView
  private lateinit var controls: LinearLayout
  private lateinit var speeds: Choices
  private lateinit var timerLabel: TextView
  private lateinit var timers: Choices
  private lateinit var age: TextView

  // The age and the timer's time left follow the clock
  private val tick = object : Runnable {
    override fun run() {
      render()
      main.postDelayed(this, TICK)
    }
  }
  private val checkNow = Runnable { check() }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    window?.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
    setContentView(build())
    PurifierTile.lastStatus(context)?.let { (status, at) ->
      read = status
      readAt = at
    }
    setOnDismissListener {
      main.removeCallbacksAndMessages(null)
      worker.shutdown() // changes already sent still finish
    }
    render()
    check()
    main.postDelayed(tick, TICK)
  }

  override fun onStart() {
    super.onStart()
    val width = min(context.resources.displayMetrics.widthPixels - dp(32), dp(380))
    window?.setLayout(width, ViewGroup.LayoutParams.WRAP_CONTENT)
  }

  // ---------- Reading and changing ----------

  private fun check() {
    if (worker.isShutdown) return // closed before VeSync took the last change
    reads++
    render()
    worker.execute {
      val result = runCatching { Vesync.readStatus(link) }
      main.post { gotRead(result) }
    }
  }

  private fun gotRead(result: Result<Vesync.Status>) {
    reads--
    val status = result.getOrNull()
    if (status != null) {
      val now = System.currentTimeMillis()
      read = status
      readAt = now
      problem = null
      pending.removeAll { shows(status, it.change) || now - it.sentAt > HOLD }
    } else {
      val error = result.exceptionOrNull()
      android.util.Log.w("SyncR", "Purifier remote: read failed", error)
      problem = (error as? Vesync.VesyncException)?.problem ?: "server"
    }
    keep()
    render()
  }

  // Kept for the tile, and shown on it if the panel is open
  private fun keep() {
    PurifierTile.remember(context, shown(), problem)
    tile.showLast()
  }

  private fun change(change: Change) {
    val before = shown() ?: return
    // A newer change replaces an older one of the same setting (else it would come back)
    pending.removeAll { group(it.change) == group(change) }
    val item = Pending(change)
    pending += item
    failed = null
    render()
    worker.execute {
      val error = try {
        run(change, before)
        null
      } catch (error: Exception) {
        android.util.Log.w("SyncR", "Purifier remote: change refused", error)
        error
      }
      main.post {
        if (error != null) {
          pending.remove(item)
          failed = refusedText(error)
        } else {
          item.sentAt = System.currentTimeMillis()
          problem = null // VeSync took it: it answers again
          keep()
          // The device list follows a change within ~4 s: read until it shows it
          main.removeCallbacks(checkNow)
          for (wait in CHECKS) main.postDelayed(checkNow, wait)
        }
        render()
      }
    }
  }

  // As purifierLive.ts's run: off, a speed or a timer turns it on first
  private fun run(change: Change, before: Vesync.Status) {
    val wakes = change is Change.Auto || change is Change.Level || (change is Change.Timer && change.seconds > 0)
    if (wakes && !before.on) Vesync.setPower(link, true)
    when (change) {
      is Change.Power -> Vesync.setPower(link, change.on)
      is Change.Auto -> Vesync.setAuto(link)
      is Change.Level -> Vesync.setLevel(link, change.level)
      is Change.Timer -> {
        // Asked first: the one shown may be a change not read back yet (no id)
        Vesync.readTimer(link)?.let { Vesync.clearTimer(link, it.id) }
        if (change.seconds > 0) Vesync.setTimer(link, change.seconds)
      }
    }
  }

  private fun group(change: Change) = when (change) {
    is Change.Power -> "power"
    is Change.Auto, is Change.Level -> "speed"
    is Change.Timer -> "timer"
  }

  private fun applied(status: Vesync.Status, change: Change) = when (change) {
    is Change.Power -> status.copy(on = change.on)
    is Change.Auto -> status.copy(on = true, mode = "auto")
    is Change.Level -> status.copy(on = true, mode = "manual", level = change.level)
    is Change.Timer ->
      if (change.seconds <= 0) status.copy(timer = null)
      else status.copy(on = true, timer = Vesync.Timer(-1, change.seconds, change.seconds))
  }

  // A reading already shows this change (a timer: only whether there is one, its time runs)
  private fun shows(status: Vesync.Status, change: Change): Boolean {
    val after = applied(status, change)
    if (change is Change.Timer) return after.on == status.on && (after.timer == null) == (status.timer == null)
    return after == status
  }

  // The purifier as shown: the last reading with the changes it doesn't show yet
  private fun shown(): Vesync.Status? {
    val last = read ?: return null
    return pending.fold(last) { status, item -> applied(status, item.change) }
  }

  // ---------- Showing ----------

  private fun render() {
    val status = shown()
    val on = status?.on == true
    val level = if (on) status?.airLevel?.takeIf { it in 1..4 } else null
    val color = level?.let { LEVELS[it - 1] } ?: BORDER_STRONG

    ring.text = status?.pm25?.toString() ?: "–"
    ring.setTextColor(if (on) TEXT else DIM)
    (ring.background as GradientDrawable).setStroke(dp(4), color)
    air.text = when {
      status == null -> ""
      !on -> string(R.string.purifier_off)
      level != null -> string(R.string.purifier_air, string(AIR_NAMES[level - 1]))
      else -> string(R.string.purifier_air_quality)
    }
    air.setTextColor(if (level != null) color else DIM)

    power.visibility = if (status == null) View.GONE else View.VISIBLE
    power.background = box(if (on) ACCENT else Color.TRANSPARENT, if (on) ACCENT_EDGE else BORDER_STRONG, 6)
    power.imageTintList = ColorStateList.valueOf(if (on) Color.WHITE else DIM)
    power.contentDescription = string(if (on) R.string.purifier_turn_off else R.string.purifier_turn_on)

    val line = failed?.let { string(R.string.purifier_not_made, it) } ?: problem?.let { problemText(it) }
    problemLine.text = line
    problemLine.visibility = if (line == null) View.GONE else View.VISIBLE

    controls.visibility = if (status == null) View.GONE else View.VISIBLE
    if (status != null) {
      speeds.show(when (status.mode) {
        "auto" -> 0
        "manual" -> status.level.takeIf { it in 1..3 }
        else -> null // Sleep, set elsewhere
      }, on)
      val timer = status.timer?.takeIf { on }
      timers.show(if (timer == null) 0 else TIMERS.indexOf(timer.total).takeIf { it >= 0 }, on)
      val left = timer?.let { max(0L, it.remain - (System.currentTimeMillis() - readAt) / 1000) }
      timerLabel.text = left?.let { string(R.string.purifier_timer_left, durationText(it)) } ?: string(R.string.purifier_timer)
    }

    age.text = when {
      reads > 0 -> string(R.string.purifier_checking)
      readAt == 0L -> ""
      else -> ageText(readAt)
    }
  }

  private fun build(): View {
    val root = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      background = box(BG, BORDER_STRONG, 20)
      setPadding(dp(16), dp(16), dp(16), dp(12))
    }

    // Head: ring, name and air, power
    val head = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
    ring = text(16f, TEXT, bold = true).apply {
      gravity = Gravity.CENTER
      background = GradientDrawable().apply { shape = GradientDrawable.OVAL }
    }
    head.addView(ring, LinearLayout.LayoutParams(dp(48), dp(48)))
    val names = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
    names.addView(text(15f, TEXT, bold = true).apply { text = NAME })
    air = text(12f, DIM)
    names.addView(air)
    head.addView(names, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = dp(12) })
    power = ImageView(context).apply {
      setImageResource(R.drawable.ic_power)
      setPadding(dp(10), dp(10), dp(10), dp(10))
      setOnClickListener { shown()?.let { change(Change.Power(!it.on)) } }
    }
    head.addView(power, LinearLayout.LayoutParams(dp(40), dp(40)))
    root.addView(head)

    problemLine = text(12f, WARN)
    root.addView(problemLine, margins(top = 10))

    controls = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
    controls.addView(label().apply { text = string(R.string.purifier_fan_speed) })
    speeds = Choices(listOf(string(R.string.purifier_auto), "1", "2", "3"), listOf(1f, 1f, 1f, 1f)) { i ->
      val status = shown() ?: return@Choices
      val picked = if (status.mode == "auto") 0 else if (status.mode == "manual") status.level else -1
      if (i == picked && status.on) return@Choices // already so: nothing to send
      change(if (i == 0) Change.Auto else Change.Level(i))
    }
    controls.addView(speeds)
    timerLabel = label()
    controls.addView(timerLabel)
    timers = Choices(
      listOf(string(R.string.purifier_timer_off), "10", "20", "30", "1", "2", "4"),
      listOf(1.6f, 1f, 1f, 1f, 1f, 1f, 1f), gapBefore = 4,
    ) { i ->
      val status = shown() ?: return@Choices
      val current = if (status.on) status.timer?.total ?: 0 else 0
      if (TIMERS[i] == current) return@Choices
      change(Change.Timer(TIMERS[i]))
    }
    controls.addView(timers)
    controls.addView(units(timers))
    root.addView(controls)

    // Foot: the reading's age, "Open SyncR" (Settings → Air purifier when VeSync signed out)
    val foot = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
    age = text(12f, DIM)
    foot.addView(age, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    foot.addView(text(13f, LINK).apply {
      text = string(R.string.purifier_open)
      setPadding(dp(8), dp(8), 0, dp(8))
      setOnClickListener {
        val signedOut = problem == "signed-out" || problem == "wrong-login"
        dismiss()
        PurifierTile.open(tile, if (signedOut) PurifierTile.SETTINGS else PurifierTile.PAGE)
      }
    })
    root.addView(View(context).apply { setBackgroundColor(BORDER) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)).apply { topMargin = dp(14) })
    root.addView(foot, margins(top = 2))
    return root
  }

  // A row of choices like SyncR's (FillSwitch): sunken track, the chosen one filled blue; off: the
  // chosen one gray, the others fainter. The frame and the gaps belong to the nearest choice (no
  // dead spots between them: the user found some on the PC).
  @SuppressLint("ViewConstructor")
  private inner class Choices(
    labels: List<String>,
    weights: List<Float>,
    gapBefore: Int = -1, // a wider gap before this choice (the timer: minutes | hours)
    private val pick: (Int) -> Unit,
  ) : LinearLayout(context) {
    val cells = labels.mapIndexed { i, name ->
      text(14f, DIM).apply {
        text = name
        gravity = Gravity.CENTER
        setPadding(0, dp(8), 0, dp(8))
        maxLines = 1
        this@Choices.addView(this, LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, weights[i]).apply {
          if (i > 0) marginStart = dp(if (i == gapBefore) 8 else 2)
        })
      }
    }

    init {
      orientation = HORIZONTAL
      background = box(SUNKEN, BORDER, 8)
      setPadding(dp(3), dp(3), dp(3), dp(3))
    }

    fun show(picked: Int?, on: Boolean) {
      cells.forEachIndexed { i, cell ->
        val chosen = i == picked
        cell.background = if (chosen) box(if (on) ACCENT else BORDER_STRONG, Color.TRANSPARENT, 6) else null
        cell.setTextColor(if (chosen) (if (on) Color.WHITE else DIM) else if (on) DIM else FAINT)
      }
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
      if (event.action == MotionEvent.ACTION_UP) {
        val x = event.x
        cells.indices.minByOrNull { i ->
          val cell = cells[i]
          if (x < cell.left) cell.left - x else if (x > cell.right) x - cell.right else 0f
        }?.let { pick(it) }
      }
      return true
    }

    override fun onInterceptTouchEvent(event: MotionEvent) = true // the cells take no touches
  }

  // "min" / "h" under the timer's two groups (T1), each with a line over it, placed from the
  // choices' own positions once they're laid out
  private fun units(timers: Choices): View {
    val row = FrameLayout(context)
    val groups = listOf(1..3 to R.string.purifier_unit_min, 4..6 to R.string.purifier_unit_h).map { (cells, name) ->
      val unit = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
      unit.addView(View(context).apply { setBackgroundColor(BORDER) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)))
      unit.addView(text(11f, FAINT).apply {
        text = string(name)
        gravity = Gravity.CENTER
      }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
      row.addView(unit, FrameLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT))
      cells to unit
    }
    timers.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
      row.post {
        for ((cells, unit) in groups) {
          val params = unit.layoutParams as FrameLayout.LayoutParams
          val left = timers.cells[cells.first].left
          val width = timers.cells[cells.last].right - left
          if (params.leftMargin != left || params.width != width) {
            params.leftMargin = left
            params.width = width
            unit.layoutParams = params
          }
        }
      }
    }
    row.setPadding(0, dp(3), 0, 0)
    return row
  }

  // ---------- Small helpers ----------

  private fun dp(value: Int) = (value * context.resources.displayMetrics.density).toInt()

  private fun string(id: Int, vararg args: Any) = context.getString(id, *args)

  private fun text(size: Float, color: Int, bold: Boolean = false) = TextView(context).apply {
    setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
    setTextColor(color)
    if (bold) typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
  }

  private fun label() = text(12f, DIM).apply { setPadding(0, dp(14), 0, dp(5)) }

  private fun margins(top: Int) = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(top) }

  private fun box(fill: Int, edge: Int, radius: Int) = GradientDrawable().apply {
    setColor(fill)
    cornerRadius = dp(radius).toFloat()
    if (edge != Color.TRANSPARENT) setStroke(dp(1), edge)
  }

  // As vesync.ts / airPurifier.ts's problemText (the tile has no "no purifier": no copy then)
  private fun problemText(problem: String) = string(when (problem) {
    "signed-out" -> R.string.purifier_signed_out
    "wrong-login" -> R.string.purifier_wrong_login
    "unreachable" -> R.string.purifier_cant_reach
    "offline" -> R.string.purifier_offline
    "busy" -> R.string.purifier_busy
    "timeout" -> R.string.purifier_timeout
    "device-off" -> R.string.purifier_device_off
    else -> R.string.purifier_error
  })

  // An unknown VeSync answer shows its code, so it can be looked up (as purifierLive.ts)
  private fun refusedText(error: Exception): String {
    val vesync = error as? Vesync.VesyncException ?: return problemText("server")
    return if (vesync.problem == "server" && vesync.code != null) string(R.string.purifier_error_code, vesync.code) else problemText(vesync.problem)
  }

  // "Just now", "3 min ago", "2 h ago"
  private fun ageText(at: Long): String {
    val minutes = ((System.currentTimeMillis() - at) / 60_000).toInt()
    return when {
      minutes < 1 -> string(R.string.purifier_just_now)
      minutes < 60 -> string(R.string.purifier_minutes_ago, minutes)
      else -> string(R.string.purifier_hours_ago, minutes / 60)
    }
  }

  // "2 h 14 min", "45 min" (under a minute: "1 min"), as PurifierRemote.tsx
  private fun durationText(seconds: Long): String {
    val minutes = max(1L, (seconds + 59) / 60).toInt()
    val rest = string(R.string.purifier_minutes, minutes % 60)
    if (minutes < 60) return rest
    val hours = string(R.string.purifier_hours, minutes / 60)
    return if (minutes % 60 == 0) hours else "$hours $rest"
  }

  companion object {
    private const val NAME = "Levoit Core 300S"
    private const val TICK = 15_000L // ms
    private const val HOLD = 9_000L // ms: a change no reading shows is dropped after the last check
    private val CHECKS = listOf(3_000L, 5_000L, 10_000L) // ms after a change was sent
    private val TIMERS = listOf(0, 600, 1200, 1800, 3600, 7200, 14400) // seconds, as PurifierRemote.tsx
    private val AIR_NAMES = listOf(R.string.purifier_air_1, R.string.purifier_air_2, R.string.purifier_air_3, R.string.purifier_air_4)

    // SyncR's colors (index.css)
    private val BG = Color.parseColor("#161616")
    private val SUNKEN = Color.parseColor("#101010")
    private val BORDER = Color.parseColor("#2a2a2a")
    private val BORDER_STRONG = Color.parseColor("#3a3a3a")
    private val TEXT = Color.parseColor("#e4e4e4")
    private val DIM = Color.parseColor("#808080")
    private val FAINT = Color.parseColor("#4a4a4a")
    private val ACCENT = Color.parseColor("#2d4f7c")
    private val ACCENT_EDGE = Color.parseColor("#3d6597")
    private val LINK = Color.parseColor("#7aa7e0")
    private val WARN = Color.parseColor("#e0a040")
    // The ring's colors, 1 very good … 4 poor: blue, green, orange, red
    private val LEVELS = listOf("#6fa9f2", "#7ccb8c", "#f0a052", "#f0716b").map { Color.parseColor(it) }
  }
}
