// The controls shared by our own players: the Twitch player's page (player.js) and YouTube's
// player-only page, where video-watch.js puts them in a shadow root over YouTube's own player.
// They never touch a video directly: each player gives a "media" object (what's below), so the
// same buttons, bar, menu, keys and fading work on both.
//
// env: {
//   root: document or a shadow root ($ looks there), box: the element they go in (#player),
//   next: { title, thumbnail } of the video ⏭ plays (videoPlayer.ts), or null (grayed),
//   surface: what a click on the picture lands on, html: (text) => what innerHTML takes,
//   labels, locale, stopKeys: true to keep every plain key from the page under it,
//   hooks: { fillTip, startedAt: () => when the stream started (ms) or null (the time of day, Go to's times of day), menu({ title, row, pick, choices, panel, element }): its part of the ⚙️ menu,
//            keys: { key: action }, keyHelp: { key: its text in ⚙️ → Keyboard shortcuts }, keepShowing,
//            beforeMenu, pictureClick: () => true when it did something,
//            noteMoment(seconds, picture): "Note at…" was clicked (the video is paused by then), with
//            the picture shown at that second (a JPEG's bytes, null: none); the app calls
//            momentDone() once its box is closed,
//            moments(): how many moments of this video are saved, momentsPage: the address of their
//            list, a page shown in a frame (moments.html says why),
//            skimming(seconds, forward): a quick jump (5 s buttons, arrows, number keys) heads there,
//            pictureWhileJumping(seconds): true when that spot has its own preview picture (the tip
//            shows it while a quick jump loads: YouTube),
//            smoothJumps: true to fade the sound around every jump (FADE: Twitch's player) }
// }
// media: {
//   element: the <video> (its events), paused(), time(), duration(), bufferedEnd(),
//   play(), pause(), seek(seconds), volume() 0-1, muted(), setVolume(0-1), setMuted(on),
//   rate(), setRate(speed), qualities(): [{ value, text }], quality(): the value ticked,
//   qualityText(): shown on the ⚙️ button, setQuality(value),
//   link(seconds or none): the video's address, starting at that second (none: no right-click menu),
//   live(): a stream still live, atLive(): at its latest point (or close), goLive(): go there,
//   delay() (YouTube only): seconds behind the stream, NaN while it isn't known, null: not shown,
//   subtitles (only a player that has them): { tracks(): [{ value, text }], track(): the value on
//     or '' when off, setTrack(value or ''), toggle(), size(), setSize(n), moved(), resetPlace() }
// }
function playerControls(env, media) {
  const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2]
  const JUMP = 5 // seconds (the buttons, arrows, J and L)
  const QUIET_AFTER = 1500 // ms without moving the mouse before the controls fade
  const ICONS = {
    play: '<path d="M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z"/>',
    pause: '<rect x="14" y="3" width="5" height="18" rx="1"/><rect x="5" y="3" width="5" height="18" rx="1"/>',
    close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>', // Lucide X
    next: '<path d="M21 4v16"/><path d="M6.029 4.285A2 2 0 0 0 3 6v12a2 2 0 0 0 3.029 1.715l9.997-5.998a2 2 0 0 0 .003-3.432z"/>', // Lucide SkipForward
    volumeHigh: '<path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"/><path d="M16 9a5 5 0 0 1 0 6"/><path d="M19.364 18.364a9 9 0 0 0 0-12.728"/>',
    volumeLow: '<path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"/><path d="M16 9a5 5 0 0 1 0 6"/>',
    volumeOff: '<path d="M11 4.702a.7.7 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.7.7 0 0 0 11 19.298z"/><path d="m16.5 14.5 5-5"/><path d="m16.5 9.5 5 5"/>',
    maximize: '<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>',
    minimize: '<path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    chevronLeft: '<path d="m15 18-6-6 6-6"/>',
    subtitles: '<rect width="18" height="14" x="3" y="5" rx="2" ry="2"/><path d="M7 15h4M15 15h2M7 11h2M13 11h4"/>',
    // The ⚙️ menu's rows (Lucide SlidersHorizontal, Gauge); chat = Lucide
    // MessageSquare, also the chat button's
    quality: '<path d="M10 5H3"/><path d="M12 19H3"/><path d="M14 3v4"/><path d="M16 17v4"/><path d="M21 12h-9"/><path d="M21 19h-5"/><path d="M21 5h-7"/><path d="M8 10v4"/><path d="M8 12H3"/>',
    compressor: '<path d="M2 10v3"/><path d="M6 6v11"/><path d="M10 3v18"/><path d="M14 8v7"/><path d="M18 5v13"/><path d="M22 10v3"/>', // Lucide AudioLines
    speed: '<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
    keyboard: '<path d="M10 8h.01"/><path d="M12 12h.01"/><path d="M14 8h.01"/><path d="M16 12h.01"/><path d="M18 8h.01"/><path d="M6 8h.01"/><path d="M7 16h10"/><path d="M8 12h.01"/><rect width="20" height="16" x="2" y="4" rx="2"/>', // Lucide Keyboard
    chat: '<path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"/>',
    progress: '<path d="M2 12h20"/><path d="M9 7v10"/>', // ours: the bar and where you are on it
    picture: '<rect width="20" height="14" x="2" y="5" rx="2"/><path d="M2 9h20"/><path d="M2 15h20"/>', // ours: the black bars
    minus: '<path d="M5 12h14"/>',
    // The right-click menu's lines (Lucide Copy, Clock, PenLine)
    copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    clock: '<path d="M12 6v6l4 2"/><circle cx="12" cy="12" r="10"/>',
    note: '<path d="M12 20h9"/><path d="M16.376 3.622a1 1 0 0 1 3.002 3.002L7.368 18.635a2 2 0 0 1-.855.506l-2.872.838a.5.5 0 0 1-.62-.62l.838-2.872a2 2 0 0 1 .506-.854z"/>', // Lucide PenLine
    moments: '<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/>', // Lucide Bookmark: the saved ones
    chevronRight: '<path d="m9 18 6-6-6-6"/>',
    plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
    skipStart: '<path d="m6 17 5-5-5-5"/><path d="m13 17 5-5-5-5"/>', // Lucide ChevronsRight: past the waiting screen
    skipBack: '<path d="m11 17-5-5 5-5"/><path d="m18 17-5-5 5-5"/>', // Lucide ChevronsLeft: back to it
    chapters: '<path d="M3 12h.01"/><path d="M3 18h.01"/><path d="M3 6h.01"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M8 6h13"/>', // Lucide List: YouTube's chapters button
  }
  const icon = (name) => `<svg viewBox="0 0 24 24">${ICONS[name]}</svg>`
  const html = env.html || ((text) => text)
  const setIcon = (element, name) => { element.innerHTML = html(icon(name)) }
  const $ = (id) => env.root.getElementById(id)
  const labels = env.labels || {}
  const hooks = env.hooks || {}
  const box = env.box
  let video = media.element
  // The video's events, listened to here, never on the video itself: YouTube can put a new video
  // element in place of a stuck one (followVideo), and they follow it
  const videoEvents = new EventTarget()
  const passOn = (event) => { videoEvents.dispatchEvent(new Event(event.type)) }
  const VIDEO_EVENTS = ['play', 'playing', 'pause', 'ended', 'waiting', 'canplay', 'seeking', 'seeked', 'timeupdate', 'durationchange', 'progress', 'resize', 'ratechange', 'volumechange']
  for (const kind of VIDEO_EVENTS) video.addEventListener(kind, passOn)
  const numbers = new Intl.NumberFormat(env.locale || undefined, { maximumFractionDigits: 2 })
  // Every percentage the players show (French "45 %"), from a part (0.45)
  const percent = new Intl.NumberFormat(env.locale || undefined, { style: 'percent' })
  const percentText = (part) => percent.format(part)

  box.insertAdjacentHTML('beforeend', html(`
  <div id="ui">
    <div id="shade"></div>
    <div id="header" hidden><div id="header-face"><img id="header-picture" alt="" referrerpolicy="no-referrer" hidden><div id="header-live"><i></i><span></span></div></div><div id="header-text"><div id="header-channel"></div><div id="header-line"></div></div></div>
    <button id="big">${icon('play')}</button>
    <div id="bottom">
      <div id="progress">
        <svg id="heat" viewBox="0 0 1000 100" preserveAspectRatio="none" hidden><path></path><path vector-effect="non-scaling-stroke"></path></svg>
        <div id="track"><div id="buffer"></div><div id="played"></div><div id="marked"></div><div id="marked-played"></div><div id="stretch" hidden></div></div>
        <div id="old-place" hidden></div>
        <div id="knob"></div>
        <div id="tip" hidden><div id="tip-picture" hidden></div><div id="tip-time"></div><div id="tip-info" hidden><span id="tip-day" hidden>${icon('clock')}<span></span></span><span id="tip-game" hidden></span></div><div id="tip-part" hidden><i></i><span></span></div><div id="tip-loaded" hidden></div></div>
      </div>
      <div id="upnext" hidden><div id="upnext-picture"></div><div id="upnext-label"></div><div id="upnext-title"></div></div>
      <div id="goto" hidden><div class="menu-title" id="goto-title"></div><input id="goto-text" type="text" spellcheck="false" autocomplete="off"><div id="goto-note"></div></div>
      <div id="bar">
        <button class="button" id="play"></button>
        <button class="button" id="next"></button>
        <button class="button" id="back"><svg viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg><b>${JUMP}</b></button>
        <button class="button" id="forward"><svg viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg><b>${JUMP}</b></button>
        <div id="volume">
          <button class="button" id="mute"></button>
          <input id="level" type="range" min="0" max="1" step="0.01">
          <span id="level-text"></span>
        </div>
        <button class="button" id="time"><span id="time-now"></span><span id="time-beside"></span></button>
        <button class="button" id="live" hidden><span id="live-dot"></span><span id="live-text"></span><span id="live-delay"></span></button>
        <div id="spacer"></div>
        <button class="button" id="subtitles" hidden></button>
        <button class="button" id="settings"><svg id="settings-wait" viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg><svg id="settings-gear" viewBox="0 0 24 24"><path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"/><circle cx="12" cy="12" r="3"/></svg><span id="settings-text"></span></button>
        <button class="button" id="chat-button"></button>
        <button class="button" id="full"></button>
      </div>
    </div>
  </div>
  <div id="thin-line" hidden><div></div></div>
  <button id="skip" hidden></button>
  <button id="jump-back" hidden>${icon('skipBack')}<span id="jump-back-time"></span></button>
  <button id="start-skip" hidden>${icon('skipStart')}<span id="start-skip-time"></span></button>
  <button id="start-back" hidden>${icon('skipBack')}<span id="start-back-text"></span></button>
  <div id="start-skip-card" hidden><div id="start-skip-picture"></div><div id="start-skip-label"></div></div>
  <div id="endcard" hidden><div id="endcard-picture"></div><div id="endcard-text"><div id="endcard-label"></div><div id="endcard-title"></div></div><button id="endcard-close">${icon('close')}</button></div>
  <div id="menus"><div id="menu-side" hidden></div><div id="menu" hidden></div></div>
  <div id="context" hidden></div>
  <div id="moments-box" hidden></div>
  <div id="parts-box" hidden><div id="parts-list"></div></div>
  <div id="spinner"><span></span></div>
  <div id="flash"></div>
  <div id="message" hidden><div id="message-text"></div><button id="retry"></button></div>`))

  // ---- Where the picture is, and the thin line under it ------------------------------------------
  // The picture inside the video's box (object-fit: contain, at its object-position), on screen; null
  // before the first frame. Also for the chat's frosted glass (chat.js).
  function picture() {
    if (!video.videoWidth) return null
    const area = video.getBoundingClientRect()
    const fit = Math.min(area.width / video.videoWidth, area.height / video.videoHeight)
    const width = video.videoWidth * fit
    const height = video.videoHeight * fit
    const place = parseFloat(getComputedStyle(video).objectPosition.split(' ')[1])
    return { left: area.left + (area.width - width) / 2, top: area.top + (area.height - height) * ((Number.isFinite(place) ? place : 50) / 100), width, height }
  }
  // The progress while the controls are hidden (mockup video-black-bars.html, 2B and 3A): right under
  // the picture, over its last pixels when there's no black below. A switch in ⚙️ → Progress bar, off
  // by default, kept per player like Preview stretch. On a live, only while behind (user, 2026-12-27):
  // at the live point it would just be full.
  const LINE_KEY = 'syncr-thin-line'
  const LINE_HEIGHT = 3 // px
  let lineOn = false
  try { lineOn = localStorage.getItem(LINE_KEY) === '1' } catch {}
  let lineWidth = 0 // in the screen's pixels, so its edges are sharp
  let lineFilled = -1
  // Shows from LINE_BEHIND on, goes once back at the live point: a live's length grows in steps, so
  // with one limit for both the line would blink near it
  const LINE_BEHIND = 60 // seconds
  let lineBehind = false
  function liveLine(length) {
    if (!media.live?.()) return true
    if (media.atLive()) lineBehind = false
    else if (length - target() > LINE_BEHIND) lineBehind = true
    return lineBehind
  }
  function toggleThinLine() {
    lineOn = !lineOn
    try { localStorage.setItem(LINE_KEY, lineOn ? '1' : '0') } catch {}
    placeLine()
  }
  function placeLine() {
    const shape = picture()
    const area = box.getBoundingClientRect()
    if (!shape || !area.width) return
    const bar = $('bottom').getBoundingClientRect() // as wide as the chat over the video leaves
    const below = shape.top + shape.height
    // The controls fit in the black part: no shade then, it would only darken the picture's end
    box.classList.toggle('bar-in-black', area.bottom - below >= bar.height)
    if (!lineOn) return drawTime()
    const scale = box.currentCSSZoom || 1 // the page's own zoom (offsetWidth is rounded: a blurred edge)
    const snap = (at) => Math.round(at * devicePixelRatio) / devicePixelRatio
    const height = Math.max(1, Math.round(LINE_HEIGHT * scale * devicePixelRatio)) / devicePixelRatio
    const left = snap(Math.max(shape.left, bar.left))
    const right = snap(Math.min(shape.left + shape.width, bar.right))
    const top = Math.min(snap(below), snap(area.bottom) - height)
    const line = $('thin-line').style
    line.left = `${(left - area.left) / scale}px`
    line.top = `${(top - area.top) / scale}px`
    line.width = `${Math.max(0, right - left) / scale}px`
    line.height = `${height / scale}px`
    lineWidth = Math.max(0, Math.round((right - left) * devicePixelRatio))
    lineFilled = -1
    drawTime()
  }
  // Several times a second, but touched only when it grows by a pixel
  function drawLine(part, length) {
    const line = $('thin-line')
    line.hidden = !lineOn || !length || !liveLine(length)
    if (line.hidden || !lineWidth) return
    const filled = Math.round(Math.min(part, 1) * lineWidth)
    if (filled === lineFilled) return
    lineFilled = filled
    line.firstElementChild.style.width = `${(filled / lineWidth) * 100}%`
  }

  // ---- Time -----------------------------------------------------------------------------------
  function clock(seconds) {
    const total = Math.max(0, Math.floor(seconds || 0))
    const hours = Math.floor(total / 3600)
    const minutes = Math.floor(total / 60) % 60
    const rest = String(total % 60).padStart(2, '0')
    return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`
  }

  let dragging = null // the moment being dragged to, 0 to 1
  // Quick jumps in a row (the 5 s buttons, arrow and number keys) each jump at once. Only faster
  // than a hand presses (a held key repeats about 30 times a second) they wait: one jump every
  // JUMP_GAP at most, to where the last one leads. Each jump drops what the player was downloading
  // (on Twitch the app still fetches it to the end), so a held key would only slow it down.
  const JUMP_GAP = 150 // ms
  // A jump cuts the sound from one spot of its wave to another, heard as a click (user 2026-12-14:
  // at every +5 s). Where hooks.smoothJumps (Twitch's player; YouTube's has no click), the sound
  // fades out (out), the video jumps once it's silent (wait), and the sound comes back once the new
  // spot plays: silent a moment more (hold), then fades in (in). ms. Measured in the pane: a jump
  // inside what's loaded reaches the sound chain within a few ms.
  const FADE = { out: 15, wait: 25, hold: 30, in: 40 }
  let pending = null // where the waiting jump leads, or none
  let gatherTimer = null
  let lastJump = 0
  const target = () => pending ?? media.time()
  // A quick jump lands on the nearest full picture (hooks.keyframe: Twitch has one every 2 s), so
  // it shows at once instead of rebuilding the frames up to the exact spot. The next 5 s step counts
  // from where the exact one would be (landed − exact, while skimming), so presses never add up wrong.
  const AIM_LASTS = 10000 // ms after the last quick jump
  let aim = { off: 0, at: 0 }
  const exactTarget = () => target() - (Date.now() - aim.at < AIM_LASTS ? aim.off : 0)
  function drawTime() {
    const length = media.duration() || 0
    const shown = dragging !== null ? dragging * length : target()
    const part = length ? shown / length : 0
    $('played').style.width = `${part * 100}%`
    $('track').style.setProperty('--played', `${part * 100}%`)
    $('knob').style.left = `${part * 100}%`
    drawLine(part, length)
    $('time-now').textContent = `${clock(shown)} / ${clock(length)}`
    const day = dayAt(shown)
    $('time-beside').textContent = day ? `· ${day}` : ''
    drawLive()
    fitBarIfChanged()
    // The loaded part shows at least as wide as the tip's area over it (loadedLeast): ~30 s ahead
    // on a long video is only a sliver under the knob
    const now = media.time()
    const loaded = media.bufferedEnd()
    const loadedEnd = loaded - now >= 1 ? Math.min(Math.max(loaded, now + loadedLeast()), length) : loaded
    $('buffer').style.width = `${length ? (loadedEnd / length) * 100 : 0}%`
    if (!$('tip').hidden && dragging === null && !jumpTip) tipLoaded()
  }

  // gathered: one of the quick jumps above; otherwise at once (the bar, a chapter)
  // A stream still live: "● LIVE" after the time (YouTube's way, user 2026-12-06), the dot red at
  // the live point, gray behind it, where a click goes back to the latest point the player can reach
  // While it's live, also behind it, the full-screen header has a badge on the channel's picture
  $('live-text').textContent = labels.live || 'LIVE'
  $('header-live').lastElementChild.textContent = labels.liveBadge || 'Live'
  function drawLive() {
    const on = !!media.live?.()
    $('live').hidden = !on
    $('header').classList.toggle('live', on)
    if (!on) return delayShown = null
    const behind = !media.atLive()
    $('live').classList.toggle('behind', behind)
    const delay = delayText()
    $('live-delay').textContent = delay && `~${delay}`
    $('live').title = behind ? labels.backToLive || '' : delay && (labels.liveDelay || '').replace('{delay}', delay)
  }
  // How late the picture is, after LIVE (user, 2026-12-30): "2 s", "2 min 05 s", "1 h 04 min" (the
  // same in English and French). Steady: another second only once it's clearly there
  let delayShown = null
  function delayText() {
    const delay = media.delay?.() ?? null
    if (delay === null) delayShown = null
    else if (Number.isFinite(delay) && (delayShown === null || Math.abs(delay - delayShown) > 0.7)) delayShown = Math.max(Math.round(delay), 0)
    if (delayShown === null) return ''
    const two = (number) => String(number).padStart(2, '0')
    const minutes = Math.floor(delayShown / 60)
    if (!minutes) return `${delayShown}\u00a0s`
    if (minutes < 60) return `${minutes}\u00a0min\u00a0${two(delayShown % 60)}\u00a0s`
    return `${Math.floor(minutes / 60)}\u00a0h\u00a0${two(minutes % 60)}\u00a0min`
  }
  // ---- A narrow bar (small window, large app scale): parts go in this order until the rest fits
  // uncut: the chapter's name (its button stays), the gear's text, the delay, the word LIVE (its dot stays: user 2026-12-06, the only quick way back),
  // ±5 s, the time, then the chat button while it can't show, the games or chapters button, ⏭. Measured, not
  // set widths: Twitch's bar has two buttons more than YouTube's, and texts change with the language.
  const DROPS = ['drop-part-name', 'drop-gear', 'drop-delay', 'drop-live', 'drop-jumps', 'drop-time', 'drop-chat', 'drop-games', 'drop-next']
  const cut = (element) => !!element && element.offsetParent !== null && element.scrollWidth > element.clientWidth + 0.5
  const barFits = (bar) => bar.scrollWidth <= bar.clientWidth && !cut($('time')) && !cut($('settings-text'))
  function fitBar() {
    const bar = $('bar')
    bar.classList.remove(...DROPS)
    for (const step of DROPS) {
      if (barFits(bar)) return
      bar.classList.add(step)
    }
  }
  // Only when something that takes room has changed (drawTime runs several times a second)
  let fitted = ''
  function fitBarIfChanged() {
    const bar = $('bar')
    const key = [$('bottom').clientWidth, $('time-now').textContent.length, $('time-beside').textContent.length, $('live-delay').textContent.length, $('settings-text').textContent, $('chapter-name')?.textContent, $('chat-button').className, ...[...bar.children].map((part) => (part.hidden ? 0 : 1))].join('|')
    if (key === fitted) return
    fitted = key
    fitBar()
  }
  new ResizeObserver(fitBarIfChanged).observe($('bottom'))

  $('live').onclick = () => {
    if (!$('live').classList.contains('behind')) return
    rememberPlace(media.duration() || 0)
    clearTimeout(gatherTimer)
    gatherTimer = pending = null
    fadeIn() // a jump that was fading out is dropped
    media.goLive()
    drawTime()
  }

  function jumpTo(seconds, gathered) {
    const length = media.duration()
    if (!length) return
    const clamp = (at) => Math.min(Math.max(at, 0), length - 0.5)
    const exact = clamp(seconds)
    const place = gathered ? clamp(hooks.keyframe?.(exact) ?? exact) : exact
    aim = gathered ? { off: place - exact, at: Date.now() } : { off: 0, at: 0 }
    const wait = gathered ? lastJump + JUMP_GAP - Date.now() : 0
    if (gathered) hooks.skimming?.(place, place >= target())
    if (gathered) showJumpTip(place)
    clearTimeout(gatherTimer)
    gatherTimer = null
    pending = place
    if (wait > 0) gatherTimer = setTimeout(endGathering, wait)
    else endGathering()
    drawTime()
  }
  function endGathering() {
    gatherTimer = null
    if (pending === null) return
    lastJump = Date.now()
    if (fadeOut()) {
      // pending stays set while the sound fades: a press meanwhile counts from where this one leads
      gatherTimer = setTimeout(() => {
        gatherTimer = null
        if (pending === null) return fadeIn() // gone back to live meanwhile
        const place = pending
        pending = null
        media.seek(place)
        fadeIn()
        drawTime()
      }, FADE.wait)
      return
    }
    const place = pending
    pending = null
    media.seek(place)
    drawTime()
  }

  // ---- Drawn on the bar -------------------------------------------------------------------------
  // Gaps cut the bar into parts (chapters, game changes); marked parts get a color, dimmer ahead
  // and full once played (muted parts, SponsorBlock's). Seconds; each player gives its own.
  let gaps = []
  let marked = [] // { start, end, color }
  const GAP = 2 // px
  const MARKED_MIN = 3 // px: a few seconds in a long video would be thinner than a pixel
  // Every edge lands on a whole screen pixel (one between two is drawn grey and soft): places are
  // worked out in the screen's pixels (app scale and Windows scaling included). Redrawn when the
  // bar's width on screen changes (the observer below).
  // Each part is its own plain box (one image layer each), never one long gradient with many hard
  // stops: past a few stops the browser squeezes a gradient into 256 steps, so on a wide bar every
  // edge smears over ~10 px and a thin gap can fade away.
  // boxes: [{ from, to, color }] in screen pixels from the bar's left → the three CSS lists
  function layers(boxes, screenPx) {
    const px = (pixels) => `${pixels / screenPx}px`
    return {
      image: boxes.map(({ color }) => `linear-gradient(${color}, ${color})`).join(', ') || 'none',
      size: boxes.map(({ from, to }) => `${px(to - from)} 100%`).join(', ') || 'auto',
      position: boxes.map(({ from }) => `${px(from)} 0`).join(', ') || '0 0',
    }
  }
  function setLayers(track, name, { image, size, position }) {
    track.style.setProperty(`--${name}-image`, image)
    track.style.setProperty(`--${name}-size`, size)
    track.style.setProperty(`--${name}-position`, position)
  }
  // The bar on screen: pixel(seconds, shift) → screen pixels from its left, on a whole pixel (shift:
  // moves the place first), its end, and screenPx: one CSS px on screen. Null while hidden.
  function barPixels() {
    const track = $('track')
    const length = media.duration()
    const area = track.getBoundingClientRect()
    if (!area.width) return null
    const ratio = window.devicePixelRatio || 1
    const left = area.left * ratio
    const width = area.width * ratio
    const screenPx = (area.width / (track.offsetWidth || area.width)) * ratio
    const pixel = (seconds, shift = 0) => Math.round(left + (seconds / length) * width + shift) - left
    return { length, pixel, end: Math.round(left + width) - left, screenPx }
  }
  function drawParts() {
    const track = $('track')
    const bar = barPixels()
    if (!bar) return // hidden: drawn once shown
    const { length, pixel, end, screenPx } = bar
    // The pieces between the gaps (the mask shows only them); none without gaps: the whole bar
    const gap = Math.max(1, Math.round(GAP * screenPx))
    const pieces = []
    let pieceStart = 0
    let cut = false
    for (const seconds of [...gaps].sort((a, b) => a - b)) {
      if (!length || seconds <= 0 || seconds >= length) continue
      const start = pixel(seconds, -gap / 2)
      if (start > pieceStart) pieces.push({ from: pieceStart, to: start, color: '#000' })
      pieceStart = start + gap
      cut = true
    }
    if (cut && end > pieceStart) pieces.push({ from: pieceStart, to: end, color: '#000' })
    setLayers(track, 'gaps', layers(pieces, screenPx))
    const least = Math.max(1, Math.round(MARKED_MIN * screenPx))
    const parts = []
    for (const part of [...marked].sort((a, b) => a.start - b.start)) {
      if (!length) break
      const from = pixel(part.start)
      parts.push({ from, to: Math.max(pixel(Math.min(part.end, length)), from + least), color: part.color })
    }
    setLayers(track, 'marked', layers(parts, screenPx))
  }
  // The bar's width in screen pixels changes with the window, the app scale and Windows scaling
  // (its height grows on hover, which moves no edge: skipped)
  let drawnWidth = 0
  new ResizeObserver(([entry]) => {
    const width = entry.devicePixelContentBoxSize?.[0]?.inlineSize ?? entry.contentRect.width
    if (width === drawnWidth) return
    drawnWidth = width
    drawParts()
  }).observe($('track'), { box: 'device-pixel-content-box' })
  // YouTube's "most replayed" curve over the bar (video-watch.js): [{ start, end, value 0-1 }] in
  // seconds, or none. A soft area, each part's value at its middle.
  let heat = []
  function drawHeat() {
    const length = media.duration()
    const shown = length > 0 && heat.length > 1
    $('heat').toggleAttribute('hidden', !shown) // an SVG has no .hidden
    if (!shown) return
    const x = (seconds) => Math.min(Math.max((seconds / length) * 1000, 0), 1000).toFixed(1)
    const y = (value) => (100 - Math.min(Math.max(value, 0), 1) * 100).toFixed(1)
    const points = heat.map((part) => `${x((part.start + part.end) / 2)},${y(part.value)}`)
    const first = heat[0]
    const last = heat[heat.length - 1]
    const line = `M0,${y(first.value)} L${points.join(' L')} L1000,${y(last.value)}`
    $('heat').firstChild.setAttribute('d', `${line} L1000,100 L0,100 Z`)
    $('heat').lastChild.setAttribute('d', line)
  }
  const setHeat = (list) => { heat = list || []; drawHeat() }
  videoEvents.addEventListener('durationchange', drawHeat)
  const setGaps = (list) => { gaps = list; drawParts() }
  const setMarked = (list) => { marked = list; drawParts() }
  // The marked part drawn at that second (for the tip): a short one counts as wide as it's drawn,
  // unless another part is really there (two kinds of parts can touch, Twitch's muted ones)
  function markedAt(seconds) {
    const length = media.duration()
    if (!length) return null
    const least = (MARKED_MIN / ($('track').clientWidth || 1)) * length
    return marked.find((part) => seconds >= part.start && seconds < part.end)
      || marked.find((part) => seconds >= part.start && seconds < Math.max(part.end, part.start + least)) || null
  }
  videoEvents.addEventListener('durationchange', drawParts)

  // ---- Preview pictures in the tip --------------------------------------------------------------
  // One small picture from a sheet of many. picture: { address, width, height, cols, column, row }
  // (the sheet's size and where in it), or null. Shown 220 wide; none in a small player.
  const PICTURE = { width: 220, needsWidth: 260, needsHeight: 220 }
  const sheets = new Map() // address: 'loading', 'ready' or 'failed'
  const SHEET_RETRY = 60000 // ms a failed sheet stays failed
  let wantedPicture = null
  const pictureRoom = () => box.clientWidth >= PICTURE.needsWidth && box.clientHeight >= PICTURE.needsHeight
  const keptSheets = [] // loaded sheets, held so the browser keeps them ready to draw
  // Resolves once the sheet is ready or failed
  function loadSheet(address) {
    if (sheets.has(address)) return Promise.resolve()
    sheets.set(address, 'loading')
    return new Promise((done) => {
      const image = new Image()
      image.onload = async () => {
        await image.decode().catch(() => {}) // unpacked now, not on the first hover
        keptSheets.push(image)
        sheets.set(address, 'ready')
        done()
        if (wantedPicture?.address === address && !$('tip').hidden) showPicture(wantedPicture)
      }
      image.onerror = () => {
        sheets.set(address, 'failed')
        // Tried again later: a live's newest sheet may not be online yet (video-watch.js)
        setTimeout(() => sheets.delete(address), SHEET_RETRY)
        done()
        if (wantedPicture?.address !== address) return
        $('tip-picture').hidden = true
        drawStretch(null)
      }
      image.src = address
    })
  }
  // All sheets downloaded ahead, a few at a time, in the given order (nearest first), so a quick
  // sweep over the bar finds them ready. A sheet hovered meanwhile still loads at once.
  const SHEETS_AT_ONCE = 3
  function preloadSheets(addresses) {
    const waiting = [...new Set(addresses)]
    const next = () => {
      const address = waiting.shift()
      if (address) loadSheet(address).then(next)
    }
    for (let i = 0; i < SHEETS_AT_ONCE; i++) next()
  }
  function showPicture(picture) {
    const tipPicture = $('tip-picture')
    wantedPicture = pictureRoom() ? picture : null
    drawStretch(wantedPicture)
    if (!wantedPicture) return void (tipPicture.hidden = true)
    const { address } = picture
    loadSheet(address)
    const state = sheets.get(address)
    tipPicture.hidden = state === 'failed'
    if (state === 'failed') drawStretch(null)
    const scale = PICTURE.width / picture.width
    tipPicture.style.width = `${PICTURE.width}px`
    tipPicture.style.height = `${Math.round(picture.height * scale)}px`
    // A dark box until its sheet is here
    if (state !== 'ready') return void (tipPicture.style.backgroundImage = 'none')
    tipPicture.style.backgroundImage = `url("${address}")`
    tipPicture.style.backgroundSize = `${Math.round(picture.cols * picture.width * scale)}px auto`
    tipPicture.style.backgroundPosition = `-${Math.round(picture.column * picture.width * scale)}px -${Math.round(picture.row * picture.height * scale)}px`
  }
  // The tip's dim lines under the time: a name (game, chapter), then a marked part with its color
  function tipLines(name, part) {
    $('tip-game').textContent = name || ''
    $('tip-game').hidden = !name
    $('tip-info').hidden = !name && $('tip-day').hidden
    $('tip-part').hidden = !part
    if (!part) return
    $('tip-part').querySelector('i').style.background = part.color
    $('tip-part').querySelector('span').textContent = part.text
  }

  // The tip's time: the hovered one with its time of day (each player's fillTip calls it before
  // showPicture). A shown picture that tells its stretch (picture.from / .to, seconds) turns it into
  // the stretch's start and draws that stretch on the bar as a white band, so it's clear the picture
  // is the start of it and how long it lasts. Twitch's own pictures while live have no stretch.
  // Its switch in ⚙️ → Progress bar, in each player's own part of the menu (on by default; off:
  // the hovered time only, as before). Each player keeps its own (Twitch's page and YouTube's).
  const STRETCH_KEY = 'syncr-preview-stretch'
  let stretchOn = true
  try { stretchOn = localStorage.getItem(STRETCH_KEY) !== '0' } catch {}
  function togglePreviewStretch() {
    stretchOn = !stretchOn
    try { localStorage.setItem(STRETCH_KEY, stretchOn ? '1' : '0') } catch {}
  }
  let tipSeconds = 0
  function tipTime(seconds) {
    tipSeconds = seconds
    drawStretch(null)
  }
  function drawStretch(picture) {
    const bar = barPixels()
    const stretch = stretchOn && bar?.length > 0 && picture?.from >= 0 && picture.to > picture.from ? picture : null
    const at = stretch ? stretch.from : tipSeconds
    const day = dayAt(at)
    // Only the place in the video on top; the time of day under it, with a clock so it doesn't read
    // as a length (the stretch's end is the white band's edge: user 2026-12-16, option B)
    $('tip-time').textContent = clock(at)
    $('tip-day').querySelector('span').textContent = day
    $('tip-day').hidden = !day
    $('tip-info').hidden = !day && $('tip-game').hidden
    $('stretch').hidden = !stretch
    if (!stretch) return
    // Both edges on whole screen pixels (as the marked parts), 2 px wide at least
    const { pixel, screenPx } = bar
    const from = pixel(stretch.from)
    const to = Math.max(pixel(Math.min(stretch.to, bar.length)), from + Math.max(1, Math.round(2 * screenPx)))
    $('stretch').style.left = `${from / screenPx}px`
    $('stretch').style.width = `${(to - from) / screenPx}px`
  }
  function fillTip(seconds) {
    if (hooks.fillTip) return hooks.fillTip(seconds)
    tipTime(seconds)
  }
  // Over the loaded part ahead: how much is there, so it's clear how far it plays without internet,
  // and where it ends (the drawn part and its hover zone are at least 12 px wide, minutes past the
  // real end on a long video: user 2026-12-15). Behind a switch in ⚙️ → Progress bar, off by
  // default (user 2026-12-16), kept per player like Preview stretch.
  const LOADED_KEY = 'syncr-tip-loaded'
  let loadedOn = false
  try { loadedOn = localStorage.getItem(LOADED_KEY) === '1' } catch {}
  function toggleTipLoaded() {
    loadedOn = !loadedOn
    try { localStorage.setItem(LOADED_KEY, loadedOn ? '1' : '0') } catch {}
  }
  let hovered = 0
  // At least 12 px wide from the knob (in seconds): on a long video a few minutes are only a sliver
  function loadedLeast() { return (12 / ($('progress').clientWidth || 1)) * media.duration() }
  function tipLoaded() {
    const now = media.time()
    const ahead = media.bufferedEnd() - now
    const least = loadedLeast()
    const over = loadedOn && dragging === null && ahead >= 1 && hovered >= now - least / 4 && hovered <= now + Math.max(ahead, least)
    $('tip-loaded').hidden = !over
    if (over) $('tip-loaded').textContent = (labels.loadedUntil || '{end}').replace('{end}', clock(now + ahead))
  }
  const partAt = (event) => {
    const area = $('progress').getBoundingClientRect()
    return Math.min(Math.max((event.clientX - area.left) / area.width, 0), 1)
  }
  // Over that part of the bar (0 to 1), inside the window near both ends
  function placeTip(part) {
    const width = $('progress').clientWidth
    const half = $('tip').offsetWidth / 2
    $('tip').style.left = `${Math.min(Math.max(part * width, half), width - half)}px`
  }
  $('progress').addEventListener('pointermove', (event) => {
    hideJumpTip()
    const part = partAt(event)
    const length = media.duration()
    $('tip').hidden = !length
    if (length) fillTip(part * length)
    hovered = part * length
    tipLoaded()
    placeTip(part)
    if (dragging !== null) {
      dragging = part
      drawTime()
    }
  })
  $('progress').addEventListener('pointerleave', () => { if (dragging === null) $('tip').hidden = true })
  $('progress').addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !media.duration()) return
    $('progress').setPointerCapture(event.pointerId)
    dragging = partAt(event)
    box.classList.add('dragging')
    drawTime()
  })
  const endDrag = (apply) => {
    if (dragging === null) return
    const part = dragging
    dragging = null
    box.classList.remove('dragging')
    if (apply) farJump(part * media.duration())
    if (!$('progress').matches(':hover')) $('tip').hidden = true
  }
  $('progress').addEventListener('pointerup', () => endDrag(true))
  $('progress').addEventListener('pointercancel', () => endDrag(false))

  // ---- The tip while jumping (YouTube: hooks.pictureWhileJumping) ------------------------------
  // A quick jump shows the hover tip over where it heads, with that spot's preview picture, until
  // the player shows the real frame (behind a live YouTube freezes on the old one ~0.5–1 s). Only
  // with a picture: none in a small player, nor in a live's last minute (the hook says no). The
  // spinner waits behind it, the controls stay shown. A bar click doesn't: its picture was hovered.
  const JUMP_TIP_LEAST = 500 // ms after the last jump (as long as its flash)
  const JUMP_TIP_MOST = 4000 // ms after the last jump: still loading, the spinner takes over
  let jumpTip = false
  let jumpTipAt = 0
  let jumpTipTimer = null
  function showJumpTip(seconds) {
    if (!hooks.pictureWhileJumping || dragging !== null || $('progress').matches(':hover')) return
    const length = media.duration()
    if (!length || !hooks.pictureWhileJumping(seconds)) return hideJumpTip()
    fillTip(seconds)
    if ($('tip-picture').hidden) return hideJumpTip() // no room, or its sheet failed
    jumpTip = true
    jumpTipAt = Date.now()
    $('tip-loaded').hidden = true
    $('tip').hidden = false
    placeTip(seconds / length)
    $('spinner').hidden = true
    wake()
    checkJumpTip()
  }
  function hideJumpTip() {
    clearTimeout(jumpTipTimer)
    jumpTipTimer = null
    if (!jumpTip) return
    jumpTip = false
    if (dragging === null && !$('progress').matches(':hover')) $('tip').hidden = true
    if (box.classList.contains('loading') && spinnerTimer === null) $('spinner').hidden = false
  }
  // Called again when loading ends (loading())
  function checkJumpTip() {
    if (!jumpTip) return
    clearTimeout(jumpTipTimer)
    const since = Date.now() - jumpTipAt
    const busy = box.classList.contains('loading')
    if (since >= JUMP_TIP_MOST || (since >= JUMP_TIP_LEAST && !busy)) return hideJumpTip()
    jumpTipTimer = setTimeout(checkJumpTip, (busy ? JUMP_TIP_MOST : JUMP_TIP_LEAST) - since)
  }

  // ---- Controls that fade -----------------------------------------------------------------------
  // Paused too (user, 2026-11-16): they and the big play button fade the same way
  let quietTimer
  function rest() {
    if (!box.classList.contains('quiet')) placeLine()
    box.classList.add('quiet')
  }
  const keepShowing = () => dragging !== null || jumpTip || !$('menu').hidden || contextOpen() || !$('parts-box').hidden || !$('goto').hidden || $('bottom').matches(':hover') || !!hooks.keepShowing?.()
  function wake() {
    box.classList.remove('quiet')
    clearTimeout(quietTimer)
    quietTimer = setTimeout(() => {
      if (keepShowing()) return wake()
      rest()
      // The pointer hides with them (cursor: none), but the window sometimes only shows that once
      // the mouse moves: the app hides it too (video_window.rs), when it rests on the video (not on
      // the chat over it in full screen)
      if (box.matches(':hover')) fetch('https://syncr-video.localhost/hide-pointer', { mode: 'no-cors', cache: 'no-store' }).catch(() => {})
    }, QUIET_AFTER)
  }
  box.addEventListener('pointermove', wake)
  box.addEventListener('pointerdown', wake)
  document.documentElement.addEventListener('pointerleave', () => {
    if (!keepShowing()) rest()
  })

  const lineMoves = new ResizeObserver(placeLine)
  for (const element of [box, video, $('bottom')]) lineMoves.observe(element)
  videoEvents.addEventListener('resize', placeLine) // the picture's own shape

  let flashTimer
  function flash(text, showFor = 500) {
    const shown = $('flash')
    shown.textContent = text
    shown.classList.add('show')
    clearTimeout(flashTimer)
    flashTimer = setTimeout(() => shown.classList.remove('show'), showFor)
  }

  // ---- Buttons ----------------------------------------------------------------------------------
  // What the user asked for, as a reload after an error also stops the video
  let userPaused = false
  function togglePlay() {
    userPaused = !media.paused()
    if (userPaused) media.pause()
    else media.play()
  }

  function drawPlay() {
    const paused = media.paused()
    box.classList.toggle('paused', paused)
    setIcon($('play'), paused ? 'play' : 'pause')
    $('play').title = paused ? labels.play : labels.pause
    $('big').title = labels.play
    if (paused) wake()
  }
  for (const kind of ['play', 'pause', 'ended']) videoEvents.addEventListener(kind, drawPlay)

  // The spinner only after SPINNER_AFTER of waiting: a jump into what's already downloaded is done
  // sooner, and a spinner flashing then made it look slow. The big play button hides at once.
  const SPINNER_AFTER = 300 // ms
  let spinnerTimer = null
  function loading(on) {
    box.classList.toggle('loading', on)
    // (not while the tip shows where a jump heads: hideJumpTip shows it then)
    if (on && spinnerTimer === null && $('spinner').hidden) spinnerTimer = setTimeout(() => { spinnerTimer = null; $('spinner').hidden = jumpTip }, SPINNER_AFTER)
    if (on) return
    checkJumpTip()
    clearTimeout(spinnerTimer)
    spinnerTimer = null
    $('spinner').hidden = true
  }
  videoEvents.addEventListener('waiting', () => loading(true))
  videoEvents.addEventListener('seeking', () => loading(true))
  videoEvents.addEventListener('playing', () => loading(false))
  videoEvents.addEventListener('canplay', () => loading(false))
  videoEvents.addEventListener('seeked', () => { if (video.readyState >= 3) loading(false) })
  videoEvents.addEventListener('ended', () => loading(false))
  videoEvents.addEventListener('timeupdate', drawTime)
  videoEvents.addEventListener('durationchange', drawTime)
  videoEvents.addEventListener('progress', drawTime)
  // A live paused, or stopped to load: no event comes, but the delay after LIVE goes on growing
  setInterval(() => { if (media.delay && media.live?.()) drawTime() }, 500)

  $('play').onclick = togglePlay
  $('big').onclick = togglePlay
  $('back').onclick = () => jumpTo(exactTarget() - JUMP, true)
  $('forward').onclick = () => jumpTo(exactTarget() + JUMP, true)
  $('back').title = labels.back
  $('forward').title = labels.forward

  // ---- Next video (⏭, Shift+N): the next one of the list it was opened from (videoPlayer.ts). The
  // app plays it (through video_window.rs's /next). Hovered, a card above the button shows its
  // picture and title; none: grayed, with "No next video".
  let next = env.next || null
  setIcon($('next'), 'next')
  function drawNext() {
    const button = $('next')
    button.classList.toggle('off', !next)
    button.title = next ? '' : labels.noNext || ''
    for (const card of ['upnext', 'endcard']) {
      $(`${card}-label`).textContent = labels.nextUp || ''
      $(`${card}-title`).textContent = next?.title || ''
      // Cut at 2 lines: the whole title on hover (the card over ⏭ lets the mouse through)
      if (card === 'endcard') $(`${card}-title`).title = next?.title || ''
      const picture = $(`${card}-picture`)
      picture.replaceChildren()
      picture.hidden = !next?.thumbnail
      if (next?.thumbnail) {
        const image = document.createElement('img')
        image.alt = ''
        image.onerror = () => { picture.hidden = true }
        image.src = next.thumbnail
        picture.append(image)
      }
    }
    if (!next) $('upnext').hidden = true
    drawEndCard()
  }
  function playNext() {
    if (!next) return
    $('upnext').hidden = true
    $('endcard').hidden = true
    fetch('https://syncr-video.localhost/next', { mode: 'no-cors', cache: 'no-store' }).catch(() => {})
  }
  // The same card in the last END_CARD_FOR seconds, over the video (it stays when the controls
  // fade): a click plays it now, ✕ hides it for this video. Not on videos shorter than twice that.
  const END_CARD_FOR = 20 // seconds
  let endCardClosed = false
  function drawEndCard() {
    const length = media.duration()
    // Not while live: its end moves on (player.js)
    const show = !!next && !endCardClosed && !media.live?.() && Number.isFinite(length) && length > END_CARD_FOR * 2 && length - media.time() <= END_CARD_FOR
    $('endcard').hidden = !show
  }
  $('endcard').onclick = playNext
  $('endcard-close').title = labels.close || ''
  $('endcard-close').onclick = (event) => {
    event.stopPropagation()
    endCardClosed = true
    drawEndCard()
  }
  for (const kind of ['timeupdate', 'durationchange', 'seeked']) videoEvents.addEventListener(kind, drawEndCard)
  // Its left edge over the button's, kept inside the player
  function showUpNext() {
    if (!next) return
    const card = $('upnext')
    card.hidden = false
    const room = $('bottom').clientWidth - card.offsetWidth - 12
    card.style.left = `${Math.max(12, Math.min($('next').offsetLeft, room))}px`
  }
  $('next').onclick = playNext
  $('next').onmouseenter = showUpNext
  $('next').onmouseleave = () => { $('upnext').hidden = true }
  // ---- Past the waiting screen (startSkip.js finds it) -------------------------------------------
  // A small button at the bottom left, outside the fading controls: until the video reaches the
  // true start, or it's used. Hovered: the picture there. shown: { at: seconds, picture (as
  // showPicture's), onUse() }, or null.
  let startSkip = null
  function setStartSkip(shown) {
    startSkip = shown || null
    $('start-skip').hidden = !startSkip
    $('start-skip-card').hidden = true
    if (!startSkip) return
    $('start-skip-time').textContent = clock(startSkip.at)
    $('start-skip').title = labels.startSkip
    $('start-skip-label').textContent = labels.startSkip
    drawStartSkip()
  }
  function drawStartSkip() {
    if (startSkip && media.time() >= startSkip.at - 5) setStartSkip(null) // there already: gone for good
  }
  for (const kind of ['timeupdate', 'seeked']) videoEvents.addEventListener(kind, drawStartSkip)
  $('start-skip').onclick = () => {
    const used = startSkip
    if (!used) return
    setStartSkip(null)
    jumpTo(used.at)
    used.onUse?.()
  }
  $('start-skip').onmouseenter = () => {
    const picture = startSkip?.picture
    if (!picture || !pictureRoom()) return
    const box = $('start-skip-picture')
    const scale = START_CARD / picture.width
    box.style.width = `${START_CARD}px`
    box.style.height = `${Math.round(picture.height * scale)}px`
    box.style.backgroundImage = 'none' // a dark box until its sheet is here
    const image = new Image()
    image.onload = () => {
      if (startSkip?.picture !== picture) return
      box.style.backgroundImage = `url("${picture.address}")`
      box.style.backgroundSize = `${Math.round(picture.cols * picture.width * scale)}px auto`
      box.style.backgroundPosition = `-${Math.round(picture.column * picture.width * scale)}px -${Math.round(picture.row * picture.height * scale)}px`
    }
    image.src = picture.address
    $('start-skip-card').hidden = false
  }
  $('start-skip').onmouseleave = () => { $('start-skip-card').hidden = true }
  const START_CARD = 176 // px: as wide as ⏭'s card
  // After a skip by itself: the same small button says Back for 8 s. shown: { from: seconds,
  // onBack() }, or null.
  let startBack = null
  let startBackTimer
  const START_BACK_SHOWS = 8000 // ms
  function setStartBack(shown) {
    clearTimeout(startBackTimer)
    startBack = shown || null
    $('start-back').hidden = !startBack
    if (!startBack) return
    setStartSkip(null)
    $('start-back-text').textContent = labels.menuBack
    $('start-back').title = labels.startBack
    startBackTimer = setTimeout(() => setStartBack(null), START_BACK_SHOWS)
  }
  $('start-back').onclick = () => {
    const used = startBack
    if (!used) return
    setStartBack(null)
    jumpTo(used.from)
    used.onBack?.()
  }

  // ---- Back to where you were, after a far jump (user 2026-12-23, mockup video-back-after-jump.html C)
  // A slip on a long video (1 px of the bar can be 45 s) loses the place. After a jump of FAR or more
  // by the bar, 0–9, Go to, a chapter, a game or LIVE: a button with the old time and a dot there on
  // the bar for BACK_SHOWS; Backspace works until the next far jump, and once more returns. Jumps in a
  // row lead back to the last place really watched (WATCHED seconds played there), not to the jump before.
  // While the button shows, <html data-syncr-jumped> holds back what the app is told (video-watch.js):
  // the kept place, watched near the end, closed at the end. An end it held back is told once the button
  // goes, unless you went back.
  const FAR = 60 // seconds
  const WATCHED = 10 // seconds played
  const BACK_SHOWS = 8000 // ms
  let oldPlace = null // seconds, or none
  let watchedHere = 0 // seconds played since the last far jump
  let playedTo = 0
  let jumpBackTimer
  videoEvents.addEventListener('timeupdate', () => {
    const now = media.time()
    if (now > playedTo && now - playedTo < 2) watchedHere += now - playedTo // more: a jump
    playedTo = now
    if (!$('jump-back').hidden) placeOldMark() // a live's bar grows
  })
  function placeOldMark() {
    $('old-place').style.left = `${(oldPlace / (media.duration() || 1)) * 100}%`
  }
  function showJumpBack(on) {
    clearTimeout(jumpBackTimer)
    $('jump-back').hidden = $('old-place').hidden = !on
    if (on) {
      $('jump-back-time').textContent = clock(oldPlace)
      placeOldMark()
      jumpBackTimer = setTimeout(() => showJumpBack(false), BACK_SHOWS)
    }
    if (document.documentElement.hasAttribute('data-syncr-jumped') === on) return
    document.documentElement.toggleAttribute('data-syncr-jumped', on)
    if (!on) dispatchEvent(new Event('syncr-jump-over'))
  }
  // Before the video moves, so an end it had reached would still look like one
  function wentBack() {
    dispatchEvent(new Event('syncr-jump-undone'))
    showJumpBack(false)
  }
  function rememberPlace(to) {
    const skimming = oldPlace !== null && watchedHere < WATCHED
    const from = skimming ? oldPlace : target()
    if (Math.abs(to - from) < FAR) {
      if (skimming) forgetPlace() // found the way back by hand
      return
    }
    if (from < WATCHED) return // nothing watched yet to go back to
    oldPlace = from
    watchedHere = 0
    showJumpBack(true)
  }
  function forgetPlace() {
    oldPlace = null
    watchedHere = 0
    wentBack()
  }
  function farJump(seconds, gathered) {
    if (media.duration()) rememberPlace(Math.min(Math.max(seconds, 0), media.duration()))
    jumpTo(seconds, gathered)
  }
  function jumpBackThere() {
    if (oldPlace === null) return
    const place = oldPlace
    oldPlace = target() // Backspace again: there and back
    watchedHere = Infinity // the place gone back to is the one watched
    // The end had stopped it. Only once there: play() at the end starts from 0:00
    if (video.ended) videoEvents.addEventListener('seeked', () => media.play(), { once: true })
    jumpTo(place)
    wentBack()
  }
  $('jump-back').onclick = jumpBackThere
  $('jump-back').title = `${labels.jumpBack} (${labels.keyBackspace})`

  // A new video in the same page (video-watch.js): its own end card again
  function setNext(shown) {
    next = shown || null
    endCardClosed = false
    drawNext()
  }
  drawNext()

  // A click on the picture: closes the menu if it's open, otherwise play or pause
  env.surface.addEventListener('click', () => {
    if (skipClick) skipClick = false // it only closed the right-click menu
    else if (performance.now() - goneOnAt < 400) return // it closed the note's box, and the video already goes on
    else if (partsShown) closeParts()
    else if (!$('goto').hidden) closeGoTo()
    else if (!$('menu').hidden) closeMenu()
    else if (!hooks.pictureClick?.()) togglePlay()
  })
  env.surface.addEventListener('dblclick', toggleFull)
  box.addEventListener('contextmenu', (event) => event.preventDefault())

  // ---- Right-click on the picture: copy the video's link, or the link at the current second ----
  // Same look as the ⚙️ menu, at the mouse, kept inside the player.
  let skipClick = false
  const contextOpen = () => !$('context').hidden || !$('moments-box').hidden
  function closeContext() {
    $('context').hidden = true
    closeMoments()
    momentsFrame = null
    $('moments-box').textContent = ''
  }
  async function copyText(text) {
    let copied = true
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      // When the page may not use the clipboard: the old way, a hidden box selected and copied
      const field = document.createElement('textarea')
      field.value = text
      field.style.cssText = 'position: fixed; top: 0; left: 0; opacity: 0'
      document.body.append(field)
      field.select()
      copied = document.execCommand('copy')
      field.remove()
    }
    flash(copied ? labels.linkCopied : labels.linkNotCopied, 1200)
  }
  // "Note at 12:34…" (not on trailers: no label): paused while the app's box is open over the video.
  // Once it's closed, or couldn't open, the video goes on if it was playing.
  let playAfterNote = false
  let goneOnAt = -1000
  async function noteMoment(at, shot) {
    playAfterNote = !media.paused()
    if (playAfterNote) media.pause()
    hooks.noteMoment(at, await jpegOf(shot))
  }
  // The picture on screen, kept as the menu opens: the video goes on under it. 640 px at most.
  function takeShot() {
    const { videoWidth, videoHeight } = video
    if (!videoWidth || video.readyState < 2) return null
    const scale = Math.min(1, 640 / Math.max(videoWidth, videoHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(videoWidth * scale)
    canvas.height = Math.round(videoHeight * scale)
    const context = canvas.getContext('2d')
    context.imageSmoothingQuality = 'high'
    context.drawImage(video, 0, 0, canvas.width, canvas.height)
    return canvas
  }
  // null when the browser refuses to give it: the note goes without
  async function jpegOf(shot) {
    try {
      const blob = shot && await new Promise((done) => shot.toBlob(done, 'image/jpeg', 0.85))
      return blob ? await blob.arrayBuffer() : null
    } catch {
      return null
    }
  }
  function momentDone() {
    if (playAfterNote && media.paused()) {
      media.play()
      goneOnAt = performance.now()
    }
    playAfterNote = false
  }
  env.surface.addEventListener('contextmenu', (event) => {
    if (!media.link) return
    closeContext() // still open: the menu key, not the mouse
    closeMenu()
    closeParts()
    closeGoTo()
    hooks.beforeMenu?.()
    const at = Math.floor(media.time())
    const menu = $('context')
    menu.textContent = ''
    const line = (iconName, text, action, allowed = true, hint = '') => {
      const button = document.createElement('button')
      button.className = 'menu-item'
      button.disabled = !allowed
      if (hint) button.title = hint
      const name = document.createElement('span')
      name.className = 'menu-name'
      name.insertAdjacentHTML('beforeend', html(icon(iconName)))
      name.append(text)
      button.append(name)
      button.onclick = () => { closeContext(); action() }
      menu.append(button)
    }
    line('copy', labels.copyLink, () => copyText(media.link()))
    line('clock', (labels.copyLinkAt || '{time}').replace('{time}', clock(at)), () => copyText(media.link(at)), at > 0)
    if (hooks.noteMoment && labels.noteAt) {
      const shot = at > 0 ? takeShot() : null
      line('note', labels.noteAt.replace('{time}', clock(at)), () => noteMoment(at, shot), at > 0)
    }
    // Teaches the channel its waiting screen by hand (startSkip.js): { allowed, hint, run() }, or none
    const remember = hooks.rememberStart?.()
    if (remember) line('skipStart', labels.rememberStart, remember.run, remember.allowed, remember.hint)
    // The ones already saved: a line that opens their list
    const saved = hooks.moments?.() || 0
    if (saved && labels.moments) {
      const separator = document.createElement('div')
      separator.className = 'menu-separator'
      menu.append(separator)
      line('moments', labels.moments)
      const row = menu.lastChild
      row.classList.add('menu-moments')
      const value = document.createElement('span')
      value.className = 'menu-value'
      value.textContent = saved
      value.insertAdjacentHTML('beforeend', html(icon('chevronRight')))
      row.append(value)
      row.onclick = () => openMoments(saved, false)
      prepareMoments()
      // Opens at once under the mouse; over another line it stays a little
      menu.onpointerover = ({ target }) => {
        clearTimeout(momentsTimer)
        if (row.contains(target)) openMoments(saved, true)
        else if (target !== menu) momentsTimer = setTimeout(closeMoments, MOMENTS_STAY)
      }
    } else menu.onpointerover = null
    menu.hidden = false
    // In the player's own pixels: the app's scale is a zoom on it
    const area = box.getBoundingClientRect()
    const scale = area.width / box.offsetWidth || 1
    const x = (event.clientX - area.left) / scale
    const y = (event.clientY - area.top) / scale
    menu.style.left = `${Math.max(8, Math.min(x, box.offsetWidth - menu.offsetWidth - 8))}px`
    menu.style.top = `${Math.max(8, Math.min(y, box.offsetHeight - menu.offsetHeight - 8))}px`
    wake()
  })

  // ---- The saved moments' list, beside the right-click menu --------------------------------------
  // In a frame: this page may be YouTube's, which must not read your words (video_window.rs, MOMENTS).
  // It only says when it's ready, which second was clicked, or to close.
  const MOMENT_ROW = 44 // as in moments.html
  const MOMENTS_STAY = 300 // ms: time to cross the lines above on the way to the list's first moments
  let momentsFrame = null
  let momentsTimer
  // Loaded as the menu opens, so the list is there once it shows
  function prepareMoments() {
    momentsFrame = document.createElement('iframe')
    momentsFrame.src = hooks.momentsPage
    momentsFrame.style.visibility = 'hidden' // until its lines are there: an empty frame can be white
    const back = document.createElement('button')
    back.className = 'menu-item menu-back'
    back.innerHTML = html(icon('chevronLeft'))
    back.append(labels.menuBack)
    back.onclick = () => {
      closeMoments()
      $('context').hidden = false
    }
    $('moments-box').replaceChildren(back, momentsFrame)
  }
  function closeMoments() {
    clearTimeout(momentsTimer)
    $('moments-box').hidden = true
    $('context').querySelector('.menu-moments')?.classList.remove('open')
  }
  // On the menu's right, else its left. No room on either side: in its place, with a way back, only
  // on a click (a hover never takes the menu away from under the mouse).
  function openMoments(count, byHover) {
    clearTimeout(momentsTimer)
    const menu = $('context')
    const list = $('moments-box')
    if (!list.hidden) return
    const from = { left: menu.offsetLeft, top: menu.offsetTop, width: menu.offsetWidth, height: menu.offsetHeight }
    list.hidden = false
    list.classList.remove('instead', 'unfold', 'to-left')
    const width = list.offsetWidth
    const onRight = from.left + from.width + 6
    const onLeft = from.left - 6 - width
    const beside = onRight + width <= box.offsetWidth - 8 ? onRight : onLeft >= 8 ? onLeft : null
    if (beside === null && byHover) {
      list.hidden = true
      return
    }
    list.classList.toggle('instead', beside === null)
    menu.hidden = beside === null
    momentsFrame.style.height = `${count * MOMENT_ROW + 12}px` // squeezed when the player is lower: it scrolls
    const { offsetHeight: height } = list
    // Its top with the menu's; shorter than it: its bottom, where the line is
    const top = beside !== null && height < from.height ? from.top + from.height - height : from.top
    const left = beside ?? Math.min(from.left, box.offsetWidth - width - 8)
    list.style.left = `${Math.max(8, left)}px`
    list.style.top = `${Math.max(8, Math.min(top, box.offsetHeight - height - 8))}px`
    if (beside === null) return
    menu.querySelector('.menu-moments').classList.add('open')
    list.classList.toggle('to-left', beside === onLeft)
    list.classList.add('unfold')
  }
  $('moments-box').onpointerenter = () => clearTimeout(momentsTimer)
  addEventListener('message', ({ source, data }) => {
    if (!momentsFrame || source !== momentsFrame.contentWindow) return
    const at = data?.syncrMoment
    if (at === 'ready') momentsFrame.style.visibility = ''
    if (at !== 'close' && !Number.isFinite(at)) return
    closeContext()
    if (at === 'close') return
    // Plays from there, also when paused (paused while it loads, YouTube only says it's loading). The
    // end had stopped it: once there, as play() at the end starts from 0:00
    const { ended } = video
    const paused = media.paused() || video.paused
    if (ended) videoEvents.addEventListener('seeked', () => media.play(), { once: true })
    farJump(at)
    if (paused && !ended) media.play()
  })
  // A press anywhere else closes it (on the picture, without also playing or pausing)
  addEventListener('pointerdown', (event) => {
    skipClick = false
    if (!contextOpen() || event.composedPath().some((one) => one === $('context') || one === $('moments-box'))) return
    closeContext()
    skipClick = event.button === 0
  }, true)
  // A click in the saved moments' list takes the keyboard to their frame: not a click elsewhere
  addEventListener('blur', () => { if (!momentsFrame || focused() !== momentsFrame) closeContext() })
  addEventListener('resize', closeContext)
  // The keyboard always stays with the page: Space on a clicked button would press it again
  const focused = () => env.root.activeElement
  const typing = () => !!focused()?.matches('input[type=text]')
  box.addEventListener('click', () => {
    if (focused() && focused() !== document.body && !typing()) focused().blur()
  })

  function drawVolume() {
    const silent = media.muted() || media.volume() === 0
    setIcon($('mute'), silent ? 'volumeOff' : media.volume() <= 0.5 ? 'volumeLow' : 'volumeHigh')
    $('mute').title = silent ? labels.unmute : labels.mute
    $('level').value = silent ? 0 : media.volume()
    $('level').title = labels.volume
    $('level-text').textContent = percentText(Math.round((silent ? 0 : media.volume()) * 100) / 100)
  }
  videoEvents.addEventListener('volumechange', drawVolume)
  $('mute').onclick = () => {
    if (media.volume() === 0) {
      media.setVolume(0.5)
      media.setMuted(false)
      volumePicked(0.5)
    } else media.setMuted(!media.muted())
  }
  $('level').addEventListener('input', () => {
    media.setVolume(Number($('level').value))
    media.setMuted(false)
    volumePicked(Number($('level').value))
  })
  // The channel's volume, remembered by the app on this PC (videoPlayer.ts): env.volume = { level:
  // 0 to 100, kept: false for a video without a channel (a trailer: nothing remembered) }. Level
  // null: the app has no normal volume yet, so the one this player already had becomes it. Muting
  // isn't part of it. Told once the slider or wheel rests, or before anything else plays.
  const VOLUME_RESTS = 300 // ms
  let volumeTimer = null
  let volumeWaiting = null // picked, not told yet
  function volumePicked(level) {
    if (!env.volume?.kept) return
    volumeWaiting = level
    clearTimeout(volumeTimer)
    volumeTimer = setTimeout(tellVolume, VOLUME_RESTS)
  }
  function tellVolume() {
    clearTimeout(volumeTimer)
    if (volumeWaiting !== null) hooks.volumeChosen?.(volumeWaiting, false)
    volumeWaiting = null
  }
  addEventListener('pagehide', tellVolume)
  // A video's start (and the next one playing in the same page: video-watch.js)
  function setChannelVolume(choice) {
    tellVolume()
    env.volume = choice || null
    if (!choice) return
    if (choice.level === null) return videoEvents.addEventListener('timeupdate', () => hooks.volumeChosen?.(media.volume(), true), { once: true })
    const muted = media.muted()
    media.setVolume(choice.level / 100)
    if (muted) media.setMuted(true)
  }
  setChannelVolume(env.volume)

  // The channel's speed, remembered the same way: env.speed = { rate, kept: false for a video without
  // a channel, live: the app's list says it's still live }. A live stream starts at Normal and nothing
  // picked there is kept. Always set, as YouTube keeps the last video's speed for the next one; and
  // looked at again once the video plays, as only then is it sure whether it's live.
  let speedToSet = null
  function setChannelSpeed(choice) {
    env.speed = choice || null
    speedToSet = choice ? choice.rate : null
    if (choice) media.setRate(choice.live || media.live?.() ? 1 : choice.rate)
  }
  videoEvents.addEventListener('playing', () => {
    if (speedToSet === null) return
    const rate = media.live?.() ? 1 : speedToSet
    speedToSet = null
    if (media.rate() !== rate) media.setRate(rate)
  })
  function pickSpeed(rate) {
    speedToSet = null
    media.setRate(rate)
    if (env.speed?.kept && !media.live?.()) hooks.speedChosen?.(rate)
  }
  setChannelSpeed(env.speed)

  // ---- ⚙️ → Sound: evens out loud and quiet sound, removes background noise ---------------------
  // The compressor: loud parts are turned down, then the whole is raised (the browser's compressor
  // adds its own gain), so quiet talk comes up. Web Audio takes over the video's sound for good once
  // connected, so that only happens the first time it's turned on (at once in Twitch's player, for smooth
  // jumps); Original sound then sends the sound straight to the fade (FADE), then out. The video's volume is applied before the sound reaches us: it's undone
  // before the chain and applied again after it, so it acts the same at any volume.
  // The Even out volume switch, measured with a steady tone: quiet talk = a sound at −45 dB, loud
  // parts one at −3 dB, normal talk at −20 dB stays about as loud (`after`, in dB, undoes the
  // browser's own gain). shown: the numbers the menu shows (when to use each: the app's labels).
  // Light, Medium, Strong are the 1, 3, 6 of the old 1–7 switch, same sound. none = no compressor
  // (threshold 0 dB, ratio 1: it changes nothing).
  const PLAIN = { threshold: 0, knee: 0, ratio: 1, attack: 0.003, release: 0.25, after: 0 }
  const COMPRESSOR = {
    none: { ...PLAIN, shown: {} },
    light: { threshold: -26, knee: 12, ratio: 1.8, attack: 0.005, release: 0.25, after: -4, shown: { quiet: 1, loud: -6 } },
    medium: { threshold: -28, knee: 12, ratio: 4, attack: 0.005, release: 0.25, after: -6, shown: { quiet: 4, loud: -10 } },
    strong: { threshold: -36, knee: 10, ratio: 6, attack: 0.003, release: 0.2, after: -4, shown: { quiet: 12, loud: -12 } },
  }
  const STEPS = Object.keys(COMPRESSOR)
  const signed = (dB) => `${dB > 0 ? '+' : dB < 0 ? '−' : ''}${numbers.format(Math.abs(dB))}`
  const strengthName = (name) => labels.strengths[name]
  // Clearer voices, a ✓ row beside any strength (clearer): less low rumble before the compressor,
  // a lift around 3 kHz after it. A noise level's own rumble cut is higher, so it wins.
  const VOICE = { rumble: 100, lift: 2800, liftQ: 1, liftDb: 3 } // Hz, Hz, width, dB
  let clearer = false
  // Remove background noise, a second switch beside any strength (noise: its level, 0 = off):
  // RNNoise, a speech noise remover (rnnoise.js + rnnoise.wasm, served by video_window.rs), first in
  // the chain, so the compressor never lifts what it removed. Some of the original sound is mixed
  // back in (mix), as fully cleaned voices can sound "underwater"; it's held back as long as
  // RNNoise takes (its ring buffer's 512 samples + its own 480: 992 at 48 kHz, measured the same),
  // or the two would sound hollow together. Each level also cuts the deep rumble below `cut` Hz
  // (wind, engines), which RNNoise leaves under the talk; it's all that's left on a page that
  // doesn't let RNNoise run (noiseFailed: YouTube's). shown: "noise between words", measured on a
  // windy stream. Loaded the first time it's needed (noiseNode: a promise of the node, or of null).
  const NOISE = [null, { mix: 0.35, cut: 120, shown: -9 }, { mix: 0.2, cut: 180, shown: -14 }, { mix: 0, cut: 250, shown: -20 }]
  const NOISE_DELAY = 992 / 48000
  let noise = 0
  let noiseNode = null
  let noiseFailed = false
  let noiseFailedShown = false // the menu redrawn once to say so (not on every click after)
  const NOISE_FROM = hooks.noiseFrom || 'https://syncr-video.localhost'
  function loadNoise() {
    noiseNode ??= (async () => {
      const { context } = sound
      const [binary] = await Promise.all([
        fetch(`${NOISE_FROM}/rnnoise.wasm`).then((answer) => (answer.ok ? answer.arrayBuffer() : Promise.reject(answer.status))),
        context.audioWorklet.addModule(`${NOISE_FROM}/rnnoise.js`),
      ])
      // Tried here first: refused inside the worklet, it would give silence without an error
      await WebAssembly.compile(binary)
      const node = new AudioWorkletNode(context, '@sapphi-red/web-noise-suppressor/rnnoise', { processorOptions: { maxChannels: 2, wasmBinary: binary } })
      node.onprocessorerror = () => {
        noiseFailed = true
        routeNoise()
      }
      // Cleaned (wet) and held-back original (dry), added together before the rumble cut
      const wet = context.createGain()
      const delay = context.createDelay(0.1)
      delay.delayTime.value = NOISE_DELAY
      const dry = context.createGain()
      node.connect(wet).connect(sound.rumble)
      delay.connect(dry).connect(sound.rumble)
      sound.noise = { node, wet, delay, dry }
      setNoiseMix()
      return node
    })().catch(() => {
      noiseFailed = true
      return null
    })
    return noiseNode
  }
  function setNoiseMix() {
    if (!sound?.noise || !noise) return
    sound.noise.wet.gain.value = 1 - NOISE[noise].mix
    sound.noise.dry.gain.value = NOISE[noise].mix
  }
  // Through the noise remover or around it; until it's loaded, around it (the sound never stops)
  async function routeNoise() {
    if (!sound) return
    if (noise && !noiseFailed) await loadNoise()
    const through = !!(noise && !noiseFailed && sound.noise) // asked again: it may have changed while loading
    // Its lines say so once the page has refused it (drawn as such from then on)
    if (noise && noiseFailed && !noiseFailedShown) {
      noiseFailedShown = true
      drawSettings()
    }
    setNoiseMix()
    if (sound.through === through) return
    sound.through = through
    sound.before.disconnect()
    if (through) {
      sound.before.connect(sound.noise.node)
      sound.before.connect(sound.noise.delay)
    } else sound.before.connect(sound.rumble)
  }
  // Custom: the user's own numbers, custom = { quiet: talk up, loud: parts down (0 to 15 dB each) },
  // kept when another strength is picked. Turned into settings with a
  // copy of the browser's compressor curve (Chromium's, its own gain included: matches the steps'
  // measurements within 0.5 dB), trying thresholds and ratios for the closest fit. Normal talk
  // stays as loud when a compressor can do the pair; quiet talk far up with loud parts barely down
  // can't (it only turns sound down): normal talk then comes out louder, and `talk` says how much.
  let custom = null
  const CUSTOM = { knee: 10, attack: 0.004, release: 0.22 }
  function compressorCurve(threshold, knee, ratio) {
    const linear = (dB) => Math.pow(10, dB / 20)
    const decibels = (value) => 20 * Math.log10(value)
    const start = linear(threshold)
    const kneeCurve = (x, k) => (x < start ? x : start + (1 - Math.exp(-k * (x - start))) / k)
    const slopeAt = (x, k) => (decibels(kneeCurve(x * 1.001, k)) - decibels(kneeCurve(x, k))) / (decibels(x * 1.001) - decibels(x))
    const kneeEnd = linear(threshold + knee)
    let low = 0.1, high = 10000, k = 5
    for (let i = 0; i < 15; i++) {
      if (slopeAt(kneeEnd, k) < 1 / ratio) high = k
      else low = k
      k = Math.sqrt(low * high)
    }
    const kneeEndOut = decibels(kneeCurve(kneeEnd, k))
    const shaped = (x) => (x < kneeEnd ? kneeCurve(x, k) : linear(kneeEndOut + (decibels(x) - threshold - knee) / ratio))
    const ownGain = 0.6 * -decibels(shaped(1)) // the browser raises the whole by this much
    return (dB) => decibels(shaped(linear(dB))) - dB + ownGain // what a sound at that level gets
  }
  const customFits = new Map()
  function customSettings() {
    const key = `${custom.quiet} ${custom.loud}`
    if (!customFits.has(key)) {
      let best = null
      for (let threshold = -45; threshold <= -8; threshold += 0.5) {
        for (let i = 0; i <= 60; i++) {
          const ratio = Math.pow(20, i / 60) // 1 to 20
          const gain = compressorCurve(threshold, CUSTOM.knee, ratio)
          const after = custom.quiet - gain(-45) // quiet talk: exactly its number
          const loud = gain(-3) + after
          const talk = gain(-20) + after
          const miss = 10 * (loud + custom.loud) ** 2 + talk ** 2 // loud parts first, then talk
          if (!best || miss < best.miss) best = { miss, threshold, ratio, after, talk }
        }
      }
      customFits.set(key, best)
    }
    const { threshold, ratio, after, talk } = customFits.get(key)
    return { threshold, knee: CUSTOM.knee, ratio, attack: CUSTOM.attack, release: CUSTOM.release, after, talk }
  }
  const settingsOf = (name) => (name === 'custom' ? customSettings() : COMPRESSOR[name])
  // Where Custom's sliders start: the ticked strength's numbers; Light's when off or on None
  function startingCustom() {
    const from = compressing && COMPRESSOR[strength]?.shown.loud !== undefined ? strength : 'light'
    const { quiet = 0, loud } = COMPRESSOR[from].shown
    return { quiet, loud: -loud }
  }
  // What the app saves: the strength's name, Custom with its numbers ("custom-7-9")
  const savedName = () => (strength === 'custom' ? `custom-${custom.quiet}-${custom.loud}` : strength)
  // The channel's choice, remembered by the app on this PC (videoPlayer.ts): env.compressor =
  // { on, strength, custom, voice, noise }, none for a video without a channel (a trailer: off, nothing remembered);
  // while every channel shares one: that one, plus every: true and own: the channel's own choice
  const known = (name) => Object.hasOwn(COMPRESSOR, name) || (name === 'custom' && !!custom)
  let sound = null // { context, source (once connected), before, rumble, compressor, lift, after, fade (smooth jumps, last), noise (once loaded): between before and rumble }
  let compressing = false
  let strength = 'light' // the last one picked, which A turns back on
  function setSoundLevel() {
    if (!sound) return
    const volume = video.muted ? 0 : video.volume
    sound.before.gain.value = 1 / Math.max(volume, 0.01)
    sound.after.gain.value = volume * Math.pow(10, settingsOf(strength).after / 20)
  }
  function setStrength() {
    const settings = settingsOf(strength)
    for (const name of ['threshold', 'knee', 'ratio', 'attack', 'release']) sound.compressor[name].value = settings[name]
    sound.rumble.frequency.value = noise ? NOISE[noise].cut : clearer ? VOICE.rumble : 10 // 10 Hz: below hearing, so no change
    sound.lift.gain.value = clearer ? VOICE.liftDb : 0
    setSoundLevel()
    routeNoise()
  }
  // The sound is taken only once the browser lets it run (it may wait for a click or key, more so
  // when it starts on with the page): until then the video plays as it is, never silent
  function connectSound() {
    if (!sound || sound.source || sound.context.state !== 'running') return
    try {
      sound.source = sound.context.createMediaElementSource(video)
    } catch {
      return
    }
    soundLost = false
    routeSound()
    if (video.paused) restSound()
  }
  // Paused, it would go on computing silence (with noise removal, about 3 % of a processor core), so
  // it rests a moment after the pause and wakes as soon as the video plays. resting: asked to rest,
  // even if not there yet (a play right then must still wake it, or the video would be silent).
  const REST_AFTER = 2000 // ms: a short pause changes nothing
  let resting = false
  let restTimer = 0
  function restSound() {
    clearTimeout(restTimer)
    restTimer = setTimeout(() => {
      if (!sound?.source || !video.paused) return
      resting = true
      sound.context.suspend().catch(() => {})
    }, REST_AFTER)
  }
  function wakeSound() {
    clearTimeout(restTimer)
    if (!resting) return
    resting = false
    sound.context.resume().catch(() => {})
  }
  videoEvents.addEventListener('volumechange', setSoundLevel)
  videoEvents.addEventListener('pause', restSound)
  for (const kind of ['play', 'playing']) videoEvents.addEventListener(kind, wakeSound)
  // The browser can stop the chain by itself, and the picture freezes with it, as it follows the
  // sound's clock (a live frozen after 57 min, user 2026-12-27). So while the video should play, a
  // stopped chain is started again, and if its clock still stands, its way to the speakers is reopened.
  const SOUND_STOPPED = 1000 // ms without moving
  const SOUND_STUCK = 4000
  const REOPEN_EVERY = 10000
  let soundClock = null // { time, at }: the chain's clock, and when it last moved
  let reopenedAt = 0
  let outputClosed = false // between the two halves of reopening it
  let soundLost = false // the page changed its video element: the new one joins once the chain runs well
  const soundNeeded = () => !!(sound?.source || soundLost) && !resting && !video.paused
  function keepSound() {
    if (outputClosed) return void sound.context.setSinkId('').then(() => { outputClosed = false }, () => {})
    if (!soundNeeded()) return void (soundClock = null)
    const { context } = sound
    const now = Date.now()
    if (context.currentTime !== soundClock?.time) {
      if (soundLost && soundClock) connectSound()
      soundClock = { time: context.currentTime, at: now }
      return
    }
    const still = now - soundClock.at
    if (still >= SOUND_STOPPED && context.state !== 'running') context.resume().catch(() => {})
    if (still < SOUND_STUCK || now - reopenedAt < REOPEN_EVERY || !context.setSinkId) return
    reopenedAt = now
    context.setSinkId({ type: 'none' }).then(() => { outputClosed = true }, () => {})
  }
  setInterval(keepSound, 500)
  function routeSound() {
    if (!sound?.source) return
    setStrength()
    sound.source.disconnect()
    sound.source.connect(compressing ? sound.before : sound.fade)
  }
  // Smooth jumps (FADE, at the top): true when the sound is fading out, so the jump waits
  let faded = false
  function fadeOut() {
    if (!hooks.smoothJumps || !sound?.source || sound.context.state !== 'running') return false
    if (media.paused() || media.muted() || media.volume() === 0) return false // nothing heard
    const { gain } = sound.fade
    const now = sound.context.currentTime
    gain.cancelScheduledValues(now)
    gain.setValueAtTime(gain.value, now)
    gain.linearRampToValueAtTime(0, now + FADE.out / 1000)
    faded = true
    return true
  }
  // After the jump: back once the new spot plays (at once when it's loaded, else at 'playing'), or
  // right away when paused (nothing to hear, and never left silent)
  function fadeIn() {
    if (!faded) return
    if (!media.paused() && (video.seeking || video.readyState < 3)) return
    faded = false
    const { gain } = sound.fade
    const now = sound.context.currentTime
    gain.cancelScheduledValues(now)
    if (media.paused()) return gain.setValueAtTime(1, now)
    gain.setValueAtTime(0, now + FADE.hold / 1000)
    gain.linearRampToValueAtTime(1, now + (FADE.hold + FADE.in) / 1000)
  }
  for (const kind of ['seeked', 'playing', 'pause']) videoEvents.addEventListener(kind, () => { if (!gatherTimer) fadeIn() })
  // on: false, or a strength (true = the last one)
  function setCompressor(on) {
    if (on && on !== true && known(on)) strength = on
    compressing = !!on
    // Smooth jumps need the chain even on Original sound (straight to the fade)
    if ((on || hooks.smoothJumps) && !sound) {
      try {
        const context = new AudioContext({ sampleRate: 48000 }) // RNNoise's rate; the browser converts for the speakers
        const before = context.createGain()
        const rumble = context.createBiquadFilter()
        rumble.type = 'highpass'
        const compressor = context.createDynamicsCompressor()
        const lift = context.createBiquadFilter()
        lift.type = 'peaking'
        lift.frequency.value = VOICE.lift
        lift.Q.value = VOICE.liftQ
        const after = context.createGain()
        const fade = context.createGain()
        before.connect(rumble).connect(compressor).connect(lift).connect(after).connect(fade).connect(context.destination)
        sound = { context, source: null, before, rumble, compressor, lift, after, fade }
        context.onstatechange = () => {
          connectSound()
          if (soundNeeded() && context.state !== 'running') context.resume().catch(() => {})
        }
      } catch {
        compressing = false
        return
      }
    }
    if (!sound) return
    if (sound.context.state === 'suspended' && !resting) {
      sound.context.resume().catch(() => {})
      const retry = () => sound.context.resume().catch(() => {})
      window.addEventListener('pointerdown', retry, { capture: true, once: true })
      window.addEventListener('keydown', retry, { capture: true, once: true })
    }
    connectSound()
    routeSound()
  }
  // Picked by hand (⚙️ or A): the app keeps it where "Settings for" says: for the channel, for
  // every channel (everyChannel; own: the channel's own choice meanwhile), or nowhere while it's
  // "This video" (thisVideo, back to the saved choice with the next video)
  let everyChannel = false
  let thisVideo = false
  let own = null
  function chooseCompressor(on) {
    setCompressor(on)
    if (env.compressor && !thisVideo) hooks.compressorChosen?.(compressing, savedName(), everyChannel, clearer, noise)
  }
  // Clearer voices ticked or unticked: kept with the strength (a no while on Original sound: the
  // row is grayed)
  function toggleClearer() {
    if (!compressing) return
    clearer = !clearer
    chooseCompressor(strength)
  }
  // A noise level picked: kept with the strength too; picked on Original sound, it turns the rest
  // back on as it was
  function chooseNoise(level) {
    noise = level
    chooseCompressor(strength)
  }
  // "Settings for": 'video', 'channel' or 'every'
  const scopeOf = () => (thisVideo ? 'video' : everyChannel ? 'every' : 'channel')
  // Every channel: what plays now becomes every channel's choice. Channel: from Every channel, back
  // to the channel's own; from This video, what plays now is saved for the channel. This video:
  // nothing saved from now on.
  function chooseScope(scope) {
    const was = scopeOf()
    if (scope === was) return
    if (was === 'channel') own = { on: compressing, strength, voice: clearer, noise, ...(custom ? { custom: { ...custom } } : {}) }
    thisVideo = scope === 'video'
    if (thisVideo) return
    if (scope === 'channel' && was === 'every') setChannelCompressor(own || { on: true, strength: 'light' })
    everyChannel = scope === 'every'
    chooseCompressor(compressing && strength)
  }
  // "Sound: Medium · less noise: Light", or "Original sound"
  function soundText() {
    if (!compressing) return labels.compressorOriginal
    const level = strengthName(strength) + (noise ? ` · ${labels.compressorLessNoise.replace('{level}', strengthName(STEPS[noise]))}` : '')
    return labels.compressorLevel.replace('{level}', level)
  }
  // ⚙️ row's value: "Medium", "Medium + noise", "Noise only", "Original"
  function soundValue() {
    if (!compressing) return labels.compressorOriginalShort
    if (strength !== 'none') return noise ? labels.compressorWithNoise.replace('{level}', strengthName(strength)) : strengthName(strength)
    if (noise) return labels.compressorNoiseOnly
    return clearer ? labels.compressorClearer : labels.off
  }
  function toggleCompressor() {
    chooseCompressor(!compressing)
    drawSettings() // the menu too, when it's open
    flash(soundText(), 800)
  }
  // A video's start (and the next one playing in the same page: video-watch.js)
  function setChannelCompressor(choice) {
    env.compressor = choice || null
    everyChannel = !!choice?.every
    thisVideo = false
    own = choice?.own || null
    custom = choice?.custom ? { ...choice.custom } : null
    clearer = !!choice?.voice
    noise = choice?.noise === true ? 3 : Number.isInteger(choice?.noise) && choice.noise >= 1 && choice.noise <= 3 ? choice.noise : 0
    if (choice && known(choice.strength)) strength = choice.strength
    else if (strength === 'custom' && !custom) strength = 'light'
    setCompressor(choice?.on ? strength : false)
  }
  setChannelCompressor(env.compressor)

  function toggleFull() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
    else document.documentElement.requestFullscreen().catch(() => {})
  }
  function drawFull() {
    const full = !!document.fullscreenElement
    setIcon($('full'), full ? 'minimize' : 'maximize')
    $('full').title = full ? labels.exitFullscreen : labels.fullscreen
    drawHeader()
  }

  // ---- The header at the top, in full screen only (the window's bar shows the title otherwise) ----
  // The channel's picture and name, then "game · title" on up to 2 lines. It fades with the rest.
  // header: { channel, picture, title } from the app (videoPlayer.ts); the Twitch player adds the
  // game at the current moment, and both fill in what the app didn't know (setHeader).
  const header = { channel: '', picture: null, game: '', title: '', ...env.header }
  function drawHeader() {
    const picture = $('header-picture')
    if (header.picture && picture.getAttribute('src') !== header.picture) picture.src = header.picture
    picture.hidden = !header.picture
    $('header-channel').textContent = header.channel || ''
    $('header-line').textContent = [header.game, header.title].filter(Boolean).join(' · ')
    $('header').hidden = !document.fullscreenElement || !(header.channel || header.title)
  }
  function setHeader(change) {
    const before = JSON.stringify(header)
    Object.assign(header, change)
    if (JSON.stringify(header) !== before) drawHeader()
  }
  // A picture that doesn't load: just the name
  $('header-picture').onerror = () => { header.picture = null; drawHeader() }
  // The whole line in a tooltip, only when it's cut
  $('header-line').onmouseenter = () => {
    const line = $('header-line')
    line.title = line.scrollHeight > line.clientHeight + 1 ? line.textContent : ''
  }
  document.addEventListener('fullscreenchange', drawFull)
  $('full').onclick = toggleFull

  // ---- Subtitles (YouTube) ----------------------------------------------------------------------
  // Grayed when the video has none. On or off is kept per channel by the player itself.
  const subtitles = media.subtitles
  const SIZES = { smallest: 0.5, biggest: 2, step: 0.1 }
  function drawSubtitles() {
    if (!subtitles) return
    const button = $('subtitles')
    const has = subtitles.tracks().length > 0
    const on = has && !!subtitles.track()
    if (button.hidden) setIcon(button, 'subtitles')
    button.hidden = false
    button.classList.toggle('on', on)
    button.classList.toggle('off', !has)
    button.title = !has ? labels.noSubtitles : on ? labels.subtitlesHide : labels.subtitlesShow
  }
  function toggleSubtitles() {
    if (!subtitles?.tracks().length) return
    subtitles.toggle()
    drawSubtitles() // at once: the player shows what was asked for
    drawSettings()
  }
  $('subtitles').onclick = toggleSubtitles

  // ---- Quality and speed ------------------------------------------------------------------------
  const speedText = (speed) => `${numbers.format(speed)}×`
  function drawSettings() {
    const levels = media.qualities()
    const speed = media.rate() === 1 ? '' : speedText(media.rate())
    // A quality picked but not playing yet (Twitch: at the next piece): spinner, "1440p60 → 720p60"
    const next = levels.length ? media.switchingTo?.() || '' : ''
    const text = $('settings-text')
    text.textContent = levels.length ? media.qualityText() : ''
    if (next && next !== text.textContent) {
      const name = document.createElement('em')
      name.textContent = next
      text.append(' → ', name)
    }
    if (speed) text.append(text.textContent ? ` · ${speed}` : speed)
    $('settings').classList.toggle('switching', !!next)
    $('settings').title = labels.settings
    // Not while typing in it or dragging a slider: drawing it again would take them away
    if (!$('menu').hidden && !focused()?.matches('input')) drawMenu()
  }
  videoEvents.addEventListener('ratechange', drawSettings)

  // ---- The ⚙️ menu ------------------------------------------------------------------------------
  // A short list (#menu); a row with more choices opens them in a panel on its left (#menu-side),
  // on hover or click. Once a panel is open, another row takes over after a short wait, so a
  // slanted move towards the panel doesn't switch it. When there's no room beside the list, a
  // click shows the panel in its place, with a Back line.
  const SWITCH_WAIT = 50 // ms
  let sideKey = null // the panel open, or none
  let narrow = false // no room beside the list: the panel replaces it
  let panels = {}
  let hoverTimer
  const speedName = (speed) => (speed === 1 ? labels.normal : speedText(speed))
  const tick = (button) => button.insertAdjacentHTML('beforeend', html(icon('check')))
  // A row on two lines: its name (and tick) on top, a dim line under it, and a dimmer advice line
  function detailed(button, text, advice) {
    const top = document.createElement('span')
    top.className = 'menu-top'
    top.append(...button.childNodes)
    const under = document.createElement('span')
    under.className = 'menu-under'
    under.textContent = text
    button.classList.add('two-lines')
    button.append(top, under)
    if (advice) {
      const tip = document.createElement('span')
      tip.className = 'menu-under menu-advice'
      tip.textContent = advice
      button.append(tip)
    }
    return button
  }

  // A small drawing at the top of a panel, showing what the row under the mouse does (mockup
  // video-misc-menu.html, C). Everything is in it, its data-shows picks what's seen (the styles below):
  // games, heat, line, stretch, loaded, ahead, or where the picture sits: middle, top, bottom.
  let drawnRow = null // the row shown last: drawing the menu again keeps it
  function sketch() {
    const drawing = document.createElement('div')
    drawing.className = 'menu-drawing'
    drawing.setAttribute('aria-hidden', 'true')
    drawing.innerHTML = html(`<div class="drawn-picture"></div><div class="drawn-shade"></div>
      <svg class="drawn-heat" viewBox="0 0 100 26" preserveAspectRatio="none"><path d="M0 26V20C8 18 12 6 20 5S32 19 42 18 56 1 64 2 74 20 84 19 94 14 100 16V26Z"/><path d="M0 20C8 18 12 6 20 5S32 19 42 18 56 1 64 2 74 20 84 19 94 14 100 16"/></svg>
      <div class="drawn-bar"><i></i><i></i><i></i></div><div class="drawn-line"><i></i></div>
      <div class="drawn-tip"><b></b><span></span><em></em></div><div class="drawn-tip"><b></b><span></span></div><div class="drawn-tip"><b></b><span></span></div>`)
    return drawing
  }
  function showInDrawing(drawing, shows) {
    drawing.dataset.shows = shows
    const times = { games: [5025], stretch: [7450], loaded: [5025], ahead: [1800, 5400, 9000] }[shows] || []
    drawing.querySelectorAll('.drawn-tip').forEach((tip, index) => {
      tip.hidden = !(index < times.length)
      if (!tip.hidden) tip.querySelector('span').textContent = clock(times[index])
    })
    drawing.querySelector('em').textContent = shows === 'games' ? labels.drawnGame || ''
      : shows === 'loaded' ? (labels.loadedUntil || '{end}').replace('{end}', clock(5480)) : ''
  }

  // What fills the list or a panel: titles, rows, a sliding switch, a drawing
  function builder(target) {
    const title = (text, aside) => { // aside: a dim note on its right
      // A new group under another one: a thin line between them (none under "‹ Back" or the drawing)
      const before = target.lastElementChild
      if (before && !before.matches('.menu-back, .menu-drawing')) {
        const separator = document.createElement('div')
        separator.className = 'menu-separator'
        target.append(separator)
      }
      const line = document.createElement('div')
      line.className = 'menu-title'
      line.textContent = text
      if (aside) {
        const note = document.createElement('span')
        note.className = 'menu-title-aside'
        note.textContent = aside
        line.classList.add('with-aside')
        line.append(note)
      }
      target.append(line)
    }
    const item = (text, on, action) => {
      const button = document.createElement('button')
      button.className = `menu-item${on ? ' on' : ''}`
      button.textContent = text
      if (on) tick(button)
      button.onclick = action
      target.append(button)
      return button
    }
    // A choice that stays (redraws the menu), and one that's done (closes it). detail: a dim line
    // under its name saying what it does (like the app's settings). shows: what the panel's drawing
    // shows while the mouse or the keyboard is on it
    const row = (text, on, action, detail, shows) => {
      const button = item(text, on, () => { action(); drawMenu() })
      if (shows) button.onpointerenter = button.onfocus = () => { drawnRow = shows; drawn?.(shows) }
      return detail ? detailed(button, detail) : button
    }
    const pick = (text, on, action) => item(text, on, () => { action(); closeMenu(); drawSettings() })
    // The app's sliding switch: equal buttons, the blue fill and a faint one under the mouse slide
    // between them. choose(value) mustn't redraw the menu, or nothing slides. Nothing chosen (current
    // not among them): no fill until a click. hover(value, or null on leaving), if given.
    const choices = (items, current, choose, hover) => {
      const line = document.createElement('div')
      line.className = 'menu-switch'
      line.style.setProperty('--count', items.length)
      const fill = document.createElement('i')
      const ghost = document.createElement('i')
      ghost.className = 'ghost'
      line.append(ghost, fill)
      // Like the app's switches (tabLines.tsx): shown in its place when it appears, sliding between
      // buttons, and the faint one fades where it was when the mouse leaves
      const moveTo = (part, index) => {
        const appearing = index >= 0 && (part.hidden || part.classList.contains('leaving'))
        if (appearing) {
          part.style.transition = 'none'
          requestAnimationFrame(() => { part.style.transition = '' })
        }
        part.classList.remove('leaving')
        if (index >= 0) {
          part.hidden = false
          part.style.transform = `translateX(calc(${index} * (100% + 2px)))` // its width + the gap
        } else if (part === ghost && !part.hidden) part.classList.add('leaving')
        else part.hidden = true
      }
      const buttons = items.map((choice, index) => {
        const button = document.createElement('button')
        button.textContent = choice.text
        button.onpointerenter = () => { moveTo(ghost, index); hover?.(choice.value) }
        button.onclick = () => {
          buttons.forEach((other) => other.classList.toggle('on', other === button))
          moveTo(fill, index)
          choose(choice.value)
        }
        return button
      })
      line.onpointerleave = () => { moveTo(ghost, -1); hover?.(null) }
      const chosen = items.findIndex((choice) => choice.value === current)
      buttons[chosen]?.classList.add('on')
      // Placed at once, then sliding from there
      fill.style.transition = ghost.style.transition = 'none'
      moveTo(fill, chosen)
      ghost.hidden = true
      requestAnimationFrame(() => { fill.style.transition = ghost.style.transition = '' })
      line.append(...buttons)
      target.append(line)
      return line
    }
    // The panel's drawing, first in it. Gives back what changes it (its name, see sketch)
    let drawn = null
    const drawing = (first) => {
      const element = sketch()
      target.append(element)
      drawn = (shows) => showInDrawing(element, shows)
      drawn(first)
      return drawn
    }
    return { title, row, pick, choices, drawing, element: target }
  }

  // A row of the list that opens a panel: its icon and name, then what's chosen there, dim
  function panelRow(menu, key, text, value, fill, iconName) {
    panels[key] = fill
    const button = document.createElement('button')
    button.className = 'menu-item menu-panel'
    button.dataset.panel = key
    const name = document.createElement('span')
    name.className = 'menu-name'
    name.insertAdjacentHTML('beforeend', html(icon(iconName)))
    name.append(text)
    const shown = document.createElement('span')
    shown.className = 'menu-value'
    const valueText = document.createElement('span')
    valueText.textContent = value || ''
    shown.append(valueText)
    button.append(name, shown)
    button.onpointerenter = () => {
      clearTimeout(hoverTimer)
      // Cut with dots (a long subtitle track): its full text on hover
      valueText.title = valueText.scrollWidth > valueText.clientWidth ? valueText.textContent : ''
      if (narrow) return
      if (!sideKey) openSide(key, true)
      else hoverTimer = setTimeout(() => openSide(key, true), SWITCH_WAIT)
    }
    button.onpointerleave = () => clearTimeout(hoverTimer)
    button.onclick = () => {
      clearTimeout(hoverTimer)
      openSide(key, false)
    }
    menu.append(button)
  }

  function drawMenu() {
    const menu = $('menu')
    menu.textContent = ''
    panels = {}
    const main = builder(menu)
    const panel = (key, text, value, fill, iconName) => panelRow(menu, key, text, value, fill, iconName)
    const levels = media.qualities()
    if (levels.length) {
      panel('quality', labels.quality, media.qualityText(), (side) => {
        const ticked = media.quality()
        for (const item of levels) side.pick(item.text, item.value === ticked, () => media.setQuality(item.value))
      }, 'quality')
    }
    panel('speed', labels.speed, speedName(media.rate()), (side) => {
      for (const speed of SPEEDS) side.pick(speedName(speed), speed === media.rate(), () => pickSpeed(speed))
    }, 'speed')
    if (labels.compressor) {
      panel('compressor', labels.compressor, soundValue(), ({ title, row, choices, element }) => { // the menu stays open, to compare them
        // A row with what it does on a second line, dim, and when to use it on a third, dimmer
        // A dim line that keeps the height of the tallest text it can show (texts), so the menu
        // doesn't jump when it changes (the menu sits on the bottom: a taller line pushes the
        // switch up). They all lie in the same spot, hidden; the shown one on top. Returns its setter.
        const steady = (holder, texts) => {
          holder.classList.add('menu-steady')
          const shown = document.createElement('span')
          const spares = texts.map((text) => {
            const spare = document.createElement('span')
            spare.textContent = text
            spare.setAttribute('aria-hidden', 'true')
            return spare
          })
          holder.replaceChildren(shown, ...spares)
          return (text) => { shown.textContent = text }
        }
        const separator = () => {
          const line = document.createElement('div')
          line.className = 'menu-separator'
          element.append(line)
        }
        const offRow = detailed(row(labels.compressorOriginal, !compressing, () => chooseCompressor(false)), labels.compressorAsIs)
        // Under each switch two lines: what the choice under the mouse does and when to use it (the
        // ticked one otherwise; on Original sound: untouched). A click doesn't redraw: the fill
        // slides, except from Original sound, where the other switch and rows come back too.
        const twoLines = (pairs) => {
          const detail = document.createElement('div')
          detail.className = 'menu-note'
          const top = document.createElement('div')
          const advice = document.createElement('div')
          advice.className = 'menu-advice'
          detail.append(top, advice)
          const setTop = steady(top, pairs.map(([text]) => text))
          const setAdvice = steady(advice, pairs.map(([, text]) => text))
          return { detail, show: ([text, tip]) => { setTop(text); setAdvice(tip) } }
        }
        const setValue = () => {
          const value = $('menu').querySelector('[data-panel="compressor"] .menu-value span')
          if (value) value.textContent = soundValue()
        }
        const untick = (...rows) => {
          for (const ticked of rows) {
            ticked.classList.remove('on')
            ticked.querySelector('svg')?.remove()
          }
        }
        // Even out volume: Off (None), Light, Medium, Strong, then Custom beside them
        const numbersText = (quiet, loud) => labels.compressorDetail.replace('{quiet}', signed(quiet)).replace('{loud}', signed(loud))
        const volumeLines = (name) => {
          if (name === 'none') return [labels.compressorNone, labels.compressorAdvice.none]
          const { quiet = 0, loud } = COMPRESSOR[name].shown
          return [numbersText(quiet, loud), labels.compressorAdvice[name]]
        }
        const untouched = [labels.compressorDetail.replace('{quiet}', '+0').replace('{loud}', '−0'), labels.compressorUntouched]
        const volume = twoLines([...STEPS.map(volumeLines), untouched])
        const showVolume = (name) => {
          const shown = name ?? (compressing && STEPS.includes(strength) ? strength : null)
          volume.show(shown ? volumeLines(shown) : untouched)
        }
        let customParts = [] // Custom's sliders, gone when a step is picked
        let customRow = null
        let clearerRow = null
        title(labels.compressorVolume, labels.compressorScale)
        choices(STEPS.map((name) => ({ value: name, text: strengthName(name) })), compressing ? strength : null, (name) => {
          const wasOriginal = !compressing
          chooseCompressor(name)
          if (wasOriginal) return drawMenu()
          showVolume(name)
          for (const part of customParts) part.remove()
          untick(customRow)
          drawClearer()
          setValue()
        }, showVolume)
        showVolume(null)
        element.append(volume.detail)
        // Custom: its numbers under it (where its sliders would start, before it's ever picked),
        // and while it's ticked its two sliders. The sound follows a slider while it's dragged; the
        // app saves it once let go. Its advice line says how much louder normal talk comes out, when it does
        const customAdvice = (talk) => (talk >= 1 ? labels.compressorTalk.replace('{talk}', signed(talk)) : labels.compressorAdvice.custom)
        const customNumbers = () => {
          const { quiet, loud } = custom || startingCustom()
          return numbersText(quiet, -loud)
        }
        const customTalk = () => (custom ? Math.round(customSettings().talk) : 0)
        const customOn = compressing && strength === 'custom'
        customRow = detailed(row(labels.strengths.custom, customOn, () => {
          custom ??= startingCustom()
          chooseCompressor('custom')
        }), customNumbers(), customAdvice(customTalk()))
        if (customOn) {
          // Its lines change while a slider is dragged: as tall as their longest texts, so the slider stays put
          const [numbersLine, adviceLine] = customRow.querySelectorAll('.menu-under')
          const setCustomNumbers = steady(numbersLine, [numbersText(15, -15)])
          const setCustomAdvice = steady(adviceLine, [customAdvice(0), customAdvice(15)])
          const setCustomDetail = () => {
            setCustomNumbers(customNumbers())
            setCustomAdvice(customAdvice(customTalk()))
          }
          setCustomDetail()
          const sliders = document.createElement('div')
          sliders.className = 'menu-sliders'
          const slider = (text, key, sign) => {
            const line = document.createElement('div')
            line.className = 'menu-slider'
            const value = document.createElement('b')
            const input = document.createElement('input')
            input.type = 'range'
            input.min = 0
            input.max = 15
            input.step = 1
            input.value = custom[key]
            // The app's Settings slider (RulerSlider): blue up to the handle, a tick per value under it
            const ruler = document.createElement('div')
            ruler.className = 'ruler'
            const ticks = document.createElement('div')
            ticks.className = 'ruler-ticks'
            for (let tickValue = 0; tickValue <= 15; tickValue++) ticks.append(document.createElement('span'))
            ruler.append(input, ticks)
            const show = () => {
              value.textContent = labels.compressorDb.replace('{value}', signed(sign * custom[key]))
              ruler.style.setProperty('--fill', `${(custom[key] / 15) * 100}%`)
            }
            input.oninput = () => {
              custom = { ...custom, [key]: Number(input.value) }
              show()
              setCustomDetail()
              if (sound) setStrength()
            }
            input.onchange = () => chooseCompressor('custom')
            show()
            line.append(text, value, ruler)
            sliders.append(line)
          }
          slider(labels.compressorQuietUp, 'quiet', 1)
          slider(labels.compressorLoudDown, 'loud', -1)
          element.append(sliders)
          customParts = [sliders]
        }
        // Remove background noise: Off, Light, Medium, Strong (levels 0–3); on a page that refuses
        // the noise remover, each level says it only cuts the deep rumble (title() draws the line above)
        const noiseLines = (level) => {
          if (!level) return [labels.compressorNoiseNone, labels.compressorNoiseAdvice.none]
          if (noiseFailed) return [labels.compressorRumble.replace('{hz}', numbers.format(NOISE[level].cut)), labels.compressorNoiseFailed]
          return [labels.compressorNoiseNumbers.replace('{db}', signed(NOISE[level].shown)), labels.compressorNoiseAdvice[STEPS[level]]]
        }
        const levels = NOISE.map((_, level) => level)
        const noiseUntouched = [labels.compressorNoiseNone, labels.compressorUntouched]
        const noiseNote = twoLines([...levels.map(noiseLines), noiseUntouched])
        const showNoise = (level) => {
          const shown = level ?? (compressing ? noise : null)
          noiseNote.show(shown === null ? noiseUntouched : noiseLines(shown))
        }
        title(labels.compressorNoise)
        choices(levels.map((level) => ({ value: level, text: strengthName(STEPS[level]) })), compressing ? noise : null, (level) => {
          const wasOriginal = !compressing
          chooseNoise(level)
          if (wasOriginal) return drawMenu()
          showNoise(level)
          setValue()
        }, showNoise)
        showNoise(null)
        element.append(noiseNote.detail)
        // About the whole list, not the last choice: Clearer voices works with any of them but
        // Original sound (grayed then), and every channel (only for a video with one)
        separator()
        clearerRow = detailed(row(labels.compressorClearer, false, toggleClearer), '')
        const drawClearer = () => {
          clearerRow.disabled = !compressing
          clearerRow.classList.toggle('on', compressing && clearer)
          clearerRow.querySelector('svg')?.remove()
          if (compressing && clearer) tick(clearerRow.querySelector('.menu-top'))
          clearerRow.querySelector('.menu-under').textContent = compressing ? labels.compressorClearerDetail : labels.compressorClearerOff
        }
        drawClearer()
        // Where all of the above is kept: not a sound setting, so its own group, last, in gray (only
        // for a video with a channel). A long channel name is cut with "…" (the menu keeps its width).
        if (env.compressor) {
          const name = header.channel || labels.compressorThisChannel
          const scopeLines = {
            video: labels.compressorForVideo,
            channel: labels.compressorForChannel.map((text) => text.replace('{name}', name)),
            every: labels.compressorForEvery.map((text) => text.replace('{name}', name)),
          }
          const scopeNote = twoLines(Object.values(scopeLines))
          scopeNote.detail.classList.add('menu-scope-note')
          const showScope = (scope) => scopeNote.show(scopeLines[scope ?? scopeOf()])
          title(labels.compressorFor)
          const scopes = [['video', labels.compressorThisVideo], ['channel', name], ['every', labels.compressorEveryChannel]]
          const line = choices(scopes.map(([value, text]) => ({ value, text })), scopeOf(), (scope) => {
            const backToOwn = scope === 'channel' && everyChannel && !thisVideo
            chooseScope(scope)
            if (backToOwn) return drawMenu() // the channel's own choice is back: the switches above change
            showScope(scope)
          }, showScope)
          line.classList.add('menu-scope')
          showScope(null)
          element.append(scopeNote.detail)
        }
      }, 'compressor')
    }
    const tracks = subtitles?.tracks() || []
    if (tracks.length) {
      const current = subtitles.track()
      const on = tracks.find((item) => item.value === current)
      panel('subtitles', labels.subtitles, on ? on.text : labels.subtitlesOff, (side) => drawSubtitlesMenu(side, tracks), 'subtitles')
    }
    hooks.menu?.({ ...main, panel })
    if (labels.shortcuts) panel('shortcuts', labels.shortcuts, '', drawShortcuts, 'keyboard')
    const info = document.createElement('div')
    info.id = 'menu-info'
    menu.append(info)
    drawInfo()
    drawSide()
  }

  // ⚙️ → Keyboard shortcuts: only what does something in this player (C: its subtitles, or what
  // the player's hooks.keyHelp names, like Twitch's chat; Shift+N only with a next video), then the mouse
  function drawShortcuts(side) {
    const line = (keys, text) => {
      const row = document.createElement('div')
      row.className = 'menu-key'
      const boxes = document.createElement('span')
      for (const key of keys) {
        const box = document.createElement('kbd')
        box.textContent = key
        boxes.append(box)
      }
      const name = document.createElement('span')
      name.textContent = text
      row.append(boxes, name)
      side.element.append(row)
    }
    const help = hooks.keyHelp || {}
    side.title(labels.keyboard)
    line([labels.keySpace, 'K'], labels.playPause)
    line(['←', 'J'], labels.back)
    line(['→', 'L'], labels.forward)
    line(['↑', '↓'], labels.volume)
    line(['M'], labels.muteToggle)
    line(['F'], labels.fullscreen)
    if (next) line([`${labels.keyShift}+N`], labels.nextVideo)
    line(['0–9'], labels.jumpTenths)
    line([labels.keyBackspace], labels.jumpBack)
    if (!help.c && subtitles?.tracks().length) line(['C'], labels.subtitles)
    if (labels.compressor) line(['A'], labels.compressor)
    for (const [key, text] of Object.entries(help)) line([key.toUpperCase()], text)
    line([labels.keyEscape], labels.closeMenu)
    side.title(labels.mouse)
    line([labels.wheel], labels.volume)
    line([labels.wheel], labels.wheelOnBar)
    line([labels.doubleClick], labels.fullscreen)
  }

  function drawSide() {
    const side = $('menu-side')
    const fill = sideKey && panels[sideKey]
    $('menus').classList.toggle('narrow', !!fill && narrow)
    for (const row of $('menu').querySelectorAll('.menu-panel')) row.classList.toggle('open', !!fill && row.dataset.panel === sideKey)
    if (!fill) {
      side.hidden = true
      return
    }
    side.textContent = ''
    side.hidden = false
    if (narrow) {
      const back = document.createElement('button')
      back.className = 'menu-item menu-back'
      back.innerHTML = html(icon('chevronLeft'))
      back.append(labels.menuBack)
      back.onclick = () => {
        sideKey = null
        drawSide()
      }
      side.append(back)
    }
    fill(builder(side))
    // A low window: the rows matter more than the drawing
    const drawing = side.querySelector('.menu-drawing')
    if (drawing && side.scrollHeight > side.clientHeight) drawing.remove()
  }

  // Room beside the list for the panel, inside the player
  const sideFits = () => $('menu-side').getBoundingClientRect().left >= box.getBoundingClientRect().left + 8

  function openSide(key, byHover) {
    if (key === sideKey || (narrow && byHover)) return
    const before = sideKey
    sideKey = key
    drawnRow = null
    drawSide()
    if (!narrow && !sideFits()) {
      // A hover never takes the list away from under the mouse: that needs a click
      if (byHover) {
        sideKey = before
        if (!before) narrow = true
        drawSide()
        return
      }
      narrow = true
      drawSide()
    }
    if (!before && !narrow) {
      const side = $('menu-side')
      side.classList.remove('unfold')
      void side.offsetWidth
      side.classList.add('unfold')
    }
  }

  // The video's tracks (a pick counts for this video only), then size and place, for every video
  function drawSubtitlesMenu(side, tracks) {
    const current = subtitles.track()
    for (const item of [{ value: '', text: labels.subtitlesOff }, ...tracks]) {
      side.pick(item.text, item.value === current, () => { subtitles.setTrack(item.value); drawSubtitles() })
    }
    const menu = side.element
    const size = Math.round(subtitles.size() * 10) / 10
    const line = document.createElement('div')
    line.className = 'menu-size'
    const name = document.createElement('span')
    name.textContent = labels.subtitleSize
    const shown = document.createElement('span')
    shown.className = 'menu-size-value'
    shown.textContent = percentText(size)
    const change = (iconName, text, by, allowed) => {
      const button = document.createElement('button')
      button.innerHTML = html(icon(iconName))
      button.title = text
      button.disabled = !allowed
      button.onclick = () => {
        subtitles.setSize(Math.round((size + by) * 10) / 10)
        drawMenu()
      }
      return button
    }
    line.append(name, change('minus', labels.smaller, -SIZES.step, size > SIZES.smallest), shown, change('plus', labels.bigger, SIZES.step, size < SIZES.biggest))
    menu.append(line)
    side.row(labels.keepCentered, subtitles.centered(), () => subtitles.setCentered(!subtitles.centered()))
    const reset = document.createElement('button')
    reset.className = 'menu-item'
    reset.textContent = labels.resetPosition
    reset.disabled = !subtitles.moved()
    reset.onclick = () => {
      subtitles.resetPlace()
      drawMenu()
    }
    const hint = document.createElement('div')
    hint.className = 'menu-note'
    hint.textContent = labels.dragSubtitles
    menu.append(reset, hint)
  }
  function openMenu() {
    closeContext()
    closeParts()
    closeGoTo()
    hooks.beforeMenu?.()
    sideKey = null
    narrow = false
    $('menu').hidden = false
    $('settings').classList.add('open')
    drawMenu()
    wake()
  }
  function closeMenu() {
    clearTimeout(hoverTimer)
    sideKey = null
    narrow = false
    $('menu').hidden = true
    drawSide()
    $('settings').classList.remove('open')
  }
  $('settings').onclick = () => ($('menu').hidden ? openMenu() : closeMenu())

  // ---- Time of day -------------------------------------------------------------------------------
  // The stream's start (hooks.startedAt(): ms, or null while unknown) plus the position, in the PC's
  // time zone. 24 hours, same as dates.ts. It slides out of the bar's time while hovered (drawTime),
  // and each player's tip shows it (dayAt).
  // (declared, not constants: the time is drawn before this part runs)
  function streamStart() { return hooks.startedAt?.() ?? null }
  function dayKnown() { return streamStart() !== null }
  function dayAt(seconds) {
    return dayKnown() ? new Date(streamStart() + seconds * 1000).toLocaleTimeString(env.locale || undefined, { hour: '2-digit', minute: '2-digit' }) : ''
  }

  // ---- Go to a time (a click on the time) ---------------------------------------------------------
  // A place in the video: 23:45 or 1:23:45. With the time of day known, 21:30 means the time of day
  // first (a place only when that time isn't in the stream). Answers in seconds, or null.
  function placeIn(text, needsHours) {
    const match = text.match(/^(?:(\d+):)?(\d+):(\d{1,2})$/)
    if (!match || Number(match[3]) > 59) return null
    if (match[1] === undefined && needsHours) return null
    if (match[1] !== undefined && Number(match[2]) > 59) return null
    return Number(match[1] || 0) * 3600 + Number(match[2]) * 60 + Number(match[3])
  }

  // A time of day: 21:30, 21h30, 21h or 21:30:15. The first time it comes up during the stream, so
  // past midnight it's the next day. Answers in seconds from the start, or null.
  // On a clock change night, a time can come twice (winter time starts: both are tried) or not at
  // all (summer time starts: the moment the clock jumped).
  const HOUR = 3600 * 1000
  const wallClock = (time) => {
    const date = new Date(time)
    return date.getHours() * 3600 + date.getMinutes() * 60 + date.getSeconds()
  }
  function dayMoment(text) {
    const match = text.match(/^(\d{1,2})(?:[:h](\d{2})?)?(?::(\d{2}))?$/)
    if (!match || (match[2] === undefined && !text.includes('h'))) return null
    const [hour, minute, second] = [Number(match[1]), Number(match[2] || 0), Number(match[3] || 0)]
    if (hour > 23 || minute > 59 || second > 59) return null
    const wanted = hour * 3600 + minute * 60 + second
    const startedAt = streamStart()
    const start = new Date(startedAt)
    for (let day = 0; ; day++) {
      const guess = new Date(start.getFullYear(), start.getMonth(), start.getDate() + day, hour, minute, second).getTime()
      let moments = [guess - HOUR, guess, guess + HOUR].filter((time) => wallClock(time) === wanted)
      if (!moments.length) {
        let jump = guess
        while (wallClock(jump - 60 * 1000) > wanted) jump -= 60 * 1000
        moments = [jump]
      }
      for (const time of moments) {
        const at = (time - startedAt) / 1000
        if (at >= media.duration()) return null
        if (at >= 0) return at
        if (match[3] === undefined && at > -60) return 0 // the minute it started in
      }
    }
  }

  function findMoment(text) {
    const inside = (at) => (at !== null && at < media.duration() ? at : null)
    return inside(placeIn(text, dayKnown())) ?? (dayKnown() ? dayMoment(text) : null) ?? inside(placeIn(text, false))
  }

  function drawGoToNote(wrong) {
    const note = $('goto-note')
    note.classList.toggle('wrong', wrong)
    note.textContent = wrong ? labels.goToWrong : dayKnown() ? labels.goToHintDay : labels.goToHint
  }
  function closeGoTo() {
    $('goto').hidden = true
    $('time').classList.remove('open')
    if (focused() === $('goto-text')) $('goto-text').blur()
  }
  function openGoTo() {
    closeMenu()
    closeContext()
    closeParts()
    const holder = $('goto')
    holder.hidden = false
    $('time').classList.add('open')
    $('goto-text').value = ''
    drawGoToNote(false)
    // Above the time, inside the player
    holder.style.left = `${Math.max(Math.min($('time').offsetLeft, $('bottom').clientWidth - holder.offsetWidth - 12), 12)}px`
    $('goto-text').focus()
    wake()
  }
  const goToOpen = () => !$('goto').hidden
  $('time').title = labels.goTo || ''
  $('goto-title').textContent = labels.goTo || ''
  $('time').onclick = () => {
    if (!media.duration()) return
    if (goToOpen()) closeGoTo()
    else openGoTo()
  }
  $('goto-text').addEventListener('input', () => drawGoToNote(false))
  // Called by the keyboard's own listener below: with stopKeys (YouTube) no key reaches the box itself
  function goToKey(key) {
    if (key === 'Escape') closeGoTo()
    if (key !== 'Enter') return
    const moment = findMoment($('goto-text').value.trim().toLowerCase())
    if (moment === null) return drawGoToNote(true)
    closeGoTo()
    farJump(moment)
  }

  // ---- A list of the video's parts: Twitch's games, YouTube's chapters ----------------------------
  // Opened by a button of the bar, over it, bottoms in line with the gear menu: a title, then one line
  // per part (its picture if any, name, how long it lasts, an underline of how far the video is in
  // it: full once passed, filling up while it plays, empty ahead). The current one in blue, a click
  // jumps to its start. openParts({ button, title, parts: [{ at: seconds, name }], picture(part) }).
  let partsShown = null
  // "2 h 05 min", "45 min", "< 1 min" (the same in English and French)
  function lasting(seconds) {
    const minutes = Math.round(seconds / 60)
    if (minutes < 1) return '< 1 min'
    const hours = Math.floor(minutes / 60)
    return hours ? `${hours} h ${String(minutes % 60).padStart(2, '0')} min` : `${minutes} min`
  }
  const partIndexAt = (parts, seconds) => {
    let found = 0
    parts.forEach((part, index) => { if (part.at <= seconds) found = index })
    return found
  }
  function drawPartsList() {
    if (!partsShown) return
    const { title, parts, picture } = partsShown
    const list = $('parts-list')
    const scrolled = list.scrollTop
    list.textContent = ''
    const head = document.createElement('div')
    head.className = 'menu-title'
    head.textContent = title
    list.append(head)
    parts.forEach((part, index) => {
      const line = document.createElement('button')
      line.className = `menu-item part-line${picture ? ' with-picture' : ''}`
      if (picture) line.append(picture(part))
      const name = document.createElement('span')
      name.className = 'part-name'
      name.textContent = name.title = part.name
      const end = parts[index + 1]?.at ?? media.duration()
      const length = document.createElement('span')
      length.className = 'part-length'
      length.textContent = end > part.at ? lasting(end - part.at) : ''
      const progress = document.createElement('span')
      progress.className = 'part-progress'
      progress.dataset.at = part.at
      progress.dataset.end = end
      progress.append(document.createElement('span'))
      line.append(name, length, progress)
      line.onclick = () => {
        closeParts()
        farJump(part.at)
      }
      list.append(line)
    })
    list.scrollTop = scrolled
    drawPartsProgress()
  }
  function drawPartsProgress() {
    if (!partsShown) return
    const now = media.time()
    const current = partIndexAt(partsShown.parts, now)
    $('parts-list').querySelectorAll('.part-line').forEach((line, index) => line.classList.toggle('on', index === current))
    for (const progress of $('parts-list').querySelectorAll('.part-progress')) {
      const from = Number(progress.dataset.at)
      const end = Number(progress.dataset.end)
      // No known end (the video's length not read yet): full once started
      const done = end > from ? (now - from) / (end - from) : now >= from ? 1 : 0
      progress.firstChild.style.width = `${Math.min(1, Math.max(0, done)) * 100}%`
    }
  }
  function openParts(shown) {
    closeMenu()
    closeContext()
    closeGoTo()
    hooks.beforeMenu?.()
    partsShown = shown
    const holder = $('parts-box')
    holder.hidden = false
    shown.button.classList.add('open')
    drawPartsList()
    // Over its button, like the time's Go to box, kept inside the player (measured at its own width first)
    holder.style.left = ''
    holder.style.left = `${Math.max(Math.min(shown.button.offsetLeft, $('bottom').clientWidth - holder.offsetWidth - 12), 12)}px`
    $('parts-list').querySelector('.on')?.scrollIntoView({ block: 'nearest' })
    wake()
  }
  function closeParts() {
    if (!partsShown) return
    $('parts-box').hidden = true
    partsShown.button.classList.remove('open')
    partsShown = null
  }
  // Open at all, or opened by that button
  const partsOpen = (button) => !!partsShown && (!button || partsShown.button === button)
  for (const kind of ['timeupdate', 'seeking']) videoEvents.addEventListener(kind, drawPartsProgress)
  videoEvents.addEventListener('durationchange', drawPartsList)

  // ---- Keyboard ---------------------------------------------------------------------------------
  function changeVolume(by) {
    media.setMuted(false)
    const level = Math.round(Math.min(Math.max(media.volume() + by, 0), 1) * 20) / 20
    media.setVolume(level)
    volumePicked(level)
    flash(percentText(level))
  }
  // The mouse wheel over the time bar: WHEEL_JUMP a notch (up = forward), the same quick jumps as
  // the 5 s buttons. Anywhere else over the video: 5% volume a notch, like the arrows. Faded
  // controls take no mouse, so the wheel changes the volume then (never a jump you can't see). A
  // list that scrolls (an open menu) keeps the wheel for itself. A touchpad's small moves add up to
  // a notch, counted again when the mouse moves between the bar and the rest.
  const WHEEL_JUMP = 10 // seconds
  let wheeled = 0
  let wheeledOnBar = false
  box.addEventListener('wheel', (event) => {
    for (let at = event.target; at && at !== box; at = at.parentElement) {
      if (at.scrollHeight > at.clientHeight && /auto|scroll/.test(getComputedStyle(at).overflowY)) return
    }
    event.preventDefault()
    const onBar = $('progress').contains(event.target)
    if (onBar !== wheeledOnBar) wheeled = 0
    wheeledOnBar = onBar
    wheeled += event.deltaMode === 1 ? event.deltaY * 40 : event.deltaY
    if (Math.abs(wheeled) < 50) return
    const up = wheeled < 0
    wheeled = 0
    if (!onBar) changeVolume(up ? 0.05 : -0.05)
    else if (dragging === null) jumpBy(up ? WHEEL_JUMP : -WHEEL_JUMP)
  }, { passive: false })
  // A quick jump of seconds (below 0: back), with its flash. Jumps in a row (while the flash still
  // shows) add up in it: +10, +20, then +10 after one back. It counts from where the row started,
  // so at the start or end of the video it shows how far it really went.
  let jumpsFrom = 0
  let jumpsText = null
  const jumpBy = (seconds) => {
    const shown = $('flash')
    if (!shown.classList.contains('show') || shown.textContent !== jumpsText) jumpsFrom = exactTarget()
    jumpTo(exactTarget() + seconds, true)
    const total = Math.round(exactTarget() - jumpsFrom)
    jumpsText = `${total < 0 ? '−' : total > 0 ? '+' : ''}${Math.abs(total)} s`
    flash(jumpsText)
  }
  const jumpBack = () => jumpBy(-JUMP)
  const jumpForward = () => jumpBy(JUMP)
  const KEYS = {
    ' ': togglePlay,
    k: togglePlay,
    ArrowLeft: jumpBack,
    j: jumpBack,
    ArrowRight: jumpForward,
    l: jumpForward,
    ArrowUp: () => changeVolume(0.05),
    ArrowDown: () => changeVolume(-0.05),
    m: () => $('mute').click(),
    f: toggleFull,
    N: playNext, // Shift+N, as on YouTube
    Backspace: jumpBackThere,
    ...(subtitles ? { c: toggleSubtitles } : {}),
    ...(labels.compressor ? { a: toggleCompressor } : {}),
    ...hooks.keys,
  }
  const NO_REPEAT = [' ', 'k', 'm', 'f', 'c', 'a', 'N', 'Backspace', ...Object.keys(hooks.keys || {})]
  addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return
    if (typing()) {
      if (focused() === $('goto-text')) goToKey(event.key)
      else if (event.key === 'Escape') focused().blur()
      if (env.stopKeys) event.stopImmediatePropagation()
      return
    }
    // Not held back: the browser leaves full screen on it by itself
    if (event.key === 'Escape') { closeContext(); closeParts(); closeGoTo(); return closeMenu() }
    if (env.stopKeys && event.key !== 'Tab') event.stopImmediatePropagation()
    const plain = event.key.length === 1 ? event.key.toLowerCase() : event.key
    const key = plain === 'n' && event.shiftKey ? 'N' : plain
    if (/^[0-9]$/.test(key)) {
      farJump((media.duration() || 0) * (Number(key) / 10), true)
      return event.preventDefault()
    }
    const action = KEYS[key]
    if (!action) return
    event.preventDefault()
    if (event.repeat && NO_REPEAT.includes(key)) return
    action()
    wake()
  }, true)

  // Everything drawn again, for a player whose video events don't tell about every change
  // ---- What's playing: a dim last line in the ⚙️ menu --------------------------------------------
  // The size from the picture itself; frames and video data per second measured over the last few
  // seconds played (per second of video, so pauses and speed don't change them); the codec, the
  // pieces' format (Twitch: .ts or .mp4) and the source from the player (media.info).
  const CODECS = { avc1: 'H.264', avc3: 'H.264', hvc1: 'HEVC', hev1: 'HEVC', vp09: 'VP9', vp9: 'VP9', vp8: 'VP8', av01: 'AV1' }
  const codecName = (codec) => (codec ? CODECS[codec.split('.')[0]] || codec.split('.')[0] : '')
  let samples = []
  setInterval(() => {
    const at = video.currentTime
    const last = samples[samples.length - 1]
    if (last && at <= last.at) return // paused: nothing new
    samples.push({ at, frames: video.getVideoPlaybackQuality?.().totalVideoFrames, bytes: video.webkitVideoDecodedByteCount })
    if (samples.length > 6) samples.shift()
    if (!$('menu').hidden) drawInfo()
  }, 1000)
  videoEvents.addEventListener('seeking', () => { samples = [] })
  videoEvents.addEventListener('resize', () => { if (!$('menu').hidden) drawInfo() })

  function infoText() {
    const parts = []
    if (video.videoHeight) parts.push(`${video.videoWidth}×${video.videoHeight}`)
    const first = samples[0]
    const last = samples[samples.length - 1]
    const span = last ? last.at - first.at : 0
    if (span >= 1 && last.frames > first.frames) parts.push((labels.fps || '{n} fps').replace('{n}', Math.round((last.frames - first.frames) / span)))
    const info = media.info?.() || {}
    const codec = codecName(info.codec)
    if (codec) parts.push(codec)
    if (info.format) parts.push(info.format)
    if (span >= 1 && last.bytes > first.bytes) parts.push(`${numbers.format(Math.round(((last.bytes - first.bytes) * 8) / span / 1e5) / 10)} Mb/s`)
    return [...parts, ...(info.extra || [])].join(' · ')
  }
  function drawInfo() {
    const line = $('menu-info')
    if (line) line.textContent = infoText()
  }

  function refresh() {
    drawPlay()
    drawVolume()
    drawTime()
    drawSubtitles()
    drawSettings()
  }
  refresh()
  drawFull()
  wake()

  // The page plays in another video element now (YouTube, after a stuck one)
  function followVideo(next) {
    if (next === video) return
    for (const kind of VIDEO_EVENTS) {
      video.removeEventListener(kind, passOn)
      next.addEventListener(kind, passOn)
    }
    lineMoves.unobserve(video)
    lineMoves.observe(next) // also places the line now
    video = next
    if (sound?.source) {
      sound.source.disconnect()
      sound.source = null
      soundLost = true
      soundClock = null
    }
    loading(!media.paused() && video.readyState < 3)
    drawTime()
    refresh()
  }

  return { followVideo, videoEvents, momentDone, dayAt, closeGoTo, refresh, setNext, setHeader, setChannelCompressor, setChannelVolume, setChannelSpeed, setStartSkip, setStartBack, forgetPlace, $, icon, clock, percentText, openParts, closeParts, partsOpen, drawPartsList, numbers, wake, flash, loading, drawTime, drawSettings, drawMenu, drawnRow: () => drawnRow, closeMenu, jumpTo, typing, setGaps, setMarked, markedAt, setHeat, showPicture, preloadSheets, pictureRoom, tipTime, previewStretch: () => stretchOn, togglePreviewStretch, tipLoadedOn: () => loadedOn, toggleTipLoaded, picture, placeLine, thinLineOn: () => lineOn, toggleThinLine, tipLines, userPaused: () => userPaused, dragging: () => dragging !== null }
}

// The controls' looks, the same in both players. Text in the app's font ('SyncR UI', which each
// page declares: a shadow root can't).
const CONTROLS_CSS = `
  :where(#player) { position: relative; overflow: hidden; outline: none; color: #fff; font: 13px 'SyncR UI', sans-serif; user-select: none; cursor: default; }
  :where(#player) [hidden] { display: none !important; }
  :where(#player) svg { display: block; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  :where(#player) button { padding: 0; border: 0; background: none; color: inherit; font: inherit; cursor: pointer; }
  /* Grayed ones can't be used: the plain arrow (hidden controls: none, as they let the mouse through) */
  :where(#player) button:disabled, :where(#player) button.off { cursor: default; }
  #player.quiet { cursor: none; }

  /* Always on a layer of its own: otherwise each fade over a playing video changes how the text
     beside it (the chat) is drawn, and the names seem to glow for a moment */
  #ui { position: absolute; inset: 0; opacity: 1; pointer-events: none; transition: opacity 0.2s ease; will-change: opacity; }
  #player.quiet #ui { opacity: 0; }
  #player.quiet #ui * { pointer-events: none !important; }
  #shade { position: absolute; inset: 0; background: linear-gradient(to top, rgba(0, 0, 0, 0.78), transparent 130px); }

  #player.bar-in-black #shade { display: none; }
  /* A layer of its own like #ui, for the same reason */
  #thin-line { position: absolute; background: rgba(255, 255, 255, 0.2); pointer-events: none; opacity: 0; transition: opacity 0.2s ease; will-change: opacity; }
  #player.quiet #thin-line { opacity: 1; }
  #thin-line div { width: 0; height: 100%; background: var(--text-blue, #6ea8fe); }

  #big {
    position: absolute; top: 50%; left: 50%; width: 68px; height: 68px; margin: -34px 0 0 -34px;
    display: none; align-items: center; justify-content: center;
    border-radius: 50%; background: rgba(0, 0, 0, 0.55); pointer-events: auto;
    transition: background 0.15s;
  }
  #big svg { width: 30px; height: 30px; fill: currentColor; }
  #big:hover { background: var(--accent, #2d4f7c); }
  #player.paused:not(.loading) #big { display: flex; }

  /* The full-screen header (drawHeader), on a shade from the top like the bar's from the bottom.
     Only the text takes the mouse, for the cut line's tooltip: a click there does nothing. */
  #header {
    position: absolute; top: 0; left: 0; right: 0; display: flex; align-items: center; gap: 12px;
    padding: 18px 20px 56px; background: linear-gradient(to bottom, rgba(0, 0, 0, 0.7), transparent);
    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.6);
  }
  #header-picture { width: 44px; height: 44px; flex: none; border-radius: 50%; object-fit: cover; background: rgba(255, 255, 255, 0.08); }
  /* Still live: a red ring and the app's Live badge (index.css, .video-live) over the picture's bottom.
     In one grid cell, so a word wider than the picture moves the text instead of covering it. No
     picture: the badge takes its place. */
  #header-face { flex: none; display: grid; justify-items: center; align-items: center; }
  #header:not(.live) :is(#header-live, #header-face:has(#header-picture[hidden])) { display: none; }
  #header-face > * { grid-area: 1 / 1; }
  #header.live #header-picture { box-shadow: 0 0 0 2px color-mix(in srgb, var(--text-red, #f0716b) 80%, black); }
  #header-live {
    display: flex; align-items: center; gap: 4px; padding: 0 5px; border-radius: 3px; white-space: nowrap;
    background: color-mix(in srgb, var(--text-red, #f0716b) 80%, black); color: #fff;
    font-size: 11px; font-weight: 600; line-height: 14px; text-shadow: none;
  }
  #header-live i { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
  #header-picture:not([hidden]) + #header-live { align-self: end; margin-bottom: -5px; }
  #header-text { min-width: 0; max-width: min(760px, 70%); pointer-events: auto; }
  #header-channel { font-size: 15px; font-weight: 600; line-height: 20px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  #header-line {
    margin-top: 2px; font-size: 13px; line-height: 18px; color: rgba(255, 255, 255, 0.85); overflow-wrap: anywhere;
    display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden;
  }

  /* Above the chat in full screen, for the tip's picture */
  #bottom { position: absolute; z-index: 5; left: 0; right: 0; bottom: 0; padding: 0 12px 6px; pointer-events: auto; }
  #progress { position: relative; height: 20px; display: flex; align-items: center; cursor: pointer; touch-action: none; }
  #track {
    position: relative; width: 100%; height: 4px; border-radius: 2px; overflow: hidden; background: rgba(255, 255, 255, 0.25); transition: height 0.15s;
    /* Lists (one layer per piece, drawParts): only the separate properties take them */
    mask-image: var(--gaps-image, none); mask-size: var(--gaps-size, auto); mask-position: var(--gaps-position, 0 0); mask-repeat: no-repeat;
  }
  #progress:hover #track, #player.dragging #track { height: 6px; }
  /* "Most replayed" (YouTube): a soft area just over the bar with a light top edge, so it still
     shows over a bright picture where most of it is low */
  #heat { position: absolute; left: 0; right: 0; bottom: 12px; width: 100%; height: 28px; pointer-events: none; }
  #heat path:first-child { fill: rgba(255, 255, 255, 0.28); }
  #heat path:last-child { fill: none; stroke: rgba(255, 255, 255, 0.75); stroke-width: 1.5px; stroke-linejoin: round; }
  #buffer, #played { position: absolute; top: 0; bottom: 0; left: 0; width: 0; }
  #buffer { background: rgba(255, 255, 255, 0.55); }
  #played { background: var(--text-blue, #6ea8fe); }
  /* Marked parts: dimmer ahead, full color once played, so the position still shows inside one */
  #marked, #marked-played {
    position: absolute; inset: 0;
    background-image: var(--marked-image, none); background-size: var(--marked-size, auto); background-position: var(--marked-position, 0 0); background-repeat: no-repeat;
  }
  #marked { opacity: 0.6; }
  #marked-played { clip-path: inset(0 calc(100% - var(--played, 0%)) 0 0); }
  /* The stretch the tip's picture stands for (drawStretch): fully white, while the loaded part is
     55% white. Only while the tip shows. */
  #stretch { position: absolute; top: 0; bottom: 0; left: 0; background: #fff; }
  #progress:has(#tip[hidden]) #stretch { display: none; }
  /* Where you are: a thin line, always shown (a dot only on hover was hard to find), with a dark
     edge so it still shows over the white buffer and a bright picture */
  #knob {
    position: absolute; top: 50%; left: 0; width: 2px; height: 14px; margin: -7px 0 0 -1px;
    border-radius: 1px; background: #fff; box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.45); pointer-events: none;
  }
  /* Where you were before a far jump: a dot, as the line beside is where you are */
  #old-place {
    position: absolute; top: 50%; left: 0; width: 8px; height: 8px; margin: -4px 0 0 -4px;
    border-radius: 50%; background: #fff; box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.45); pointer-events: none;
  }
  /* The tip and the cards over the video (⏭'s, the end card, the waiting screen's): 96% black, as
     big white text in a video showed through 85% as gray as the dim lines (user 2026-12-18, option C);
     the tip's lines under the time a lighter gray than --text-dim, still dimmer than the time */
  #tip {
    position: absolute; bottom: 22px; transform: translateX(-50%); padding: 3px 8px; border-radius: 6px;
    background: rgba(0, 0, 0, 0.96); font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; pointer-events: none;
    text-align: center;
  }
  #tip-picture { margin: 2px -5px 4px; border-radius: 4px; background-color: rgba(255, 255, 255, 0.08); background-repeat: no-repeat; }
  #tip-info { display: flex; align-items: center; justify-content: center; max-width: 220px; margin: 0 auto; color: #c8c8c8; }
  #tip-day { display: flex; align-items: center; gap: 4px; flex: none; }
  #tip-day svg { width: 12px; height: 12px; flex: none; }
  #tip-game { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  #tip-day:not([hidden]) + #tip-game { margin-left: 0.3em; }
  #tip-day:not([hidden]) + #tip-game::before { content: '· '; }
  #tip-part { display: flex; align-items: center; justify-content: center; gap: 6px; color: #c8c8c8; }
  /* Apart from what the picture shows: under a thin line, a bit smaller */
  #tip-loaded { margin: 3px -4px 0; padding-top: 1px; border-top: 1px solid rgba(255, 255, 255, 0.12); font-size: 11px; color: var(--text-dim, #9a9a9a); }
  #tip-part i { width: 8px; height: 8px; flex: none; border-radius: 2px; }
  /* The next video's card over ⏭ (playNext): like the tip, its picture 16:9 */
  #upnext {
    position: absolute; bottom: 76px; width: 176px; padding: 6px 8px 7px; border-radius: 6px;
    background: rgba(0, 0, 0, 0.96); font-size: 12px; line-height: 1.35; pointer-events: none;
  }
  #upnext-picture { margin: 0 -2px 5px; aspect-ratio: 16 / 9; border-radius: 4px; overflow: hidden; background: rgba(255, 255, 255, 0.08); }
  #upnext-picture img { display: block; width: 100%; height: 100%; object-fit: cover; }
  #upnext-label { color: var(--text-dim, #9a9a9a); }
  #upnext-title { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
  #next svg { fill: currentColor; }
  /* The end card (drawEndCard): over the chat too, so z-index above it */
  #endcard {
    position: absolute; z-index: 5; right: 12px; bottom: 80px; display: flex; align-items: center; gap: 10px;
    width: 320px; max-width: calc(100% - 24px); box-sizing: border-box; padding: 6px 30px 6px 6px; border-radius: 6px;
    background: rgba(0, 0, 0, 0.96); font-size: 12px; line-height: 1.35; cursor: pointer; animation: endcard-in 0.2s ease;
  }
  #endcard[hidden] { display: none; }
  #endcard:hover { background: #000; }
  #endcard-picture { flex: none; width: 120px; aspect-ratio: 16 / 9; border-radius: 4px; overflow: hidden; background: rgba(255, 255, 255, 0.08); }
  #endcard-picture img { display: block; width: 100%; height: 100%; object-fit: cover; }
  #endcard-text { min-width: 0; }
  #endcard-label { color: var(--text-dim, #9a9a9a); }
  #endcard-title { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
  #endcard-close { position: absolute; top: 4px; right: 4px; width: 24px; height: 24px; display: flex; align-items: center; justify-content: center; border-radius: 4px; color: var(--text-dim, #9a9a9a); }
  #endcard-close:hover { background: rgba(255, 255, 255, 0.12); color: #fff; }
  #endcard-close svg { width: 16px; height: 16px; }
  @keyframes endcard-in { from { opacity: 0; } }
  .no-animations #endcard { animation: none; }
  #skip { position: absolute; left: 0; right: 0; bottom: 72px; width: fit-content; margin: 0 auto; height: 32px; padding: 0 14px; border-radius: 6px; background: var(--accent, #2d4f7c); color: #fff; white-space: nowrap; }
  /* After a few seconds: a quiet countdown to the sound, still a button (skips) */
  #skip.counting { background: rgba(0, 0, 0, 0.6); color: var(--text-dim, #9a9a9a); font-variant-numeric: tabular-nums; }
  #skip.counting:hover { background: var(--accent, #2d4f7c); color: #fff; }
  /* Past the waiting screen: small, bottom left, as high as the end card on the right; stays when
     the controls fade. Its card above it, like ⏭'s. */
  #start-skip, #start-back, #jump-back {
    position: absolute; z-index: 5; left: 12px; bottom: 80px; height: 28px; padding: 0 10px 0 6px;
    display: flex; align-items: center; gap: 4px; border-radius: 6px;
    background: rgba(0, 0, 0, 0.7); font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; transition: background 0.15s;
  }
  #start-skip:hover, #start-back:hover, #jump-back:hover { background: var(--accent, #2d4f7c); }
  #start-skip svg, #start-back svg, #jump-back svg { width: 16px; height: 16px; }
  /* The same place: the way back first, the waiting screen's button once it's gone */
  #jump-back:not([hidden]) ~ :is(#start-skip, #start-back, #start-skip-card) { display: none; }
  #start-skip-card {
    position: absolute; z-index: 5; left: 12px; bottom: 114px; width: 176px; padding: 6px 8px 7px;
    border-radius: 6px; background: rgba(0, 0, 0, 0.96); font-size: 12px; line-height: 1.35; pointer-events: none;
  }
  /* Above YouTube's most replayed curve */
  #player:has(#heat:not([hidden])) :is(#start-skip, #start-back, #jump-back) { bottom: 98px; }
  #player:has(#heat:not([hidden])) #start-skip-card { bottom: 132px; }
  #start-skip-picture { margin: 0 0 5px; border-radius: 4px; background-color: rgba(255, 255, 255, 0.08); background-repeat: no-repeat; }
  #start-skip-label { color: var(--text-dim, #9a9a9a); }

  #bar { display: flex; align-items: center; gap: 6px; height: 46px; }
  .button {
    position: relative; width: 40px; height: 40px; flex: none;
    display: flex; align-items: center; justify-content: center;
    border-radius: 6px; transition: background 0.15s;
  }
  .button:hover, .button.open { background: rgba(255, 255, 255, 0.14); }
  .button svg { width: 20px; height: 20px; }
  .button.on { color: var(--text-blue, #6ea8fe); }
  .button.off { opacity: 0.35; background: none; }
  #play svg { width: 22px; height: 22px; fill: currentColor; }
  /* The number inside the round arrows */
  .button b { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 8px; font-weight: 400; }
  #volume { display: flex; align-items: center; }
  #level {
    width: 0; margin: 0; opacity: 0; accent-color: #fff; cursor: pointer;
    transition: width 0.2s, opacity 0.2s, margin 0.2s;
  }
  #volume:hover #level { width: 84px; margin-right: 6px; opacity: 1; }
  #level-text { width: 0; overflow: hidden; opacity: 0; font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; transition: width 0.2s, opacity 0.2s, margin 0.2s; }
  #volume:hover #level-text { width: 38px; margin-right: 6px; opacity: 1; }
  #time { flex: 0 1 auto; width: auto; min-width: 0; gap: 4px; padding: 0 6px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  #time-now { flex: none; }
  #time-beside { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  #time-beside:empty { display: none; }
  /* Slides out to the right while the time is hovered (or its Go to box is open), like the volume */
  #time-beside { max-width: 0; margin-left: -4px; opacity: 0; transition: max-width 0.2s, margin 0.2s, opacity 0.2s; }
  #time:hover #time-beside, #time.open #time-beside, #time:focus-visible #time-beside { max-width: 120px; margin-left: 0; opacity: 1; }
  #live { width: auto; height: 28px; gap: 6px; padding: 0 8px; font-size: 13px; font-weight: 600; letter-spacing: 0.3px; white-space: nowrap; }
  /* YouTube's chapters button (video-watch.js): its icon and the current chapter's name, cut when long */
  #chapters { flex: none; width: auto; gap: 6px; padding: 0 8px; }
  #chapter-name { max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
  #chapter-name:empty { display: none; }
  #live-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--text-red, #f0716b); }
  #live-delay { font-weight: 400; letter-spacing: 0; font-variant-numeric: tabular-nums; color: #c4c4c4; }
  #live-delay:empty { display: none; }
  #live.behind #live-dot { background: var(--text-dim, #9a9a9a); }
  /* At the live point it's only a sign: nothing to click */
  #live:not(.behind) { cursor: default; background: none; }
  #spacer { flex: 1; min-width: 0; }
  #settings { flex: 0 1 auto; width: auto; min-width: 40px; gap: 6px; padding: 0 8px; box-sizing: border-box; }
  #settings span { min-width: 0; overflow: hidden; text-overflow: ellipsis; font-size: 12px; white-space: nowrap; font-variant-numeric: tabular-nums; }
  #settings span:empty { display: none; }
  #settings em { font-style: normal; color: var(--text-dim, #9a9a9a); }
  #settings-wait, #settings.switching #settings-gear { display: none; }
  #settings.switching #settings-wait { display: block; flex-shrink: 0; animation: turn 0.8s linear infinite; }
  /* A small window at a large app scale: the least needed go first (fitBar measures which) */
  #bottom { container-type: inline-size; }
  #bar.drop-gear #settings-text, #bar.drop-delay #live-delay, #bar.drop-live #live-text, #bar.drop-jumps :is(#back, #forward), #bar.drop-time #time,
  #bar.drop-chat #chat-button.off, #bar.drop-games :is(#games, #chapters), #bar.drop-part-name #chapter-name, #bar.drop-next #next { display: none; }
  @container (max-width: 540px) { #time-beside { display: none; } }

  /* The list on the right, a row's panel on its left, bottoms in line */
  #menus { position: absolute; top: 18px; right: 12px; bottom: 70px; z-index: 5; display: flex; align-items: flex-end; gap: 6px; pointer-events: none; }
  #menu, #menu-side {
    flex-shrink: 0; max-height: 100%; overflow: auto; box-sizing: border-box; pointer-events: auto;
    scrollbar-width: thin; scrollbar-color: rgba(255, 255, 255, 0.25) transparent;
    padding: 6px; border-radius: 8px;
    background: var(--bg, #161616); border: 1px solid rgba(255, 255, 255, 0.14);
    color: var(--text, #e4e4e4);
  }
  #menu { min-width: 220px; }
  #context {
    position: absolute; z-index: 6; min-width: 200px; padding: 6px; box-sizing: border-box; border-radius: 8px; pointer-events: auto;
    background: var(--bg, #161616); border: 1px solid rgba(255, 255, 255, 0.14); color: var(--text, #e4e4e4);
  }
  #context .menu-item { justify-content: flex-start; white-space: nowrap; }
  #context .menu-value { margin-left: auto; font-variant-numeric: tabular-nums; }
  .menu-moments.open { background: var(--hover, #262626); }
  /* The saved moments (moments.html in a frame), like #menu-side */
  #moments-box {
    position: absolute; z-index: 6; display: flex; flex-direction: column; width: 300px; max-width: calc(100% - 16px); max-height: calc(100% - 16px);
    box-sizing: border-box; border-radius: 8px; overflow: hidden; pointer-events: auto;
    background: var(--bg, #161616); border: 1px solid rgba(255, 255, 255, 0.14); color: var(--text, #e4e4e4);
  }
  #moments-box iframe { display: block; flex: 0 1 auto; width: 100%; min-height: 0; border: 0; color-scheme: dark; }
  #moments-box .menu-back { flex: none; display: none; width: calc(100% - 12px); margin: 6px 6px 0; }
  #moments-box.instead .menu-back { display: flex; }
  #moments-box.unfold { animation: unfold-right 0.16s cubic-bezier(0.32, 0.72, 0, 1); }
  #moments-box.unfold.to-left { animation-name: unfold; }
  @keyframes unfold-right { from { clip-path: inset(0 100% 0 0); } to { clip-path: inset(0); } }
  .no-animations #moments-box { animation: none; }
  #parts-box { position: absolute; top: 18px; left: 12px; bottom: 70px; z-index: 5; display: flex; align-items: flex-end; pointer-events: none; }
  #parts-list {
    min-width: 250px; max-width: 340px; max-height: 100%; overflow: auto; box-sizing: border-box; pointer-events: auto;
    scrollbar-width: thin; scrollbar-color: rgba(255, 255, 255, 0.25) transparent;
    padding: 6px; border-radius: 8px; background: var(--bg, #161616); border: 1px solid rgba(255, 255, 255, 0.14); color: var(--text, #e4e4e4);
  }
  .menu-item.part-line { position: relative; justify-content: flex-start; gap: 10px; min-height: 38px; }
  .menu-item.part-line.with-picture { min-height: 44px; padding-left: 8px; }
  .part-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .part-length { flex: none; color: var(--text-dim, #9a9a9a); font-size: 12px; font-variant-numeric: tabular-nums; }
  /* Under the name and length (after the picture), like the main bar: grey track, blue played part */
  .part-progress { position: absolute; left: 12px; right: 12px; bottom: 4px; height: 2px; border-radius: 1px; overflow: hidden; background: rgba(255, 255, 255, 0.25); pointer-events: none; }
  .with-picture .part-progress { left: calc(18px + var(--picture-width, 27px)); } /* after the picture: 8 px padding, it, 10 px gap */
  .part-progress span { display: block; height: 100%; width: 0; background: var(--text-blue, #6ea8fe); }
  #menu-side { min-width: 250px; max-width: 340px; }
  #menus.narrow #menu { display: none; }
  #menu-side.unfold { animation: unfold 0.16s cubic-bezier(0.32, 0.72, 0, 1); /* the app's menus: 0.16 s, --ease-open */ }
  @keyframes unfold { from { clip-path: inset(0 0 0 100%); } to { clip-path: inset(0); } }
  .no-animations #menu-side { animation: none; }
  /* The drawing at the top of a panel (sketch): plain boxes, no words but the tip's */
  .menu-drawing { position: relative; height: 124px; margin-bottom: 4px; border-radius: 4px; overflow: hidden; background: #000; }
  .menu-drawing > * { position: absolute; }
  .drawn-picture { inset: 0; background: linear-gradient(#2c4c75, #a8644e 60%, #35432e 60%, #1f2a1d); transition: top 0.2s cubic-bezier(0.32, 0.72, 0, 1), bottom 0.2s cubic-bezier(0.32, 0.72, 0, 1); /* --ease-open */ }
  .menu-drawing[data-shows="line"] .drawn-picture { bottom: 22px; }
  .menu-drawing[data-shows="middle"] .drawn-picture { top: 16px; bottom: 16px; }
  .menu-drawing[data-shows="top"] .drawn-picture { bottom: 32px; }
  .menu-drawing[data-shows="bottom"] .drawn-picture { top: 32px; }
  .drawn-shade { inset: auto 0 0; height: 50px; background: linear-gradient(transparent, rgba(0, 0, 0, 0.75)); }
  .drawn-bar { left: 12px; right: 12px; bottom: 14px; height: 5px; background: rgba(255, 255, 255, 0.25); }
  .menu-drawing[data-shows="games"] .drawn-bar { /* three pieces, one layer each */
    mask: linear-gradient(#000, #000) 0 0 / 28% 100% no-repeat, linear-gradient(#000, #000) 43.3% 0 / 33% 100% no-repeat, linear-gradient(#000, #000) 100% 0 / 37% 100% no-repeat;
  }
  .drawn-bar i, .drawn-line i { position: absolute; top: 0; bottom: 0; left: 0; width: 38%; background: var(--text-blue, #6ea8fe); }
  .drawn-bar i:nth-child(1) { width: 52%; background: rgba(255, 255, 255, 0.55); }
  .drawn-bar i:nth-child(3) { left: 66%; width: 9%; background: #fff; }
  .drawn-line { left: 0; right: 0; bottom: 19px; height: 3px; background: rgba(255, 255, 255, 0.2); }
  .menu-drawing .drawn-heat { left: 12px; bottom: 19px; width: calc(100% - 24px); height: 26px; }
  .drawn-heat path:first-child { fill: rgba(255, 255, 255, 0.28); }
  .drawn-heat path:last-child { fill: none; stroke: rgba(255, 255, 255, 0.75); stroke-width: 1.5px; vector-effect: non-scaling-stroke; }
  .menu-drawing:is([data-shows="line"], [data-shows="middle"], [data-shows="top"], [data-shows="bottom"]) :is(.drawn-shade, .drawn-bar),
  .menu-drawing:not([data-shows="line"]) .drawn-line, .menu-drawing:not([data-shows="heat"]) .drawn-heat,
  .menu-drawing:not([data-shows="stretch"]) .drawn-bar i:nth-child(3), .drawn-tip[hidden], .drawn-tip em:empty { display: none; }
  .drawn-tip { bottom: 26px; left: 46%; display: grid; justify-items: center; padding: 3px; border-radius: 4px; background: #000; color: #fff; font-size: 10px; line-height: 13px; font-variant-numeric: tabular-nums; white-space: nowrap; translate: -50%; }
  .drawn-tip b { width: 66px; height: 37px; margin-bottom: 2px; border-radius: 2px; background: linear-gradient(#456fa3, #c98a5b 62%, #51653f 62%); }
  .drawn-tip em { font-style: normal; color: #c8c8c8; }
  .menu-drawing[data-shows="stretch"] .drawn-tip { left: 68%; }
  .menu-drawing[data-shows="ahead"] .drawn-tip { left: 18%; }
  .menu-drawing[data-shows="ahead"] .drawn-tip + .drawn-tip { left: 50%; }
  .menu-drawing[data-shows="ahead"] .drawn-tip + .drawn-tip + .drawn-tip { left: 82%; }
  .menu-panel.open { background: var(--hover, #262626); }
  .menu-value { display: flex; align-items: center; gap: 4px; min-width: 0; color: var(--text-dim, #9a9a9a); }
  .menu-value span { min-width: 0; max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .menu-value svg { flex-shrink: 0; }
  .menu-name { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .menu-name svg { flex-shrink: 0; color: var(--text-dim, #9a9a9a); }
  .menu-item.menu-back { justify-content: flex-start; gap: 6px; padding-left: 8px; }
  .menu-title { padding: 8px 12px 4px; font-size: 12px; color: var(--text-blue, #6ea8fe); } /* group titles blue, like the app menus (user, 2026-11-27) */
  .menu-separator { height: 1px; margin: 4px 2px; background: var(--border, #2a2a2a); } /* like the app's menus */
  /* What's playing: wraps within the menu's width instead of widening it */
  #menu-info { width: 0; min-width: calc(100% - 24px); padding: 6px 12px 4px; color: var(--text-dim, #9a9a9a); font-size: 11px; line-height: 15px; font-variant-numeric: tabular-nums; user-select: text; }
  #menu-info:empty { display: none; }
  .menu-item { display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; min-height: 32px; padding: 0 12px; box-sizing: border-box; border-radius: 6px; text-align: left; }
  .menu-item:hover { background: var(--hover, #262626); }
  .menu-item:disabled { opacity: 0.35; background: none; }
  .menu-size { display: flex; align-items: center; gap: 4px; min-height: 32px; padding: 0 4px 0 12px; }
  .menu-size > span:first-child { flex: 1; }
  .menu-size button { width: 30px; height: 28px; display: flex; align-items: center; justify-content: center; border-radius: 6px; background: var(--hover, #262626); }
  .menu-size button:hover { background: rgba(255, 255, 255, 0.14); }
  .menu-size button:disabled { opacity: 0.35; background: var(--hover, #262626); }
  .menu-size svg { width: 16px; height: 16px; }
  .menu-size-value { min-width: 48px; text-align: center; font-variant-numeric: tabular-nums; }
  .menu-note { padding: 2px 12px 6px; font-size: 12px; color: var(--text-dim, #9a9a9a); }
  /* A choice with a dim line under it (⚙️ → Compressor) */
  .menu-item.two-lines { flex-direction: column; align-items: stretch; justify-content: center; gap: 0; padding-top: 5px; padding-bottom: 5px; }
  .menu-top { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .menu-under { font-size: 12px; line-height: 16px; color: var(--text-dim, #9a9a9a); }
  /* When to use it, under the numbers: dimmer (an opaque mix, so the text stays sharp) */
  .menu-advice { color: color-mix(in srgb, var(--text-dim, #9a9a9a) 78%, var(--bg, #161616)); }
  .menu-title.with-aside { display: flex; justify-content: space-between; gap: 10px; }
  .menu-title-aside { color: color-mix(in srgb, var(--text-dim, #9a9a9a) 78%, var(--bg, #161616)); }
  /* ⚙️ → Sound → Settings for: where the choice is kept, not a sound setting, so a gray fill; a long
     channel name is cut with "…" instead of widening the menu (contain: no width of its own) */
  .menu-scope, .menu-scope-note { contain: inline-size; }
  .menu-switch.menu-scope { grid-template-columns: repeat(var(--count), minmax(0, 1fr)); }
  .menu-switch.menu-scope button { min-width: 0; padding: 0 3px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .menu-switch.menu-scope i { background: color-mix(in srgb, var(--text, #e4e4e4) 20%, var(--bg-sunken, #101010)); }
  .menu-switch.menu-scope i.ghost { background: color-mix(in srgb, var(--text, #e4e4e4) 8%, transparent); }
  .menu-scope-note .menu-steady > span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .menu-steady { display: grid; }
  .menu-steady > span { grid-area: 1 / 1; }
  .menu-steady > span + span { visibility: hidden; }
  /* ⚙️ → Compressor → Custom's sliders: the name dim, its value bright on the right, the slider under them */
  .menu-sliders { padding: 0 12px 2px; }
  .menu-slider { display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 2px 10px; margin-top: 4px; font-size: 12px; line-height: 16px; color: var(--text-dim, #9a9a9a); }
  .menu-slider b { font-weight: normal; color: var(--text, #e4e4e4); font-variant-numeric: tabular-nums; }
  /* The app's Settings slider (RulerSlider, index.css .ruler): a bar handle on a thin track, blue up
     to the handle, a tick per value under it */
  .menu-slider .ruler { grid-column: 1 / -1; }
  .ruler input { display: block; width: 100%; height: 20px; margin: 0; padding: 0; border: none; background: none; cursor: pointer; appearance: none; -webkit-appearance: none; }
  .ruler input::-webkit-slider-runnable-track { height: 4px; border-radius: 2px; background: linear-gradient(to right, var(--link, #7aa7e0) var(--fill), var(--border-strong, #3a3a3a) var(--fill)); }
  .ruler input::-webkit-slider-thumb { width: 4px; height: 18px; margin-top: -7px; border-radius: 2px; background: var(--text, #e4e4e4); box-shadow: 0 0 0 2px var(--bg, #161616); -webkit-appearance: none; }
  .ruler input:focus { outline: none; }
  .ruler input:focus-visible::-webkit-slider-thumb { background: var(--link, #7aa7e0); }
  .ruler-ticks { display: flex; justify-content: space-between; align-items: flex-start; height: 8px; padding: 0 1.5px; }
  .ruler-ticks span { width: 1px; height: 4px; background: #4a4a4a; }
  /* ⚙️ → Keyboard shortcuts: the keys in small boxes in a column, then what they do */
  .menu-key { display: flex; align-items: center; gap: 12px; min-height: 30px; padding: 0 12px; }
  .menu-key > span:first-child { display: flex; gap: 4px; min-width: 96px; flex-shrink: 0; }
  .menu-key kbd { min-width: 22px; height: 22px; padding: 0 6px; box-sizing: border-box; display: flex; align-items: center; justify-content: center; border: 1px solid var(--border, #2a2a2a); border-radius: 5px; background: var(--hover, #262626); font: inherit; font-size: 12px; white-space: nowrap; }
  #goto-text { display: block; width: calc(100% - 8px); height: 30px; margin: 2px 4px 4px; padding: 0 8px; box-sizing: border-box; border: 0; border-radius: 6px; outline: none; background: var(--hover, #262626); color: inherit; font: inherit; font-size: 12px; user-select: text; }
  #goto { position: absolute; bottom: 70px; width: 250px; box-sizing: border-box; padding: 6px; border-radius: 8px; background: var(--bg, #161616); border: 1px solid rgba(255, 255, 255, 0.14); color: var(--text, #e4e4e4); }
  #goto-note { padding: 2px 12px 6px; font-size: 12px; color: var(--text-dim, #9a9a9a); }
  #goto-note.wrong { color: var(--text-orange, #f0a052); }
  .menu-item.on { color: var(--text-blue, #6ea8fe); }
  .menu-item svg { width: 16px; height: 16px; }
  /* The app's sliding switch (FillSwitch): sunken track, thin frame, the fill 2 px inside */
  .menu-switch { position: relative; display: grid; grid-template-columns: repeat(var(--count), 1fr); gap: 2px; margin: 2px 4px 4px; padding: 2px; border: 1px solid var(--border, #2a2a2a); border-radius: 6px; background: var(--bg-sunken, #101010); }
  .menu-switch button { position: relative; height: 26px; border-radius: 4px; color: var(--text-dim, #9a9a9a); font-variant-numeric: tabular-nums; }
  .menu-switch button:hover, .menu-switch button.on { color: var(--text, #e4e4e4); }
  .menu-switch i { position: absolute; top: 2px; bottom: 2px; left: 2px; width: calc((100% - 4px - (var(--count) - 1) * 2px) / var(--count)); border-radius: 4px; background: var(--accent, #2d4f7c); transition: transform 0.24s cubic-bezier(0.32, 0.72, 0, 1); pointer-events: none; } /* like FillSwitch */
  .menu-switch i.ghost { background: color-mix(in srgb, var(--accent, #2d4f7c) 30%, transparent); }
  .menu-switch i.ghost.leaving { opacity: 0; transition: opacity 0.15s; } /* the app's FADE_MS */

  #spinner { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; pointer-events: none; }
  #spinner span { width: 44px; height: 44px; box-sizing: border-box; border: 4px solid rgba(255, 255, 255, 0.25); border-top-color: #fff; border-radius: 50%; animation: turn 0.8s linear infinite; }
  @keyframes turn { to { transform: rotate(360deg); } }
  #flash {
    position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); padding: 10px 18px; border-radius: 8px;
    background: rgba(0, 0, 0, 0.6); font-size: 18px; font-variant-numeric: tabular-nums; white-space: nowrap;
    opacity: 0; pointer-events: none; transition: opacity 0.3s;
  }
  #flash.show { opacity: 1; transition: none; }
  #message {
    position: absolute; inset: 0; display: flex; flex-direction: column; gap: 14px; align-items: center; justify-content: center;
    background: rgba(0, 0, 0, 0.6); text-align: center;
  }
  #message button { height: 32px; padding: 0 14px; border-radius: 6px; background: var(--accent, #2d4f7c); color: #fff; }

  .no-animations * { transition: none !important; }
`
