package com.logiinx.syncr

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import java.util.TimeZone

// The few purifier requests the quick settings tile needs with SyncR closed: read its state,
// power, mode / fan speed, timer. A small copy of the page's own (vesync.ts, which explains them:
// unofficial, as pyvesync knows them; keep the two alike). Uses the sign-in copy (PurifierStore.kt).
// Blocking: call off the main thread. Errors: VesyncException with the same problems as vesync.ts.
object Vesync {
  // As vesync.ts (pyvesync's values, known to work)
  private const val APP_VERSION = "5.6.60"
  private const val PHONE_BRAND = "pyvesync"
  private const val PHONE_OS = "Android"
  private const val LANGUAGE = "en"
  private const val DEVICES = "/cloud/v1/deviceManaged/devices"
  private const val BYPASS = "/cloud/v2/deviceManaged/bypassV2"
  private const val TIMEOUT_RETRY = 1500L // ms, as purifierLive.ts

  class VesyncException(val problem: String, detail: String = "", val code: Int? = null) : Exception(detail.ifEmpty { problem })

  // The copy the page wrote (vesync.ts tileLink)
  class Link(
    val token: String,
    val accountID: String,
    val countryCode: String,
    val region: String,
    val terminalId: String,
    val cid: String,
    val configModule: String,
  )

  // null: no copy (module off, signed out or no purifier): the tile is grayed
  fun link(context: Context): Link? {
    val json = PurifierStore.read(context) ?: return null
    return try {
      val o = JSONObject(json)
      Link(o.getString("token"), o.getString("accountID"), o.getString("countryCode"), o.getString("region"),
        o.getString("terminalId"), o.getString("cid"), o.getString("configModule"))
    } catch (error: Exception) {
      null
    }
  }

  // What the tile shows (a part of vesync.ts's PurifierStatus)
  data class Status(
    val on: Boolean,
    val mode: String, // auto · manual · sleep
    val level: Int, // fan speed 1–3
    val airLevel: Int?, // 1 very good … 4 poor (the ring's color)
    val pm25: Int?, // µg/m³, from the report (can be ~3 min old)
    val timer: Timer?,
  )

  data class Timer(val id: Int, val total: Int, val remain: Int) // seconds

  // Error codes as vesync.ts's problemOf
  private fun problemOf(code: Int): String {
    val base = Integer.signum(code) * (Math.abs(code) / 1000) * 1000
    return when {
      base == -11001000 -> "signed-out"
      base == -11201000 || base == -11202000 -> "wrong-login"
      code == 11 || code == 4041004 || code == -11300027 || base == -11300000 -> "unreachable"
      base == -16906000 || base == -11003000 || base == -11103000 || base == -11104000 -> "busy"
      base == -11302000 -> "timeout"
      base == 11005000 -> "device-off"
      else -> "server"
    }
  }

  private fun check(answer: JSONObject) {
    val code = answer.optInt("code", 0)
    if (code != 0) throw VesyncException(problemOf(code), "$code ${answer.optString("msg")}".trim(), code)
  }

  private var calls = 0
  @Synchronized
  private fun traceId(link: Link): String {
    val id = link.terminalId
    val part = if (id.length >= 5) id.substring(id.length - 5, id.length - 1) else id
    calls++
    return "APP$part${System.currentTimeMillis() / 1000}-${calls.toString().padStart(5, '0')}"
  }

  private fun timeZone(): String = TimeZone.getDefault().id.ifEmpty { "America/New_York" }

  // One request; VeSync's answer. Same servers and limits as vesync.rs (10 s: VeSync answers a
  // purifier out of reach after 7 s).
  private fun post(link: Link, path: String, body: JSONObject): JSONObject {
    val server = if (link.region == "EU") "https://smartapi.vesync.eu" else "https://smartapi.vesync.com"
    val connection = URL(server + path).openConnection() as HttpURLConnection
    try {
      connection.requestMethod = "POST"
      connection.connectTimeout = 10_000
      connection.readTimeout = 10_000
      connection.instanceFollowRedirects = false
      connection.doOutput = true
      connection.setRequestProperty("Content-Type", "application/json; charset=UTF-8")
      connection.setRequestProperty("User-Agent", "okhttp/3.12.1")
      connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
      val status = connection.responseCode
      if (status !in 200..299) throw VesyncException("server", "HTTP $status")
      val text = connection.inputStream.use { String(it.readBytes(), Charsets.UTF_8) }
      return try {
        JSONObject(text)
      } catch (error: Exception) {
        throw VesyncException("server", "Not an answer from VeSync")
      }
    } catch (error: SocketTimeoutException) {
      throw VesyncException("offline", "timeout")
    } catch (error: IOException) {
      throw VesyncException("offline", error.message ?: "")
    } finally {
      connection.disconnect()
    }
  }

