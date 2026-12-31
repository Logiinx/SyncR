import { invoke } from './invoke'
import { listen } from '@tauri-apps/api/event'
import { Window } from '@tauri-apps/api/window'
import { animationsOn } from './animations'
import { currentZoom, grayColors, loadAppearance } from './appearance'
import { locale, t } from './i18n'
import { openLink } from './links'
import { read, write } from './localState'
import { addOrFindVideo, channelKey, followOfChannel, intoRewatch, leaveRewatch, loadFollowsNow, markOpened, setFollowStartSkip, setWatched, watchAgain, watchRewatch, watchWatched } from './video'
import { askNextPart, knownNextPart, knownVideo, PART_GAP } from './videoParts'
import { nextInPlaylist } from './videoPlaylists'
import { realPicture } from './videoPicture'
import type { Moment } from './quickCardSave'
import { findPov, povNames, sameMoment, startOf, type PovFound } from './videoPov'
import { nearlyDone, resumePosition, savePosition, videoClock } from './videoPositions'
import { shortTitle } from './videoShortTitle'
import { leaveQueue, queueOpened, queueStarted } from './videoQueue'
import { isPcApp } from './platform'
import { watchMoments } from './playerMoments'

// The video player window (desktop only; video_window.rs, open_video_player). In a browser, videos just
// open in a new tab.
export interface PlayableVideo {
  id: string
  platform: 'youtube' | 'twitch'
  title: string
  channelId: string
  url: string
  thumbnail?: string | null // shown by the player's ⏭ for the video that comes next
  channel?: string // its channel's name and picture, when the list knows them (the full-screen header)
  channelIcon?: string | null
  watched: boolean
  duration: number // 0 when unknown
  live?: boolean // a stream still live: its length grows
  music?: boolean // a music channel's: never marked as watched by itself (Music is cleared by hand)
  again?: boolean // one of Rewatch's: watched already, it's a new viewing (watchAgain)
}

// A video after the open one in the list it was opened from; playlistId: one of a playlist's
// (Started mixes them in), which then plays in that playlist
export interface UpNext {
  video: PlayableVideo
  playlistId?: string
}

// YouTube's names for its qualities, as its player wants them (video-watch.js)
export const YOUTUBE_QUALITIES = [
  ['auto', ''], // i18n-ok
  ['hd2160', '2160p'], // i18n-ok
  ['hd1440', '1440p'], // i18n-ok
  ['hd1080', '1080p'], // i18n-ok
  ['hd720', '720p'], // i18n-ok
  ['large', '480p'], // i18n-ok
] as const
// Each in its own language, so it can be found from any other one
export const SUBTITLE_LANGUAGES = [
  ['en', 'English'], // i18n-ok
  ['fr', 'Français'], // i18n-ok
  ['es', 'Español'], // i18n-ok
  ['de', 'Deutsch'], // i18n-ok
  ['it', 'Italiano'], // i18n-ok
  ['pt', 'Português'], // i18n-ok
  ['nl', 'Nederlands'], // i18n-ok
  ['ru', 'Русский'], // i18n-ok
  ['ja', '日本語'], // i18n-ok
  ['ko', '한국어'], // i18n-ok
  ['zh', '中文'], // i18n-ok
] as const

// Per device, like the rest of the Video tab
export interface PlayerSettings {
  alwaysOnTop: boolean
  watchedCloses: boolean // Watched on the bar also closes the window
  endCloses: boolean // the window closes when its video ends and no next one plays
  autoNext: 'off' | 'playlists' | 'always' // at its end, the next video plays: never, in a playlist, always
  watchedNearEnd: boolean // near its end, a video moves to Watched by itself
  quality: (typeof YOUTUBE_QUALITIES)[number][0]
  subtitleLanguage: (typeof SUBTITLE_LANGUAGES)[number][0]
  normalVolume: number | null // where a channel never changed starts (5 to 100); null until the first video played
  copiedLink: 'queue' | 'play' // a copied video (Ctrl+V in the tab, the global shortcut): added to the Queue or played at once
  black: boolean // the window's bar, its menu and the "can't play" screen in black (OLED screens)
  dimBar: boolean // the bar fades dark when the mouse is away (OLED screens' burn-in): video_window.rs, watch_mouse
  fitWindow: boolean // the window takes the video's shape, so no black bars (⋯ menu): video_window.rs, fit_video_window
  watchedSide: 'left' | 'right' // the bar's Watched button: after ⋯ (as it first was) or after the title
}
const KEY = 'syncr.videoPlayer'
export const loadPlayerSettings = (): PlayerSettings => ({
  alwaysOnTop: false,
  watchedCloses: false,
  endCloses: true,
  autoNext: 'playlists',
  watchedNearEnd: true,
  copiedLink: 'queue',
  black: false,
  dimBar: false,
  fitWindow: true,
  watchedSide: 'left',
  quality: 'hd1440',
  normalVolume: null,
  subtitleLanguage: locale().startsWith('fr') ? 'fr' : 'en',
  ...read<Partial<PlayerSettings>>(KEY, {}),
})
// Black with Settings → Video → Black player, or with the app's black background (Settings →
// Appearance → Background): the same look either way.
export const playerBlack = () => loadPlayerSettings().black || loadAppearance().background !== 'gray' // i18n-ok
export function savePlayerSettings(change: Partial<PlayerSettings>) {
  write(KEY, { ...loadPlayerSettings(), ...change })
}

// The YouTube channels with subtitles on, on this PC; the others have them off. Changed by the
// button in the player (video-watch.js).
const SUBTITLES_KEY = 'syncr.videoSubtitles'
const subtitlesOn = (video: PlayableVideo) => read<string[]>(SUBTITLES_KEY, []).includes(video.channelId)
function saveSubtitles(video: PlayableVideo, on: boolean) {
  const others = read<string[]>(SUBTITLES_KEY, []).filter((channel) => channel !== video.channelId)
  write(SUBTITLES_KEY, on ? [...others, video.channelId] : others)
}

