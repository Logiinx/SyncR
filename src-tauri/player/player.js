// The own Twitch player: a past stream in our own page, its video fetched by Rust (video_window.rs,
// player_answer; /v/<host>/<path>), because Twitch's video servers don't let a page read their
// answers. This page can't call the app. Its text and colors come in its address, like the
// bar's (videoPlayer.ts). What it remembers (quality, muted) stays in the player window's own storage.
// Its buttons, bar, menu and keys are the shared ones (controls.js); this file gives them the video.
const CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko' // the one Twitch's own website uses
const RETRY_AFTER = [1000, 3000, 8000] // ms

const params = new URLSearchParams(location.search)
const videoId = params.get('video')
const data = JSON.parse(params.get('data') || '{}')
const labels = data.labels || {}
for (const [name, color] of Object.entries(data.colors || {})) document.documentElement.style.setProperty(name, color)
if (data.zoom) document.documentElement.style.zoom = data.zoom
if (data.animations === false) document.documentElement.classList.add('no-animations')
if (data.locale) document.documentElement.lang = data.locale

const player = document.getElementById('player')
const video = document.getElementById('video')
const controlsStyle = document.createElement('style')
controlsStyle.textContent = CONTROLS_CSS
document.head.append(controlsStyle)

const stored = (name, fallback) => {
  const value = Number(localStorage.getItem(name))
  return localStorage.getItem(name) === null || Number.isNaN(value) ? fallback : value
}

// A stream still live (user: catch up on a weeks-long one): Twitch is still recording it, so its
// list has no end yet. hls.js asks for the list again by itself and the video's length grows with
// it; at its end the video waits for more instead of ending (no end card, never "frozen").
let live = false
let liveTold = false // the app was told it's over (or never was live)
let liveShown = false // the app was told it's live (the bar's badge)
const LIVE_NEAR = 15 // seconds from its end that still count as live (controls.js's "● LIVE")

// ---- Quality --------------------------------------------------------------------------------
let hls = null
// 'top' (the highest, until one is chosen), 'auto', or a quality's name. Remembered for all videos.
let chosen = localStorage.getItem('player.quality') || 'top'
// Twitch's list gives the measured rate (59.4 for a 60 fps stream): named like Twitch's site does
const levelName = (level) => `${level.height}p${level.frameRate >= 50 ? (level.frameRate >= 58 ? 60 : Math.round(level.frameRate)) : ''}`

function pictureLevels() {
  if (!hls) return []
  return hls.levels
    .map((level, index) => ({ index, name: levelName(level), height: level.height, frameRate: level.frameRate || 0 }))
    .filter((level) => level.height > 0)
    .sort((a, b) => b.height - a.height || b.frameRate - a.frameRate)
}

// The chosen quality, or the closest below it on a stream that doesn't have it
function wantedLevel() {
  const levels = pictureLevels()
  const exact = levels.find((one) => one.name === chosen)
  if (exact) return exact
  const [, height, smooth] = chosen.match(/^(\d+)p(\d+)?$/) || []
  if (!height) return levels[0]
  return levels.find((one) => one.height < Number(height) || (one.height === Number(height) && (smooth || one.frameRate < 50))) || levels[levels.length - 1]
}

// At the next piece: what's already downloaded keeps playing. (currentLevel would throw it all
// away and download again, with the spinner in between.)
function applyQuality() {
  if (!hls) return
  if (chosen === 'auto') {
    hls.nextLevel = -1
    return
  }
  const level = wantedLevel()
  if (level) hls.nextLevel = level.index
}

// The quality picked that isn't fully playing yet (shown on the ⚙️ button until it is), or null.
// Not for Auto: its own changes come and go by themselves.
let switchingTo = null
// Asked again at each piece downloaded or thrown away, rather than waited for: a piece of the
// old quality that was about to play can be thrown away instead. Done once it plays and the
// downloaded piece after it (if any) is in it too, or once hls.js gave up on it (a failed quality).
function stillSwitching() {
  if (switchingTo === null || !hls) return false
  const after = hls.nextLevel // the downloaded piece after the one playing, -1 if none
  const arrived = hls.currentLevel === switchingTo && (after < 0 || after === switchingTo)
  if (arrived || hls.loadLevel !== switchingTo) switchingTo = null
  return switchingTo !== null
}

// ---- Where the picture sits when it's less high than its box -----------------------------------
// The chat beside it makes black bars above and below in a maximized window: in the middle, or all
// the black on one side (⚙️ → Picture, in timeline.js; mockup video-black-bars.html, 1)
const PICTURE_PLACES = { middle: '50%', top: '0%', bottom: '100%' }
let picturePlace = localStorage.getItem('player.picturePlace')
if (!Object.hasOwn(PICTURE_PLACES, picturePlace)) picturePlace = 'middle'
const placePicture = () => { video.style.objectPosition = `50% ${PICTURE_PLACES[picturePlace]}` }
placePicture()
function setPicturePlace(place) {
  picturePlace = place
  localStorage.setItem('player.picturePlace', place)
  placePicture()
  controls.placeLine()
  placeChat() // its glass, also while paused
}

// ---- What the shared controls act on --------------------------------------------------------
// Muted or not is remembered in the player's own storage; the volume by the app, for each channel
// (controls.js, setChannelVolume). player.volume: from before that, the normal volume's start.
video.volume = Math.min(Math.max(stored('player.volume', 1), 0), 1)
video.muted = stored('player.muted', 0) === 1
video.addEventListener('volumechange', () => {
  localStorage.setItem('player.muted', video.muted ? 1 : 0)
})

const media = {
  element: video,
  // Twitch's own form for a time: ?t=1h2m3s
  link: (at) => `https://www.twitch.tv/videos/${videoId}${at ? `?t=${Math.floor(at / 3600)}h${Math.floor((at % 3600) / 60)}m${at % 60}s` : ''}`,
  paused: () => video.paused || video.ended,
  time: () => video.currentTime,
  duration: () => video.duration || 0,
  live: () => live,
  // Its latest point is the end of what Twitch has recorded so far: the list comes again about every
  // 10 s piece, so playing there sits up to one piece behind it
  atLive: () => (video.duration || 0) - video.currentTime < LIVE_NEAR,
  goLive: () => { video.currentTime = Math.max((video.duration || 0) - 1, 0) },
  bufferedEnd() {
    let end = 0
    for (let i = 0; i < video.buffered.length; i++) {
      if (video.buffered.start(i) <= video.currentTime + 1) end = Math.max(end, video.buffered.end(i))
    }
    return end
  },
  play: () => video.play().catch(() => {}),
  pause: () => video.pause(),
  seek: (seconds) => { video.currentTime = seconds },
  volume: () => video.volume,
  muted: () => video.muted,
  setVolume: (level) => { video.volume = level },
  setMuted: (on) => { video.muted = on },
  rate: () => video.playbackRate,
  // The default too: reloading after an error resets the speed to it
  setRate: (speed) => { video.playbackRate = video.defaultPlaybackRate = speed },
  qualities: () => {
    const levels = pictureLevels()
    return levels.length ? [...levels.map((level) => ({ value: level.name, text: level.name })), { value: 'auto', text: labels.auto }] : []
  },
  quality: () => (chosen === 'auto' ? 'auto' : wantedLevel()?.name),
  qualityText() {
    const playing = hls?.levels[hls.currentLevel]
    const name = playing ? levelName(playing) : ''
    return chosen === 'auto' ? (name ? `${labels.auto} (${name})` : labels.auto) : name
  },
  // For the ⚙️ menu's last line (controls.js): the picture's codec, its pieces' format (.ts or .mp4,
  // the same in every quality), which folder it comes from, and the sound of muted parts when the
  // video has some
  info() {
    const level = hls?.levels[hls.currentLevel]
    const format = level?.details?.fragments?.[0]?.url.match(/\.(ts|mp4)$/)?.[0] ?? ''
    const extra = []
    if (level) extra.push(level.url[0]?.includes('/chunked/') ? labels.infoOriginal : labels.infoCopy)
    if (someSaved) extra.push(labels.infoSaved)
    if (someBorrowed) extra.push(labels.infoBorrowed)
    if (mutedSound === 'muted') extra.push(mutedText())
    else if (mutedSound === 'uncut' && !someBorrowed && !someSaved) extra.push(labels.infoUncut)
    return { codec: level?.videoCodec || playingCodec, format, extra: extra.filter(Boolean) }
  },
  switchingTo: () => (stillSwitching() ? levelName(hls.levels[switchingTo]) : ''),
  setQuality(value) {
    chosen = value
    localStorage.setItem('player.quality', chosen)
    applyQuality()
    switchingTo = chosen === 'auto' || hls.currentLevel < 0 ? null : wantedLevel()?.index ?? null
  },
}