  // The purifier as the device list shows it (follows every change within seconds); null: not there
  private fun listed(link: Link): JSONObject? {
    val answer = post(link, DEVICES, JSONObject()
      .put("token", link.token)
      .put("accountID", link.accountID)
      .put("timeZone", timeZone())
      .put("method", "devices")
      .put("pageNo", 1)
      .put("pageSize", 100)
      .put("appVersion", APP_VERSION)
      .put("phoneBrand", PHONE_BRAND)
      .put("phoneOS", PHONE_OS)
      .put("acceptLanguage", LANGUAGE)
      .put("traceId", traceId(link)))
    check(answer)
    val list = answer.optJSONObject("result")?.optJSONArray("list") ?: JSONArray()
    for (i in 0 until list.length()) {
      val device = list.optJSONObject(i) ?: continue
      if (device.optString("cid") == link.cid) return device
    }
    return null
  }

  // One command to the purifier; its answer's inner result
  private fun command(link: Link, method: String, data: JSONObject = JSONObject()): JSONObject {
    val answer = post(link, BYPASS, JSONObject()
      .put("acceptLanguage", LANGUAGE)
      .put("accountID", link.accountID)
      .put("appVersion", APP_VERSION)
      .put("cid", link.cid)
      .put("configModule", link.configModule)
      .put("debugMode", false)
      .put("method", "bypassV2")
      .put("phoneBrand", PHONE_BRAND)
      .put("phoneOS", PHONE_OS)
      .put("traceId", traceId(link))
      .put("timeZone", timeZone())
      .put("token", link.token)
      .put("userCountryCode", link.countryCode)
      .put("deviceId", link.cid)
      .put("configModel", link.configModule)
      .put("payload", JSONObject().put("method", method).put("source", "APP").put("data", data)))
    check(answer)
    val outer = answer.optJSONObject("result") ?: JSONObject()
    check(outer)
    return outer.optJSONObject("result") ?: JSONObject()
  }

  // A change: the purifier didn't answer VeSync in time → once more after a short wait
  private fun change(link: Link, method: String, data: JSONObject): JSONObject {
    return try {
      command(link, method, data)
    } catch (error: VesyncException) {
      if (error.problem != "timeout") throw error
      Thread.sleep(TIMEOUT_RETRY)
      command(link, method, data)
    }
  }

  private fun number(o: JSONObject?, key: String): Int? {
    val value = o?.opt(key)
    return if (value is Number) value.toInt() else null
  }

  // As vesync.ts's readStatus: on/off, mode, speed and ring from the device list; PM2.5 from the report
  fun readStatus(link: Link): Status {
    val report = command(link, "getPurifierStatus")
    val device = try {
      listed(link)
    } catch (error: VesyncException) {
      if (error.problem == "signed-out") throw error
      null // the report alone
    }
    val timer = try {
      readTimer(link)
    } catch (error: VesyncException) {
      if (error.problem == "signed-out") throw error
      null // shown without its timer
    }
    val fresh = device?.optJSONObject("extension")
    val modes = listOf("auto", "manual", "sleep")
    val mode = fresh?.optString("mode")?.takeIf { it in modes } ?: report.optString("mode")
    val speed = fresh?.optString("fanSpeedLevel")?.toIntOrNull() ?: 0 // "255" while off
    val ring = fresh?.optString("airQualityLevel")?.toIntOrNull() ?: 0
    val listedStatus = device?.optString("deviceStatus")
    return Status(
      on = if (listedStatus == "on" || listedStatus == "off") listedStatus == "on" else report.optBoolean("enabled"),
      mode = if (mode in modes) mode else "manual",
      level = if (speed in 1..9) speed else (number(report, "level") ?: 1),
      airLevel = if (ring in 1..4) ring else number(report, "air_quality"),
      pm25 = number(report, "air_quality_value"),
      timer = timer,
    )
  }

  // The purifier's timer (null: none)
  fun readTimer(link: Link): Timer? {
    val first = command(link, "getTimer").optJSONArray("timers")?.optJSONObject(0) ?: return null
    return Timer(first.optInt("id"), first.optInt("total"), first.optInt("remain"))
  }

  fun setPower(link: Link, on: Boolean) = change(link, "setSwitch", JSONObject().put("enabled", on).put("id", 0))
  fun setAuto(link: Link) = change(link, "setPurifierMode", JSONObject().put("mode", "auto"))
  // Manual = a fan speed (there's no "manual" mode request)
  fun setLevel(link: Link, level: Int) = change(link, "setLevel", JSONObject().put("id", 0).put("level", level).put("type", "wind"))
  fun setTimer(link: Link, seconds: Int) = change(link, "addTimer", JSONObject().put("action", "off").put("total", seconds))
  fun clearTimer(link: Link, id: Int) = change(link, "delTimer", JSONObject().put("id", id))
}