// The compressor's choice per channel (Twitch and YouTube), on this PC: a channel never set gets
// Light; turned off, it keeps its strength for the A key. Changed in the player (controls.js).
// The volume switch: none, light, medium, strong. Saved on the old 1–7 switch: each step becomes
// the nearest of Light (1), Medium (3), Strong (6), which keep their sound; saved before it: light,
// medium, strong, the same names. Saved on the −3…+3 switch: its minus steps (bg1–bg3, a rumble
// cut) became none with noise level 1–3, which holds the same cut.
// Custom's numbers stay saved when another strength is picked, for the next time it's picked.
// voice: Clearer voices ticked, beside any strength. Saved before it: Peaks only became Custom
// 0 / −10, Voice became Medium with Clearer voices, Custom's own box became Clearer voices.
// noise: Remove background noise's level, 1–3 (RNNoise + a rumble cut), beside any strength too;
// saved as a ✓ before it had levels (true): level 3, the same sound.
// "Use on every channel" (COMPRESSOR_EVERY_KEY): while set, every channel uses that one choice
// instead of its own; each channel's own stays saved and comes back once it's unset.
const COMPRESSOR_KEY = 'syncr.videoCompressor'
const COMPRESSOR_EVERY_KEY = 'syncr.videoCompressorEvery'
const STRENGTHS = ['none', 'light', 'medium', 'strong', 'custom'] // i18n-ok
const OLD_MINUS: Record<string, number> = { bg1: 1, bg2: 2, bg3: 3 } // i18n-ok
const OLD_STRENGTHS: Record<string, string> = { 1: 'light', 2: 'light', 3: 'medium', 4: 'medium', 5: 'medium', 6: 'strong', 7: 'strong' } // i18n-ok
interface CustomCompressor {
  quiet: number // quiet talk up, 0 to 15 dB
  loud: number // loud parts down, 0 to 15 dB
}
interface CompressorChoice {
  on: boolean
  strength: string
  custom?: CustomCompressor
  voice?: true // Clearer voices
  noise?: number // Remove background noise's level, 1–3
}
// Saved before Clearer voices was a row of its own, and before the noise had levels
interface OldChoice extends Omit<CompressorChoice, 'noise'> {
  custom?: CustomCompressor & { voice?: boolean }
  noise?: number | boolean
}
const noiseLevel = (value: unknown) => (value === true ? 3 : Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 3 ? (value as number) : 0)
const customNumber = (value: unknown) => (Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 15 ? (value as number) : null)
function validCustom(custom: CustomCompressor | undefined): CustomCompressor | undefined {
  const quiet = customNumber(custom?.quiet)
  const loud = customNumber(custom?.loud)
  return quiet !== null && loud !== null ? { quiet, loud } : undefined
}
function cleanChoice(saved: OldChoice | undefined | null): CompressorChoice {
  if (!saved) return { on: true, strength: 'light' }
  let custom = validCustom(saved.custom)
  let strength = OLD_STRENGTHS[saved.strength] ?? saved.strength
  let voice = saved.voice === true || (strength === 'custom' && !!custom && saved.custom?.voice === true)
  if (strength === 'peaks') [strength, custom] = ['custom', { quiet: 0, loud: 10 }]
  if (strength === 'voice') [strength, voice] = ['medium', true]
  let noise = noiseLevel(saved.noise)
  if (OLD_MINUS[strength]) [strength, noise] = ['none', Math.max(noise, OLD_MINUS[strength])]
  if (!STRENGTHS.includes(strength) || (strength === 'custom' && !custom)) strength = 'light'
  return { on: saved.on === true, strength, ...(custom ? { custom } : {}), ...(voice ? { voice: true as const } : {}), ...(noise ? { noise } : {}) }
}
// For the player: the choice to use, plus while "every channel" is set (every) the channel's own
// (own), which the player goes back to when it's unset
function compressorData(video: PlayableVideo): (CompressorChoice & { every?: true; own?: CompressorChoice }) | null {
  if (!video.channelId) return null // nothing to remember it for: off
  const own = cleanChoice(read<Record<string, CompressorChoice>>(COMPRESSOR_KEY, {})[channelKey(video)])
  const every = read<CompressorChoice | null>(COMPRESSOR_EVERY_KEY, null)
  return every ? { ...cleanChoice(every), every: true, own } : own
}
// strength: a strength's name, or Custom with its numbers as "custom-7-9" (quiet, loud). voice:
// Clearer voices, noise: Remove background noise's level (0 = off). every: saved as every channel's choice; otherwise for this channel, and
// "every channel" unset.
function saveCompressor(video: PlayableVideo, on: boolean, strength: string, every: boolean, voice: boolean, noise: number) {
  if (!video.channelId) return
  const all = read<Record<string, CompressorChoice>>(COMPRESSOR_KEY, {})
  const key = channelKey(video)
  const before = every ? read<CompressorChoice | null>(COMPRESSOR_EVERY_KEY, null) : all[key]
  const given = /^custom-(\d+)-(\d+)$/.exec(strength)
  const custom = given ? validCustom({ quiet: Number(given[1]), loud: Number(given[2]) }) : validCustom(before?.custom ?? all[key]?.custom)
  if (given ? !custom : !STRENGTHS.includes(strength) || strength === 'custom') return
  const choice = { on, strength: given ? 'custom' : strength, ...(custom ? { custom } : {}), ...(voice ? { voice: true } : {}), ...(noiseLevel(noise) ? { noise: noiseLevel(noise) } : {}) }
  if (every) return write(COMPRESSOR_EVERY_KEY, choice)
  write(COMPRESSOR_EVERY_KEY, null)
  write(COMPRESSOR_KEY, { ...all, [key]: choice })
}

// The volume per channel (Twitch and YouTube), on this PC, 0 to 100: kept once changed in the player
// (controls.js). A channel never changed, or a video without one (a trailer), starts at the normal
// volume (Settings → Video), whatever played before it. Until there is one, the player's own volume
// becomes it, so nothing is suddenly louder than it was with one volume for all.
const VOLUMES_KEY = 'syncr.videoVolumes'
function volumeData(video: PlayableVideo | null) {
  const own = video?.channelId ? read<Record<string, number>>(VOLUMES_KEY, {})[channelKey(video)] : undefined
  return { level: own ?? loadPlayerSettings().normalVolume, kept: !!video?.channelId }
}
function saveVolume(video: PlayableVideo, level: number, normal: boolean) {
  if (!Number.isInteger(level) || level < 0 || level > 100) return
  if (normal) {
    // On the setting's own steps
    if (loadPlayerSettings().normalVolume === null) savePlayerSettings({ normalVolume: Math.max(Math.round(level / 5) * 5, 5) })
  } else if (video.channelId) write(VOLUMES_KEY, { ...read<Record<string, number>>(VOLUMES_KEY, {}), [channelKey(video)]: level })
}

// The speed per channel, the same way: kept once picked in the player's menu, Normal forgets it. A
// channel never changed, or a video without one (a trailer), starts at Normal, whatever played before
// it. live: a stream still live always starts at Normal; the player has the last word on that, as the
// list may say it for a while after the end, and tells nothing picked there.
const SPEEDS_KEY = 'syncr.videoSpeeds'
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2] // controls.js's
function speedData(video: PlayableVideo | null) {
  const own = video?.channelId ? read<Record<string, number>>(SPEEDS_KEY, {})[channelKey(video)] : undefined
  return { rate: own && SPEEDS.includes(own) ? own : 1, kept: !!video?.channelId, live: !!video?.live }
}
function saveSpeed(video: PlayableVideo, rate: number) {
  if (!SPEEDS.includes(rate) || !video.channelId) return
  const { [channelKey(video)]: _, ...others } = read<Record<string, number>>(SPEEDS_KEY, {})
  write(SPEEDS_KEY, rate === 1 ? others : { ...others, [channelKey(video)]: rate })
}

const BAR_HEIGHT = 36

// The ways to open a video, tried in this order. YouTube: the last one is our message with an
// Open in browser button (the full YouTube page isn't one: it has ads and a long wait as long as
// the window has no extensions). The two sites use YouTube's same player page, so they only help
// when YouTube turns down how we open it, and they see what's watched. Twitch: our own player
// (src-tauri/player), then Twitch's page.
const YOUTUBE_WAYS = ['own', 'yout-ube.com', 'muitube.com', 'stopped'] as const // i18n-ok
const TWITCH_WAYS = ['own', 'twitch.tv'] as const // i18n-ok
type Way = (typeof YOUTUBE_WAYS)[number] | (typeof TWITCH_WAYS)[number]
const OTHER_SITES: Way[] = ['yout-ube.com', 'muitube.com', 'twitch.tv'] // i18n-ok

// Which way worked for a video, on this PC. Only the other sites: our own way is the default, and
// after a stop it's tried again, as the video may be back by then.
const WAYS_KEY = 'syncr.videoWays'
const KEPT_WAYS = 200
function rememberedWay(video: PlayableVideo): Way {
  return read<Record<string, Way>>(WAYS_KEY, {})[video.id] || 'own'
}
function rememberWay(video: PlayableVideo, way: Way) {
  const ways = read<Record<string, Way>>(WAYS_KEY, {})
  delete ways[video.id] // also puts it back as the newest
  if (OTHER_SITES.includes(way)) ways[video.id] = way
  write(WAYS_KEY, Object.fromEntries(Object.entries(ways).slice(-KEPT_WAYS)))
}

// Our Twitch player giving up once can be a passing problem: Twitch's page is only remembered for a
// video when it gives up twice in a row. Playing in between, or picking a way by hand, starts the count over.
const FAILS_KEY = 'syncr.twitchFails'
function failedTwice(video: PlayableVideo) {
  const fails = read<Record<string, number>>(FAILS_KEY, {})
  const twice = (fails[video.id] ?? 0) >= 1
  delete fails[video.id] // also puts it back as the newest
  if (!twice) fails[video.id] = 1
  write(FAILS_KEY, Object.fromEntries(Object.entries(fails).slice(-KEPT_WAYS)))
  return twice
}
function forgetFails(video: PlayableVideo) {
  const fails = read<Record<string, number>>(FAILS_KEY, {})
  if (!(video.id in fails)) return
  delete fails[video.id]
  write(FAILS_KEY, fails)
}

// The bar, its menu and the "can't play" screen: black with playerBlack. The player
// controls over the video keep their own colors.
function windowColors(names: string[]) {
  const colors = grayColors(names)
  if (!playerBlack()) return colors
  const black = grayColors(['--oled', '--oled-raised'])
  if (colors['--bg']) colors['--bg'] = black['--oled']
  if (colors['--bg-raised']) colors['--bg-raised'] = black['--oled-raised']
  return colors
}