let streamStart = null // ms, the time of day's start; timeline.js fills it in from Twitch's answer
let savedMoments = { video: '', count: 0 }
const controls = playerControls({
  root: document,
  box: player,
  surface: video,
  next: data.next,
  header: data.header,
  compressor: data.compressor,
  volume: data.volume,
  speed: data.speed,
  labels,
  locale: data.locale,
  hooks: {
    fillTip: (seconds) => fillTip(seconds),
    // Less background noise's files (rnnoise.js, rnnoise.wasm): from this page's own place
    noiseFrom: location.origin,
    // The app keeps it for the channel (video_window.rs /compressor)
    compressorChosen: (on, strength, every, voice, noise) => fetch(`https://syncr-video.localhost/compressor?on=${on ? 1 : 0}&strength=${strength}&every=${every ? 1 : 0}&voice=${voice ? 1 : 0}&noise=${noise || 0}&video=twitch-${encodeURIComponent(videoId)}`, { mode: 'no-cors', cache: 'no-store' }).catch(() => {}),
    // The same for its volume (video_window.rs /volume); normal: the normal volume's start
    volumeChosen: (level, normal) => fetch(`https://syncr-video.localhost/volume?level=${Math.round(level * 100)}&normal=${normal ? 1 : 0}&video=twitch-${encodeURIComponent(videoId)}`, { mode: 'no-cors', cache: 'no-store', keepalive: true }).catch(() => {}),
    // And its speed (video_window.rs /speed)
    speedChosen: (rate) => fetch(`https://syncr-video.localhost/speed?rate=${Math.round(rate * 100)}&video=twitch-${encodeURIComponent(videoId)}`, { mode: 'no-cors', cache: 'no-store', keepalive: true }).catch(() => {}),
    // "Note at 12:34…" (video_window.rs /moment)
    noteMoment: (at, picture) => fetch(`/moment?t=${at}&video=twitch-${encodeURIComponent(videoId)}`, { method: 'POST', body: picture, cache: 'no-store' }).catch(() => controls.momentDone()),
    // The saved ones: how many, and their list (video_window.rs /moments.html)
    moments: () => (savedMoments.video === `twitch-${videoId}` ? savedMoments.count : 0),
    momentsPage: '/moments.html',
    startedAt: () => streamStart,
    skimming: (seconds, forward) => skimTo(seconds, forward),
    smoothJumps: true, // the sound fades around each jump (controls.js, FADE)
    keyframe: (seconds) => nearestKeyframe(seconds),
    menu: (menu) => {
      chatMenu(menu)
      timelineMenu(menu)
    },
    keys: { c: () => toggleChat() },
    keyHelp: { c: labels.chatTitle }, // its line in ⚙️ → Keyboard shortcuts
    rememberStart: () => rememberStart(), // timeline.js
  },
}, media)
// For timeline.js and chat.js
const { $, icon, clock, dayAt, setHeader, percentText, numbers, wake, flash, loading, drawTime, drawSettings, drawMenu, closeMenu, jumpTo, typing, setGaps, setMarked, markedAt, showPicture, pictureRoom, tipTime, tipLines, openParts, closeParts, partsOpen, drawPartsList } = controls
// What ⏭ plays changed while this one plays: the stream's next part was found (video_window.rs,
// video_player_upcoming)
window.syncrUpcoming = (shown) => controls.setNext(shown)
// The box of "Note at 12:34…" is closed (video_window.rs, moment_done)
window.syncrMomentDone = () => controls.momentDone()
window.syncrMoments = (told) => { savedMoments = told }
fetch('/moments-asked', { cache: 'no-store' }).catch(() => {}) // told before this page was ready: again

// ---- The window takes the video's shape (video_window.rs) ------------------------------------------------
let shapeSent = ''
let shapeTimer
function tellShape() {
  clearTimeout(shapeTimer)
  shapeTimer = setTimeout(() => {
    // Dragging the chat's edge: chat.js calls this again after
    if (!video.videoWidth || document.fullscreenElement || document.documentElement.classList.contains('resizing')) return
    const beside = (1 - player.getBoundingClientRect().width / $('stage').getBoundingClientRect().width) * innerWidth * devicePixelRatio
    const shape = `ratio=${(video.videoWidth / video.videoHeight).toFixed(4)}&beside=${Math.round(beside)}`
    if (shape === shapeSent) return
    shapeSent = shape
    fetch(`/fit?${shape}`, { cache: 'no-store' }).catch(() => {})
  }, 200)
}
video.addEventListener('resize', tellShape)
new ResizeObserver(tellShape).observe(player)

// Where it was, as a reload after an error empties the video
let position = Math.max(Number(params.get('t')) || 0, 0)
const notePosition = () => { if (video.duration) position = video.currentTime }
video.addEventListener('seeking', notePosition)
video.addEventListener('timeupdate', notePosition)

// ---- Playing, and what to do when it fails ------------------------------------------------------
let everPlayed = false
let retries = 0
let retryTimer
let calmTimer
let recoveredAt = 0

// Asks the main window for the next way to open this video, the same way as video-watch.js: a
// visit to an address that doesn't exist, which video_window.rs catches. Faking it only changes the way a
// video opens.
function giveUp() {
  location.href = `https://syncr-video.invalid/failed?video=${encodeURIComponent(videoId)}`
}

// All of Twitch's answer. field: the part wanted; an error instead of it is a hiccup on Twitch's
// side, not a missing video: tried again. A field Twitch has removed makes it refuse the whole
// question (the access pass with it): asked again without it.
async function askTwitchAll(query, field) {
  const response = await fetch('https://gql.twitch.tv/gql', {
    method: 'POST',
    headers: { 'Client-ID': CLIENT_ID, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables: { id: videoId } }),
  })
  if (!response.ok) throw new Error(`Twitch answered ${response.status}`)
  const answer = await response.json()
  if (!answer.data?.[field] && answer.errors?.length) {
    const fewer = withoutRemoved(query, answer.errors)
    if (fewer) return askTwitchAll(fewer, field)
    throw new Error(`Twitch answered ${JSON.stringify(answer.errors).slice(0, 200)}`)
  }
  return answer.data ?? {}
}
// The question without the plain fields Twitch says don't exist ('Cannot query field "x"'), or null
// when there's none. Fields with parts of their own stay: taking those out would break the question.
// Same in video_window.rs (without_removed).
function withoutRemoved(query, errors) {
  let fewer = query
  for (const error of errors) {
    const name = String(error?.message).match(/^Cannot query field "(\w+)"/)?.[1]
    if (name) fewer = fewer.replace(new RegExp(`\\b${name}(\\([^)]*\\))?(?![\\w(]|\\s*\\{)`, 'g'), '')
  }
  return fewer === query ? null : fewer
}
// The video's part only (also timeline.js)
const askTwitch = async (query) => (await askTwitchAll(query, 'video')).video ?? null

