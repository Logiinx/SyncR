// What the progress bar shows besides the time (uses player.js's video, labels, stored, jumpTo).
// Muted parts come from the playlist, previews, game changes and the start time from Twitch's
// answer about the video. If one of them can't be had, only that extra is missing: the video isn't affected.
// The title, game and game changes: also asked again while the stream is still live (LIVE_QUERY)
const GAMES_PART = 'title game { displayName boxArtURL(width: 54, height: 72) } moments(first: 100, types: [GAME_CHANGE], momentRequestType: VIDEO_CHAPTER_MARKERS) { edges { node { positionMilliseconds details { ... on GameChangeMomentDetails { game { displayName boxArtURL(width: 54, height: 72) } } } } } }'
const DETAILS_QUERY = `query($id: ID!) { video(id: $id) { recordedAt ${WHERE} owner { displayName profileImageURL(width: 70) } ${GAMES_PART} } }`
const LIVE_QUERY = `query($id: ID!) { video(id: $id) { ${GAMES_PART} } }`
const LIVE_AGAIN = 120000 // ms: a stream still live, for its title and new games (the header, the bar)
const DETAILS_TRIES = 3
const DETAILS_AGAIN = 20000 // ms after a failed answer
// Muted parts closer than this count as one (on the bar, in its tip and for the skip button), even
// when the bit between still has its sound: 0.2% of the video's length (about a pixel on the bar),
// at least 10 s and at most 60 s. 1 h → 10 s, 5 h → 36 s, 10 h → 60 s.
const mutedGap = (length) => Math.min(60, Math.max(10, length * 0.002))

// ---- Muted parts --------------------------------------------------------------------------------
let mutedParts = []
let borrowedParts = [] // muted parts playing with another quality's sound (player.js, DONORS)
let savedParts = [] // muted parts playing with the sound saved on this PC (player.js, sound saved ahead)
const MUTED_COLOR = 'var(--text-red, #f0716b)' // on the bar and in its tip
const BORROWED_COLOR = 'var(--text-green, #7ccb8c)' // the same, for parts with another quality's sound
const SAVED_COLOR = 'var(--text-purple, #b590f2)' // and for parts with the sound saved on this PC
// Pieces close together as parts (mutedGap), never across one of walls (other parts or pieces). video_window.rs
// and the stand-in rename "-unmuted" pieces, so they all end in "-muted" by now (.ts in older
// videos, .mp4 in newer ones)
function partsOf(pieces, gap, walls = []) {
  const parts = []
  for (const piece of pieces) {
    if (!/-muted\.(ts|mp4)$/.test(piece.relurl ?? '')) continue
    const last = parts[parts.length - 1]
    const end = piece.start + piece.duration
    const walled = last && walls.some((wall) => wall.start >= last.end && wall.start < piece.start)
    if (last && !walled && piece.start - last.end <= gap) last.end = end
    else parts.push({ start: piece.start, end })
  }
  return parts
}
// pieces: silent ones; borrowed: those with another quality's sound; saved: those with the sound
// saved on this PC. One inside a muted part counts as muted, like a bit with its own sound there; a
// muted part cuts them in two, and borrowed and saved ones cut each other.
function noteMutedParts(pieces, length, borrowed = [], saved = []) {
  const gap = mutedGap(length || 0)
  mutedParts = partsOf(pieces, gap)
  const inMuted = (piece) => mutedParts.some((part) => piece.start >= part.start && piece.start < part.end)
  const heard = (list) => list.filter((piece) => !inMuted(piece))
  borrowedParts = partsOf(heard(borrowed), gap, [...mutedParts, ...heard(saved)])
  savedParts = partsOf(heard(saved), gap, [...mutedParts, ...heard(borrowed)])
  drawMarks()
  drawSkip()
}

