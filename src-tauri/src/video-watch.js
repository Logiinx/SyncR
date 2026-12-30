// Runs in every page and frame of the video player window's site, before the page's own code.
// When YouTube's player-only page shows an error, this asks for the next way to open the video
// (videoPlayer.ts). A site can't call the app, so the request is a visit to an address that
// doesn't exist: video_window.rs catches it and cancels the visit. Faking it only changes the way a video
// opens. Slow loading isn't an error, and once a video has played nothing is checked anymore.
// It also tells the app how far the video is, for resuming later (videoPositions.ts): a plain
// request, as those visits make the page think it's being left.
(() => {
  // Which video a report is for, when the page can tell, so a late report from the last video
  // (sent while the next one loads) can't move the next one's spot. YouTube's player knows what
  // it plays; our own Twitch player and Twitch's page have it in their address. Elsewhere none:
  // the app takes the report as it comes.
  const videoOf = () => {
    try {
      const id = document.querySelector('#movie_player')?.getVideoData?.()?.video_id
      if (id) return `youtube-${id}`
    } catch {}
    if (location.hostname === 'syncr-video.localhost') {
      const id = new URLSearchParams(location.search).get('video')
      return id ? `twitch-${id}` : ''
    }
    const twitch = location.hostname === 'www.twitch.tv' && location.pathname.match(/^\/videos\/(\d+)/)
    return twitch ? `twitch-${twitch[1]}` : ''
  }
  // Just after a far jump, while the way back shows (controls.js, farJump): nothing is told, so a slip
  // changes nothing (the kept place, watched near the end, closed at the end). An end reached then is
  // told once it's over, if the video is still there and you didn't go back.
  const justJumped = () => document.documentElement?.hasAttribute('data-syncr-jumped')
  let endHeld = null
  addEventListener('syncr-jump-undone', () => {
    endHeld = null
  })
  addEventListener('syncr-jump-over', () => {
    const video = endHeld
    endHeld = null
    if (video?.ended) report(video.duration, video.duration)
  })
  const report = (t, length) => {
    fetch(`https://syncr-video.localhost/position?t=${Math.floor(t)}&length=${Math.floor(length)}&video=${encodeURIComponent(videoOf())}`, { mode: 'no-cors', cache: 'no-store' }).catch(() => {})
  }
  // Ctrl+1…5: the window to that saved place (video_places.rs). By the key's place, not its letter:
  // on a French keyboard Ctrl+1 types "&". The number row or the number pad.
  addEventListener('keydown', (event) => {
    const number = /^(?:Digit|Numpad)([1-5])$/.exec(event.code)?.[1]
    if (!number || !event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (!event.repeat) fetch(`https://syncr-video.localhost/place?n=${number}`, { mode: 'no-cors', cache: 'no-store' }).catch(() => {})
  }, true)
  // An ad plays in the video's own element: its time would count as the video's when the app doesn't
  // know the video's length (a shorter report is dropped there otherwise)
  const adPlaying = () => !!document.querySelector('#movie_player.ad-showing')
  // Its end at once, as the next video of a playlist follows. Caught on the way down: this event
  // doesn't bubble up.
  addEventListener('ended', ({ target }) => {
    if (!(target.duration > 0) || adPlaying()) return
    if (justJumped()) endHeld = target
    else report(target.duration, target.duration)
  }, true)
  // Whether the video is heard (playing, not muted), and which one, told when that changes: Spotify
  // pauses for it (spotify/video_pause.rs). Also looked at below every 5 s, as the next video can
  // follow in the same player without any of these.
  let heard = null // the video heard (its id, or ''), null: none
  const tellHeard = () => {
    const playing = [...document.querySelectorAll('video')].some((video) => !video.paused && !video.ended && !video.muted && video.volume > 0)
    const now = playing ? videoOf() : null
    if (now === heard) return
    const video = now ?? heard
    heard = now
    fetch(`https://syncr-video.localhost/heard?on=${now === null ? 0 : 1}&video=${encodeURIComponent(video)}`, { mode: 'no-cors', cache: 'no-store' }).catch(() => {})
  }
  for (const kind of ['playing', 'pause', 'ended', 'volumechange']) addEventListener(kind, tellHeard, true)
  let sent = -1
  setInterval(() => {
    tellHeard()
    // The longest, as an ad can come first
    const video = [...document.querySelectorAll('video')].sort((a, b) => (b.duration || 0) - (a.duration || 0))[0]
    if (!video || !(video.duration > 0) || video.currentTime < 1 || video.currentTime === sent || adPlaying() || justJumped()) return
    sent = video.currentTime
    report(video.currentTime, video.duration)
  }, 5000)

  const ask = ({ code, video }) => {
    location.href = `https://syncr-video.invalid/refused?code=${encodeURIComponent(code)}&video=${encodeURIComponent(video)}`
  }
  // muitube.com has the player in a frame, and a frame can't send its page elsewhere
  if (window === top && location.hostname === 'www.muitube.com') {
    addEventListener('message', ({ data }) => {
      if (data?.syncrRefused) ask(data.syncrRefused)
    })
  }
  // Twitch's own page (the fallback when our player can't play a video) starts in theater mode:
  // its button pressed once, unless it's on already. Found by its alt+T shortcut, the same in
  // every language. Only at the start: switching it off afterwards is the viewer's choice.
  if (window === top && location.hostname === 'www.twitch.tv' && location.pathname.startsWith('/videos/')) {
    const started = Date.now()
    const timer = setInterval(() => {
      if (document.querySelector('.persistent-player--theatre') || Date.now() - started > 30000) return clearInterval(timer)
      const button = [...document.querySelectorAll('button[aria-label]')]
        .find((button) => /\(alt\+t\)/i.test(button.getAttribute('aria-label')) && button.getBoundingClientRect().width)
      if (!button) return
      button.click()
      clearInterval(timer)
    }, 500)
    return
  }
  if (!/^www\.youtube(-nocookie)?\.com$/.test(location.hostname) || !location.pathname.startsWith('/embed/')) return
  const watchForRefusal = () => {
    const started = Date.now()
    let seen = 0
    const timer = setInterval(() => {
      const player = document.querySelector('#movie_player')
      if (player?.getPlayerState?.() === 1 || Date.now() - started > 120000) return clearInterval(timer)
      const data = player?.getVideoData?.()
      // Seen twice, as the player sometimes gets over a problem by itself
      if (!data?.errorCode || !document.querySelector('.ytp-error') || ++seen < 2) return
      clearInterval(timer)
      const refused = { code: data.errorCode, video: data.video_id }
      if (window === top) ask(refused)
      else parent.postMessage({ syncrRefused: refused }, '*')
    }, 500)
  }
  watchForRefusal()

  // The app's wishes come in the address's # part, from video-forward.html: a fallback site doesn't
  // pass them, so its player is left alone.
  const wanted = new URLSearchParams(location.hash.slice(1))
  const own = wanted.has('syncr-subtitles')

  // YouTube's controls on a fallback site's player (ours replace them on our own way, below) fade
  // like in our own Twitch player (player.js): 1.5 s without moving the mouse,
  // at once when it leaves. YouTube waits 4 s. Not while paused, in a menu, over the controls, or
  // during an ad. Its own classes do the hiding: "fadein" on the layout it uses now (controls
  // outside the player), "ytp-autohide" on the older one, which it still gives some videos.
  const QUIET_AFTER = 1500
  const OVER_CONTROLS = '#player-controls button:hover, #player-controls yt-progress-bar:hover, .ytp-chrome-bottom:hover'
  const IN_MENU = '#bottom-sheet-wrapper bottom-sheet-layout, .ytp-settings-menu:not([style*="display: none"])'
  const keepShowing = (player) => player.getPlayerState?.() !== 1 || player.classList.contains('ad-showing') || document.querySelector(`${OVER_CONTROLS}, ${IN_MENU}`)
  let quietTimer
  const quiet = () => {
    const player = document.querySelector('#movie_player')
    // Only the viewer's own moves bring the controls back, not this
    if (!player || keepShowing(player)) return void (quietTimer = setTimeout(quiet, QUIET_AFTER))
    player.classList.add('ytp-autohide')
    document.querySelector('#player-control-overlay')?.classList.remove('fadein')
  }
  const wake = () => {
    clearTimeout(quietTimer)
    document.querySelector('#movie_player')?.classList.remove('ytp-autohide')
    document.querySelector('#player-control-overlay')?.classList.add('fadein')
    quietTimer = setTimeout(quiet, QUIET_AFTER)
  }
  if (!own) {
    for (const kind of ['pointermove', 'pointerdown', 'keydown']) addEventListener(kind, wake, true)
    document.addEventListener('mouseleave', () => {
      clearTimeout(quietTimer)
      quiet()
    })
    wake()
    return
  }

  // Start quality and subtitles
  // The window takes the video's shape (video_window.rs). Not during an ad, which can have another shape.
  let shapeSent = '' // forgotten by the window at each new video (syncrNextVideo): sent again then
  if (window === top) {
    setInterval(() => {
      const video = document.querySelector('#movie_player video')
      if (!video?.videoWidth || document.fullscreenElement || adPlaying()) return
      const shape = (video.videoWidth / video.videoHeight).toFixed(4)
      if (shape === shapeSent) return
      shapeSent = shape
      fetch(`https://syncr-video.localhost/fit?ratio=${shape}&beside=0`, { mode: 'no-cors', cache: 'no-store' }).catch(() => {})
    }, 1000)
  }
  const QUALITIES = ['hd2160', 'hd1440', 'hd1080', 'hd720', 'large', 'medium', 'small', 'tiny']
  // The chosen one or the highest under it, once. After that, the player's menu decides.
  let qualityFrom = QUALITIES.indexOf(wanted.get('syncr-quality'))
  const setQuality = (player) => {
    const levels = player.getAvailableQualityLevels?.() || []
    const level = QUALITIES.slice(qualityFrom).find((name) => levels.includes(name))
    if (!level) return
    player.setPlaybackQualityRange(level, level)
    qualityFrom = -1
  }
  // The chosen language, human-written first. Without it the language the video is spoken in (that
  // of its auto-generated track), as on means on.
  const bestTrack = (tracks) => {
    const inLanguage = (language) => {
      const found = tracks.filter((track) => track.languageCode.split('-')[0] === language)
      return found.find((track) => track.kind !== 'asr') || found[0]
    }
    const spoken = tracks.find((track) => track.kind === 'asr')?.languageCode.split('-')[0]
    return inLanguage(wanted.get('syncr-language')) || inLanguage(spoken) || tracks[0]
  }
  // A track and its translation, if any, as one value
  const trackKey = (track) => `${track.vss_id}>${track.translationLanguage?.languageCode || ''}`
  // One line translated into the language chosen in Settings, when no track is in it: from the
  // written track in the spoken language, else any written one, else the auto-generated one
  const translationTrack = (player, tracks) => {
    const language = wanted.get('syncr-language')
    const base = (track) => track.languageCode.split('-')[0]
    if (!language || tracks.some((track) => base(track) === language)) return null
    const into = (player.getOption('captions', 'translationLanguages') || []).find((one) => one.languageCode === language)
    const spoken = tracks.find((track) => track.kind === 'asr')
    const open = tracks.filter((track) => track.is_translateable)
    const from = open.find((track) => track.kind !== 'asr' && spoken && base(track) === base(spoken)) || open.find((track) => track.kind !== 'asr') || open[0]
    return into && from ? { ...from, translationLanguage: into } : null
  }
  // The menu's pick for this video (trackKey), else the best one
  let chosenTrack = null
  const pickTrack = (player, tracks) => {
    const all = [...tracks, translationTrack(player, tracks)].filter(Boolean)
    return all.find((track) => trackKey(track) === chosenTrack) || bestTrack(tracks)
  }
  // A change right after a click or key is the viewer's choice for this channel. Any other is
  // YouTube's own memory (of the last video, or from before an ad) and gets put back. The state is
  // read from the player, not its button, which differs between YouTube's layouts.
  let wish = wanted.get('syncr-subtitles') === '1'
  let needsLanguage = true
  let touched = 0
  let asking = null // on or off, as our own button or menu asked: the track can take seconds to come
  let settledAt = 0
  for (const kind of ['pointerdown', 'keydown']) addEventListener(kind, () => { touched = Date.now() }, true)
  setInterval(() => {
    const player = document.querySelector('#movie_player')
    if (!player?.getOption || player.classList.contains('ad-showing') || Date.now() < settledAt) return
    if (qualityFrom >= 0) setQuality(player)
    const tracks = player.getOption('captions', 'tracklist', { includeAsr: true }) || []
    if (!tracks.length) return
    const current = player.getOption('captions', 'track')
    const on = !!current?.languageCode
    if (on !== wish && (on === asking || Date.now() - touched < 1500)) {
      wish = on
      asking = null
      needsLanguage = on
      fetch(`https://syncr-video.localhost/subtitles?on=${on ? 1 : 0}&video=${encodeURIComponent(player.getVideoData().video_id)}`, { mode: 'no-cors', cache: 'no-store' }).catch(() => {})
    }
    if (on !== wish) player.setOption('captions', 'track', wish ? pickTrack(player, tracks) : {})
    else if (on && needsLanguage) {
      needsLanguage = false
      const best = pickTrack(player, tracks)
      if (trackKey(best) !== trackKey(current)) player.setOption('captions', 'track', best)
    } else return
    settledAt = Date.now() + 1000
  }, 500)

  // ---- Our own controls (controls.js) over YouTube's player ----------------------------------------
  // YouTube's own parts are hidden, not removed: its player keeps working underneath, and its error
  // screen stays (the check above reads it). Ours sit in a shadow root, so neither page's looks
  // reach the other. The page refuses HTML given as plain text (Trusted Types): a policy of our own.
  // Chapters' pictures in their list: 16:9, as high as the Twitch player's box art (36 px)
  const CHAPTER_PICTURE = { width: 64, height: 36 }
  let data = {}
  try { data = JSON.parse(wanted.get('syncr-data') || '{}') } catch {}
  let setNextShown = () => {} // what ⏭ plays, once our controls are there (syncrNextVideo)
  let setCompressor = (choice) => { data.compressor = choice } // the same for the channel's compressor
  let setVolume = (choice) => { data.volume = choice } // and its volume
  let setSpeed = (choice) => { data.speed = choice } // and its speed
  // The waiting screen's search for this video (startSkip.js, below): { off: a music video, looks: the
  // channel's learned ones } (videoPlayer.ts), and where it was opened (?start=, seconds)
  let startSkip = data.startSkip || {}
  let openedAt = Number(new URLSearchParams(location.search).get('start')) || 0
  let chosenQuality = null // the menu's choice for this video: a quality's name, 'auto', or none yet
  const HIDE_YOUTUBE = [
    '.ytp-chrome-top', '.ytp-chrome-bottom', '.ytp-gradient-top', '.ytp-gradient-bottom', '.ytp-pause-overlay',
    '.html5-endscreen', '.ytp-ce-element', '.ytp-cards-teaser', '.ytp-cards-button', '.ytp-watermark',
    '.ytp-large-play-button', '.ytp-paid-content-overlay', '.ytp-spinner', '.ytp-bezel', '.ytp-bezel-text-wrapper',
    '.ytp-overflow-button', '.ytp-youtube-button', '.ytp-impression-link', '.ytp-suggested-action',
    '.ytp-featured-product', '.ytp-tooltip', '.ytp-popup', '.ytp-contextmenu', '.ytp-doubletap-ui-legacy',
    '#player-controls', '#player-control-overlay', '.ytPlayerControlsContainerHost', '.player-controls-top',
    '.player-controls-bottom',
    // The tip YouTube shows when subtitles turn on ("English (auto-generated) / Click ⚙ for
    // settings"): a subtitle box of its own, the only one with a picture (the ⚙) in it
    '.caption-window:has(svg)',
  ]
  const startControls = () => {
    const player = document.querySelector('#movie_player')
    let element = player?.querySelector('video') // YouTube can put another one in its place (followed below)
    if (!player?.getPlayerState || !element || !document.body) return false
    const policy = trustedTypes.createPolicy('syncr-controls', { createHTML: (text) => text })
    const pageStyle = document.createElement('style')
    // Our font (the same numbers as index.css): a shadow root can't declare one
    // Subtitles move up out of the way while our controls show (lift, below), as YouTube does for its own.
    // Each box moves, not their layer: a moved layer gets painted under the video. Not while being
    // dragged: they follow the mouse, down to YouTube's own place (LOWEST).
    pageStyle.textContent = `${HIDE_YOUTUBE.join(', ')} { display: none !important; }
      html.syncr-stopped .ytp-error { display: none !important; }
      ${data.animations === false ? '' : 'html:not(.syncr-moving-subtitles) .caption-window { transition: translate 0.2s ease; }'}
      html.syncr-controls-shown:not(.syncr-moving-subtitles) .caption-window { translate: 0 calc(-1 * var(--syncr-lift, 0px)); }
      @font-face { font-family: 'SyncR UI'; font-weight: 400; src: local('Segoe UI'), local('SegoeUI'); ascent-override: 101%; descent-override: 32.5%; line-gap-override: 0%; }
      @font-face { font-family: 'SyncR UI'; font-weight: 500 600; src: local('Segoe UI Semibold'), local('SegoeUI-Semibold'); ascent-override: 101%; descent-override: 32.5%; line-gap-override: 0%; }`
    document.head.append(pageStyle)

    const host = document.createElement('div')
    host.style.cssText = 'position: fixed; inset: 0; z-index: 2147483647'
    for (const [name, color] of Object.entries(data.colors || {})) host.style.setProperty(name, color)
    if (data.zoom) host.style.zoom = data.zoom
    const root = host.attachShadow({ mode: 'open' })
    const style = document.createElement('style')
    style.textContent = `${CONTROLS_CSS} #player { position: absolute; inset: 0; } #surface { position: absolute; inset: 0; }
      .chapter-picture { width: ${CHAPTER_PICTURE.width}px; height: ${CHAPTER_PICTURE.height}px; flex: none; overflow: hidden; border-radius: 3px; background: rgba(255, 255, 255, 0.08) no-repeat; }
      .chapter-picture img { display: block; width: 100%; height: 100%; object-fit: cover; }
      .part-line:has(.chapter-picture) { --picture-width: ${CHAPTER_PICTURE.width}px; }
      #surface.over-subtitles { cursor: grab; } #player.moving-subtitles #surface { cursor: grabbing; } #player.quiet #surface { cursor: none; }`
    const box = document.createElement('div')
    box.id = 'player'
    box.tabIndex = -1
    if (data.animations === false) box.classList.add('no-animations')
    const surface = document.createElement('div')
    surface.id = 'surface'
    box.append(surface)
    root.append(style, box)
    document.body.append(host)

    // Subtitles: their size and place, the same for every video, kept by this page's storage.
    // x and y: the middle of their bottom edge, as parts of the player (none = YouTube's place).
    // free: dragged anywhere; otherwise (the default) kept in the middle, moving only up and down.
    const LOOK_KEY = 'syncr-subtitles-look'
    let look = {}
    try { look = JSON.parse(localStorage.getItem(LOOK_KEY) || '{}') || {} } catch {}
    const saveLook = () => { try { localStorage.setItem(LOOK_KEY, JSON.stringify(look)) } catch {} }
    const lookStyle = document.createElement('style')
    document.head.append(lookStyle)
    const tracklist = () => player.getOption?.('captions', 'tracklist', { includeAsr: true }) || []
    const currentTrack = () => player.getOption?.('captions', 'track')
    // A language's name in that language
    const languageName = (code) => {
      try {
        const name = new Intl.DisplayNames([code], { type: 'language' }).of(code)
        return name.charAt(0).toLocaleUpperCase(code) + name.slice(1)
      } catch { return code }
    }
    const labels = data.labels || {}
    const subtitleTracks = () => {
      const tracks = tracklist()
      const shown = tracks.map((track) => {
        const name = languageName(track.languageCode) + (track.name ? ` – ${track.name}` : '')
        return { track, value: trackKey(track), text: track.kind === 'asr' ? (labels.autoGenerated || '{language}').replace('{language}', name) : name }
      })
      const translated = translationTrack(player, tracks)
      if (translated) shown.push({ track: translated, value: trackKey(translated), text: (labels.translated || '{language}').replace('{language}', languageName(translated.translationLanguage.languageCode)) })
      return shown
    }

    const qualityData = () => (player.getAvailableQualityData?.() || []).filter((one) => one.isPlayable !== false)
    // Subtitles just asked for: { value: their track ('' = off), at }
    const ASK_SHOWS = 3000 // ms
    let asked = null
    // A stream watched live: YouTube's own length stays put (measured: frozen for minutes while the
    // stream went on), so the bar ended there and the time ran past it ("50:12 / 49:55"). Its
    // progress state's seekableEnd is where the stream has got to; loaded runs a little past it.
    const liveNow = () => !!player.getVideoData?.()?.isLive
    const LIVE_NEAR = 15 // seconds behind where it has got to that still count as live
    const liveEdge = () => {
      const state = liveNow() && player.getProgressState?.()
      return state && state.seekableEnd > 0 ? state : null
    }
    // On its way to the live point, YouTube says it's at Infinity, for as long as that takes: the
    // last real time stays until it's there
    let realTime = 0
    const timeNow = () => {
      const at = player.getCurrentTime() || 0
      if (Number.isFinite(at)) realTime = at
      return realTime
    }
    // Where a live has got to. At the live point YouTube gives the current time instead, up to 5 s
    // less than just before: the end shown never goes back
    let furthest = { video: '', end: 0 }
    let shownLive = false // the dot is red
    const liveEnd = (edge) => {
      const { video_id: video } = player.getVideoData()
      if (furthest.video !== video) furthest = { video, end: 0 }
      // At live (the dot is red) nothing more is shown than where it plays, whatever YouTube says
      if (Number.isFinite(edge.seekableEnd) && !shownLive) furthest.end = Math.max(furthest.end, edge.seekableEnd)
      return furthest.end = Math.max(furthest.end, timeNow())
    }
    // YouTube's own live point is not the newest video: 6 to 8 s behind real life on a low delay
    // stream, about 20 s on a normal one, with newer video already loaded. So we go closer ourselves,
    // as close as the connection holds (user, 2026-12-27). New video comes in pieces (1 to 2 s long,
    // 5 s on a normal stream), so what is loaded ahead goes up and down: what counts is the least left
    // just before a piece comes. Measured on 7 lives: all play smoothly with 0.5 to 1 s left.
    // Very low delay streams (2 to 3 s behind) are already there with YouTube's own jump.
    const LIVE_LEAST = 1 // seconds left loaded at the lowest moment
    const LIVE_BACK = 1 // seconds further back once the connection doesn't hold it
    const LIVE_BACK_MOST = 5
    const LIVE_AGAIN = 10 * 60000 // ms: a second stop within that isn't a random one
    const LIVE_PROOF = 60000 // ms watched after a stop, before going closer again
    const LIVE_RECOVER = 10000 // ms after a stop that don't count: the connection catches up
    const LIVE_CHECK = 10000 // ms watched after a jump to live, in case it landed too far
    const LIVE_LOST = 4000 // ms standing still with newer video loaded: it won't start again by itself
    const LIVE_SKIP = 0.4 // seconds: a smaller skip isn't worth it
    const liveFill = () => (/LOW/.test(delayKind()) ? 2000 : 4000) // ms after a jump, until what is loaded counts
    const LIVE_WINDOW = 6000 // ms, a little over one piece of a normal stream
    const LIVE_GIVE_UP = 13000 // ms
    const LIVE_DRIFT = 2 // seconds more behind than where the last jump landed that still count as live
    const LIVE_LANDING = 3000 // ms: YouTube gives the new delay a little after a jump
    const delayKind = () => player.getPlayerResponse?.()?.videoDetails?.latencyClass || ''
    const wall = () => Date.now() / 1000
    // Where the loaded video being played ends, in the video element's own time
    const loadedEnd = () => {
      const { buffered, currentTime } = element
      for (let i = 0; i < buffered.length; i++) {
        if (buffered.start(i) <= currentTime + 0.1 && buffered.end(i) >= currentTime) return buffered.end(i)
      }
      return currentTime
    }
    // What is known of the live being watched. ends: how far the loaded video got, against the clock
    // ({ at, end }): the same wherever it plays, so the lowest one gives the closest spot that holds.
    // back: seconds further back, learned from its stops, until another live.
    // landed: seconds behind real life where the last jump ended. proof: watching from `from` until then.
    // For the problem log: seconds: how long it stopped; behind: real life; back: learned so far
    const logLive = (what, seconds) => fetch(`https://syncr-video.localhost/player-log?what=${what}&seconds=${seconds}&behind=${hold.landed}&back=${hold.back}`, { mode: 'no-cors', cache: 'no-store' }).catch(() => {})
    const newLive = (video) => ({ video, ends: [], lowest: null, back: 0, landed: Infinity, landing: 0, from: 0, proof: 0, lastStop: 0, moved: 0, at: 0, seen: 0, stuck: 0 })
    let hold = newLive('')
    const lowestEnd = (since) => Math.min(...hold.ends.filter((one) => one.at >= since).map((one) => one.end))
    const leastLeft = (since) => lowestEnd(since) + wall() - element.currentTime
    const atYouTubeLive = (edge) => (typeof edge.isAtLiveHead === 'boolean' ? edge.isAtLiveHead : edge.seekableEnd - (player.getCurrentTime() || 0) < LIVE_NEAR)
    // Seconds between real life and what is on screen
    const liveDelay = (edge) => (edge.ingestionTime ? wall() - edge.ingestionTime : NaN)
    // YouTube's time, for the delay after LIVE: this PC's clock can be seconds off (1.4 once, user's PC,
    // 2026-12-30), and the number with it. YouTube's answers only say the second, so they are asked
    // around the moment it changes, each one halving what's left to find. Then counted with the page's
    // timer, which doesn't move when Windows sets the clock.
    const CLOCK_CLOSE = 0.15 // seconds: close enough
    const CLOCK_ASKS = 8
    const CLOCK_AGAIN = 3600 // seconds; a minute when it failed
    const pageTime = () => performance.now() / 1000
    let youTubeClock = null // YouTube's time when the page's timer was 0
    let clockAsk = 0 // the page's time from which it's asked (again)
    const askClock = async () => {
      clockAsk = pageTime() + CLOCK_AGAIN
      try {
        let least = -Infinity
        let most = Infinity
        for (let i = 0; i < CLOCK_ASKS && !(most - least < CLOCK_CLOSE); i++) {
          const sent = pageTime()
          const answer = await fetch('/generate_204', { cache: 'no-store', credentials: 'omit' })
          const got = pageTime()
          const second = Date.parse(answer.headers.get('date') ?? '') / 1000
          if (Number.isNaN(second)) throw new Error('no time in the answer')
          least = Math.max(least, second - got)
          most = Math.min(most, second + 1 - sent)
          if (most < least) throw new Error('two different times')
          // The next answer when, by the middle guess, a second changes
          const guess = (least + most) / 2 + pageTime() + (got - sent) / 2
          await new Promise((done) => setTimeout(done, (Math.ceil(guess) - guess) * 1000))
        }
        youTubeClock = (least + most) / 2
      } catch (error) {
        console.warn("YouTube's time not known, the PC's is used", error)
        clockAsk = pageTime() + 60
        youTubeClock ??= wall() - pageTime()
      }
    }
    // Everything up to the live point is loaded, about: on some streams YouTube's end is up to a
    // piece further than what there is to load
    const LIVE_ROUND = 3 // seconds
    const newestLoaded = (edge) => player.getCurrentTime() + loadedEnd() - element.currentTime >= edge.seekableEnd - LIVE_ROUND
    // The dot. YouTube's own word flips to "not live" by itself from about 7 s behind
    const stayedLive = (edge) => {
      const now = Date.now()
      const delay = liveDelay(edge)
      if (now < hold.landing) return true
      if (hold.landed === Infinity || !Number.isFinite(delay)) return atYouTubeLive(edge)
      if (delay > hold.landed + LIVE_DRIFT) return false
      const left = leastLeft(now - LIVE_WINDOW) // Infinity: nothing noted yet
      return !Number.isFinite(left) || now - hold.moved < LIVE_WINDOW + liveFill() || left < LIVE_LEAST + hold.back + LIVE_DRIFT
    }
    const land = () => { hold.landed = Infinity; hold.landing = Date.now() + LIVE_LANDING }
    // The closest spot that holds: YouTube's seekTo refuses to go past its live point, the video
    // element itself does it
    const skipClosest = (lowest) => {
      const spot = Math.min(lowest + wall() - hold.back, loadedEnd()) - LIVE_LEAST
      if (spot > element.currentTime + LIVE_SKIP) {
        element.currentTime = spot
        hold.moved = Date.now()
        hold.at = spot
      }
      land()
    }
    const watchFor = (long, skip) => { hold.from = Date.now() + skip; hold.proof = Date.now() + long }
    let closerTimer = 0 // running: the skip below is on its way
    const stopCloser = () => { clearInterval(closerTimer); closerTimer = 0 }
    // On the way to live: skips as soon as the closest spot is known and loaded. Not known yet (the
    // live just opened): after one piece has come
    const skipOnceLoaded = () => {
      stopCloser()
      hold.proof = 0
      const started = Date.now()
      let there = 0
      // Until what is loaded counts, then one piece at least
      const fill = liveFill()
      const need = fill + (/LOW/.test(delayKind()) ? 2500 : LIVE_WINDOW)
      closerTimer = setInterval(() => {
        const now = Date.now()
        const edge = liveEdge()
        if (!edge) return stopCloser()
        const at = player.getCurrentTime()
        const late = now - started > LIVE_GIVE_UP
        if (!Number.isFinite(at) || element.seeking) {
          there = 0
          if (late) stopCloser()
          return
        }
        if (!there) hold.moved = there = now
        const known = hold.lowest !== null && loadedEnd() >= hold.lowest + wall() - hold.back
        if (!known && now - there < need && !late) return
        stopCloser()
        if (edge.seekableEnd - at > LIVE_NEAR) return
        if (!known) hold.ends = hold.ends.filter((one) => one.at >= there + fill)
        const lowest = known ? hold.lowest : lowestEnd(0)
        if (/ULTRA/.test(delayKind())) return land()
        watchFor(LIVE_CHECK, fill)
        if (!Number.isFinite(lowest)) return land() // nothing noted: the check does it
        hold.lowest = lowest
        skipClosest(lowest)
      }, 200)
    }
    // Every 200 ms on a live: notes what is loaded, sees when it stops to load, and goes closer again
    // when a stop was a random one. A stop leaves the video further back by itself. It goes closer
    // again once, for LIVE_PROOF, there was always enough left loaded to do so (watched until a
    // pause or a jump). A second stop soon after the first: the connection doesn't hold it, further
    // back for the rest of this live.
    const watchLive = () => {
      const edge = !adPlaying() && liveEdge()
      if (!edge) return
      const now = Date.now()
      const { video_id: video } = player.getVideoData()
      if (hold.video !== video) hold = newLive(video)
      const delay = liveDelay(edge)
      if (now < hold.landing && Number.isFinite(delay)) hold.landed = Math.min(hold.landed, delay)
      const { currentTime } = element
      const past = (now - hold.seen) / 1000
      const step = currentTime - hold.at
      const first = !hold.seen
      hold.at = currentTime
      hold.seen = now
      if (first || element.paused || element.seeking || element.playbackRate !== 1 || closerTimer) {
        hold.stuck = 0
        if (!first && !closerTimer && (element.paused || element.playbackRate !== 1)) hold.proof = 0
        if (!closerTimer || element.seeking) return
      } else if (Math.abs(step - past) > 1.5 && step !== 0) {
        // Gone elsewhere, not by us
        hold.moved = now
        hold.proof = 0
        return
      }
      const left = loadedEnd() - currentTime
      // Standing still with nothing left (a busy PC stands still with video left), at live only:
      // watched further back, a stop never brings to live
      if (!closerTimer && step === 0 && (hold.stuck || (left < 0.5 && stayedLive(edge)))) {
        hold.stuck ||= now
        // A lost piece (seen after a network cut): YouTube waits at the gap, newer video behind it
        const { buffered } = element
        const last = buffered.length - 1
        if (now - hold.stuck > LIVE_LOST && last >= 0 && buffered.end(last) - currentTime > LIVE_ROUND) {
          logLive('youtube-live-lost-piece', (now - hold.stuck) / 1000)
          hold.stuck = 0
          hold.lastStop = now
          if (buffered.start(last) > currentTime) element.currentTime = buffered.start(last) + 0.1
          else jumpToYouTubeLive(edge)
          skipOnceLoaded()
        }
        return
      }
      if (hold.stuck) {
        const long = now - hold.stuck
        hold.stuck = 0
        if (long >= 300 && now - hold.moved > LIVE_LANDING && !/ULTRA/.test(delayKind()) && Number.isFinite(hold.landed)) liveStopped(now, long)
      }
      // Only when loaded up to the newest there is
      // (left 0 while it plays: the browser says nothing is loaded at some spots of a stream, wrongly)
      // Not far back either: YouTube loads new video up to 5 s later there, whatever the connection
      const farBack = edge.seekableEnd - player.getCurrentTime() > LIVE_NEAR
      if (left <= 0 || farBack || now - hold.moved < liveFill() || !newestLoaded(edge)) return
      hold.ends = hold.ends.filter((one) => now - one.at < LIVE_PROOF)
      hold.ends.push({ at: now, end: loadedEnd() - now / 1000 })
      if (!closerTimer && now - hold.ends[0].at > LIVE_WINDOW) hold.lowest = lowestEnd(0)
      if (!hold.proof || now < hold.proof || closerTimer) return
      // What was noted while it was still loading up to the newest doesn't count
      hold.ends = hold.ends.filter((one) => one.at >= hold.from)
      if (!hold.ends.length) return watchFor(LIVE_CHECK, 0)
      hold.lowest = lowestEnd(0)
      const spare = leastLeft(0) - LIVE_LEAST - hold.back
      if (spare > LIVE_SKIP) {
        logLive('youtube-live-closer', spare)
        skipClosest(hold.lowest)
      }
      else land() // here is where it holds, for now
      watchFor(LIVE_PROOF, spare > LIVE_SKIP ? liveFill() : 0)
    }
    const liveStopped = (now, long) => {
      if (now - hold.lastStop < LIVE_AGAIN) {
        hold.back = Math.min(hold.back + LIVE_BACK, LIVE_BACK_MOST)
        hold.landed += long / 1000
      }
      hold.lastStop = now
      hold.ends = [] // the late piece itself doesn't count
      logLive('youtube-live-stopped', long / 1000)
      watchFor(LIVE_PROOF, LIVE_RECOVER)
    }
    setInterval(watchLive, 200)
    const jumpToYouTubeLive = (edge) => (player.seekToLiveHead ? player.seekToLiveHead() : player.seekTo(edge.seekableEnd, true))
    // A live that opens goes to its newest moment by itself (user, 2026-12-22), once per video, and
    // not when it was opened at a chosen time (openedAt)
    let openedLive = null // the video it was done for
    const openAtNewest = (id) => {
      const edge = id !== openedLive && !adPlaying() && liveEdge()
      if (!edge) return
      openedLive = id
      if (openedAt) return
      if (!atYouTubeLive(edge)) jumpToYouTubeLive(edge)
      skipOnceLoaded()
    }
    const media = {
      element,
      paused: () => ![1, 3].includes(player.getPlayerState()),
      // YouTube's own short form (its Share button's)
      link: (at) => `https://youtu.be/${player.getVideoData().video_id}${at ? `?t=${at}` : ''}`,
      time: timeNow,
      duration: () => {
        const edge = liveEdge()
        return edge ? liveEnd(edge) : player.getDuration() || 0
      },
      bufferedEnd: () => {
        const edge = liveEdge()
        // loaded doesn't count what a very long stream has dropped from its start (offset)
        if (edge) return Math.min((edge.loaded || 0) + (edge.offset || 0), edge.seekableEnd)
        return (player.getVideoLoadedFraction() || 0) * (player.getDuration() || 0)
      },
      // controls.js: no end card near a live stream's end (it keeps moving)
      live: liveNow,
      // controls.js's "● LIVE": about where the last way to live ended.
      // Going back: YouTube's own jump (its LIVE button's) when far behind, then as close as it
      // plays well, like a live that opens. It plays after that, also when it was paused.
      atLive: () => {
        const edge = liveEdge()
        return shownLive = !edge || closerTimer > 0 || stayedLive(edge)
      },
      goLive: () => {
        const edge = liveEdge()
        if (!edge) return
        shownLive = true
        hold.moved = Date.now() // what was loaded for where it was doesn't count
        player.playVideo()
        // A little behind with the newest loaded: no need for YouTube's jump, which loads it again.
        // Not with a very low delay: YouTube's lands closer there
        const near = edge.seekableEnd - player.getCurrentTime() < LIVE_NEAR
        if (/ULTRA/.test(delayKind()) || !near || !newestLoaded(edge)) jumpToYouTubeLive(edge)
        skipOnceLoaded()
      },
      // From when YouTube got the picture shown until now: not the streamer's own part of the delay
      delay: () => {
        const edge = !adPlaying() && liveEdge()
        if (!edge) return null
        if (pageTime() >= clockAsk) askClock()
        return youTubeClock !== null && edge.ingestionTime ? youTubeClock + pageTime() - edge.ingestionTime : NaN
      },
      play: () => player.playVideo(),
      pause: () => player.pauseVideo(),
      seek: (seconds) => {
        stopCloser()
        hold.landing = hold.proof = 0
        hold.moved = Date.now()
        player.seekTo(seconds, true)
      },
      volume: () => player.getVolume() / 100,
      muted: () => player.isMuted(),
      setVolume: (level) => player.setVolume(Math.round(level * 100)),
      setMuted: (on) => (on ? player.mute() : player.unMute()),
      rate: () => player.getPlaybackRate(),
      setRate: (speed) => player.setPlaybackRate(speed),
      qualities: () => {
        const levels = qualityData().map((one) => ({ value: one.quality, text: one.qualityLabel }))
        return levels.length ? [...levels, { value: 'auto', text: data.labels?.auto }] : []
      },
      quality: () => chosenQuality || player.getPlaybackQuality(),
      qualityText: () => {
        const name = player.getPlaybackQualityLabel?.() || qualityData().find((one) => one.quality === player.getPlaybackQuality())?.qualityLabel || ''
        return chosenQuality === 'auto' ? (name ? `${data.labels?.auto} (${name})` : data.labels?.auto) : name
      },
      // For the ⚙️ menu's last line: the picture's codec, from YouTube's "Stats for nerds"
      // ("avc1.640028 (137) / mp4a.40.2 (140)"); nothing when YouTube doesn't say
      info: () => {
        try { return { codec: (player.getStatsForNerds?.()?.codecs || '').split(' ')[0] } } catch { return {} }
      },
      setQuality: (value) => {
        chosenQuality = value
        qualityFrom = -1 // the start quality above is done with
        player.setPlaybackQualityRange(value, value)
      },
      subtitles: {
        tracks: () => subtitleTracks().map(({ value, text }) => ({ value, text })),
        // What was just asked for shows at once (the button turns blue on the click): YouTube only
        // says so once it has the track. Its own answer wins after ASK_SHOWS (it may refuse).
        track: () => {
          const real = currentTrack()?.languageCode ? trackKey(currentTrack()) : ''
          if (asked && real !== asked.value && Date.now() - asked.at < ASK_SHOWS) return asked.value
          asked = null
          return real
        },
        // The check above notes on or off for the channel, once the track is there (asking)
        setTrack: (value) => {
          const found = value && subtitleTracks().find((one) => one.value === value)
          if (found) chosenTrack = value
          asked = { value: found ? value : '', at: Date.now() }
          asking = !!found
          player.setOption('captions', 'track', found ? found.track : {})
        },
        toggle: () => {
          const track = media.subtitles.track() ? {} : pickTrack(player, tracklist())
          asked = { value: track?.languageCode ? trackKey(track) : '', at: Date.now() }
          asking = !!track?.languageCode
          player.setOption('captions', 'track', track)
        },
        size: () => look.size || 1,
        setSize: (size) => { look.size = size; saveLook(); drawLook() },
        moved: () => look.x !== undefined,
        centered: () => !look.free,
        // Back in the middle at the same height
        setCentered: (on) => { look.free = !on; if (on && look.x !== undefined) look.x = 0.5; saveLook(); drawLook() },
        resetPlace: () => { delete look.x; delete look.y; saveLook(); drawLook() },
      },
    }
    // ---- The bar's extras: chapters, previews, SponsorBlock's parts --------------------------------
    // Each read from what YouTube's page already has, SponsorBlock's asked once per video. Read
    // again for the next video of a playlist (same page). One missing leaves only that one out.
    // Set up before the controls, which draw the time (and so ask for the chapter) at once.
    let shownFor = null // the video they belong to
    let chapters = [] // { at: seconds, name, picture: YouTube's own address, or none }
    let previews = null // YouTube's picture sheets, the sharpest kind
    let sponsorParts = [] // { start, end, category }
    let tries = 0
    // The first array of chapters in an answer of YouTube's (they sit deep in the player bar's data)
    const findChapters = (value, depth = 0) => {
      if (!value || typeof value !== 'object' || depth > 30) return null
      if (Array.isArray(value.chapters) && value.chapters[0]?.chapterRenderer) return value.chapters
      for (const key in value) {
        const found = findChapters(value[key], depth + 1)
        if (found) return found
      }
      return null
    }
    // The smallest of YouTube's sizes still sharp at twice the list's size (screens at 200 %)
    const chapterPicture = (sizes) => {
      const usable = (sizes || []).filter((size) => size.url).sort((a, b) => a.width - b.width)
      const found = usable.find((size) => size.width >= CHAPTER_PICTURE.width * 2) || usable[usable.length - 1]
      return found ? found.url.replace(/^\/\//, 'https://') : null
    }
    const readChapters = (id) => {
      const answer = player.getWatchNextResponse?.()
      const answerFor = answer?.currentVideoEndpoint?.watchEndpoint?.videoId
      if (!answer || (answerFor && answerFor !== id)) return false
      chapters = (findChapters(answer) || [])
        .map(({ chapterRenderer: one }) => ({
          at: one.timeRangeStartMillis / 1000,
          name: one.title?.simpleText || one.title?.runs?.map((run) => run.text).join('') || '',
          picture: chapterPicture(one.thumbnail?.thumbnails),
        }))
        .sort((a, b) => a.at - b.at)
      controls.setGaps(chapters.map((chapter) => chapter.at))
      // Another video's (the next one of a playlist): its list is redrawn, or the time is just the time
      if (controls.partsOpen(chaptersButton)) chapters.length ? controls.openParts(chaptersList()) : controls.closeParts()
      drawChaptersButton()
      return true
    }
    // "base|w#h#count#cols#rows#interval#name#sigh|…", the last kind the sharpest. A kind that
    // can't be read is null.
    const readKinds = (spec) => {
      const [base, ...kinds] = spec?.split('|') || []
      return kinds.map((kind, level) => {
        const [width, height, count, cols, rows, interval, name, sigh] = kind.split('#')
        const numbers = [width, height, count, cols, rows].map(Number)
        if (!base || !name || numbers.some((number) => !(number > 0))) return null
        return { base, level, width: numbers[0], height: numbers[1], count: numbers[2], cols: numbers[3], rows: numbers[4], interval: Number(interval) / 1000, name, sigh }
      })
    }
    // The sheet holding a kind's picture number `index`
    const sheetAddress = (kind, index) => kind.live ? kind.base.replace('$M', Math.floor(index / (kind.cols * kind.rows))) : `${kind.base.replace('$L', kind.level).replace('$N', kind.name.replace('$M', Math.floor(index / (kind.cols * kind.rows))))}${kind.sigh ? `&sigh=${kind.sigh}` : ''}`
    // A live's own sheets (checked on a live, 2026-12-11): "base with M$M#w#h#cols#rows", one
    // picture per piece of the stream (its targetDurationSec, 5 s on a normal live) counted from
    // its start, so a sheet of 3×3 covers 45 s. A sheet is put online once full and never changes;
    // the newest ~45 s have none yet.
    const readLiveKind = (spec, answer) => {
      const [base, ...numbers] = spec?.split('#') || []
      const [width, height, cols, rows] = numbers.map(Number)
      if (!base?.includes('$M') || [width, height, cols, rows].some((number) => !(number > 0))) return null
      const piece = Number(answer.streamingData?.adaptiveFormats?.find((format) => format.targetDurationSec)?.targetDurationSec)
      return { base, live: true, width, height, count: Infinity, cols, rows, interval: piece > 0 ? piece : 5 }
    }
    // The sharp kind once YouTube has made it (some hours after a live ends), read when the video
    // opens: the page can't ask for it again while playing (its own player request is refused
    // outside YouTube's own loading, tried 2026-12-11)
    const readPreviews = (id) => {
      const answer = player.getPlayerResponse?.()
      if (!answer || answer.videoDetails?.videoId !== id) return false
      const kinds = readKinds(answer.storyboards?.playerStoryboardSpecRenderer?.spec)
      previews = kinds[kinds.length - 1] || readLiveKind(answer.storyboards?.playerLiveStoryboardSpecRenderer?.spec, answer)
      checkStart(id, answer, kinds).catch((error) => console.error(error))
      return true
    }
    // A live's picture number, or -1. The stream's pieces aren't exactly their length each, so
    // seconds ÷ length drifts (measured 2026-12-11: 15 pictures off after 3 h). YouTube's player has
    // its own lookup (its bar's), which answers -1 for the last ~1 min whose pictures aren't online
    // yet: there the newest it knows is shown (newest), or none (a jump: controls.js).
    const youtubePicture = (seconds) => {
      try {
        const index = player.getStoryboardFrameIndex?.(seconds, 0)
        return Number.isInteger(index) ? index : null
      } catch {
        return null
      }
    }
    // Returns { index, at }: at = a moment YouTube's lookup gives that picture (null: guessed).
    const NEWEST_WITHIN = 300 // seconds before the point asked, looking for the newest picture
    const livePicture = (kind, seconds, newest) => {
      const index = youtubePicture(seconds)
      if (index === null) {
        const guess = estimatedLivePicture(kind, seconds)
        return { index: newest || guess === Math.floor(seconds / kind.interval) ? guess : -1, at: null }
      }
      if (index >= 0 || !newest) return { index, at: seconds }
      let [known, unknown] = [seconds - NEWEST_WITHIN, seconds]
      if (!(youtubePicture(known) >= 0)) return { index: -1, at: null }
      while (unknown - known > 1) {
        const middle = (known + unknown) / 2
        if (youtubePicture(middle) >= 0) known = middle
        else unknown = middle
      }
      return { index: youtubePicture(known), at: known }
    }
    // The stretch a live's picture stands for ({ from, to }, seconds; to = Infinity: until the end),
    // from YouTube's lookup too, as plain math drifts: a picture's length at a time until its number
    // changes, then halved down to a tenth of a second. Kept per picture once the next one is known
    // (they never move); null if not found.
    const liveStretch = (kind, index, at) => {
      if (at === null) return { from: index * kind.interval, to: (index + 1) * kind.interval }
      kind.stretches ||= new Map()
      if (kind.stretches.has(index)) return kind.stretches.get(index)
      const length = player.getDuration() || 0
      const edge = (step) => {
        let inside = at
        let outside = null
        for (let tries = 0; tries < 20 && outside === null; tries++) {
          const next = Math.min(Math.max(inside + step * kind.interval, 0), length || Infinity)
          if (next === inside) return step < 0 ? 0 : Infinity // the video's start or end
          if (youtubePicture(next) === index) inside = next
          else outside = next
        }
        if (outside === null) return null
        while (Math.abs(outside - inside) > 0.1) {
          const middle = (inside + outside) / 2
          if (youtubePicture(middle) === index) inside = middle
          else outside = middle
        }
        return step < 0 ? inside : outside
      }
      const from = edge(-1)
      const to = edge(1)
      if (from === null || to === null) return null
      const stretch = { from, to }
      // The newest picture's end is where YouTube has none yet: asked again once it has
      if (to === Infinity || youtubePicture(to) >= 0) kind.stretches.set(index, stretch)
      return stretch
    }
    // Only if a later YouTube drops its lookup: seconds ÷ length, and while live nothing past the
    // sheet before the one being filled (a sheet goes online once full)
    const estimatedLivePicture = (kind, seconds) => {
      const index = Math.floor(seconds / kind.interval)
      const edge = liveEdge()
      if (!edge) return index
      const perSheet = kind.cols * kind.rows
      return Math.min(index, Math.floor(edge.seekableEnd / kind.interval / perSheet) * perSheet - 1)
    }
    // The picture at a moment, as controls.js shows it, with the stretch it stands for (from / to,
    // seconds; the last one until the end)
    const pictureAt = (seconds, newest = true) => {
      if (!previews) return null
      const { width, height, count, cols, rows } = previews
      const interval = previews.interval || (player.getDuration() || 0) / count
      if (!(interval > 0)) return null
      let index, stretch
      if (previews.live) {
        const found = livePicture(previews, seconds, newest)
        index = found.index
        if (index >= 0) stretch = liveStretch(previews, index, found.at)
      } else {
        index = Math.min(Math.floor(seconds / interval), count - 1)
        stretch = { from: index * interval, to: index === count - 1 ? Infinity : (index + 1) * interval }
      }
      if (index < 0) return null
      const spot = index % (cols * rows)
      return { address: sheetAddress(previews, index), width, height, cols, column: spot % cols, row: Math.floor(spot / cols), ...stretch }
    }

    // ---- The waiting screen at the start (startSkip.js) ---------------------------------------------
    // YouTube's smallest pictures with a set gap (every 10 s; 2 or 5 s on short videos): the first
    // 30 min fit on 2 sheets, close enough without refining. Past lives get it as on Twitch; other
    // videos only when it matches the channel's learned look, as their dark intros and long talking
    // shots often look like one (DECISIONS.md "VOD start skip"). Once per video, nothing shown while
    // looking (startSkip and openedAt: above, changed by syncrNextVideo).
    const loadSheet = (address) => new Promise((done, failed) => {
      const image = new Image()
      image.crossOrigin = 'anonymous' // YouTube's sheets allow it: their pixels can be read
      image.onload = () => done(image)
      image.onerror = () => failed(new Error(`Sheet ${address} didn't load`))
      image.src = address
    })
    let startKind = null // this video's kind of pictures for it
    let startPictures = null // a promise of its first 30 min's pictures: [{ at, picture }]
    let startLive = false // live now, or not started
    let startPastLive = false // a live that has ended
    async function loadStartPictures(id, kind) {
      const perSheet = kind.cols * kind.rows
      const count = Math.min(kind.count, Math.ceil((SKIP.within + SKIP.ahead) / kind.interval) + 3)
      const sheets = new Map()
      const pictures = []
      for (let i = 0; i < count; i++) {
        const address = sheetAddress(kind, i)
        if (!sheets.has(address)) sheets.set(address, await loadSheet(address))
        if (shownFor !== id) throw new Error('Another video meanwhile')
        const spot = i % perSheet
        pictures.push({ at: i * kind.interval, picture: skipPicture(sheets.get(address), (spot % kind.cols) * kind.width, Math.floor(spot / kind.cols) * kind.height, kind.width, kind.height) })
      }
      return pictures
    }
    async function checkStart(id, answer, kinds) {
      const details = answer.videoDetails || {}
      startKind = kinds.find((one) => one?.interval > 0) || null
      startLive = !!(details.isLive || details.isUpcoming)
      startPastLive = !startLive && !!details.isLiveContent
      if (startSkip.off || startLive || !startKind) return
      const here = () => Math.max(player.getCurrentTime() || 0, openedAt)
      if (here() >= SKIP.within) return
      startPictures = loadStartPictures(id, startKind)
      const found = findWaiting(await startPictures, startSkip.looks || [])
      if (!found || (!details.isLiveContent && !found.learned)) return
      if (shownFor !== id || !skipWorthIt(found.to, here())) return
      skipShow(controls, id, startSkip, found, found.to, pictureAt(found.to), openedAt, here)
    }
    // The right-click menu's "Remember as waiting screen" (controls.js): the pictures up to here
    const rememberStart = () => {
      const id = shownFor
      const pictures = () => {
        if (!startKind) return Promise.resolve([])
        startPictures ??= loadStartPictures(id, startKind)
        return startPictures.catch(() => [])
      }
      const remember = skipRemember(controls, id, startSkip, labels, player.getCurrentTime() || 0, startLive, pictures)
      // No preview pictures: nothing to learn from (grayed, not a click that does nothing). YouTube
      // makes a past live's some hours after it ends ("yet"); other videos rarely have none.
      if (remember.allowed && previewsRead && !startKind) {
        return { allowed: false, hint: startPastLive ? labels.rememberNoPicturesYet : labels.rememberNoPictures, run: () => {} }
      }
      return remember
    }
    const chapterAt = (seconds) => {
      let name = ''
      for (const chapter of chapters) {
        if (chapter.at > seconds) break
        name = chapter.name
      }
      return name
    }
    // SponsorBlock's own colors and categories (the extension's defaults)
    const SPONSOR_COLORS = { sponsor: '#00d400', selfpromo: '#ffff00', interaction: '#cc00ff', intro: '#00ffff', outro: '#0202ed', preview: '#008fd6', music_offtopic: '#ff9900', filler: '#7300ff' }
    // Asked by the first 4 characters of the video's scrambled id, so SponsorBlock never learns
    // which video it is (its private way); the answer lists several, ours is picked out.
    const askSponsorBlock = async (id) => {
      try {
        const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id)))].map((byte) => byte.toString(16).padStart(2, '0')).join('')
        const answer = await fetch(`https://sponsor.ajay.app/api/skipSegments/${hash.slice(0, 4)}?categories=${encodeURIComponent(JSON.stringify(Object.keys(SPONSOR_COLORS)))}`, { credentials: 'omit' })
        if (!answer.ok) return // 404: no parts for any of them
        const found = (await answer.json()).find((one) => one.videoID === id)
        if (shownFor !== id || !found) return
        sponsorParts = found.segments
          .filter((one) => SPONSOR_COLORS[one.category] && one.segment[1] > one.segment[0])
          .map((one) => ({ start: one.segment[0], end: one.segment[1], category: one.category }))
        controls.setMarked(sponsorParts.map((part) => ({ ...part, color: SPONSOR_COLORS[part.category] })))
      } catch {}
    }
    // YouTube's "most replayed" curve and a live's start: the player-only page's answers leave them
    // out, so each is asked once per video from YouTube's own services, as its website's client (the
    // player-only one gets none), without cookies. Any change on YouTube's side: only that one is missing.
    const WEBSITE_CLIENT = { clientName: 'WEB', clientVersion: '2.20261118.01.00' }
    const findHeat = (value, id, depth = 0) => {
      if (!value || typeof value !== 'object' || depth > 30) return null
      const list = value.macroMarkersListEntity
      if (list?.markersList?.markerType === 'MARKER_TYPE_HEATMAP' && (!list.externalVideoId || list.externalVideoId === id)) return list.markersList.markers
      for (const key in value) {
        const found = findHeat(value[key], id, depth + 1)
        if (found) return found
      }
      return null
    }
    // Its switch in ⚙️ → Progress bar (on by default); off = not even asked
    const HEAT_KEY = 'syncr-most-replayed'
    let heatOn = true
    try { heatOn = localStorage.getItem(HEAT_KEY) !== '0' } catch {}
    const toggleHeat = () => {
      heatOn = !heatOn
      try { localStorage.setItem(HEAT_KEY, heatOn ? '1' : '0') } catch {}
      if (heatOn) askHeat(shownFor)
      else controls.setHeat([])
    }
    // What YouTube's website shows around a video: the curve and the channel's picture are both in
    // it, so it's asked once for the two. null: no answer (asked again if needed).
    let around = { id: '', answer: null }
    const askAround = (id) => {
      if (around.id === id) return around.answer
      const answer = fetch('/youtubei/v1/next?prettyPrint=false', {
        method: 'POST',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoId: id, context: { client: { ...WEBSITE_CLIENT, hl: 'en' } } }),
      }).then((got) => (got.ok ? got.json() : null)).catch(() => null).then((got) => {
        if (!got && around.answer === answer) around = { id: '', answer: null }
        return got
      })
      around = { id, answer }
      return answer
    }
    // The full-screen header's channel picture, when the app didn't know it (a channel not followed,
    // a trailer, the next video played in full screen), like the Twitch player
    const askPicture = async (id) => {
      const parts = (await askAround(id))?.contents?.twoColumnWatchNextResults?.results?.results?.contents || []
      const sizes = parts.map((part) => part.videoSecondaryInfoRenderer?.owner?.videoOwnerRenderer?.thumbnail?.thumbnails).find(Boolean) || []
      const picture = (sizes.find((one) => one.width >= 88) || sizes[sizes.length - 1])?.url // shown at 44 px, twice that on a sharp screen
      if (picture && shownFor === id) controls.setHeader({ picture })
    }
    const askHeat = async (id) => {
      if (!heatOn) return
      try {
        const answer = await askAround(id)
        if (!answer) return
        const markers = findHeat(answer, id) || []
        if (shownFor !== id || !heatOn) return
        controls.setHeat(markers
          .map((one) => ({ start: Number(one.startMillis) / 1000, end: (Number(one.startMillis) + Number(one.durationMillis)) / 1000, value: Number(one.intensityScoreNormalized) }))
          .filter((one) => one.end > one.start && Number.isFinite(one.value)))
      } catch {}
    }
    // When a live or past live started (ms), for the time of day and Go to (controls.js); the player's
    // 0:00 is that start (checked on real lives: within the ~10 s live delay). Ordinary videos: none.
    let startedAt = null
    const askStart = async (id) => {
      try {
        const answer = await fetch('/youtubei/v1/player?prettyPrint=false', {
          method: 'POST',
          credentials: 'omit',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ videoId: id, context: { client: { ...WEBSITE_CLIENT, hl: 'en' } } }),
        })
        if (!answer.ok) return
        const start = Date.parse((await answer.json())?.microformat?.playerMicroformatRenderer?.liveBroadcastDetails?.startTimestamp ?? '')
        if (shownFor !== id || Number.isNaN(start)) return
        startedAt = start
        controls.drawTime()
      } catch {}
    }
    // The bar's Live badge (videoPlayer.ts), told at the start and when it changes. Only while playing
    // or paused: before that YouTube doesn't know yet whether it's live
    let liveTold = ''
    const tellLive = (id) => {
      if (![1, 2].includes(player.getPlayerState())) return
      const code = liveNow() ? 'live' : 'finished'
      if (liveTold === id + code) return
      liveTold = id + code
      fetch(`https://syncr-video.localhost/note?code=${code}&video=${encodeURIComponent(id)}`, { mode: 'no-cors', cache: 'no-store' }).catch(() => {})
    }
    let chaptersRead = false
    let previewsRead = false
    setInterval(() => {
      const id = player.getVideoData?.()?.video_id
      if (!id) return
      tellLive(id)
      if (id !== shownFor) {
        // The full-screen header (controls.js): what the app sent, or YouTube's own channel and title
        // when it sent none (a trailer) or another video plays now (its picture then only for the same channel)
        const { author, title } = player.getVideoData()
        const sent = data.header || {}
        const first = shownFor === null
        const picture = first || author === sent.channel ? sent.picture || null : null
        controls.setHeader({
          channel: (first && sent.channel) || author || '',
          title: (first && sent.title) || title || '',
          picture,
        })
        shownFor = id
        if (!picture) askPicture(id)
        chapters = []
        previews = null
        sponsorParts = []
        startedAt = null
        chaptersRead = previewsRead = false
        tries = 0
        controls.setGaps([])
        controls.setMarked([])
        controls.setHeat([])
        controls.setStartSkip(null)
        controls.setStartBack(null)
        controls.forgetPlace()
        startKind = startPictures = null
        startLive = startPastLive = false
        controls.closeParts()
        drawChaptersButton()
        askSponsorBlock(id)
        askHeat(id)
        askStart(id)
      }
      // YouTube's answers can come a little after the video
      if ((chaptersRead && previewsRead) || ++tries > 30) return
      if (!chaptersRead) chaptersRead = readChapters(id)
      if (!previewsRead) previewsRead = readPreviews(id)
      if (chaptersRead) controls.drawTime()
    }, 1000)

    let savedMoments = { video: '', count: 0 }
    const controls = playerControls({
      root,
      box,
      surface,
      html: (text) => policy.createHTML(text),
      next: data.next,
      header: data.header,
      compressor: data.compressor,
      volume: data.volume,
      speed: data.speed,
      labels: data.labels,
      locale: data.locale,
      stopKeys: true,
      hooks: {
        // Not after dragging the subtitles
        pictureClick: () => { const was = justMoved; justMoved = false; return was },
        fillTip: (seconds) => {
          controls.tipTime(seconds)
          controls.showPicture(pictureAt(seconds))
          const part = controls.markedAt(seconds)
          controls.tipLines(chapterAt(seconds), part && { color: SPONSOR_COLORS[part.category], text: labels.sponsorParts?.[part.category] || part.category })
        },
        pictureWhileJumping: (seconds) => !!pictureAt(seconds, false),
        startedAt: () => startedAt,
        // The app keeps it for the channel (video_window.rs /compressor)
        compressorChosen: (on, strength, every, voice, noise) => fetch(`https://syncr-video.localhost/compressor?on=${on ? 1 : 0}&strength=${strength}&every=${every ? 1 : 0}&voice=${voice ? 1 : 0}&noise=${noise || 0}&video=youtube-${encodeURIComponent(player.getVideoData().video_id)}`, { mode: 'no-cors', cache: 'no-store' }).catch(() => {}),
        // The same for its volume (video_window.rs /volume); normal: the normal volume's start
        volumeChosen: (level, normal) => fetch(`https://syncr-video.localhost/volume?level=${Math.round(level * 100)}&normal=${normal ? 1 : 0}&video=youtube-${encodeURIComponent(player.getVideoData().video_id)}`, { mode: 'no-cors', cache: 'no-store', keepalive: true }).catch(() => {}),
        // And its speed (video_window.rs /speed)
        speedChosen: (rate) => fetch(`https://syncr-video.localhost/speed?rate=${Math.round(rate * 100)}&video=youtube-${encodeURIComponent(player.getVideoData().video_id)}`, { mode: 'no-cors', cache: 'no-store', keepalive: true }).catch(() => {}),
        // "Note at 12:34…" (video_window.rs /moment)
        noteMoment: (at, picture) => fetch(`https://syncr-video.localhost/moment?t=${at}&video=youtube-${encodeURIComponent(player.getVideoData().video_id)}`, { method: 'POST', body: picture, mode: 'no-cors', cache: 'no-store' }).catch(() => controls.momentDone()),
        // The saved ones: how many, and their list, which this page can't read (video_window.rs /moments.html)
        moments: () => (savedMoments.video === `youtube-${player.getVideoData().video_id}` ? savedMoments.count : 0),
        momentsPage: 'https://syncr-video.localhost/moments.html',
        rememberStart: () => rememberStart(),
        // Like the Twitch player's Progress bar panel (timeline.js)
        menu: ({ panel }) => panel('progress', labels.barTitle, '', ({ row, title, drawing }) => {
          drawing(controls.drawnRow() || 'heat')
          title(labels.barAlways)
          row(labels.mostReplayed, heatOn, toggleHeat, labels.mostReplayedDetail, 'heat')
          row(labels.thinLine, controls.thinLineOn(), controls.toggleThinLine, labels.thinLineDetail, 'line')
          title(labels.barPointing)
          row(labels.previewStretch, controls.previewStretch(), controls.togglePreviewStretch, labels.previewStretchDetail, 'stretch')
          row(labels.tipLoaded, controls.tipLoadedOn(), controls.toggleTipLoaded, labels.tipLoadedDetail, 'loaded')
        }, 'progress'),
      },
    }, media)
    root.getElementById('chat-button').hidden = true
    setNextShown = controls.setNext
    setCompressor = controls.setChannelCompressor
    setVolume = controls.setChannelVolume
    setSpeed = controls.setChannelSpeed
    // The box of "Note at 12:34…" is closed (video_window.rs, moment_done)
    window.syncrMomentDone = () => controls.momentDone()
    window.syncrMoments = (told) => { savedMoments = told }
    fetch('https://syncr-video.localhost/moments-asked', { mode: 'no-cors', cache: 'no-store' }).catch(() => {}) // told before this page was ready: again
    // The chapters button (after the time and its "● LIVE"): an icon and the current chapter's name; a
    // click lists them, like the Twitch player's games button. Hidden without chapters.
    const chaptersButton = document.createElement('button')
    chaptersButton.className = 'button'
    chaptersButton.id = 'chapters'
    chaptersButton.hidden = true
    chaptersButton.innerHTML = policy.createHTML(`${controls.icon('chapters')}<span id="chapter-name"></span>`)
    root.getElementById('live').after(chaptersButton)
    const chaptersList = () => ({ button: chaptersButton, title: labels.chapters, parts: chapters, picture: chapterPictureBox })
    // A chapter's picture: YouTube's own, else the hover preview at its start, else an empty box
    function chapterPictureBox(chapter) {
      const holder = document.createElement('span')
      holder.className = 'chapter-picture'
      const fromPreviews = () => {
        const spot = pictureAt(chapter.at)
        if (!spot) return
        const scale = CHAPTER_PICTURE.width / spot.width
        holder.style.backgroundImage = `url("${spot.address}")`
        holder.style.backgroundSize = `${spot.cols * spot.width * scale}px auto`
        holder.style.backgroundPosition = `-${spot.column * spot.width * scale}px -${spot.row * spot.height * scale}px`
      }
      if (!chapter.picture) return fromPreviews(), holder
      const image = document.createElement('img')
      image.alt = ''
      image.onerror = () => { image.remove(); fromPreviews() }
      // A missing picture comes back as YouTube's gray 120 × 90 stand-in, not an error (chapters' are 16:9)
      image.onload = () => { if (image.naturalWidth === 120 && image.naturalHeight === 90) image.onerror() }
      image.src = chapter.picture
      holder.append(image)
      return holder
    }
    // Its name and the full-screen header's (like Twitch's game) at this moment
    let chapterShown = null
    function drawChaptersButton() {
      chaptersButton.hidden = !chapters.length
      const name = chapterAt(media.time())
      if (name === chapterShown) return
      chapterShown = name
      root.getElementById('chapter-name').textContent = name
      chaptersButton.title = name ? `${labels.chapters || ''} · ${name}` : labels.chapters || ''
      controls.setHeader({ game: name })
    }
    chaptersButton.onclick = () => {
      if (controls.partsOpen(chaptersButton)) controls.closeParts()
      else controls.openParts(chaptersList())
    }
    for (const kind of ['timeupdate', 'seeking']) controls.videoEvents.addEventListener(kind, drawChaptersButton)
    drawChaptersButton()
    // YouTube keeps its subtitles 2% above the bottom; our bar is 72 px high (controls.js) at the app's scale
    const BAR_HEIGHT = 72
    const LOWEST = 0.02
    const lift = () => {
      document.documentElement.classList.toggle('syncr-controls-shown', !box.classList.contains('quiet'))
      const bottom = look.x === undefined ? LOWEST : Math.max(look.y, LOWEST)
      // In the box's own pixels: its size is a zoom
      document.documentElement.style.setProperty('--syncr-lift', `${Math.max(0, (BAR_HEIGHT + 4) * (data.zoom || 1) - bottom * innerHeight) / (look.size || 1)}px`)
    }
    // Always placed by their middle: YouTube places auto-generated ones (rollup) by their left edge,
    // so a bigger size grew them to the right only, and a moved place put their left edge in the middle.
    // Their lines are centered too: rollup ones are left-aligned in a box wider than the text.
    // Never closer to the bottom than YouTube's own place (a small gap).
    const drawLook = () => {
      const middle = look.x === undefined ? 0.5 : look.x
      const bottom = look.x === undefined ? '' : `bottom: ${Math.max(look.y, LOWEST) * 100}% !important;`
      lookStyle.textContent = `.caption-window { zoom: ${look.size || 1}; }
        .caption-window.ytp-caption-window-bottom { left: ${middle * 100}% !important; margin-left: 0 !important; transform: translateX(-50%) !important; text-align: center !important; ${bottom} }`
      lift()
    }
    new MutationObserver(lift).observe(box, { attributes: true, attributeFilter: ['class'] })
    addEventListener('resize', lift)
    drawLook()

    // Dragging the subtitles: they lie under our controls, so the press is caught here. Kept inside
    // the player. Only the ones YouTube puts at the bottom (the usual place) move.
    const PLAIN_CLICK = 4 // px: moving less is a click on the picture
    const captionAt = (x, y) => [...document.querySelectorAll('.caption-window.ytp-caption-window-bottom')].find((one) => {
      const area = one.getBoundingClientRect()
      return x >= area.left && x <= area.right && y >= area.top && y <= area.bottom
    })
    let moving = null
    let justMoved = false
    surface.addEventListener('pointerdown', (event) => {
      justMoved = false
      const caption = event.button === 0 && captionAt(event.clientX, event.clientY)
      if (!caption) return
      const area = caption.getBoundingClientRect()
      const frame = player.getBoundingClientRect()
      moving = {
        fromX: event.clientX, fromY: event.clientY, frame,
        x: (area.left + area.width / 2 - frame.left) / frame.width,
        y: (frame.bottom - area.bottom) / frame.height,
        half: Math.min(area.width / 2 / frame.width, 0.5),
        height: Math.min(area.height / frame.height, 1),
        moved: false,
      }
      surface.setPointerCapture(event.pointerId)
      box.classList.add('moving-subtitles')
    })
    surface.addEventListener('pointermove', (event) => {
      if (!moving) return void surface.classList.toggle('over-subtitles', !!captionAt(event.clientX, event.clientY))
      const dx = event.clientX - moving.fromX
      const dy = event.clientY - moving.fromY
      if (!moving.moved && Math.hypot(dx, dy) < PLAIN_CLICK) return
      if (!moving.moved) document.documentElement.classList.add('syncr-moving-subtitles')
      moving.moved = true
      const within = (value, low, high) => Math.min(Math.max(value, low), Math.max(low, high))
      look.x = look.free ? within(moving.x + dx / moving.frame.width, moving.half, 1 - moving.half) : 0.5
      look.y = within(moving.y - dy / moving.frame.height, LOWEST, 1 - moving.height)
      drawLook()
    })
    const endMove = () => {
      if (!moving) return
      if (moving.moved) {
        justMoved = true
        saveLook()
      }
      moving = null
      box.classList.remove('moving-subtitles')
      document.documentElement.classList.remove('syncr-moving-subtitles')
    }
    surface.addEventListener('pointerup', endMove)
    surface.addEventListener('pointercancel', endMove)
    // YouTube says so, and the video's events don't cover everything (a quality or speed change)
    for (const kind of ['onStateChange', 'onPlaybackQualityChange', 'onPlaybackRateChange', 'onVolumeChange']) {
      player.addEventListener(kind, () => controls.refresh())
    }
    // Subtitles change without an event (on, off, another track, the list arriving)
    let subtitlesSeen = ''
    setInterval(() => {
      const now = `${media.subtitles.track()}|${tracklist().length}`
      if (now === subtitlesSeen) return
      subtitlesSeen = now
      controls.refresh()
    }, 300)
    // Loading is what YouTube says (3): at the end it stops without the video's usual events
    player.addEventListener('onStateChange', (state) => controls.loading(state === 3))
    // An error before the video has played: YouTube's error screen shows through, as the app gets
    // told and opens it another way (watchForRefusal). After: probably the network or YouTube's
    // streaming, so it loads again at the same spot once by itself, then offers Try again (like
    // the Twitch player). Speed, quality and subtitles are put back.
    const AGAIN_AFTER = 60000 // ms: an error again sooner gets the Try again button
    const SETTLE = 5000 // ms after reloading before an error counts
    let playedId = null // the video that has played in this page
    let lastTime = 0
    let reloadedAt = 0
    let restoreRate = null
    const stopped = (on) => {
      root.getElementById('message').hidden = !on
      document.documentElement.classList.toggle('syncr-stopped', on)
      if (on) controls.loading(false)
    }
    const reload = () => {
      stopped(false)
      reloadedAt = Date.now()
      restoreRate = player.getPlaybackRate()
      qualityFrom = QUALITIES.indexOf(chosenQuality || wanted.get('syncr-quality'))
      needsLanguage = true
      controls.loading(true)
      player.loadVideoById({ videoId: playedId, startSeconds: lastTime })
    }
    root.getElementById('message-text').textContent = labels.stoppedLoading || ''
    root.getElementById('retry').textContent = labels.retry || ''
    root.getElementById('retry').onclick = reload
    setInterval(() => {
      // After a while stuck, YouTube plays on in a new video element
      const playing = player.querySelector('video')
      if (playing && playing !== element) {
        element = playing
        hold = { ...newLive(hold.video), back: hold.back }
        controls.followVideo(playing)
      }
      const videoData = player.getVideoData?.()
      const id = videoData?.video_id
      if (!videoData?.errorCode) {
        host.hidden = false
        if (player.getPlayerState() !== 1 || !id) return
        // Playing again (the next video in full screen): Try again is done with
        if (!root.getElementById('message').hidden) stopped(false)
        if (id !== playedId) restoreRate = null
        playedId = id
        openAtNewest(id)
        lastTime = timeNow()
        if (restoreRate !== null && player.getPlaybackRate() !== restoreRate) player.setPlaybackRate(restoreRate)
        restoreRate = null
        return
      }
      if (id !== playedId) return void (host.hidden = true)
      if (Date.now() - reloadedAt < SETTLE || !root.getElementById('message').hidden) return
      if (Date.now() - reloadedAt > AGAIN_AFTER) reload()
      else stopped(true)
    }, 500)
    box.focus()
    return true
  }
  // Tried until YouTube's player is there; a mistake of ours stops it (the video still plays)
  const waitForPlayer = setInterval(() => {
    try {
      if (startControls()) clearInterval(waitForPlayer)
    } catch (error) {
      clearInterval(waitForPlayer)
      console.error(error)
    }
  }, 100)

  // The next video of a playlist while in full screen (video_window.rs, video_player_next): this same page
  // plays it, as a new page would leave full screen. The address changes too, as extensions read
  // the video from it. Says whether it could.
  // upcoming: what its ⏭ plays in turn (controls.js); skip: its waiting screen's search (startSkip
  // above); compressor, volume and speed: its channel's (controls.js)
  window.syncrNextVideo = (id, start, subtitles, upcoming, skip, compressor, volume, speed) => {
    const player = document.querySelector('#movie_player')
    if (!document.fullscreenElement || !player?.loadVideoById || !/^[\w-]{6,20}$/.test(id)) return false
    history.replaceState(history.state, '', `/embed/${id}${location.search}${location.hash}`)
    startSkip = skip || {}
    openedAt = start || 0
    setVolume(volume || null) // first: a volume just picked is still the last video's channel's
    player.loadVideoById({ videoId: id, startSeconds: start })
    setSpeed(speed || null) // after: the last video doesn't change speed
    setNextShown(upcoming)
    setCompressor(compressor || null)
    qualityFrom = QUALITIES.indexOf(wanted.get('syncr-quality'))
    chosenQuality = null
    chosenTrack = null
    wish = subtitles
    needsLanguage = true
    asking = null
    touched = 0 // Shift+N or ⏭ a moment ago: not a choice of subtitles for this video's channel
    shapeSent = ''
    watchForRefusal()
    return true
  }
})()