// What our own players' controls show (src-tauri/player/controls.js), on Twitch and YouTube. Like
// the bar, their pages have their own storage and no access to the app's translations or colors.
function controlsData() {
  return {
    next: shownNext, // what the ⏭ button plays (controls.js), or null: grayed
    locale: locale(),
    zoom: currentZoom(),
    animations: animationsOn(),
    colors: grayColors(['--bg', '--bg-sunken', '--border', '--hover', '--text', '--text-dim', '--text-blue', '--link', '--border-strong', '--text-orange', '--text-red', '--text-green', '--text-purple', '--accent']),
    labels: {
      play: t('Play video'),
      pause: t('Pause'),
      back: t('Back {seconds} s', { seconds: 5 }),
      forward: t('Forward {seconds} s', { seconds: 5 }),
      mute: t('Mute'),
      unmute: t('Unmute'),
      volume: t('Volume'),
      settings: t('Settings'),
      quality: t('Quality'),
      speed: t('Speed'),
      normal: t('Normal'),
      // ⚙️ → Sound (was "Compressor"): the Original sound row, the Even out volume switch (the
      // compressor) with Custom, the Remove background noise switch, then the ✓ rows
      compressor: t('Sound|player'),
      // Beside "Even out volume", to read the numbers under each choice
      compressorScale: t('10 dB ≈ twice as loud or quiet'),
      compressorOriginal: t('Original sound'),
      compressorAsIs: t('Nothing changed: the sound as it is'),
      compressorVolume: t('Even out volume'),
      // Under the volume switch: the numbers ({quiet}, {loud}: "+4", "−10"), then when to use it
      // (each short enough for one row); while nothing is ticked or hovered: untouched
      compressorDetail: t('Quiet talk {quiet} dB · loud parts {loud} dB'),
      compressorUntouched: t('Original, untouched sound'),
      compressorNone: t('Volume left as it is'),
      compressorAdvice: {
        none: t('Clearer voices and noise removal still apply'),
        light: t('Barely noticeable: fine for any video'),
        medium: t('Most streams: talk with some shouting'),
        strong: t('Very uneven sound · more background noise'),
        custom: t('Your own levels, set with the sliders'),
      },
      // Custom's second row when its numbers make normal talk louder ({talk}: "+7")
      compressorTalk: t('Your own levels · normal talk {talk} dB'),
      compressorQuietUp: t('Quiet talk up'),
      compressorLoudDown: t('Loud parts down'),
      compressorDb: t('{value} dB'),
      // The noise switch's lines ({db}: "−14"); on a page that refuses the noise remover
      // (YouTube) only the rumble cut ({hz}: "250") is left
      compressorNoise: t('Remove background noise'),
      compressorNoiseNone: t('Background noise left as it is'),
      compressorNoiseNumbers: t('Noise between words {db} dB'),
      compressorRumble: t('Deep rumble cut below {hz} Hz only'),
      compressorNoiseFailed: t('The noise remover can’t run on this page'),
      compressorNoiseAdvice: {
        none: t('Pick a level for noisy streams'),
        light: t('Light hum, fans or a busy room'),
        medium: t('Engine, traffic or steady wind'),
        strong: t('Strong wind · may sound underwater'),
      },
      compressorClearer: t('Clearer voices'),
      compressorClearerDetail: t('Less bass and hum, voices brought forward'),
      compressorClearerOff: t('Original sound: nothing is changed'),
      // "Settings for": where the choices above are kept; two lines under it for each ({name}: the channel's)
      compressorFor: t('Settings for'),
      compressorThisVideo: t('This video'),
      compressorThisChannel: t('This channel'),
      compressorEveryChannel: t('Every channel'),
      compressorForVideo: [t('Only until this video closes'), t('Nothing is saved')],
      compressorForChannel: [t('Saved for {name}'), t('Each channel keeps its own')],
      compressorForEvery: [t('One choice for all channels'), t('Pick {name} to get its own back')],
      // ⚙️ row's value ({level}: "Medium") and the A key's flash
      compressorWithNoise: t('{level} + noise'),
      compressorNoiseOnly: t('Noise only'),
      compressorOriginalShort: t('Original|sound'),
      compressorLevel: t('Sound: {level}'),
      compressorLessNoise: t('less noise: {level}'),
      // The names in both switches' cells (Off = none), then Custom beside the volume switch
      strengths: { none: t('Off|compressor'), light: t('Light|compressor'), medium: t('Medium|compressor'), strong: t('Strong|compressor'), custom: t('Custom|compressor') },
      off: t('Off|compressor'),
      menuBack: t('Back'),
      auto: t('Auto'),
      fullscreen: t('Full screen'),
      exitFullscreen: t('Exit full screen'),
      subtitles: t('Subtitles'),
      subtitlesShow: t('Show subtitles'),
      subtitlesHide: t('Hide subtitles'),
      noSubtitles: t('No subtitles for this video'),
      subtitlesOff: t('Off|subtitles'),
      autoGenerated: t('{language} (auto-generated)'),
      fps: t('{n} fps'),
      translated: t('{language} (translated)'),
      subtitleSize: t('Size|subtitles'),
      smaller: t('Smaller'),
      bigger: t('Bigger'),
      keepCentered: t('Keep centered'),
      resetPosition: t('Reset position'),
      chapters: t('Chapters'),
      // A click on the time (controls.js); the time of day only where the start is known
      goTo: t('Go to a time'),
      goToHint: t('A place in the video, like 1:23:45, then Enter'),
      goToHintDay: t('A time of day like 21:30, or a place in the video like 1:23:45, then Enter'),
      goToWrong: t('That time isn’t in this video'),
      copyLink: t('Copy link'),
      copyLinkAt: t('Copy link at {time}'),
      noteAt: t('Note at {time}…'),
      moments: t('Moments|video'), // the ones already saved (playerMoments.ts)
      loadedUntil: t('Loaded until {end}'),
      linkCopied: t('Link copied'),
      linkNotCopied: t('Couldn’t copy the link'),
      dragSubtitles: t('Drag the subtitles to move them'),
      stoppedLoading: t('The video stopped loading'),
      retry: t('Try again'),
      nextUp: t('Next|video'),
      noNext: t('No next video'),
      startSkip: t('Skip the waiting screen'),
      startBack: t('Back to the waiting screen'),
      rememberStart: t('Remember as waiting screen'),
      startRemembered: t('Waiting screen remembered'),
      rememberFollowed: t('Only for followed channels'),
      rememberMusic: t('Not for music videos'),
      rememberLive: t('Not while it’s live'),
      // "● LIVE ~2 s" after the time while a stream is still live; its tooltips behind and at live (controls.js)
      live: t('LIVE'),
      backToLive: t('Back to live'),
      liveDelay: t('About {delay} behind the stream. A delay added by the streamer isn’t counted.'),
      jumpBack: t('Back to where you were'), // the button after a far jump (controls.js)
      liveBadge: t('Live'), // on the full-screen header's picture
      rememberLate: t('Only in the first 30 minutes'),
      rememberNoPicturesYet: t('No preview pictures from YouTube yet'), // a past live, for some hours (video-watch.js)
      rememberNoPictures: t('No preview pictures for this video'),
      close: t('Close'),
      // ⚙️ → Keyboard shortcuts (controls.js)
      shortcuts: t('Keyboard shortcuts'),
      keyboard: t('Keyboard'),
      mouse: t('Mouse'),
      keySpace: t('Space|key'),
      keyShift: t('Shift|key'),
      keyEscape: t('Esc|key'),
      keyBackspace: t('Backspace|key'),
      wheel: t('Wheel|mouse'),
      wheelOnBar: t('On the bar: −{seconds} s or +{seconds} s', { seconds: 10 }), // WHEEL_JUMP in controls.js
      doubleClick: t('Double-click'),
      playPause: t('Play or pause'),
      muteToggle: t('Mute or unmute'),
      nextVideo: t('Next video'),
      jumpTenths: t('Jump to 0%–90% of the video'),
      closeMenu: t('Close the menu'),
      // ⚙️ → Progress bar: Twitch's Game changes (timeline.js), YouTube's Most replayed (video-watch.js),
      // both players' Preview stretch (controls.js, drawStretch) and Thin line, Twitch's Live previews ahead (previews.js)
      barTitle: t('Progress bar'),
      barAlways: t('On the bar'),
      barPointing: t('When you point at the bar'),
      drawnGame: t('Name of the game'), // in the small drawing (controls.js, sketch)
      mostReplayed: t('Most replayed parts'),
      mostReplayedDetail: t('A curve above the bar, higher where people rewatch'),
      thinLine: t('Keep a thin line'),
      thinLineDetail: t('Shows the progress when the controls hide. On a live, only if you’re behind'),
      previewStretch: t('Mark what the preview covers'),
      previewStretchDetail: t('A white band on the bar, from its start to its end'),
      tipLoaded: t('Show where loading ends'),
      tipLoadedDetail: t('Its time, when you point at the loaded part'),
      livePreviews: t('Prepare live previews'),
      livePreviewsDetail: t('Ready with no wait during a live, uses about 3 MB'),
      // SponsorBlock's categories, named in the tip over the bar
      sponsorParts: {
        sponsor: t('Sponsor'),
        selfpromo: t('Self-promotion'),
        interaction: t('Interaction reminder'),
        intro: t('Intro'),
        outro: t('End credits'),
        preview: t('Preview or recap'),
        music_offtopic: t('Non-music part'),
        filler: t('Tangent'),
      },
    },
  }
}