const mutedHere = () => mutedParts.find((part) => video.currentTime >= part.start - 0.01 && video.currentTime < part.end - 0.25)
// "Skip muted part" at first; after SKIP_OFFER seconds watched in the part, a countdown to the
// sound instead (still skips when clicked). A jump starts the SKIP_OFFER over.
const SKIP_OFFER = 5 // seconds
let mutedSince = null // where the muted part was reached, in the video's seconds
function drawSkip() {
  const part = mutedHere()
  $('skip').hidden = !part
  if (!part) return void (mutedSince = null)
  mutedSince ??= video.currentTime
  const counting = video.currentTime - mutedSince >= SKIP_OFFER
  $('skip').classList.toggle('counting', counting)
  $('skip').title = counting ? labels.skipMuted : ''
  // Real time left: at 2x it comes twice as fast
  const left = Math.ceil((part.end - video.currentTime) / (video.playbackRate || 1))
  $('skip').textContent = counting ? (labels.soundBack || '{time}').replace('{time}', clock(left)) : labels.skipMuted
}
video.addEventListener('timeupdate', drawSkip)
video.addEventListener('ratechange', drawSkip)
video.addEventListener('seeking', () => {
  mutedSince = null
  drawSkip()
})
$('skip').onclick = () => {
  const part = mutedHere()
  if (part) jumpTo(part.end)
}

// ---- Game changes -------------------------------------------------------------------------------
let games = [] // { at: seconds, name, picture }, one per change: Twitch can list the same game twice in a row
let showGames = stored('player.gameChanges', 1) === 1
function noteGames(moments, videoGame) {
  const before = JSON.stringify(games)
  const list = moments
    .map(({ node }) => ({ at: node.positionMilliseconds / 1000, name: node.details?.game?.displayName, picture: node.details?.game?.boxArtURL }))
    .filter((game) => game.name && game.at >= 0)
    .sort((a, b) => a.at - b.at)
  games = list.filter((game, index) => index === 0 || game.name !== list[index - 1].name)
  // A stream with one game has no changes: only the video's own game is known
  if (!games.length && videoGame?.displayName) games = [{ at: 0, name: videoGame.displayName, picture: videoGame.boxArtURL }]
  drawMarks()
  // A live stream's list can change: the button's picture and the open list with it
  const changed = JSON.stringify(games) !== before
  if (changed) gameShown = -1
  drawGamesButton()
  if (changed && gamesOpen()) openGames()
}
// A stream with one game has nothing to tell
const gamesShown = () => showGames && games.length > 1
function gameAt(seconds) {
  if (!gamesShown()) return ''
  let name = ''
  for (const game of games) {
    if (game.at > seconds) break
    name = game.name
  }
  return name
}

// ---- Drawn on the bar (controls.js): muted parts in color, game changes as gaps ---------------------
function drawMarks() {
  setMarked([
    ...mutedParts.map((part) => ({ ...part, color: MUTED_COLOR, name: labels.mutedPart })),
    ...borrowedParts.map((part) => ({ ...part, color: BORROWED_COLOR, name: labels.borrowedPart })),
    ...savedParts.map((part) => ({ ...part, color: SAVED_COLOR, name: labels.savedPart })),
  ])
  setGaps(gamesShown() ? games.map((game) => game.at) : [])
}