// ---- Where the video's files are ---------------------------------------------------------------
// Next to its preview pictures (seekPreviewsURL). Should Twitch stop giving that address: the
// animated preview's (the same files), else the thumbnail's. Its folder is the video's, and its
// server too, unless it's the streamer's own picture (kept on another server: the others are asked
// then). Just-ended videos have no thumbnail yet (probe 2026-11-26). Same in muted_sound.rs.
const WHERE = 'seekPreviewsURL animatedPreviewURL previewThumbnailURL(width: 320, height: 180)'
// Twitch's servers for video files, seen 2026-11-26 (also in muted_sound.rs)
const SERVERS = ['d2vi6trrdongqn', 'd1m7jfoe9zdc1j', 'd2nvs31859zcd8', 'd3stzm2eumvgb4'].map((one) => `${one}.cloudfront.net`)
// The preview pictures' address from Twitch's answer about the video (WHERE): given, or made from
// the other two. Null when none of them is there (also timeline.js).
async function previewsAddressOf(video) {
  if (video?.seekPreviewsURL) return video.seekPreviewsURL
  const strip = video?.animatedPreviewURL?.match(/^(https:\/\/[^/]+\/[^/]+\/storyboards\/)/)
  if (strip) return `${strip[1]}${videoId}-info.json`
  const thumb = video?.previewThumbnailURL?.match(/\/cf_vods\/([\w-]+)\/(\w+)\/+thumb\//)
  if (!thumb) return null
  const own = `${thumb[1]}.cloudfront.net`
  const hosts = [own, ...SERVERS.filter((one) => one !== own)]
  const path = `${thumb[2]}/storyboards/${encodeURIComponent(videoId)}-info.json`
  // All asked at once (only whether it's there); none answering yes: the thumbnail's own server
  const there = await Promise.all(hosts.map((host) => fetch(`/has/${host}/${path}`, { cache: 'no-store' }).then((response) => response.ok, () => false)))
  return `https://${hosts[Math.max(there.indexOf(true), 0)]}/${path}`
}

// The access pass, plus where the video's files are and what kind of video it is (their list's
// name) in the same question: needed when Twitch says no (subscribers only, rebuild), saving a
// second question then. Same in video_window.rs (early_list).
const FILES = `video(id: $id) { ${WHERE} broadcastType }`
const TOKEN_QUERY = `query($id: ID!) { token: videoPlaybackAccessToken(id: $id, params: {platform: "web", playerBackend: "mediaplayer", playerType: "site"}) { value signature } ${FILES} }`
// That answer (WHERE's fields and broadcastType), when Twitch gave it. Missing (deleted or private,
// or only the pass came): rebuild asks for it again.
let filesKnown

// ---- Videos Twitch refuses (subscribers only) ---------------------------------------------------
// Their files still lie next to their preview pictures, one folder per quality, and can be read.
// "chunked" is the original, which can be above 1080p. Its size is only written inside its first
// file (sourceHeight); older videos have none, so it's taken as 1080p then and corrected once its
// picture shows (measureSource).
const FOLDERS = { '1080p60': 7500000, '1080p30': 5000000, '720p60': 3100000, '720p30': 2000000, '480p30': 1200000, '360p30': 566000, '160p30': 182000 } // bits per second, as Twitch lists them
const bandwidthFor = (height) => Math.round(FOLDERS['1080p60'] * (height / 1080) ** 2)
const OWN_LIST = `${location.origin}/list.m3u8` // never fetched: hls.js gets `list` there (ListLoader)
let list = '' // the video's qualities: Twitch's list (plus the original, withOriginal), or rebuilt
let refused = false // Twitch refused the video: its list was rebuilt from its folders

async function rebuild() {
  const files = filesKnown || await askTwitch(`query($id: ID!) { ${FILES} }`)
  const previews = await previewsAddressOf(files)
  if (!previews) return null // deleted or private
  const address = new URL(previews)
  const parts = address.pathname.split('/')
  const folder = parts[parts.indexOf('storyboards') - 1]
  if (!folder) return null
  // The original's setup file, asked at the same time as the lists (as withOriginal does)
  const guessed = `${location.origin}/v/${address.host}/${folder}/chunked/init-0.mp4`
  const setup = fetch(guessed).catch(() => null)
  // A past stream's list is index-dvr, a highlight's is named after it. Only the right one, when
  // known: a quality the video doesn't have would otherwise wait for both refusals (~0.3 s).
  const dvr = 'index-dvr.m3u8'
  const highlight = `highlight-${encodeURIComponent(videoId)}.m3u8`
  const names = files.broadcastType === 'ARCHIVE' ? [dvr] : files.broadcastType === 'HIGHLIGHT' ? [highlight] : [dvr, highlight]
  let unreachable = false // a folder that couldn't be asked (network, Twitch's servers), not one that isn't there
  const found = await Promise.all([...Object.keys(FOLDERS), 'chunked'].map(async (quality) => {
    for (const name of names) {
      const url = `${location.origin}/v/${address.host}/${folder}/${quality}/${name}`
      const response = await fetch(url)
      if (response.ok) return { quality, url, text: await response.text() }
      if (response.status >= 500 || response.status === 429) unreachable = true
    }
    return null
  }))
  // None found because of a hiccup: tried again (playRebuilt) instead of giving up
  if (unreachable && !found.some(Boolean)) throw new Error('Twitch\'s video folders couldn\'t be reached')
  for (const one of found) if (one) listsAsked.set(one.url, { text: one.text, at: performance.now() })
  const lines = ['#EXTM3U']
  const add = (url, height, frameRate, bandwidth, codec) => lines.push(qualityLine(height, frameRate, bandwidth, codec), url)
  const named = found.filter((one) => one && one.quality !== 'chunked')
  const source = found.find((one) => one?.quality === 'chunked')
  // Only when it's above the copies (or it would show twice), and when this PC can play it
  const top = Math.max(0, ...named.map((one) => Number(one.quality.split('p')[0])))
  const { height, codec } = source ? await sourceInfo(source, { url: guessed, setup }).catch(() => ({ height: 0, codec: '' })) : { height: 0, codec: '' }
  if (source && (codec ? playable(codec) && height > top : top < 1080)) {
    add(source.url, height || 1080, named.some((one) => one.quality.endsWith('p60')) ? 60 : 30, bandwidthFor(height || 1080), codec)
  }
  for (const { quality, url } of named) add(url, Number(quality.split('p')[0]), Number(quality.split('p')[1]), FOLDERS[quality])
  return lines.length > 1 ? lines.join('\n') : null
}

// The original's size and picture format, from its first file. Older videos (.ts) have none.
// asked: that file already being downloaded ({ url, setup }), used if it's the right one.
async function sourceInfo(source, asked) {
  const first = source.text.match(/#EXT-X-MAP:URI="([^"]+)"/)?.[1]
  if (!first) return { height: 0, codec: '' }
  const address = new URL(first, source.url).href
  const early = address === asked?.url ? await asked.setup : null
  const bytes = new Uint8Array(await (early?.ok ? early : await fetch(address)).arrayBuffer())
  const view = new DataView(bytes.buffer)
  // Where a box's content starts, after its size and name
  const find = (name, from = 4) => {
    for (let at = from; at + 4 <= bytes.length; at++) if (String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]) === name) return at + 4
    return -1
  }
  // Each track's header (tkhd) ends with its width and height in 1/65536ths; the sound's are 0
  let height = 0
  for (let at = find('tkhd'); at > 0 && !height; at = find('tkhd', at)) {
    const end = at - 8 + view.getUint32(at - 8)
    if (end - 8 > at && end <= bytes.length) height = Math.round(view.getUint32(end - 4) / 65536)
  }
  // The format as browsers name it (RFC 6381), from its setup: avcC (H.264) or hvcC (HEVC). The
  // 1440p originals are HEVC, which a PC only plays with the right graphics card and Windows parts.
  let codec = ''
  const avc = find('avcC')
  const hevc = find('hvcC')
  if (avc > 0) codec = 'avc1.' + [1, 2, 3].map((i) => bytes[avc + i].toString(16).padStart(2, '0')).join('')
  else if (hevc > 0) {
    const flags = bytes[hevc + 1]
    let compatible = view.getUint32(hevc + 2)
    let reversed = 0
    for (let i = 0; i < 32; i++, compatible >>>= 1) reversed = ((reversed << 1) | (compatible & 1)) >>> 0
    const constraints = [...bytes.subarray(hevc + 6, hevc + 12)]
    while (constraints.length && !constraints[constraints.length - 1]) constraints.pop()
    codec = [find('hev1') > 0 ? 'hev1' : 'hvc1', ['', 'A', 'B', 'C'][flags >> 6] + (flags & 0x1f), reversed.toString(16).toUpperCase(), (flags & 0x20 ? 'H' : 'L') + bytes[hevc + 12], ...constraints.map((one) => one.toString(16).toUpperCase())].join('.')
  } else codec = 'unknown' // AV1 or something else: not offered
  return { height, codec }
}
const playable = (codec) => !!window.MediaSource?.isTypeSupported(`video/mp4; codecs="${codec}"`)
const qualityLine = (height, frameRate, bandwidth, codec) => `#EXT-X-STREAM-INF:BANDWIDTH=${bandwidth},RESOLUTION=${Math.round(height * 16 / 9)}x${height},FRAME-RATE=${frameRate}${codec ? `,CODECS="${codec},mp4a.40.2"` : ''}`

// Twitch's list stops at 1080p for viewers who aren't signed in, while the original folder can be
// above it (1440p): it's added on top then, if this PC can play it. Only newer videos say its size
// and format (sourceInfo).
async function withOriginal(text) {
  try {
    const lines = text.split('\n')
    const addresses = lines.filter((line) => line.startsWith('/v/'))
    if (!addresses.length || addresses.some((line) => line.includes('/chunked/'))) return text
    const parts = addresses[0].split('/') // /v/<host>/<video's folder>/<quality>/<list>
    const name = parts.at(-1).startsWith('highlight-') ? `highlight-${encodeURIComponent(videoId)}.m3u8` : 'index-dvr.m3u8'
    const url = `${location.origin}${parts.slice(0, -2).join('/')}/chunked/${name}`
    // Its setup file is asked at the same time (~0.3 s sooner): it's always named init-0.mp4 so far
    const guessed = new URL('init-0.mp4', url).href
    const setup = fetch(guessed).catch(() => null)
    const answer = await fetch(url)
    if (!answer.ok) return text
    const original = await answer.text()
    const { height, codec } = await sourceInfo({ url, text: original }, { url: guessed, setup })
    const top = Math.max(0, ...lines.map((line) => Number(line.match(/RESOLUTION=\d+x(\d+)/)?.[1] ?? 0)))
    if (height <= top || !playable(codec)) return text
    const smooth = lines.some((line) => Number(line.match(/FRAME-RATE=([\d.]+)/)?.[1]) >= 50)
    const at = lines.findIndex((line) => line.startsWith('#EXT-X-MEDIA') || line.startsWith('#EXT-X-STREAM-INF'))
    lines.splice(at, 0, qualityLine(height, smooth ? 60 : 30, bandwidthFor(height), codec), url)
    listsAsked.set(url, { text: original, at: performance.now() })
    return lines.join('\n')
  } catch (error) {
    console.error(error)
    return text // Twitch's list as it is
  }
}

// Hands hls.js the list above: this page may only read its own address
// A live stream's list holds all of it (~1 MB after 40 hours) and hls.js asks for it every few
// seconds. Far from its end (hours behind), once a minute is enough: the last copy is given again
// in between, so the bar's end still grows.
const FAR_FROM_END = 300 // seconds
const LIST_EVERY = 60000 // ms
const listCopies = new Map() // address → { text, at }
// Qualities' lists already downloaded while finding the qualities (rebuild, withOriginal): hls.js
// gets each once from here instead of downloading it again (~0.3 s sooner at the start). A quality
// picked much later asks again while the stream goes on: that list would stop where it was then.
const listsAsked = new Map() // address → { text, at }
const stillGood = ({ text, at }) => text.includes('#EXT-X-ENDLIST') || performance.now() - at < LIST_EVERY

class ListLoader extends Hls.DefaultConfig.loader {
  load(context, config, callbacks) {
    if (context.url === OWN_LIST) return this.answer(context, callbacks, list)
    const asked = listsAsked.get(context.url)
    listsAsked.delete(context.url)
    if (asked && stillGood(asked)) return this.answer(context, callbacks, asked.text)
    const copy = listCopies.get(context.url)
    if (copy && live && video.duration - video.currentTime > FAR_FROM_END && performance.now() - copy.at < LIST_EVERY) {
      return this.answer(context, callbacks, copy.text)
    }
    super.load(context, config, {
      ...callbacks,
      onSuccess: (response, stats, loaded, details) => {
        if (typeof response.data === 'string') listCopies.set(context.url, { text: response.data, at: performance.now() })
        callbacks.onSuccess(response, stats, loaded, details)
      },
    })
  }
  answer(context, callbacks, text) {
    const now = performance.now()
    Object.assign(this.stats.loading, { start: now, first: now, end: now })
    this.stats.loaded = this.stats.total = text.length
    queueMicrotask(() => callbacks.onSuccess({ url: context.url, data: text }, this.stats, context, null))
  }
}

// The original's real size, from its first piece's picture setup (each piece knows its quality).
// Not from the picture on screen: right after a switch it can already show the next quality while
// hls.js still names the original, which then got that quality's size.
function measureSource(_, parsed) {
  const level = hls?.levels[parsed.frag.level]
  const size = parsed.tracks.video?.metadata
  if (!level?.url[0]?.includes('/chunked/') || !size?.height || level.height === size.height) return
  level.height = size.height
  level.width = size.width
  drawSettings()
}