// The waiting screen's search at the start (src-tauri/player/startSkip.js, skipShow): off for music
// videos (DECISIONS.md "VOD start skip"); its channel's switch and learned look, if followed
function startSkipData(video: PlayableVideo) {
  const follow = followOfChannel(video)
  return { off: Boolean(video.music || follow?.music), followed: !!follow, auto: !!follow?.autoSkip, looks: follow?.startLooks ?? [] }
}

// The players' header in full screen (controls.js): the follow's name and picture, or what the
// list knows. The Twitch player asks Twitch for what's missing, YouTube's page uses its own.
function headerData(video: PlayableVideo) {
  const follow = followOfChannel(video)
  return { channel: follow?.name ?? video.channel ?? '', picture: follow?.icon ?? video.channelIcon ?? null, title: video.title }
}

function twitchPlayerAddress(video: PlayableVideo) {
  const shared = controlsData()
  const data = {
    ...shared,
    startSkip: startSkipData(video),
    header: headerData(video),
    compressor: compressorData(video),
    volume: volumeData(video),
    speed: speedData(video),
    labels: {
      ...shared.labels,
      skipMuted: t('Skip muted part'),
      // In the bar's tip over a muted part, before its length ("Muted part · 3:30")
      mutedPart: t('Muted part'),
      // The same for a muted part playing with the sound of another quality's copy (green)
      borrowedPart: t('Sound from another quality'),
      // ... and with the sound the app saved ahead on this PC (purple)
      savedPart: t('Sound saved on this PC'),
      soundBack: t('Sound back in {time}'),
      gameChanges: t('Game changes'),
      gameChangesDetail: t('A gap where the game changes, its name in the preview'),
      // ⚙️ → Picture (timeline.js)
      pictureTitle: t('Picture|player'),
      pictureBlack: t('When there are black bars'),
      pictureNote: t('Where the picture sits in the window'),
      pictureMiddle: t('Middle|picture'),
      pictureTop: t('Top|picture'),
      pictureBottom: t('Bottom|picture'),
      games: t('Games'),
      chatShow: t('Show chat'),
      chatHide: t('Hide chat'),
      chatNoRoom: t('Chat can’t show here'),
      chatLoading: t('Loading chat…'),
      chatEmpty: t('No chat messages here'),
      chatFailed: t('Couldn’t load the chat, trying again…'),
      chatLatest: t('Back to latest'),
      // The ⚙️ menu's last line: where the picture comes from, and the sound of muted parts
      infoOriginal: t('original|video source'),
      infoCopy: t('Twitch copy'),
      infoMuted: t('muted parts'),
      infoUncut: t('original sound|muted parts'),
      infoBorrowed: t('sound from another quality|muted parts'),
      infoSaved: t('saved sound|muted parts'),
      // Why the pieces played muted ({why} = the counts below, joined by commas, each with Twitch's
      // answers in brackets). Pairs: [one, more]
      infoMutedWhy: t('muted parts: {why}'),
      mutedRefused: [t('{n} refused|one muted piece'), t('{n} refused|muted pieces')],
      mutedSlow: [t('{n} too slow|one muted piece'), t('{n} too slow|muted pieces')],
      mutedTimeout: t('timeout|no answer in time'),
      chatLook: t('Look|chat'),
      chatMessages: t('Messages|chat'),
      chatTitle: t('Chat'),
      chatHideBots: t('Hide bots and !commands'),
      chatHideBotsDetail: t('Known bots, plus the names you add below'),
      chatBotNames: t('More bot names, separated by spaces'),
      chatTimes: t('Message times'),
      chatTimesDetail: t('The moment in the video each message was sent'),
      chatEmotes: t('Moving emotes'),
      chatEmotesMove: { always: t('Always|moving emotes'), 'in-use': t('Player in use'), never: t('Never|moving emotes') },
      chatEmotesDetail: {
        always: t('Also while you use another window'),
        'in-use': t('Still while you use another window, like a game'),
        never: t('Always still, the lightest for the PC'),
      },
      chatBlack: t('Black background|chat'),
      chatBlackDetail: t('Pure black behind the messages, not dark gray'),
      chatSoft: t('Softer text|chat'),
      chatSoftDetail: t('Grayer text, easier on the eyes'),
      chatTiming: t('Timing|chat'),
      chatTimingHint: t('Chat behind the video? Click +. Kept for this channel.'),
      chatLaterSide: t('Later|chat timing'),
      chatEarlierSide: t('Earlier|chat timing'),
      chatSecondsEarlier: t('{n} s earlier|chat timing'),
      chatSecondsLater: t('{n} s later|chat timing'),
      chatInSync: t('In sync|chat timing'),
      chatBackInSync: t('Back in sync|chat timing'),
      chatEarlier: t('Chat {n} s earlier'),
      chatLater: t('Chat {n} s later'),
      chatWindowTitle: t('In the window'),
      chatBeside: t('Beside|chat in the window'),
      chatOver: t('Over the video'),
      chatSideRight: t('Right|chat side'),
      chatSideLeft: t('Left|chat side'),
      chatFullTitle: t('In full screen'),
      chatFullWindowTitle: t('In full screen and in the window'),
      chatRight: t('Full height, right'),
      chatLeft: t('Full height, left'),
      chatTopRight: t('Top right corner'),
      chatTopLeft: t('Top left corner'),
      chatBottomRight: t('Bottom right corner'),
      chatBottomLeft: t('Bottom left corner'),
      chatCustom: t('Custom: drag the chat’s top or edges'),
    },
  }
  const id = encodeURIComponent(video.id.slice('twitch-'.length))
  const start = startAt(video)
  return `https://syncr-video.localhost/player.html?video=${id}${start ? `&t=${start}` : ''}&data=${encodeURIComponent(JSON.stringify(data))}`
}

// YouTube: its player-only page, where the wait it puts before a video when ads are blocked
// doesn't happen. video-forward.html opens it: that page refuses to play without knowing the
// address it was opened from.
function playerAddress(video: PlayableVideo, way: Way) {
  const start = startAt(video)
  if (video.platform === 'twitch') {
    if (way === 'own') return twitchPlayerAddress(video)
    if (!start) return video.url
    const url = new URL(video.url)
    url.searchParams.set('t', `${Math.floor(start / 3600)}h${Math.floor((start % 3600) / 60)}m${start % 60}s`)
    return url.href
  }
  const id = encodeURIComponent(video.id.slice('youtube-'.length))
  if (way === 'yout-ube.com') return `https://www.yout-ube.com/watch?v=${id}${start ? `&t=${start}` : ''}`
  if (way === 'muitube.com') return `https://www.muitube.com/watch?v=${id}` // ignores any start time
  if (way === 'own') {
    const { quality, subtitleLanguage } = loadPlayerSettings()
    return `video-forward.html?v=${id}${start ? `&start=${start}` : ''}&quality=${quality}&subtitles=${subtitlesOn(video) ? 1 : 0}&language=${subtitleLanguage}&data=${encodeURIComponent(JSON.stringify({ ...controlsData(), startSkip: startSkipData(video), header: headerData(video), compressor: compressorData(video), volume: volumeData(video), speed: speedData(video) }))}`
  }
  const data = {
    message: t('This video can’t play in the player window'),
    browser: t('Open in browser'),
    zoom: currentZoom(),
    colors: windowColors(['--bg', '--text', '--accent']),
  }
  return `video-stopped.html?data=${encodeURIComponent(JSON.stringify(data))}`
}