// ---- The games button (right of the time, where YouTube's chapters button is) and its list: jump to where a game starts ------------
// Like Twitch's own player. Shown once Twitch has named a game, also when there's only one.
const GAMEPAD = '<svg viewBox="0 0 24 24"><path d="M6 11h4M8 9v4M15 12h.01M18 10h.01"/><path d="M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258-.007-.05-.011-.1-.017-.151A4 4 0 0 0 17.32 5z"/></svg>'
const gamesButton = document.createElement('button')
gamesButton.className = 'button'
gamesButton.id = 'games'
gamesButton.title = labels.games
gamesButton.hidden = true
$('live').after(gamesButton) // after the time and its "● LIVE" (controls.js)
let gameShown = -1 // the game the button shows (its index), so it's only drawn again when that changes
const gameIndexAt = (seconds) => {
  let found = 0
  games.forEach((game, index) => { if (game.at <= seconds) found = index })
  return found
}
// The box art, or the gamepad when Twitch has none (or it doesn't load)
function gamePicture(game) {
  const holder = document.createElement('span')
  holder.className = 'game-art'
  if (!game.picture) {
    holder.innerHTML = GAMEPAD
    return holder
  }
  const picture = document.createElement('img')
  picture.src = game.picture
  picture.alt = ''
  picture.onerror = () => { holder.innerHTML = GAMEPAD }
  holder.append(picture)
  return holder
}
function drawGamesButton() {
  gamesButton.hidden = !games.length
  if (!games.length) {
    setHeader({ game: '' })
    return closeGames()
  }
  const index = gameIndexAt(video.currentTime)
  // The full-screen header's game, at this moment (also with one game, and with the bar's game changes off)
  setHeader({ game: games[index].name })
  if (index === gameShown) return
  gameShown = index
  gamesButton.textContent = ''
  gamesButton.append(gamePicture(games[index]))
  if (gamesOpen()) drawPartsList()
}

// The list: the controls' shared one (controls.js), with the box art
const gamesOpen = () => partsOpen(gamesButton)
const closeGames = () => { if (gamesOpen()) closeParts() }
function openGames() {
  openParts({ button: gamesButton, title: labels.games, parts: games, picture: gamePicture })
}
gamesButton.onclick = () => (gamesOpen() ? closeGames() : openGames())
video.addEventListener('timeupdate', drawGamesButton)
video.addEventListener('seeking', drawGamesButton)

// ---- Preview pictures ---------------------------------------------------------------------------
// Twitch's own list: about 200 small pictures per video, on sheets of a few rows and columns.
// Twitch makes it once a stream is over: until then (or if it has none) previews.js makes its own.
let previews = null
let previewsKnown = false // Twitch answered (or couldn't): without its list, previews.js's own
let previewsAddress = null
// The picture at a moment, as controls.js shows it, with the stretch it stands for (the last one
// until the end)
function pictureAt(seconds) {
  if (!previews) return previewsKnown ? ownPictureAt(seconds) : null
  const { interval, count, cols, rows, width, height, images, folder } = previews
  const index = Math.min(Math.floor(seconds / interval), count - 1)
  const perSheet = cols * rows
  const name = images[Math.floor(index / perSheet)]
  if (!name) return null
  const spot = index % perSheet
  const from = index * interval
  const to = index === count - 1 ? Infinity : from + interval
  return { address: `${folder}/${encodeURIComponent(name)}`, width, height, cols, column: spot % cols, row: Math.floor(spot / cols), from, to }
}

async function askPreviews(url) {
  previewsAddress = url
  const place = new URL(url)
  const folder = `/v/${place.host}${place.pathname.slice(0, place.pathname.lastIndexOf('/'))}`
  const response = await fetch(`/v/${place.host}${place.pathname}`)
  // Not made yet (a stream still live answers 403) or none: not a hiccup to try again
  if (response.status === 403 || response.status === 404) return
  if (!response.ok) throw new Error(`Previews answered ${response.status}`)
  const list = await response.json()
  const best = list.find((one) => one.quality === 'high') || list[0]
  const usable = best && best.interval > 0 && best.count > 0 && best.cols > 0 && best.rows > 0 && best.width > 0 && best.height > 0 && Array.isArray(best.images)
  if (!usable) return
  previews = { ...best, folder }
  dropOwnPictures()
  // Every sheet ahead (about 4 of ~130 KB), the one under the playing time first, then outwards
  const playing = Math.floor(startHere() / best.interval / (best.cols * best.rows))
  const sheets = best.images.map((name, at) => ({ name, away: Math.abs(at - playing) })).sort((a, b) => a.away - b.away)
  controls.preloadSheets(sheets.map(({ name }) => `${folder}/${encodeURIComponent(name)}`))
  checkStart(list, folder).catch((error) => console.error(error))
}