// ---- Muted parts with their sound ---------------------------------------------------------------
// For a while after a stream, Twitch still has a muted piece's uncut file: "N.ts" in older videos,
// "N-unmuted.mp4" in newer ones. It deletes them bit by bit, oldest hours first, and each quality on
// its own: so every muted piece is checked by itself, nearest to where you are first. Those with
// their sound load uncut and aren't shown as muted on the bar.
const MUTED_PIECE = /^(.*\/)(\d+)-muted\.(ts|mp4)$/ // video_window.rs names them all "-muted"
const uncutAddress = (url) => url.replace(MUTED_PIECE, (_, folder, number, kind) => `${folder}${number}${kind === 'ts' ? '.ts' : '-unmuted.mp4'}`)
// Twitch's delivery network keeps two copies of each piece, one per way of asking (video_window.rs,
// like_browser): after Twitch deletes the sound, either can still have it while the other refuses
// (2026-11-21: 206 of 450 pieces one way, 303 the other, 402 with both). So both are asked, the way
// that last found sound first: neighbouring pieces mostly sit in the same one.
const WAYS = ['/v/', '/v-plain/']
const wayAddress = (url, way) => uncutAddress(url).replace('/v/', WAYS[way])
const foundWay = new Map() // muted piece → the way that found its sound
let lastWay = 0
const waysFor = (url) => (foundWay.get(url) ?? lastWay) === 0 ? [0, 1] : [1, 0]
const noteWay = (url, way) => {
  foundWay.set(url, way)
  lastWay = way
}
// A failure that may pass (no answer, timeout 408, too many requests 429, Twitch busy 5xx; our
// network failures arrive as 502), unlike a refusal (other 4xx), which is final for that copy
const passing = (status) => !status || status === 408 || status === 429 || status >= 500
const CHECKS_AT_ONCE = 12
// A piece's original sound, after a passing failure (PieceLoader): tried again until this long
// before it plays (pieces load ~30 s ahead), but at least the first and at most the second number
const UNCUT_MARGIN = 5000 // ms
const UNCUT_PATIENCE = [6000, 60000] // ms
const pieceChecks = new Map() // muted piece's address → its check
const uncutPieces = new Set() // the muted pieces whose sound is still there
const borrowedPieces = new Set() // those whose sound is gone, but still there in another quality (DONORS)
const savedPieces = new Set() // those whose sound is gone, but saved on this PC (sound saved ahead)
const soundNowhere = new Set() // those whose check found no sound in any quality
const donorOf = new Map() // muted piece → the other quality's piece whose check found the sound
const playedPieces = new Set() // the muted pieces whose download answered (it outranks their check)
// A muted piece's state: 'uncut' (its own sound), 'saved' (saved on this PC), 'borrowed' (another
// quality's) or 'muted'
const soundOf = (url) => (uncutPieces.has(url) ? 'uncut' : savedPieces.has(url) ? 'saved' : borrowedPieces.has(url) ? 'borrowed' : 'muted')
function setSound(url, state) {
  uncutPieces.delete(url)
  savedPieces.delete(url)
  borrowedPieces.delete(url)
  if (state === 'uncut') uncutPieces.add(url)
  if (state === 'saved') savedPieces.add(url)
  if (state === 'borrowed') borrowedPieces.add(url)
}

// ---- Sound from another quality -----------------------------------------------------------------
// Twitch deletes the original sound of each quality on its own schedule (probe 2026-11-22: a 3 h
// old video had lost it in 55 of its original's 234 muted pieces, all 55 still had it in another
// quality), and the same piece starts at the same moment in every quality. So a piece whose own
// sound is gone keeps its picture and takes the sound of the same piece in another quality.
// Older videos (.ts) only: newer ones (.mp4) lose it in every quality at once (probe 2026-11-26).
// Full sound first (audio_only's pieces are tiny, ~0.3 MB), the weaker sound of the small
// qualities (~64 kb/s instead of ~160) last. Not 1080p and the original: big downloads.
const DONORS = ['audio_only', '480p30', '720p30', '720p60', '360p30', '160p30']
// The same piece in the other qualities, in that order (named "-muted", like the piece)
function donorsFor(url) {
  const [, folder, number, kind] = url.match(MUTED_PIECE) || []
  if (kind !== 'ts' || !hls) return []
  const quality = folder.split('/').at(-2)
  const base = folder.slice(0, folder.length - quality.length - 1)
  // Only qualities the video has (audio_only is never listed, but always made)
  const listed = new Set(hls.levels.map((level) => level.url[0]?.split('/').at(-2)))
  return DONORS.filter((one) => one !== quality && (one === 'audio_only' || listed.has(one))).map((one) => `${base}${one}/${number}-muted.ts`)
}

// ---- Sound saved ahead --------------------------------------------------------------------------
// For channels with "Save the sound of muted parts" on, the app downloads the audio-only sound of a
// finished stream's muted pieces before Twitch deletes it (muted_sound.rs). On this PC's disk, so
// it's the first borrowed sound tried: instant, and never deleted by Twitch. Older videos (.ts) and
// newer ones (.mp4: the only borrowed sound they get, as theirs goes from every quality at once).
// The app saves more after each Video check and deletes it (Settings → Video's Delete, the 2 GB
// cap, the video leaving the list), so the list is read again while you watch (savedAgain), and a
// piece missing from it is still asked for when it plays.
const savedNumbers = new Set()
let savedReading = null
// Reads the list (one at a time); true when it changed. A failed read keeps the last one.
function readSaved() {
  savedReading ??= fetch(`/saved/${encodeURIComponent(videoId)}`, { cache: 'no-store' })
    .then((answer) => (answer.ok ? answer.text() : null), () => null)
    .then((text) => {
      savedReading = null
      if (text === null) return false
      const numbers = text.split('\n').filter((line) => /^\d+$/.test(line))
      const changed = numbers.length !== savedNumbers.size || numbers.some((one) => !savedNumbers.has(one))
      savedNumbers.clear()
      for (const one of numbers) savedNumbers.add(one)
      return changed
    })
  return savedReading
}
const savedReady = readSaved()
// A muted piece's number and kind ('ts' or 'mp4')
const pieceOf = (url) => { const [, , number, kind] = url.match(MUTED_PIECE) || []; return { number, kind } }
const isSaved = (url) => savedNumbers.has(pieceOf(url).number)
const SAVED = 'saved' // askHas's answer when only the saved sound has it

// Muted piece played muted → why: { why: 'refused' (both copies refused) or 'slow' (no answer in
// time, Twitch busy), codes: Twitch's answers, 'timeout' when none came }
const mutedWhy = new Map()
let soundTold = false
let mutedSound = '' // the quality playing has muted parts: 'uncut' (all with their sound) or 'muted'
let someBorrowed = false // some of them with another quality's sound
let someSaved = false // some of them with the sound saved on this PC
let playingCodec = '' // as hls.js found it in the pieces (Twitch's copies don't always list it)