// A game's trailer in our player (TrailerPlayer.tsx): the same page, from the start, no ⏭, no
// waiting screen, no "Note at…", subtitles off (they're one click away), at the normal volume and speed
export function trailerAddress(youtubeId: string) {
  const { quality, subtitleLanguage } = loadPlayerSettings()
  const shared = controlsData()
  const data = { ...shared, labels: { ...shared.labels, noteAt: '' }, next: null, startSkip: { off: true, followed: false, auto: false, looks: [] }, volume: volumeData(null), speed: speedData(null) }
  return `video-forward.html?v=${encodeURIComponent(youtubeId)}&quality=${quality}&subtitles=0&language=${subtitleLanguage}&data=${encodeURIComponent(JSON.stringify(data))}`
}

const viaText = (way: Way) => (OTHER_SITES.includes(way) ? t('via {site}', { site: way }) : '')

// The time in a pasted link (?t=), for that video's opening only: it wins over where you stopped
let linkStart: { videoId: string; t: number } | null = null
// Where the open video is now (its reports): opened another way, it goes on from there, not from
// the link's time or the start
let playedTo: { videoId: string; t: number } | null = null

// A video marked as Watched starts from the beginning. A YouTube stream still live joins where it
// is now (user, 2026-11-30): no time given. The list may say live for a while after its end: a place
// is only kept once it's over, so having one says so. Seconds, or 0.
function startAt(video: PlayableVideo) {
  if (playedTo?.videoId === video.id) return playedTo.t
  if (video.live && video.platform === 'youtube' && !resumePosition(video.id)) return 0
  if (linkStart?.videoId === video.id) return linkStart.t
  return video.watched ? 0 : Math.floor(resumePosition(video.id)?.t ?? 0)
}

// Where it continues, on the bar. muitube.com is the one way that can't be told where to start.
function noteFor(video: PlayableVideo, way: Way) {
  const start = startAt(video)
  if (!start || way === 'stopped') return { note: '', noteStays: false } // i18n-ok
  if (way === 'muitube.com') return { note: t('You can resume by jumping to {time}', { time: videoClock(start) }), noteStays: true } // i18n-ok
  return { note: t('Resumed at {time}', { time: videoClock(start) }), noteStays: false }
}

// What the bar shows (public/video-bar.html): it has its own storage and no access to the app's
// translations or colors, so it gets them in its address.
function barData(video: PlayableVideo, way: Way) {
  const colors = windowColors(['--bg', '--bg-raised', '--border', '--hover', '--text', '--text-dim', '--text-red', '--text-green', '--text-blue', '--accent', '--error', '--video-rewatch'])
  const data = {
    title: video.title,
    live: !!video.live, // the badge before the title
    via: viaText(way),
    ...noteFor(video, way),
    watched: video.watched,
    onTop: loadPlayerSettings().alwaysOnTop,
    zoom: currentZoom(),
    colors,
    black: playerBlack(),
    allBlack: loadAppearance().background === 'all-black', // i18n-ok
    dim: loadPlayerSettings().dimBar,
    fit: loadPlayerSettings().fitWindow,
    watchedSide: loadPlayerSettings().watchedSide,
    animations: animationsOn(),
    labels: {
      live: t('Live'),
      watched: t('Watched'),
      watch: t('Mark as watched'),
      unwatch: t('Back to To watch'),
      onTop: t('Always on top'),
      nextScreen: t('Move to the other screen'),
      screenRight: t('Move to the screen on the right'),
      screenLeft: t('Move to the screen on the left'),
      screenUp: t('Move to the screen above'),
      screenDown: t('Move to the screen below'),
      more: t('More'),
      // Its menu (video-menu.html) gets the same address
      groupVideo: t('Video'),
      groupWindow: t('Window'),
      groupExtensions: t('Extensions'),
      toRewatch: t('Add to Rewatch'),
      fromRewatch: t('Remove from Rewatch'),
      browser: t('Open in browser'),
      anotherWay: t('Try another way'),
      fitWindow: t('Fit the window to the video'),
      // Another streamer's POV (videoPov.ts)
      otherPov: t('Other POV…'),
      twitchName: t('Twitch name'),
      enterToLook: t('Enter to look up · same moment'),
      povLooking: t('Looking for their VOD…'),
      // Window places (video_places.rs): "{n}" filled in by the menu
      place: t('Place {n}'),
      savePlace: t('Save this place…'),
      placeName: t('Name (optional)'),
      enterToSave: t('Enter to save'),
      placesFull: t('All 5 places are used: delete one first'),
      screenGone: t('Its screen isn’t connected'),
      rename: t('Rename'),
      saveHere: t('Save the window’s place here'),
      delete: t('Delete'),
      minimize: t('Minimize'),
      maximize: t('Maximize'),
      restore: t('Restore'),
      close: t('Close'),
    },
  }
  return encodeURIComponent(JSON.stringify(data))
}

let current: PlayableVideo | null = null
let currentWay: Way = 'own'
// Clicks one after the other, so two quick ones can't both create the window
let queue = Promise.resolve()
let stopWatching = () => {}
let watchedNow = false // the open video's Watched mark
let undone = false // taken out of Watched during this viewing: it stays out
// The Queue during this viewing (videoQueue.ts): opened by hand, it goes first; by ⏭ or one after
// another, it joins at the top only when not in it yet (user, 2026-11-22). queuedNow: done.
let byHand = false
let queuedNow = false
// A live stream: its end isn't the end (never Watched by itself, the window stays). Our players say
// when it's over, as the list may say live for up to a check after, and when it's live after all.
let liveNow = false
let sawLive = false // the page open now has said it's live
let playlist: string | null = null // the playlist it plays in: its next one comes from there
// Outside a playlist: the videos after it in the list it was opened from, as they were then
let upNext: UpNext[] = []
let endSeen = false // its end was handled: more reports of it can come (gone back since: its next end counts)
const BACK_FROM_END = 5 // seconds before the end
// What the player's ⏭ shows for the open video: the one after it (title and picture), or null
type ShownNext = { title: string; thumbnail: string | null } | null
let shownNext: ShownNext = null
// A Twitch stream's next part (videoParts.ts), once found: ⏭ and its end play it, whatever the
// setting (user). The search runs once per viewing; lastLength: the page's, which grows while live.
let partNext: PlayableVideo | null = null
let partSearch: Promise<'found' | 'none' | 'closed'> | null = null
let lastLength = 0
// Not from the page of a video that was just replaced
let reportsFrom = 0
const REPORTS_AFTER = 3000 // ms

// Notes shown on the bar with the opening's while they last: our own Twitch player's (player.js, its
// code as key) and the ⋯ menu's Rewatch line. A new one takes the place of the last with its key.
const BAR_NOTE_FOR = 6000 // ms, as in video-bar.html
let barNotes: { key: string; text: string; at: number }[] = []
let wayShownAt = 0
function newWayShown() {
  barNotes = []
  wayShownAt = Date.now()
}
function noteOnBar(video: PlayableVideo, key: string, text: string) {
  const now = Date.now()
  barNotes = [...barNotes.filter((one) => one.key !== key), { key, text, at: now }]
  const opening = now - wayShownAt < BAR_NOTE_FOR ? noteFor(video, currentWay).note : ''
  const note = [opening, ...barNotes.filter((one) => now - one.at < BAR_NOTE_FOR).map((one) => one.text)].filter(Boolean).join(' · ')
  void invoke('video_player_note', { via: viaText(currentWay), note }).catch((error) => console.error('Video player failed', error))
}

// remember: false for this opening only
function changeWay(video: PlayableVideo, way: Way, remember = true) {
  queue = queue
    .then(async () => {
      if (current !== video) return // another video was opened in the meantime
      currentWay = way
      if (remember) rememberWay(video, way)
      sawLive = false // a new page
      newWayShown()
      await invoke<void>('video_player_way', { address: playerAddress(video, way), via: viaText(way), ...noteFor(video, way) })
    })
    .catch((error) => console.error('Video player failed', error))
}