// ---- The waiting screen at the start (startSkip.js) ---------------------------------------------
// Twitch's smallest pictures of the first 30 min (its "low" list: all on one sheet), then our own
// pictures to narrow it to ~10 s (previews.js). Once per video, when Twitch's list is there: a live
// stream gets it only after its end (no own pictures in the background, DECISIONS "VOD start skip").
let startChecked = false
const startSkip = data.startSkip || {} // this video's search: see skipShow (startSkip.js)
const startOpenedAt = Math.max(Number(params.get('t')) || 0, 0) // seconds
let startPictures = null // a promise of Twitch's small pictures of the first 30 min: [{ at, picture }]
const loadSheet = (address) => new Promise((done, failed) => {
  const image = new Image()
  image.onload = () => done(image)
  image.onerror = () => failed(new Error(`Sheet ${address} didn't load`))
  image.src = address
})
async function loadStartPictures(low, folder) {
  const perSheet = low.cols * low.rows
  const count = Math.min(low.count, Math.ceil((SKIP.within + SKIP.ahead) / low.interval) + 3)
  const sheets = new Map()
  const pictures = []
  for (let i = 0; i < count; i++) {
    const name = low.images[Math.floor(i / perSheet)]
    if (!name) break
    if (!sheets.has(name)) sheets.set(name, await loadSheet(`${folder}/${encodeURIComponent(name)}`))
    const spot = i % perSheet
    pictures.push({ at: i * low.interval, picture: skipPicture(sheets.get(name), (spot % low.cols) * low.width, Math.floor(spot / low.cols) * low.height, low.width, low.height) })
  }
  return pictures
}
const startHere = () => (video.duration ? video.currentTime : position)
async function checkStart(list, folder) {
  if (startChecked || startSkip.off) return
  startChecked = true
  const low = list.find((one) => one.quality === 'low') || list[0]
  if (!low?.interval || !Array.isArray(low.images)) return
  if (startHere() >= SKIP.within) return
  startPictures = loadStartPictures(low, folder)
  const looks = startSkip.looks || []
  const found = findWaiting(await startPictures, looks)
  if (!found || startHere() >= found.to) return
  const start = await refineStart(found, looks, ownSkipPicture)
  if (!skipWorthIt(start, startHere())) return
  // Twitch's first picture at or after it (the one before can still be the waiting screen)
  const shown = previews ? pictureAt(Math.min(Math.ceil(start / previews.interval), previews.count - 1) * previews.interval) : null
  skipShow(controls, videoId, startSkip, found, start, shown, startOpenedAt, startHere)
}
// The right-click menu's "Remember as waiting screen" (player.js): Twitch's pictures up to here,
// or without them yet, our own picture of this moment
function rememberStart() {
  const pictures = async () => {
    const listed = startPictures ? await startPictures.catch(() => []) : []
    if (listed.length) return listed
    const own = await ownSkipPicture(startHere())
    return own ? [own] : []
  }
  return skipRemember(controls, videoId, startSkip, labels, startHere(), live, pictures)
}

// The stream is over (player.js): Twitch makes its list in the next minutes
const PREVIEWS_AFTER_END = [30, 120, 300, 600] // seconds after the end
function streamOver() {
  for (const after of PREVIEWS_AFTER_END) {
    setTimeout(async () => {
      if (previews) return
      try {
        const url = previewsAddress || (await previewsAddressOf(await askTwitch(`query($id: ID!) { video(id: $id) { ${WHERE} } }`)))
        if (url) await askPreviews(url)
      } catch (error) {
        console.error(error)
      }
    }, after * 1000)
  }
}

// ---- Time of day and Go to (controls.js): the stream's start, from Twitch's answer ----------------
function noteStart(recordedAt) {
  const start = Date.parse(recordedAt)
  streamStart = Number.isNaN(start) ? null : start
  drawTime()
}

// ---- The tip above the bar (player.js places it) --------------------------------------------------
function fillTip(seconds) {
  if (!video.duration) return
  tipTime(seconds)
  showPicture(pictureAt(seconds))
  // Over a muted part (red on the bar) or one with another quality's sound (green): its name and
  // length, in its color
  const part = markedAt(seconds)
  tipLines(gameAt(seconds), part && { color: part.color, text: `${part.name} · ${clock(part.end - part.start)}` })
}