// Only whether it's there (/has/: its headers, video_window.rs), never a part of it: Twitch refuses
// parts of pieces only its delivery network still keeps, which play fine whole. Only for the bar:
// playing tries the sound anyway. Both copies refused means gone; a passing failure is asked again
// a little later, and shows as muted meanwhile.
const checkAddress = (url, way) => wayAddress(url, way).replace(/\/v(-plain)?\//, '/has$1/') // the first one: the route (full addresses)
const CHECK_RETRIES = 2
const CHECK_AGAIN_AFTER = 10000 // ms
// A piece's original, both copies: { way } of the one that has it, else { again } when one failed
// in passing
async function askCopies(piece) {
  let again = false
  for (const way of waysFor(piece)) {
    const status = await fetch(checkAddress(piece, way), { cache: 'no-store' }).then((response) => response.status, () => 0)
    if (status >= 200 && status < 300) return { way }
    if (passing(status)) again = true
  }
  return { again }
}
// Its own sound first, then the saved one, then the other qualities' (DONORS)
async function askHas(url) {
  let again = false
  await savedReady
  const saved = isSaved(url)
  for (const piece of [url, ...(saved ? [] : donorsFor(url))]) {
    const answer = await askCopies(piece)
    if (answer.way !== undefined) return { piece, way: answer.way }
    if (answer.again) again = true
  }
  return saved ? { piece: SAVED } : { again }
}
function checkPiece(url, tries = 0) {
  if (!pieceChecks.has(url)) {
    piecesAsking.add(url)
    pieceChecks.set(url, askHas(url).then(({ piece, way, again }) => {
      piecesAsking.delete(url)
      if (playedPieces.has(url)) return // its download answered meanwhile, which outranks a check
      soundNowhere.delete(url)
      if (piece) {
        setSound(url, piece === url ? 'uncut' : piece === SAVED ? 'saved' : 'borrowed')
        if (piece !== url && piece !== SAVED) donorOf.set(url, piece)
        soundSeen.set(url, performance.now())
        if (piece !== SAVED) noteWay(piece, way)
      } else if (again) recheckPiece(url, tries)
      else {
        setSound(url, 'muted') // asked again (recheckAhead): its sound is gone by now
        soundNowhere.add(url)
      }
    }))
  }
  return pieceChecks.get(url)
}
function recheckPiece(url, tries) {
  if (tries >= CHECK_RETRIES) return
  piecesAsking.add(url)
  setTimeout(() => {
    piecesAsking.delete(url)
    if (playedPieces.has(url)) return // its download answered meanwhile, which outranks a check
    pieceChecks.delete(url)
    checkPiece(url, tries + 1).then(drawMutedSoon)
  }, CHECK_AGAIN_AFTER)
}

// Twitch deletes the sound while you watch (2026-11-22), so a "sound there" answer goes stale; the
// download, ~30 s ahead, would only find out one piece at a time (the muted part and its countdown
// growing by a piece again and again). So the pieces coming up are asked again: every minute while
// playing those whose answer is older than that, and all of them (all) as soon as one plays muted
// after all, further ahead so a long part's end is right at once (no countdown jumping up later).
// Only the ones not downloaded yet: a download outranks a check. Not those being asked right now,
// and all of them at most once a minute: a check can keep saying "there" while the download is
// refused, and every muted piece would ask them all again.
const RECHECK_AHEAD = [300, 1200] // seconds of video: every minute, after a stale answer
const RECHECK_AFTER = 60000 // ms
const RECHECK_MARGIN = 5000 // ms: an answer from the last minute's round counts as old (timers drift)
const soundSeen = new Map() // muted piece → when its sound was last found (performance.now())
const piecesAsking = new Set() // muted pieces whose check is running or waiting to try again
let allRecheckAt = -Infinity
function recheckAhead(from, all = false) {
  if (all && performance.now() - allRecheckAt < RECHECK_AFTER) all = false
  if (all) allRecheckAt = performance.now()
  const pieces = playingLevel()?.details?.fragments ?? []
  const old = (one) => all || performance.now() - (soundSeen.get(one.url) ?? 0) > RECHECK_AFTER - RECHECK_MARGIN
  const stale = pieces.filter((one) => soundOf(one.url) !== 'muted' && !playedPieces.has(one.url) && !piecesAsking.has(one.url) && one.start + one.duration > from && one.start < from + RECHECK_AHEAD[all ? 1 : 0] && old(one))
  if (!stale.length) return
  for (const one of stale) pieceChecks.delete(one.url)
  checkUncut(pieces)
}
setInterval(() => { if (!video.paused) recheckAhead(video.currentTime) }, RECHECK_AFTER)

// ---- .mp4 videos: a few pieces asked for all ----------------------------------------------------
// An .mp4 video keeps the sound of all its muted pieces or of none, in every quality together
// (probe 2026-11-26: 41 videos, never some). So a few of the pieces to ask, spread from the first
// to the last (like the saver, muted_sound.rs), answer for all of them, colored at once: a 24 h
// stream's thousands of pieces cost a few questions. Gone is final, for every quality (only the
// saved sound is left); "there" goes stale like a piece's answer (recheckAhead asks again). Answers
// that disagree (never seen): each piece asked by itself from then on, like .ts.
const SAMPLE = 5
let mp4Answer = null // the video's last answer: { sound: 'there' or 'gone', at } (performance.now())
let mp4Asking = null // the sample being asked: its answer's promise (shared, one at a time)
let mp4Mixed = false
// count pieces spread from the first to the last (all of them when there are no more)
const spread = (pieces, count) => (pieces.length <= count ? pieces : Array.from({ length: count }, (_, index) => pieces[Math.floor((index * (pieces.length - 1)) / (count - 1))]))
// The sample's answer: 'there', 'gone', 'mixed', or '' when only passing failures came (asked again
// like a piece's check, then left as they are)
async function askSample(pieces) {
  for (let tries = 0; ; tries++) {
    const sample = spread(pieces, SAMPLE)
    const answers = await Promise.all(sample.map((one) => askCopies(one.url)))
    answers.forEach((answer, index) => { if (answer.way !== undefined) noteWay(sample[index].url, answer.way) })
    const there = answers.some((answer) => answer.way !== undefined)
    const gone = answers.some((answer) => answer.way === undefined && !answer.again)
    if (there || gone) return there && gone ? 'mixed' : there ? 'there' : 'gone'
    if (tries >= CHECK_RETRIES) return ''
    await new Promise((done) => setTimeout(done, CHECK_AGAIN_AFTER))
  }
}
// The video's answer: the last one while fresh, else a sample's
function mp4Sound(pieces) {
  const last = mp4Answer
  if (last && (last.sound === 'gone' || performance.now() - last.at < RECHECK_AFTER - RECHECK_MARGIN)) return Promise.resolve(last)
  mp4Asking ??= askSample(pieces).then((sound) => {
    mp4Asking = null
    const answer = { sound, at: performance.now() }
    if (sound === 'there' || sound === 'gone') mp4Answer = answer
    return answer
  })
  return mp4Asking
}
function checkMp4(queue) {
  const done = Promise.all([mp4Sound(queue), savedReady]).then(([answer]) => {
    for (const one of queue) piecesAsking.delete(one.url)
    if (answer.sound === 'mixed') {
      mp4Mixed = true
      for (const one of queue) pieceChecks.delete(one.url)
      return checkUncut(queue)
    }
    // Gone: the muted pieces of every quality read so far too
    const everyMuted = () => (hls?.levels ?? []).flatMap((level) => level.details?.fragments ?? []).filter((one) => MUTED_PIECE.test(one.url))
    const pieces = answer.sound === 'gone' ? [...queue, ...everyMuted()] : answer.sound === 'there' ? queue : []
    for (const { url } of pieces) {
      if (playedPieces.has(url)) continue // its download answered, which outranks a check
      pieceChecks.set(url, done)
      soundNowhere.delete(url)
      if (answer.sound === 'there' || isSaved(url)) {
        setSound(url, answer.sound === 'there' ? 'uncut' : 'saved')
        soundSeen.set(url, answer.at)
      } else {
        setSound(url, 'muted')
        soundNowhere.add(url)
      }
    }
    drawMuted()
  })
  for (const one of queue) {
    pieceChecks.set(one.url, done)
    piecesAsking.add(one.url)
  }
  return done
}

// When a quality's list loads or it starts playing: all its muted pieces not asked yet, a few at a
// time, the bar redrawn as answers come. Only the quality playing (hls.js reads others' lists too).
// .mp4 videos: a few of them for all (checkMp4). One line of questions for the page: a later call
// (the list read again, another quality) replaces what waits instead of asking beside it.
let checkQueue = []
let checksRunning = 0
let mutedTimer = null
const drawMutedSoon = () => { mutedTimer ??= setTimeout(() => { mutedTimer = null; drawMuted() }, 300) }
function checkUncut(pieces) {
  const queue = pieces.filter((one) => MUTED_PIECE.test(one.url) && !pieceChecks.has(one.url))
  drawMuted()
  if (!queue.length) return
  if (pieceOf(queue[0].url).kind === 'mp4' && !mp4Mixed) return checkMp4(queue)
  const now = video.currentTime
  const distance = (one) => (one.start + one.duration < now ? now - one.start - one.duration : Math.max(one.start - now, 0))
  if (!queue[0].url.startsWith(playingFolder())) return // another quality: asked once it plays
  checkQueue = queue.sort((a, b) => distance(a) - distance(b))
  const next = async () => {
    checksRunning++
    for (let piece = checkQueue.shift(); piece; piece = checkQueue.shift()) {
      if (pieceChecks.has(piece.url) || !piece.url.startsWith(playingFolder())) continue // asked meanwhile, or another quality
      await checkPiece(piece.url)
      drawMutedSoon()
    }
    checksRunning--
  }
  for (let i = checksRunning; i < CHECKS_AT_ONCE; i++) next()
}

// The quality playing (or about to)
const playingLevel = () => hls?.levels[hls.currentLevel] ?? hls?.levels[hls.loadLevel]
function playingFolder() {
  const list = playingLevel()?.url[0] ?? ''
  return list.slice(0, list.lastIndexOf('/') + 1)
}

// Its muted parts
function drawMuted() {
  const muted = (playingLevel()?.details?.fragments ?? []).filter((one) => MUTED_PIECE.test(one.url))
  const silent = muted.filter((one) => soundOf(one.url) === 'muted')
  const borrowed = muted.filter((one) => soundOf(one.url) === 'borrowed')
  const saved = muted.filter((one) => soundOf(one.url) === 'saved')
  mutedSound = !muted.length ? '' : silent.length ? 'muted' : 'uncut'
  someBorrowed = borrowed.length > 0
  someSaved = saved.length > 0
  noteMutedParts(silent, playingLevel()?.details?.totalduration, borrowed, saved)
  if (silent.length < muted.length && !soundTold) {
    soundTold = true
    tellBar('sound')
  }
}

// The saved list read again: every minute while the quality playing has muted parts, paused too
// (the bar is where you pick where to go; it's this PC's disk, not Twitch), and at once when a
// piece's saved sound wasn't where the list said. Pieces asked already change with it: muted or
// borrowed ones now saved turn saved (it's tried first when they play), saved ones whose sound was
// deleted are asked again (their own sound was gone, another quality's may not be). Not those
// downloaded already (their sound is decided) or being asked (they read the new list).
const SAVED_AGAIN = 60000 // ms
async function savedAgain() {
  if (!(await readSaved())) return
  const pieces = (hls?.levels ?? []).flatMap((level) => level.details?.fragments ?? []).filter((one) => MUTED_PIECE.test(one.url))
  for (const { url } of pieces) {
    if (playedPieces.has(url) || piecesAsking.has(url) || !pieceChecks.has(url)) continue
    const state = soundOf(url)
    if (isSaved(url) && (state === 'muted' || state === 'borrowed')) {
      setSound(url, 'saved')
      soundNowhere.delete(url)
      soundSeen.set(url, performance.now())
    } else if (!isSaved(url) && state === 'saved') {
      setSound(url, 'muted')
      pieceChecks.delete(url)
    }
  }
  checkUncut(playingLevel()?.details?.fragments ?? [])
}
setInterval(() => { if (mutedSound) savedAgain() }, SAVED_AGAIN)

// The ⚙️ menu's info: why the quality playing's pieces played muted, once some did, with Twitch's
// answers ("muted parts: 2 refused (403), 1 too slow (timeout/502)"). Counts are 1 or more, where
// English and French both use the singular for 1 only. Labels come in pairs: [one, more].
function mutedText() {
  const pieces = (playingLevel()?.details?.fragments ?? []).map((one) => mutedWhy.get(one.url)).filter(Boolean)
  const count = (why, forms) => {
    const these = pieces.filter((one) => one.why === why)
    if (!these.length) return ''
    const codes = [...new Set(these.flatMap((one) => one.codes))].sort().map((code) => (code === 'timeout' ? labels.mutedTimeout : code))
    return `${forms[these.length > 1 ? 1 : 0].replace('{n}', numbers.format(these.length))} (${codes.join('/')})`
  }
  const why = [count('refused', labels.mutedRefused), count('slow', labels.mutedSlow)].filter(Boolean)
  return why.length ? labels.infoMutedWhy.replace('{why}', why.join(', ')) : labels.infoMuted
}

// ---- Pieces downloaded ahead while skimming ---------------------------------------------------
// Twitch limits each download's speed, not the total: a 1440p piece (10 s, ~13 MB) takes ~1.3 s,
// 3 at once about the same (measured 2026-11-24). hls.js downloads one at a time and keeps ~40 s
// ready at 1440p (its 60 MB limit), so quick 5 s jumps in a row ran out of it and waited ~1 s.
// Now while jumping quickly (skimTo), the pieces around where the jumps head download SKIM.atOnce
// at a time and wait here, in memory, until hls.js asks for them. Every ordinary piece comes
// through here, hls.js's own too: one it drops on a jump (the app still fetches it to the end) is
// kept for when it's asked again, never downloaded twice. Muted pieces keep their own way below.
// 3 at once kept up with presses (5 a second); a held key (6.6 jumps a second) needed 6 (~1.7 s for 6).
const SKIM = {
  ahead: 80, behind: 30, // seconds around the jumps' target: ahead going forward, behind going back
  atOnce: 6,
  lasts: 10000, // ms after the last quick jump
  keep: 120000, // ms a piece waits for hls.js at most
  most: 160e6, // bytes waiting at most
}
// address → { done: Promise of { data, start, first, end } (ms) or { code, text } when it failed,
//             start: its second in the video, size: bytes (an estimate while running), running, at: ms it arrived }
const fetched = new Map()
// address → ms it was handed to hls.js: not in the buffer yet for a moment, so not fetched again meanwhile
const handedOver = new Map()
const HANDING = 20000 // ms
let skim = null // { at: seconds, forward, until: ms }

function fetchPiece(address, start, size) {
  const known = fetched.get(address)
  if (known) return known
  const entry = { start, size, running: true, at: 0 }
  const began = performance.now()
  entry.done = fetch(address)
    .then(async (answer) => {
      if (!answer.ok) return { code: answer.status, text: answer.statusText }
      const first = performance.now()
      const data = await answer.arrayBuffer()
      return { data, start: began, first, end: performance.now() }
    })
    .catch((error) => ({ code: 0, text: String(error) }))
    .then((result) => {
      entry.running = false
      entry.at = performance.now()
      if (result.data) {
        entry.size = result.data.byteLength
        learnKeyframes(address, result.data)
      }
      else if (fetched.get(address) === entry) fetched.delete(address) // asked again: a new try
      trimFetched()
      preloadMore()
      return result
    })
  fetched.set(address, entry)
  return entry
}

// A quick jump heads there (controls.js)
function skimTo(seconds, forward) {
  skim = { at: seconds, forward, until: performance.now() + SKIM.lasts }
  preloadMore()
}

const pieceBytes = (piece) => ((playingLevel()?.bitrate || 0) / 8) * piece.duration
const waitingBytes = () => [...fetched.values()].reduce((sum, one) => sum + one.size, 0)
function inBuffer(piece) {
  for (let i = 0; i < video.buffered.length; i++) {
    if (video.buffered.start(i) <= piece.start + 0.2 && video.buffered.end(i) >= piece.start + piece.duration - 0.2) return true
  }
  return false
}

// The next pieces around the target, nearest first (behind it first going back)
function preloadMore() {
  if (skim && performance.now() > skim.until) skim = null
  if (!skim || !hls) return
  const { at, forward } = skim
  let running = [...fetched.values()].filter((one) => one.running).length
  if (running >= SKIM.atOnce) return
  const from = forward ? at : at - SKIM.behind
  const to = forward ? at + SKIM.ahead : at + 10
  const distance = (one) => Math.max(one.start - at, at - one.start - one.duration, 0) + (!forward && one.start > at ? SKIM.behind : 0)
  const now = performance.now()
  const handed = (one) => now - (handedOver.get(one.url) ?? -Infinity) < HANDING
  const pieces = (playingLevel()?.details?.fragments ?? [])
    .filter((one) => one.start + one.duration > from && one.start < to && !MUTED_PIECE.test(one.url) && !fetched.has(one.url) && !handed(one) && !inBuffer(one))
    .sort((a, b) => distance(a) - distance(b))
  let bytes = waitingBytes()
  for (const piece of pieces) {
    if (running >= SKIM.atOnce || bytes + pieceBytes(piece) > SKIM.most) break
    fetchPiece(piece.url, piece.start, pieceBytes(piece))
    bytes += pieceBytes(piece)
    running++
  }
}

// Pieces hls.js won't ask for soon: too old, another quality's, or far from where it plays
function trimFetched() {
  const folder = playingFolder()
  const at = skim?.at ?? video.currentTime
  const now = performance.now()
  const far = (one) => one.start < at - SKIM.behind - 10 || one.start > at + SKIM.ahead + 30
  for (const [address, when] of handedOver) if (now - when > HANDING) handedOver.delete(address)
  const done = [...fetched].filter(([, one]) => !one.running)
  for (const [address, one] of done) {
    if (now - one.at > SKIM.keep || !address.startsWith(folder) || far(one)) fetched.delete(address)
  }
  // Still too much: the farthest first
  const left = done.filter(([address]) => fetched.has(address)).sort(([, a], [, b]) => Math.abs(b.start - at) - Math.abs(a.start - at))
  for (const [address] of left) {
    if (waitingBytes() <= SKIM.most) break
    fetched.delete(address)
  }
}
setInterval(trimFetched, 10000)

// ---- Full pictures (keyframes) ----------------------------------------------------------------
// A jump between two full pictures rebuilds every frame from the one before (~100 ms per second at
// 1440p60), so quick jumps land on the nearest one (controls.js). Twitch's pieces are fMP4: each
// piece read (preloaded or hls.js's) tells where its full pictures are. Pieces not read yet follow
// the pattern the read ones share (each starts with one, then every 2 s: measured on real videos
// 2026-11-25); none known, or the nearest one more than KEY_REACH away: the exact spot.
const KEY_REACH = 1 // seconds
const KEY_AFTER = 0.005 // seconds: less than a frame
const inits = new Map() // quality's folder → { timescale, trackId, duration, flags } of its video track
const keyframes = new Map() // piece address → seconds of its full pictures from its start
let keyPattern = null // seconds every read piece has its full pictures at, or 'mixed'

// The start piece of a quality (ftyp + moov): its video track's clock and defaults
function readInit(view, moov) {
  const defaults = {}
  const mvex = mp4Box(view, moov, 'mvex')
  for (const trex of mvex ? mp4All(view, mvex, 'trex') : []) defaults[view.getUint32(trex.start + 4)] = { duration: view.getUint32(trex.start + 12), flags: view.getUint32(trex.start + 20) }
  for (const trak of mp4All(view, moov, 'trak')) {
    const tkhd = mp4Box(view, trak, 'tkhd')
    const mdia = mp4Box(view, trak, 'mdia')
    const hdlr = mdia && mp4Box(view, mdia, 'hdlr')
    const mdhd = mdia && mp4Box(view, mdia, 'mdhd')
    if (!tkhd || !hdlr || !mdhd || view.getUint32(hdlr.start + 8) !== 0x76696465) continue // 'vide'
    const trackId = view.getUint32(tkhd.start + (view.getUint8(tkhd.start) === 1 ? 20 : 12))
    const timescale = view.getUint32(mdhd.start + (view.getUint8(mdhd.start) === 1 ? 20 : 12))
    return { timescale, trackId, ...(defaults[trackId] ?? { duration: 0, flags: 0 }) }
  }
  return null
}

// A piece's full pictures, in seconds from its first picture shown (null: can't tell)
function readKeyframes(view, init) {
  const times = []
  let first = null
  for (const moof of mp4Boxes(view, 0, view.byteLength).filter((one) => one.type === 'moof')) {
    for (const traf of mp4All(view, moof, 'traf')) {
      const tfhd = mp4Box(view, traf, 'tfhd')
      if (!tfhd || view.getUint32(tfhd.start + 4) !== init.trackId) continue
      const has = view.getUint32(tfhd.start) & 0xffffff
      let at = tfhd.start + 8 + (has & 0x1 ? 8 : 0) + (has & 0x2 ? 4 : 0)
      let duration = init.duration
      let flags = init.flags
      if (has & 0x8) { duration = view.getUint32(at); at += 4 }
      if (has & 0x10) at += 4
      if (has & 0x20) flags = view.getUint32(at)
      const tfdt = mp4Box(view, traf, 'tfdt')
      if (!tfdt) return null
      let decoded = view.getUint8(tfdt.start) === 1 ? Number(view.getBigUint64(tfdt.start + 4)) : view.getUint32(tfdt.start + 4)
      for (const trun of mp4All(view, traf, 'trun')) {
        const signed = view.getUint8(trun.start) === 1
        const runHas = view.getUint32(trun.start) & 0xffffff
        const count = view.getUint32(trun.start + 4)
        let r = trun.start + 8 + (runHas & 0x1 ? 4 : 0)
        let firstFlags = null
        if (runHas & 0x4) { firstFlags = view.getUint32(r); r += 4 }
        for (let i = 0; i < count; i++) {
          let length = duration
          let sampleFlags = i === 0 && firstFlags !== null ? firstFlags : flags
          let shift = 0
          if (runHas & 0x100) { length = view.getUint32(r); r += 4 }
          if (runHas & 0x200) r += 4
          if (runHas & 0x400) { sampleFlags = view.getUint32(r); r += 4 }
          if (runHas & 0x800) { shift = signed ? view.getInt32(r) : view.getUint32(r); r += 4 }
          const shown = decoded + shift
          if (first === null || shown < first) first = shown
          if (!(sampleFlags & 0x10000)) times.push(shown) // not marked "needs earlier frames"
          decoded += length
        }
      }
    }
  }
  if (first === null || !init.timescale) return null
  return times.map((one) => (one - first) / init.timescale).sort((a, b) => a - b)
}

// Each downloaded piece (fetchPiece, hls.js's own); a failure only means "can't tell"
function learnKeyframes(address, data) {
  if (!data?.byteLength || keyframes.has(address)) return
  try {
    const view = new DataView(data)
    const top = mp4Boxes(view, 0, Math.min(view.byteLength, 1e6))
    const moov = top.find((one) => one.type === 'moov')
    if (moov) return void inits.set(address.slice(0, address.lastIndexOf('/') + 1), readInit(view, moov))
    const init = inits.get(address.slice(0, address.lastIndexOf('/') + 1))
    if (!init || !top.some((one) => one.type === 'moof')) return
    const times = readKeyframes(view, init)
    if (!times) return
    keyframes.set(address, times)
    const same = keyPattern && keyPattern !== 'mixed' && keyPattern.length === times.length && keyPattern.every((one, i) => Math.abs(one - times[i]) < 0.01)
    if (!keyPattern) keyPattern = times
    else if (!same) keyPattern = 'mixed'
  } catch (error) {
    console.warn('keyframes', error)
  }
}

// The nearest full picture to a quick jump's spot (controls.js), or the spot itself
function nearestKeyframe(seconds) {
  const pieces = playingLevel()?.details?.fragments ?? []
  let best = null
  for (const piece of pieces) {
    if (piece.start + piece.duration < seconds - KEY_REACH || piece.start > seconds + KEY_REACH) continue
    const times = keyframes.get(piece.url) ?? (Array.isArray(keyPattern) ? keyPattern : null)
    const start = Number.isFinite(piece.startPTS) ? piece.startPTS : piece.start
    for (const one of times ?? []) {
      if (one >= piece.duration) continue
      const at = start + one
      if (best === null || Math.abs(at - seconds) < Math.abs(best - seconds)) best = at
    }
  }
  // A hair after it: a spot even slightly before shows the frame before, rebuilt from 2 s earlier
  return best !== null && Math.abs(best - seconds) <= KEY_REACH + 0.01 ? best + KEY_AFTER : seconds
}

class PieceLoader extends Hls.DefaultConfig.loader {
  constructor(config) {
    super(config)
    this.hlsConfig = config
  }
  // An ordinary piece, from the pieces above (downloaded now if it isn't). Its download's own
  // times go to hls.js, ending now, as if it had just downloaded it: its speed guess stays true.
  fromFetched(context, config, callbacks) {
    this.context = context
    this.config = config
    this.callbacks = callbacks // so abort() tells hls.js, as its own loader does
    const stats = this.stats
    stats.loading.start = performance.now()
    const ticket = (this.ticket = {})
    const entry = fetchPiece(context.url, context.frag?.start ?? 0, context.frag ? pieceBytes(context.frag) : 0)
    const limit = config.loadPolicy?.maxLoadTimeMs
    if (limit) {
      this.limitTimer = setTimeout(() => {
        if (this.ticket !== ticket) return
        this.ticket = null
        if (fetched.get(context.url) === entry) fetched.delete(context.url) // its next try starts again
        callbacks.onTimeout(stats, context, null)
      }, limit)
    }
    entry.done.then((result) => {
      if (this.ticket !== ticket) return
      this.ticket = null
      clearTimeout(this.limitTimer)
      if (!result.data) return callbacks.onError({ code: result.code, text: result.text }, context, null, stats)
      if (fetched.get(context.url) === entry) fetched.delete(context.url) // hls.js has it now
      handedOver.set(context.url, performance.now())
      // Already handed over (asked twice at once): hls.js took the bytes, so a download of its own
      if (!result.data.byteLength) {
        stats.loading.start = 0 // hls.js's own loader refuses one that has already started
        return super.load(context, config, callbacks)
      }
      const now = performance.now()
      stats.loading.start = now - (result.end - result.start)
      stats.loading.first = stats.loading.start + (result.first - result.start)
      stats.loading.end = now
      stats.loaded = stats.total = result.data.byteLength
      callbacks.onSuccess({ url: context.url, data: result.data }, stats, context, null)
      preloadMore()
    })
  }
  // A muted piece always tries its original sound first, whatever its check said: only the download
  // itself is sure (Twitch can delete it while you watch). Its answer corrects the bar. Both copies
  // are asked (WAYS); a refused one is done, one that failed in passing is asked again, with longer
  // pauses, as long as the piece isn't needed yet (UNCUT_MARGIN before it plays, within
  // UNCUT_PATIENCE). Then the muted one plays.
  load(context, config, givenCallbacks) {
    // Its full pictures are read before hls.js takes the bytes (they're gone by FRAG_LOADED)
    const callbacks = { ...givenCallbacks, onSuccess: (response, ...rest) => { learnKeyframes(context.url, response.data); givenCallbacks.onSuccess(response, ...rest) } }
    if (!MUTED_PIECE.test(context.url)) {
      if (context.rangeEnd) return super.load(context, config, givenCallbacks) // a part of one: only hls.js's own way
      return this.fromFetched(context, config, callbacks)
    }
    this.stopped = false
    const ahead = context.frag ? ((context.frag.start - video.currentTime) / (video.playbackRate || 1)) * 1000 : 0
    const patience = Math.min(Math.max(ahead - UNCUT_MARGIN, UNCUT_PATIENCE[0]), UNCUT_PATIENCE[1])
    this.tries = { ways: waysFor(context.url), deadline: performance.now() + patience, pause: 1000, codes: new Set() }
    this.round(context, config, callbacks, 0)
  }
  // One round: each copy not refused yet, one after the other
  round(context, config, callbacks, index) {
    const tries = this.tries
    if (index >= tries.ways.length) {
      const left = tries.deadline - performance.now() // the last try at the limit, not before
      // With its sound saved, no waiting for Twitch to answer
      if (tries.ways.length && left > 500 && !isSaved(context.url)) {
        this.retry = setTimeout(() => this.round(context, config, callbacks, 0), Math.min(tries.pause, left))
        tries.pause *= 2
        return
      }
      const why = { why: tries.ways.length ? 'slow' : 'refused', codes: [...tries.codes] }
      // Its own sound is gone (or slow, when saved): the saved one or another quality's
      if (why.why === 'refused' || isSaved(context.url)) return this.borrow(context, config, callbacks, why)
      this.heard(context, 'muted', why)
      return super.load(context, config, callbacks)
    }
    const way = tries.ways[index]
    const inner = (this.inner = new Hls.DefaultConfig.loader(this.hlsConfig))
    const failed = (code) => {
      inner.destroy()
      this.inner = null
      if (this.stopped) return
      tries.codes.add(code)
      if (passing(code === 'timeout' ? 0 : code)) return this.round(context, config, callbacks, index + 1)
      tries.ways.splice(index, 1) // refused: that copy is gone
      this.round(context, config, callbacks, index)
    }
    inner.load({ ...context, url: wayAddress(context.url, way) }, config, {
      ...callbacks,
      onSuccess: (response, stats, _, details) => {
        noteWay(context.url, way)
        this.heard(context, 'uncut')
        Object.assign(this.stats, stats)
        callbacks.onSuccess(response, this.stats, context, details)
      },
      onError: (error) => failed(error.code),
      onTimeout: () => failed('timeout'),
    })
  }
  // The same piece's sound saved on this PC, else from another quality (DONORS, the one its check
  // found first; only when its own was refused, not just slow), put into this piece's picture. None
  // has it (or the check found it nowhere): the muted piece as it is. A saved piece is asked even
  // when missing from the list: the app may have saved it while you watch.
  async borrow(context, config, callbacks, why) {
    const stop = (this.borrowing = new AbortController())
    const sound = async (address) => {
      const answer = await fetch(address, { signal: stop.signal }).catch(() => null)
      return answer?.ok ? answer.arrayBuffer().catch(() => null) : null
    }
    const { number, kind } = pieceOf(context.url)
    const saved = number && (await sound(`/saved/${encodeURIComponent(videoId)}/${number}.${kind}`))
    if (this.stopped) return
    if (Boolean(saved) !== isSaved(context.url)) savedAgain() // the list is behind
    if (saved) return this.mix(context, config, callbacks, why, saved, 'saved')
    const donors = soundNowhere.has(context.url) || why.why !== 'refused' ? [] : donorsFor(context.url)
    const known = donorOf.get(context.url)
    if (donors.includes(known)) donors.sort((a, b) => (b === known) - (a === known))
    for (const donor of donors) {
      for (const way of waysFor(donor)) {
        const borrowed = await sound(wayAddress(donor, way))
        if (this.stopped) return
        if (!borrowed) continue
        noteWay(donor, way)
        return this.mix(context, config, callbacks, why, borrowed, 'borrowed')
      }
    }
    this.heard(context, 'muted', why)
    super.load(context, config, callbacks)
  }
  // The muted piece, with the sound put in once it's downloaded (state: 'saved' or 'borrowed';
  // soundMix.js)
  mix(context, config, callbacks, why, sound, state) {
    super.load(context, config, {
      ...callbacks,
      onSuccess: (response, stats, loaded, details) => {
        const mixed = pieceOf(context.url).kind === 'mp4' ? withSoundOfMp4(response.data, sound) : withSoundOf(response.data, sound)
        this.heard(context, mixed ? state : 'muted', why)
        callbacks.onSuccess(mixed ? { ...response, data: mixed } : response, stats, loaded, details)
      },
    })
  }
  // state: 'uncut' (its own sound), 'saved', 'borrowed' or 'muted'; why: { why, codes } when its own was refused
  heard(context, state, why) {
    playedPieces.add(context.url)
    if (state === 'muted') mutedWhy.set(context.url, why)
    else mutedWhy.delete(context.url)
    pieceChecks.set(context.url, Promise.resolve()) // no check needed any more
    const before = soundOf(context.url)
    if (state === before) return
    setSound(context.url, state)
    drawMutedSoon()
    // Its check said there was sound, and its own is gone: the next pieces' checks are stale too
    // (an .mp4 video's answer for all of them too)
    if (before !== 'muted' && why?.why === 'refused' && context.frag) {
      if (pieceOf(context.url).kind === 'mp4' && mp4Answer?.sound === 'there') mp4Answer = null
      recheckAhead(context.frag.start, true)
    }
  }
  abort() {
    this.stopped = true
    if (this.ticket) this.stats.aborted = true // its download goes on, kept above
    this.ticket = null
    clearTimeout(this.limitTimer)
    clearTimeout(this.retry)
    this.borrowing?.abort()
    this.inner?.abort()
    super.abort()
  }
  destroy() {
    this.stopped = true
    this.ticket = null
    clearTimeout(this.limitTimer)
    clearTimeout(this.retry)
    this.borrowing?.abort()
    this.inner?.destroy()
    this.inner = null
    super.destroy()
  }
}

async function playRebuilt() {
  let rebuilt
  try {
    rebuilt = await rebuild()
  } catch (error) {
    console.error(error)
    return failed()
  }
  if (!rebuilt) return giveUp()
  list = rebuilt
  refused = true
  load()
}

let waitingOnline = false
function failed() {
  clearTimeout(calmTimer)
  clearTimeout(retryTimer)
  // Offline (Wi-Fi gone, the PC waking up): nothing to try until it's back, which isn't counted as a try
  if (navigator.onLine === false) {
    loading(true)
    if (!waitingOnline) {
      waitingOnline = true
      window.addEventListener('online', () => {
        waitingOnline = false
        load()
      }, { once: true })
    }
    return
  }
  if (retries < RETRY_AFTER.length) {
    loading(true)
    retryTimer = setTimeout(load, RETRY_AFTER[retries++])
    return
  }
  // Before it has played: another way may work. After: probably the network, so it stays here.
  if (!everPlayed) return giveUp()
  loading(false)
  $('message-text').textContent = labels.stoppedLoading
  $('message').hidden = false
}
$('retry').onclick = () => {
  retries = 0
  $('message').hidden = true
  loading(true)
  load()
}
$('retry').textContent = labels.retry

// Rust sends a piece only once it has all of it (up to ~10 MB at the top quality), so its first
// byte can come late: hls.js's usual 10 s limit would drop it and start the same piece again. A
// stuck download is ended by Rust instead (video_window.rs, player_client). The rest is hls.js's own.
const PATIENT = { maxTimeToFirstByteMs: 60000, maxLoadTimeMs: 120000 }
const loadPolicy = (timeouts, errors) => ({
  default: {
    ...PATIENT,
    timeoutRetry: { maxNumRetry: timeouts, retryDelayMs: 0, maxRetryDelayMs: 0 },
    errorRetry: { maxNumRetry: errors, retryDelayMs: 1000, maxRetryDelayMs: 8000 },
  },
})

// Twitch's list of qualities, or null when Twitch has no access pass for it (deleted or private).
// The first time, the app has asked for it already while the window opened (video_window.rs,
// early_list): 204 = it couldn't, asked here then.
let earlyAsked = false
async function twitchList() {
  if (!earlyAsked) {
    earlyAsked = true
    const early = await fetch(`/early?video=${encodeURIComponent(videoId)}`).catch(() => null)
    if (early?.status === 200) return early
    // Twitch said no: the app also has its files' answer ({ video: … })
    if (early?.status === 403) {
      filesKnown = (await early.clone().json().catch(() => null))?.video
      return early
    }
  }
  const answer = await askTwitchAll(TOKEN_QUERY, 'token')
  filesKnown = answer.video
  const token = answer.token
  if (!token) return null
  return fetch(`/v/usher.ttvnw.net/vod/${encodeURIComponent(videoId)}.m3u8?nauth=${encodeURIComponent(token.value)}&nauthsig=${encodeURIComponent(token.signature)}&allow_source=true&allow_audio_only=false`)
}

async function load() {
  if (!refused) {
    try {
      const answer = await twitchList()
      if (!answer) return playRebuilt() // deleted or private: retrying won't help
      // Twitch says no (subscribers only): only the first time, later it's an old token. Too many
      // requests or too slow isn't a no: tried again like any hiccup.
      if (!everPlayed && !answer.ok && !passing(answer.status)) return playRebuilt()
      if (!answer.ok) throw new Error(`Twitch answered ${answer.status}`)
      list = await withOriginal(await answer.text())
    } catch (error) {
      console.error(error)
      return failed()
    }
  }
  hls?.destroy()
  hls = new Hls({
    // Loads ahead up to about 150 MB, under the browser's own limit for a video with the part behind
    // (refused past ~230 MB, checked 2026-11-28): 1.5 min at 1440p, 2.5 at 1080p60, never past 10 min
    maxBufferLength: 30,
    maxBufferSize: 150 * 1000 * 1000,
    maxMaxBufferLength: 600,
    backBufferLength: 30,
    startPosition: position,
    fragLoadPolicy: loadPolicy(4, 6),
    playlistLoadPolicy: loadPolicy(2, 2),
    // Labels inside the pieces that nothing here reads
    enableID3MetadataCues: false,
    enableEmsgMetadataCues: false,
    enableDateRangeMetadataCues: false,
    pLoader: ListLoader,
    fLoader: PieceLoader,
  })
  hls.on(Hls.Events.MANIFEST_PARSED, () => {
    const wanted = wantedLevel()
    if (wanted && chosen !== 'auto') hls.startLevel = wanted.index
    applyQuality()
    drawSettings()
    if (!controls.userPaused()) video.play().catch(() => loading(false)) // refused: the big play button shows
  })
  switchingTo = null
  // A switch picked (switchingTo) ends with a piece downloaded or thrown away, or one starting to play
  const switchChecked = () => { if (switchingTo !== null) drawSettings() }
  hls.on(Hls.Events.FRAG_BUFFERED, switchChecked)
  hls.on(Hls.Events.BUFFER_FLUSHED, switchChecked)
  hls.on(Hls.Events.LEVEL_SWITCHED, () => {
    drawSettings()
    checkUncut(playingLevel()?.details?.fragments ?? [])
  })
  hls.on(Hls.Events.FRAG_PARSING_INIT_SEGMENT, measureSource)
  hls.on(Hls.Events.LEVEL_LOADED, (_, loaded) => {
    checkUncut(loaded.details.fragments)
    const wasLive = live
    live = loaded.details.live
    if (wasLive && !live) streamOver() // timeline.js: Twitch's preview pictures come now
    if (live && !liveShown) {
      liveShown = true
      tellBar('live')
    }
    // Over (or never live): the app may move it to Watched near its end and play on after it
    if (!live && !liveTold) {
      liveTold = true
      tellBar('finished')
    }
  })
  hls.on(Hls.Events.BUFFER_CODECS, (_, tracks) => { playingCodec = tracks.video?.codec || playingCodec })
  hls.on(Hls.Events.ERROR, (_, error) => {
    if (!error.fatal) return
    console.error(error.details, error.response?.code)
    tellLog(`twitch-${error.details}`, `&status=${error.response?.code ?? ''}`)
    if (error.type === Hls.ErrorTypes.MEDIA_ERROR && Date.now() - recoveredAt > 10000) {
      recoveredAt = Date.now()
      hls.recoverMediaError()
      return
    }
    failed()
  })
  hls.loadSource(OWN_LIST)
  hls.attachMedia(video)
}

// For the problem log (video_window.rs): only a word and numbers
const tellLog = (what, more = '') => fetch(`/player-log?what=${what}${more}`, { cache: 'no-store' }).catch(() => {})

// Asks the bar to say something (videoPlayer.ts has the words, in the app's language)
const tellBar = (code) => fetch(`/note?code=${code}&video=${encodeURIComponent(videoId)}`).catch(() => {})

video.addEventListener('playing', () => {
  if (refused && !everPlayed) tellBar('subscriber')
  everPlayed = true
  // A problem again soon after isn't a new problem
  clearTimeout(calmTimer)
  calmTimer = setTimeout(() => { retries = 0 }, 20000)
})

// A picture stuck on the spinner without any error: after a while, start again where it was, as
// for an error. Not while paused, offline (failed waits for the connection) or hidden.
const FROZEN_AFTER = 30000 // ms
let frozenTimer
function watchFrozen() {
  clearTimeout(frozenTimer)
  const at = video.currentTime
  frozenTimer = setTimeout(() => {
    if (!hls || video.paused) return
    // Jumped while it was loading: the new spot may be stuck too, and nothing says so again
    if (video.currentTime !== at) return video.readyState < 3 ? watchFrozen() : undefined
    // Caught up with a live stream: waiting for Twitch to record more
    const atLiveEnd = live && video.duration - video.currentTime < 30
    if (document.hidden || navigator.onLine === false || atLiveEnd) return watchFrozen()
    console.error('No picture for 30 s')
    tellLog('twitch-frozen')
    failed()
  }, FROZEN_AFTER)
}
video.addEventListener('waiting', watchFrozen)
video.addEventListener('playing', () => clearTimeout(frozenTimer))
// A live that stopped to load, not one just opened or jumped in
let stoppedAt = 0
video.addEventListener('waiting', () => { stoppedAt = live && everPlayed && !video.seeking ? performance.now() : 0 })
for (const over of ['pause', 'seeking']) video.addEventListener(over, () => { stoppedAt = 0 })
video.addEventListener('playing', () => {
  const seconds = (performance.now() - stoppedAt) / 1000
  if (stoppedAt && seconds >= 0.3) tellLog('twitch-live-stopped', `&seconds=${seconds}`)
  stoppedAt = 0
})

player.focus()
load()