// The next way, and from the last one back to the first
function nextWay(video: PlayableVideo, way: Way): Way {
  const ways: readonly Way[] = video.platform === 'twitch' ? TWITCH_WAYS : YOUTUBE_WAYS
  return ways[(ways.indexOf(way) + 1) % ways.length]
}

// ---- "Add to Rewatch" in the ⋯ menu (user, 2026-12-31, mockup video-rewatch.html 4B) ----
let inRewatch: boolean | null | undefined // the open video's. null: it can't go there, no line; undefined: not read yet
let stopRewatch = () => {}
// Put in during this viewing: taking it out again undoes that, as there's no Undo message here (it
// goes back in its folder)
let rewatchBack: (() => Promise<void>) | null = null
let rewatchBusy = false

function followRewatch(video: PlayableVideo) {
  stopRewatch()
  inRewatch = undefined
  rewatchBack = null
  stopRewatch = watchRewatch(video, (inside) => {
    if (inside === inRewatch) return
    if (inRewatch && !inside) rewatchBack = null // taken out, from here or from the list
    inRewatch = inside
    void invoke('video_menu_rewatch', { inside }).catch((error) => console.error('Video menu failed', error))
  })
}

async function setRewatch(video: PlayableVideo, on: boolean) {
  if (rewatchBusy || typeof inRewatch !== 'boolean' || on === inRewatch) return // i18n-ok
  rewatchBusy = true
  let text: string
  try {
    if (on) {
      const back = await intoRewatch(video)
      if (current === video) rewatchBack = back
      text = t('Added to Rewatch')
    } else if (rewatchBack) {
      await rewatchBack()
      text = t('Removed from Rewatch')
    } else {
      text = t('Moved to {name}', { name: (await leaveRewatch(video)) ? t('Watched|list') : t('To sort') })
    }
  } catch (error) {
    console.error('Rewatch from the player failed', error)
    text = error instanceof Error ? error.message : String(error)
  } finally {
    rewatchBusy = false
  }
  if (current === video) noteOnBar(video, 'rewatch', text) // i18n-ok
}

// ---- Another streamer's POV (videoPov.ts, the ⋯ menu's row) ----
// Twitch only (also a stream still live, watched behind its live point)
function tellMenuPov(video: PlayableVideo, change: { problem?: string; reset?: boolean } = {}, close = false) {
  const state = video.platform === 'twitch' ? { names: povNames(), ...change } : null
  void invoke('video_menu_pov', { state, close }).catch((error) => console.error('Video menu failed', error))
}

// A POV playing (user, 2026-12-05): the video it was looked up from, to go back to (the first one,
// even after a 3rd POV), with its list. povStart: when the POV started (ms), for the same moment.
// It leaves no traces: not in To watch or the Queue, never Watched by itself, no part after it.
// Its position is still kept (user, 2026-12-05), like any video's.
// undone, queuedNow: as they were for it.
let povFrom: { video: PlayableVideo; start: number; playlist: string | null; upNext: UpNext[]; byHand: boolean; undone: boolean; queuedNow: boolean } | null = null
let povStart = 0
let povTurn = 0 // the last look-up: an earlier one still running doesn't count anymore

// Where the open video is now (seconds)
const playingAt = (video: PlayableVideo) => (playedTo?.videoId === video.id ? playedTo.t : startAt(video))

// Their past stream at the moment reached in the open video
async function lookPov(video: PlayableVideo, typed: string) {
  const turn = ++povTurn
  const problem = (text: string) => current === video && turn === povTurn && tellMenuPov(video, { problem: text })
  try {
    const start = povFrom ? povStart : await startOf(video)
    const answer = start === null ? ({ problem: 'gone' } as const) : await findPov(typed, video.id, start + playingAt(video) * 1000)
    if (current !== video || turn !== povTurn) return // another video opened, or another name looked up, in the meantime
    if ('video' in answer) {
      tellMenuPov(video, { reset: true }, true)
      // The first streamer's name again: the way back
      if (povFrom?.video.id === answer.video.id) backFromPov()
      else if (start !== null) playPov(video, start, answer)
      return
    }
    if (answer.problem === 'not-a-name') problem(t('That isn’t a Twitch name'))
    else if (answer.problem === 'no-channel') problem(t('No Twitch channel with that name'))
    else if (answer.problem === 'same') problem(t('That’s the video already playing'))
    else if (answer.problem === 'gone') problem(t('Twitch no longer has this video, so its moment is unknown'))
    else problem(t('{name} wasn’t live then, or that VOD is gone', { name: answer.name ?? typed }))
  } catch (error) {
    problem(t('Couldn’t look it up: {error}', { error: error instanceof Error ? error.message : String(error) }))
  }
}

// The POV in the window, at the same moment; the bar's chip goes back to the first streamer
function playPov(from: PlayableVideo, fromStart: number, { video: found, at, start }: PovFound) {
  const pov: PlayableVideo = { ...found, watched: false }
  const first = povFrom ?? { video: from, start: fromStart, playlist, upNext, byHand, undone, queuedNow }
  const name = headerData(first.video).channel
  const back = { text: name || t('Back'), tip: name ? t('Back to {name}', { name }) : t('Back') }
  linkStart = { videoId: pov.id, t: at }
  queue = queue
    .then(async () => {
      const note = { note: t('Same moment: {time}', { time: videoClock(at) }), noteStays: false }
      if (!(await switchVideo(from, pov, null, [], false, back, note))) return
      povFrom = first
      povStart = start
    })
    .catch((error) => console.error('Video player failed', error))
}

// The chip: the first streamer again, at the moment reached in the POV
function backFromPov() {
  const from = povFrom
  const pov = current
  if (!from || !pov) return
  const { video } = from
  linkStart = { videoId: video.id, t: sameMoment(povStart, playingAt(pov), from.start, video.live ? 0 : video.duration) }
  queue = queue
    .then(async () => {
      if (!(await switchVideo(pov, video, from.playlist, from.upNext, from.byHand))) return
      undone = from.undone
      queuedNow = from.queuedNow
    })
    .catch((error) => console.error('Video player failed', error))
}

// The open video from that second, as the player's "Copy link at" gives it (player.js, video-watch.js)
export function momentLink(video: Pick<PlayableVideo, 'id' | 'platform'>, at: number) {
  const id = video.id.slice(video.platform.length + 1)
  return video.platform === 'youtube'
    ? `https://youtu.be/${id}?t=${at}`
    : `https://www.twitch.tv/videos/${id}?t=${Math.floor(at / 3600)}h${Math.floor((at % 3600) / 60)}m${at % 60}s`
}

// A moment of the open video, with all its card will show (momentsCard.ts): it stays readable once the
// site has deleted the video
async function momentOf(video: PlayableVideo, at: number, shot: string | null): Promise<Moment> {
  const start = povFrom ? povStart : null // a POV found by its streamer isn't in the lists
  const published = await knownVideo(video.id).then((known) => known?.published ?? start, () => start)
  const card = { video: video.id, title: video.title, channel: headerData(video).channel || null, published, at, shot, picture: realPicture(video.thumbnail) }
  return { title: video.title, url: momentLink(video, at), at: videoClock(at), card }
}