// ---- Its part of the player's menu (player.js, drawMenu): Progress bar and Picture, under Chat --
function timelineMenu({ panel }) {
  panel('progress', labels.barTitle, '', ({ row, title, drawing }) => {
    drawing(controls.drawnRow() || 'games')
    title(labels.barAlways)
    row(labels.gameChanges, showGames, () => {
      showGames = !showGames
      localStorage.setItem('player.gameChanges', showGames ? 1 : 0)
      drawMarks()
    }, labels.gameChangesDetail, 'games')
    row(labels.thinLine, controls.thinLineOn(), controls.toggleThinLine, labels.thinLineDetail, 'line')
    title(labels.barPointing)
    row(labels.previewStretch, controls.previewStretch(), controls.togglePreviewStretch, labels.previewStretchDetail, 'stretch')
    row(labels.tipLoaded, controls.tipLoadedOn(), controls.toggleTipLoaded, labels.tipLoadedDetail, 'loaded')
    row(labels.livePreviews, ownAhead, toggleOwnAhead, labels.livePreviewsDetail, 'ahead')
  }, 'progress')
  const places = [{ value: 'middle', text: labels.pictureMiddle }, { value: 'top', text: labels.pictureTop }, { value: 'bottom', text: labels.pictureBottom }]
  const placeName = () => places.find((one) => one.value === picturePlace).text
  panel('picture', labels.pictureTitle, placeName(), ({ title, choices, drawing, element }) => {
    const show = drawing(picturePlace)
    title(labels.pictureBlack)
    choices(places, picturePlace, (place) => {
      setPicturePlace(place)
      show(place)
      $('menu').querySelector('[data-panel="picture"] .menu-value span').textContent = placeName()
    }, (place) => show(place ?? picturePlace))
    const note = document.createElement('div')
    note.className = 'menu-note'
    note.textContent = labels.pictureNote
    element.append(note)
  }, 'picture')
}

// ---- Asking Twitch -------------------------------------------------------------------------------
let liveDetailsTimer = null // one at a time: a hiccup below asks all of this again
async function askDetails(tries) {
  try {
    const details = await askTwitch(DETAILS_QUERY) // a removed field is left out (player.js)
    if (!details) return knowPreviews()
    noteStart(details.recordedAt)
    noteGames(details.moments?.edges || [], details.game)
    noteHeader(details)
    clearTimeout(liveDetailsTimer)
    liveDetailsTimer = setTimeout(askLiveDetails, LIVE_AGAIN)
    const url = await previewsAddressOf(details)
    if (url) await askPreviews(url)
    knowPreviews()
  } catch (error) {
    console.error(error)
    if (tries > 1) setTimeout(() => askDetails(tries - 1), DETAILS_AGAIN)
    else knowPreviews()
  }
}
askDetails(DETAILS_TRIES)
// Twitch's list is there or not: without it, previews.js's pictures ahead may start
function knowPreviews() {
  previewsKnown = true
  ownNext()
}

// The header (controls.js): Twitch's title (a stream still live can change it), and its channel
// when the app didn't know it (a pasted link of a channel not followed)
function noteHeader(details) {
  const owner = details.owner
  setHeader({
    ...(details.title && { title: details.title }),
    ...(!data.header?.channel && owner?.displayName && { channel: owner.displayName }),
    ...(!data.header?.picture && owner?.profileImageURL && { picture: owner.profileImageURL }),
  })
}
// Every 2 minutes while still live; a failed answer just waits for the next time
async function askLiveDetails() {
  if (!live) return
  try {
    const details = await askTwitch(LIVE_QUERY)
    if (details) {
      noteGames(details.moments?.edges || [], details.game)
      noteHeader(details)
    }
  } catch (error) {
    console.error(error)
  }
  liveDetailsTimer = setTimeout(askLiveDetails, LIVE_AGAIN)
}