// The bar's clicks that need the app. Listens from the first video on.
let listening = false
function listenToBar() {
  if (listening) return
  listening = true
  // The player's ⏭ button or Shift+N (controls.js). A site in the window could send it too: all it
  // can do is play the next video of the list. Not again in the 3 s a new video takes to start, so
  // a double press doesn't skip two.
  void listen('video-next', () => {
    if (Date.now() >= reportsFrom) playNextNow()
  })
  void listen<{ action: string; on?: boolean; name?: string }>('video-bar', ({ payload: { action, on, name } }) => {
    if (action === 'always-on-top') savePlayerSettings({ alwaysOnTop: !!on })
    if (action === 'fit') savePlayerSettings({ fitWindow: !!on })
    if (!current) return
    if (action === 'watched') {
      void setWatched(current.id, !!on)
      if (on && loadPlayerSettings().watchedCloses) void invoke('close_video_player')
    }
    if (action === 'browser') {
      openLink(current.url)
      void invoke('close_video_player') // so you don't hear it twice
    }
    if (action === 'another-way') {
      forgetFails(current)
      changeWay(current, nextWay(current, currentWay))
    }
    if (action === 'rewatch') void setRewatch(current, !!on)
    if (action === 'pov' && name) void lookPov(current, name)
    if (action === 'back') backFromPov()
  })
  // How far the page's video is (video-watch.js). A report much shorter than the video is an ad.
  // One that names another video is a late one from the last video: dropped. No name (a page that
  // can't tell, or an older video window script) counts for the open video, as before.
  void listen<{ t: number; length: number; video?: string }>('video-position', ({ payload: { t: seconds, length, video } }) => {
    if (!current || Date.now() < reportsFrom || seconds < 0 || seconds > length) return
    if (video && video !== current.id) return
    // A YouTube stream watched live: always joined where it is now, so nothing to go on from (its
    // page's times may not match the stream's length either)
    if (liveNow && current.platform === 'youtube') return
    if (current.duration > 0 && length < current.duration * 0.9) return
    savePosition(current.id, { t: seconds, length, ...(liveNow && { live: true }) })
    lastLength = length
    playedTo = { videoId: current.id, t: Math.floor(seconds) }
    // Once per opening: dragged elsewhere while it plays, it stays there. A watched one played again
    // stays out: the Queue never shows watched videos, it would stay in it unseen
    if (!povFrom && !current.music && !watchedNow && !queuedNow && resumePosition(current.id)) {
      queuedNow = true
      if (byHand) queueOpened(current.id)
      else queueStarted(current.id)
    }
    if (current.platform === 'twitch' && currentWay === 'own' && seconds > 0) forgetFails(current)
    // Not with an unknown length: the report could be an ad's. A POV just stops at its end.
    if (liveNow || povFrom) return
    if (current.duration > 0 && !current.music && !watchedNow && !undone && loadPlayerSettings().watchedNearEnd && nearlyDone({ t: seconds, length })) void setWatched(current.id, true)
    // Music is never watched by itself (cleared by hand): played to its end, it's done with the Queue
    if (current.duration > 0 && current.music && nearlyDone({ t: seconds, length })) leaveQueue([current.id])
    if (seconds < length - BACK_FROM_END) endSeen = false
    if (current.duration > 0 && seconds >= length) playNext()
  })
  // Subtitles turned on or off by hand. The video's own id, as a site could send this too.
  void listen<{ on: boolean; video: string }>('video-subtitles', ({ payload: { on, video } }) => {
    if (current?.id === `youtube-${video}`) saveSubtitles(current, on)
  })
  // The compressor picked by hand (controls.js, video_window.rs /compressor). Only for the open video.
  void listen<{ on: boolean; strength: string; every: boolean; voice: boolean; noise: number; video: string }>('video-compressor', ({ payload: { on, strength, every, voice, noise, video } }) => {
    if (current?.id === video) saveCompressor(current, on, strength, every, voice === true, noise)
  })
  // The volume picked by hand (video_window.rs /volume), the same
  void listen<{ level: number; normal: boolean; video: string }>('video-volume', ({ payload: { level, normal, video } }) => {
    if (current?.id === video) saveVolume(current, level, normal === true)
  })
  // The speed picked by hand (video_window.rs /speed), in %, the same
  void listen<{ rate: number; video: string }>('video-speed', ({ payload: { rate, video } }) => {
    if (current?.id === video) saveSpeed(current, rate / 100)
  })
  // "Note at 12:34…" (video_window.rs /moment): the quick card's box opens over the video, about that
  // second and with the picture shown then. Not the open video's: null, the player just goes on.
  void listen<{ at: number; video: string; shot: string | null }>('video-moment', async ({ payload: { at, video, shot } }) => {
    const moment = current?.id === video && currentWay === 'own' ? await momentOf(current, at, shot) : null
    void invoke('quick_card_moment', { moment }).catch((error) => console.error('Note at a moment failed', error))
  })
  // Our own Twitch player found something worth saying (player.js). A site could fake this
  // signal, so it only counts for our player's current video.
  // The channel's waiting screen, learned in the player (startSkip.js, video_window.rs /looks). A
  // site could fake it, so it only counts for the open video's channel, and only a followed one.
  void listen<{ video: string; looks: string[] }>('video-start-looks', ({ payload: { video, looks } }) => {
    if (!current || (current.id !== `youtube-${video}` && current.id !== `twitch-${video}`)) return
    const follow = followOfChannel(current)
    // Sent with - and _ for + and / (nothing to unescape in the address)
    if (follow) void setFollowStartSkip(follow.id, { startLooks: looks.map((look) => look.replaceAll('-', '+').replaceAll('_', '/')) })
  })
  void listen<{ code: string; video: string }>('video-note', ({ payload: { code, video } }) => {
    // The bar's Live badge: the players know better than the list, which is only checked now and then
    if ((code === 'live' || code === 'finished') && (current?.id === `twitch-${video}` || current?.id === `youtube-${video}`)) {
      void invoke('video_player_live', { live: code === 'live' }).catch((error) => console.error('Video player failed', error))
    }
    if (!current || currentWay !== 'own') return
    if (code === 'live' && (current.id === `twitch-${video}` || current.id === `youtube-${video}`)) liveNow = sawLive = true
    // A YouTube stream already over when its page opened: like any other video from now on. One that
    // ends while it's watched stays as it is: its page's times may not match its length.
    if (code === 'finished' && current.id === `youtube-${video}` && !sawLive) liveNow = false
    if (current.id !== `twitch-${video}`) return
    // Over (or never live): its next part may be there already, or come after a restart
    if (code === 'finished') {
      liveNow = false
      if (!povFrom) void searchPart(current)
      return
    }
    const text = code === 'subscriber' ? t('Subscriber-only video') : code === 'sound' ? t('Original sound') : '' // i18n-ok
    if (text && !barNotes.some((one) => one.key === code)) noteOnBar(current, code, text)
  })
  void listen<{ request?: string; code?: string; video?: string }>('video-site', ({ payload: { request, code, video } }) => {
    // The button on our message (video-stopped.html). A site could fake this signal, so it only
    // counts while that message shows.
    if (request === '/browser') {
      if (!current || currentWay !== 'stopped') return
      openLink(current.url)
      void invoke('close_video_player')
      return
    }
    // Our own Twitch player can't play it (player.js)
    if (request === '/failed') {
      if (current?.id === `twitch-${video}` && currentWay === 'own') changeWay(current, nextWay(current, currentWay), failedTwice(current))
      return
    }
    // YouTube showed an error (video-watch.js). "auth": the owner doesn't allow playing outside
    // YouTube, or the video is gone or private: the two sites would get the same answer.
    if (!current || current.id !== `youtube-${video}` || currentWay === 'stopped') return
    changeWay(current, code === 'auth' ? 'stopped' : nextWay(current, currentWay))
  })
}

// What goes with a video starting in the window
function startWatching(video: PlayableVideo, playlistId: string | null, after: UpNext[], openedByHand: boolean) {
  current = video
  povFrom = null // a POV sets it again once it plays
  playedTo = null
  closedAtEnd = null
  endSeen = false
  playlist = playlistId
  upNext = playlistId ? [] : after
  watchedNow = video.watched
  undone = false
  byHand = openedByHand
  queuedNow = false
  liveNow = !!video.live
  sawLive = false
  partNext = null
  partSearch = null
  lastLength = 0
  reportsFrom = Date.now() + REPORTS_AFTER
  currentWay = rememberedWay(video)
  newWayShown()
  stopWatching()
  povTurn++
  tellMenuPov(video, { reset: true }) // a look-up still running was for the video before: its answer is dropped
  followRewatch(video)
}

// Also when it's ticked in the list while the window is open
function followWatched(video: PlayableVideo) {
  stopWatching = watchWatched(video.id, (watched) => {
    // Taken out of Watched: it left the Queue then, it can join again
    if (watchedNow && !watched) {
      undone = true
      queuedNow = false
    }
    watchedNow = watched
    void invoke('video_player_watched', { watched })
  })
}

// The open video reached its end. Once, as more reports of its end can come. The next one plays in
// the same window when the setting says so (by default only in a playlist); otherwise, or with none
// after it, the window closes (a setting, on by default). A Twitch stream's next part always plays
// on; one that can still come (a restart) is waited for, up to 10 min (user).
const PART_WAIT = 10 * 60_000
function playNext() {
  const ended = current
  if (!ended || endSeen) return
  endSeen = true
  void (async () => {
    const part = ended.platform === 'twitch' ? await waitForPart(ended) : 'none'
    // endSeen: gone back to an earlier moment during the wait, so it's being watched again
    if (current !== ended || part === 'closed' || !endSeen) return
    // It sat at its end a while: the window may have been closed since (no report says so)
    if (ended.platform === 'twitch' && !(await invoke<boolean>('video_player_upcoming', { upcoming: shownNext }).catch(() => false))) return
    if (current !== ended) return
    const { autoNext } = loadPlayerSettings()
    if (part === 'found' || autoNext === 'always' || (autoNext === 'playlists' && playlist)) goNext(ended, true)
    else closeAtEnd(ended)
  })()
}

function waitForPart(video: PlayableVideo): Promise<'found' | 'none' | 'closed'> {
  if (partNext) return Promise.resolve('found')
  return Promise.race([searchPart(video), new Promise<'none'>((done) => setTimeout(() => done('none'), PART_WAIT))])
}

// Looks for the open video's next part: on this device first, then asks Twitch, again each minute
// while one can still come (a restart: up to PART_GAP after its end). Found: ⏭ shows it at once.
const PART_CHECK_EVERY = 60_000
const PART_CHECKS = 40 // a Worker that keeps failing: not forever
// Closing the video window sends nothing back: asked before each new check (in doubt: open)
const VIDEO_WINDOW = 'video-player' // i18n-ok (video_window.rs)
const windowOpen = () => Window.getByLabel(VIDEO_WINDOW).then(Boolean, () => true)
function searchPart(video: PlayableVideo) {
  if (video.platform !== 'twitch') return Promise.resolve('none' as const)
  partSearch ??= (async () => {
    for (let check = 0; check < PART_CHECKS; check++) {
      if (check > 0) {
        await new Promise((done) => setTimeout(done, PART_CHECK_EVERY))
        if (!(await windowOpen())) return 'closed'
      }
      if (current !== video) return 'none'
      const known = await knownNextPart(video, lastLength).catch(() => null)
      const answer = known ? { part: known, end: 0 } : await askNextPart(video, lastLength).catch((error) => console.warn('Next part failed', error))
      if (current !== video) return 'none'
      if (answer?.part) {
        partNext = answer.part
        shownNext = { title: shortTitle(answer.part), thumbnail: realPicture(answer.part.thumbnail) }
        const open = await invoke<boolean>('video_player_upcoming', { upcoming: shownNext }).catch(() => true)
        return open ? 'found' : 'closed'
      }
      // Twitch no longer has it, or too long after its end for a restart (a failed ask: tried again)
      if (answer && (answer.end === null || Date.now() > answer.end + PART_GAP)) return 'none'
    }
    return 'none'
  })()
  return partSearch
}

// The ⏭ button: the next video now (the one left keeps its spot, like closing the window)
export function playNextNow() {
  if (current && !povFrom) goNext(current, false)
}

// What plays after the open video: a Twitch stream's next part, its playlist's next, or the first
// of the list's videos after it. After a part, the list goes on.
async function findNext(video: PlayableVideo, playlistId = playlist, list = upNext): Promise<{ next: UpNext; after: UpNext[]; part?: boolean } | null> {
  const part = (video === current && partNext) || (await knownNextPart(video, video === current ? lastLength : 0).catch(() => null))
  if (part) return { next: { video: part }, after: playlistId ? [] : list, part: true }
  if (playlistId) {
    const next = await nextInPlaylist(playlistId, video.id)
    return next ? { next: { video: next, playlistId }, after: [] } : null
  }
  const [next, ...after] = list
  return next ? { next, after } : null
}

// The same for a video about to start, for its ⏭
async function nextToShow(video: PlayableVideo, playlistId: string | null, after: UpNext[]): Promise<ShownNext> {
  const found = await findNext(video, playlistId, playlistId ? [] : after).catch(() => null)
  return found ? { title: shortTitle(found.next.video), thumbnail: realPicture(found.next.video.thumbnail) } : null
}

function goNext(from: PlayableVideo, atEnd: boolean) {
  queue = queue
    .then(async () => {
      const found = await findNext(from)
      if (current !== from) return // another video was opened in the meantime
      if (!found) {
        if (atEnd) closeAtEnd(from)
        return
      }
      const { next: { video: listed, playlistId }, after } = found
      // A part goes in To watch, like a pasted link (its channel's words may not match it), with its real marks
      const next = found.part ? await addOrFindVideo(listed.url).then(({ video }) => ({ ...video, thumbnail: listed.thumbnail }), () => listed) : await watchAgain(listed)
      if (current !== from) return
      if (await switchVideo(from, next, playlistId ?? null, after, false)) void markOpened(next.id)
    })
    .catch((error) => console.error('Video player failed', error))
}

// Another video in the open window, in place of `from`. back: the bar's chip to the first streamer
// (a POV, which has nothing after it). note: in place of where it continues. false: another video
// was opened, or the window closed, in the meantime.
async function switchVideo(from: PlayableVideo, next: PlayableVideo, playlistId: string | null, after: UpNext[], openedByHand: boolean, back: { text: string; tip: string } | null = null, note?: { note: string; noteStays: boolean }) {
  const way = rememberedWay(next)
  const upcoming = back ? null : await nextToShow(next, playlistId, after)
  if (current !== from) return false
  shownNext = upcoming
  // Not the new page's reports for the old video. It becomes the current one once the window
  // has it: if this fails, the window still shows the old one.
  reportsFrom = Date.now() + REPORTS_AFTER
  const open = await invoke<boolean>('video_player_next', {
    address: playerAddress(next, way),
    video: next.id.slice('youtube-'.length), // only used in place, which is YouTube to YouTube
    start: startAt(next),
    subtitles: subtitlesOn(next),
    inPlace: way === 'own' && currentWay === 'own' && next.platform === 'youtube' && from.platform === 'youtube',
    upcoming: shownNext, // for a page that plays it in place
    startSkip: startSkipData(next), // the same
    compressor: compressorData(next), // the same
    volume: volumeData(next), // the same
    speed: speedData(next), // the same
    site: next.platform, // the taskbar button's icon
    title: next.title,
    live: !!next.live,
    back,
    via: viaText(way),
    ...(note ?? noteFor(next, way)),
  })
  if (!open) return false
  startWatching(next, playlistId, after, openedByHand)
  followWatched(next)
  watchMoments(next.id)
  return true
}

let closedAtEnd: PlayableVideo | null = null
function closeAtEnd(video: PlayableVideo) {
  if (closedAtEnd === video || !loadPlayerSettings().endCloses) return
  closedAtEnd = video
  void invoke('close_video_player')
}

let opening: string | null = null // the last video asked for, until its window is there

// playlistId: it plays in that playlist. start: seconds from a pasted link's time. after: the
// videos after it in the list it's opened from (⏭ and, with the setting, its end play them).
export function playVideo(listed: PlayableVideo, playlistId?: string, start?: number, after: UpNext[] = []) {
  if (!isPcApp()) {
    openLink(listed.url)
    return
  }
  if (opening === listed.id) return // a double click: the window would open, close and open again
  opening = listed.id
  linkStart = start ? { videoId: listed.id, t: Math.floor(start) } : null
  listenToBar()
  queue = queue
    .then(async () => {
      const video = await watchAgain(listed)
      await loadFollowsNow() // the waiting screen's search needs its channel's (startSkipData)
      startWatching(video, playlistId ?? null, after, true)
      shownNext = await nextToShow(video, playlistId ?? null, after)
      await invoke<void>('open_video_player', {
        address: playerAddress(video, currentWay),
        title: video.title,
        site: video.platform,
        bar: barData(video, currentWay),
        barHeight: BAR_HEIGHT * currentZoom(),
        alwaysOnTop: loadPlayerSettings().alwaysOnTop,
        black: playerBlack(),
        fit: loadPlayerSettings().fitWindow,
      })
      followWatched(video)
      watchMoments(video.id)
    })
    .catch((error) => {
      console.error('Video player failed', error)
      openLink(listed.url) // still gets to watch it
    })
    .finally(() => {
      if (opening === listed.id) opening = null
    })
}
