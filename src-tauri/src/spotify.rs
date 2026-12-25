// Spotify module (PC, off unless turned on in Settings → Spotify): what Spotify is playing, read
// from Windows' media info (the same as the media keys' pop-up), so no Spotify sign-in. Only the
// Spotify app's session counts (not browsers or SyncR's own player).
// One thread while on: it reads the song when Windows says something changed (song, play/pause,
// apps opening or closing) and every second anyway, then tells the page ("spotify" event) only
// when something differs. Off: no thread, nothing is read.
// Its volume in Windows' mixer (volume.rs) is read at each check too, and changed by the wheel.
// Where Spotify is in the song (TIMELINE) is read at each check too: Windows only gets it from
// Spotify on changes (play, pause, a jump), so it's counted forward from then while playing.
// Shown as a strip in the taskbar (strip.rs, its own thread, drawn from CONFIG, SONG, COVER,
// VOLUME, VOLUME_LINE and TIMELINE) or a floating widget (widget.rs, its own thread too).
// Nothing here may panic: the app is built with panic = "abort", so a panic would close SyncR.

use base64::Engine;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager as _};
use windows::core::Interface;
use windows::Foundation::TypedEventHandler;
use windows::Media::Control::{
  GlobalSystemMediaTransportControlsSession as Session, GlobalSystemMediaTransportControlsSessionManager as Manager,
  GlobalSystemMediaTransportControlsSessionPlaybackStatus as PlaybackStatus,
};
use windows::Graphics::Imaging::{
  BitmapAlphaMode, BitmapBounds, BitmapDecoder, BitmapInterpolationMode, BitmapPixelFormat, BitmapTransform, ColorManagementMode,
  ExifOrientationMode,
};
use windows::Storage::Streams::{DataReader, IRandomAccessStream};
use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};

mod scroll;
mod strip;
mod video_pause;
mod volume;
mod widget;

const CHECK_EVERY: Duration = Duration::from_secs(1);
// Spotify may give the new song's words before its cover: the cover is read again at each check for
// this long after a song change, in case it was still the last song's (a time, not a number of
// checks: Windows' signals bring several within a moment)
const COVER_FOR: Duration = Duration::from_secs(5);
// Windows' media info not ready (the PC just started) or gone: asked again after this
const MANAGER_RETRY: Duration = Duration::from_secs(3);
const COVER_MAX: u32 = 4 * 1024 * 1024; // bytes; a cover is usually about 30 KB
// The cover's pixels for the strip and the widget: this many on each side (the strip's largest,
// 40 px, at 400% scale), made smaller by them as needed
const COVER_SIDE: u32 = 160;

// What the page sends (spotify.ts)
#[derive(Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
  on: bool,
  show_as: String, // "strip" (in the taskbar) · "widget" (floating)
  #[serde(default)]
  room: String, // the strip's room for ⏮ ⏭: "grow" (made on hover, to the left) · "keep" (always kept) · "none" (no ⏮ ⏭)
  #[serde(default)]
  strip_size: String, // the strip's size: "small" · "medium" · "large" (or anything else)
  #[serde(default = "yes")]
  animations: bool, // the app's Animations setting: ⏮ ⏭ and the cover's ⏯ fade in
  // The widget's: its saved top left on screen (pixels; None: never moved), above other windows
  // or on the desktop, can't be dragged, size (%, on top of Windows' scaling) and how solid its
  // box is (%)
  #[serde(default)]
  place: Option<(i32, i32)>,
  #[serde(default = "yes")]
  on_top: bool,
  #[serde(default)]
  locked: bool,
  #[serde(default = "full")]
  size: u32,
  #[serde(default = "see_through")]
  background: u32,
  // The widget's colors: "dark" (or anything else) · "black" (pure black, an AMOLED screen's pixels off)
  #[serde(default)]
  theme: String,
  // The widget's box takes a dark tint of the cover's main color (look C, spotify-cover-colors.html)
  #[serde(default = "yes")]
  cover_colors: bool,
  // The line around the widget's box: "none" · "gray" · "blue" · "cover" (the cover's color) ·
  // "coverFading" (that color, fading into gray under the text) (spotify-frame.html, A and C)
  #[serde(default)]
  frame: String,
  // A line too long for its room scrolls, on the strip and the widget (scroll.rs)
  #[serde(default = "yes")]
  scroll_names: bool,
  // "Always on top" only: the widget steps aside while a full-screen app is in front on its monitor
  #[serde(default)]
  hide_full_screen: bool,
  // The widget fades to faint after a while paused, back on hover or when it plays
  #[serde(default = "yes")]
  fade_paused: bool,
  // Shown as the strip: a full-screen app on the main monitor hides the taskbar, and the strip with
  // it, so the widget floats on another monitor until it ends (widget_place::float_monitor)
  #[serde(default = "yes")]
  float_full_screen: bool,
  // Spotify pauses while SyncR's players are open with a video heard (video_pause.rs)
  #[serde(default = "yes")]
  pause_for_videos: bool,
}

fn yes() -> bool {
  true
}

fn full() -> u32 {
  100
}

fn see_through() -> u32 {
  60
}

// What the reading thread is asked: read again (something changed), a button was clicked, or the
// wheel turned (notches, up above 0)
pub enum Ask {
  Check,
  Toggle,
  Previous,
  Next,
  Volume(i32),
  Seek(i64), // jump to this place (Windows' time units: 100 ns)
  Pause,
  Play,
  Heard { trailer: bool, video: String, heard: bool }, // a video in SyncR's players (video_pause.rs)
}

// Sent to the page (event "spotify", and by spotify_status): None = Spotify closed or not playing
// anything Windows knows about
#[derive(Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Song {
  title: String,
  artist: String,
  album: String,
  playing: bool,         // false: paused or stopped
  cover: Option<String>, // the album cover as a data: address, None while unknown
}

// The album cover's pixels: blue, green, red, alpha (premultiplied), `side` square, top row first
pub struct Cover {
  pixels: Vec<u8>,
  side: usize,
  color: Option<(f32, f32)>, // its main color's hue and saturation, for the widget (None: hardly any color in it)
}

// The settings while on (None: off), the song now, its cover's pixels, Spotify's volume (None:
// unknown), the volume as the strip shows it while the wheel turns (the page's words, in its
// language: "{percent}" stands for the number) and the reading thread's channel
static CONFIG: Mutex<Option<Config>> = Mutex::new(None);
static SONG: Mutex<Option<Song>> = Mutex::new(None);
static COVER: Mutex<Option<Arc<Cover>>> = Mutex::new(None);
static VOLUME: Mutex<Option<u8>> = Mutex::new(None);
static VOLUME_LINE: Mutex<String> = Mutex::new(String::new());
static WORKER: Mutex<Option<Sender<Ask>>> = Mutex::new(None);
// The number of the latest start or stop: a reading thread with another one ends at its next check.
// (Its channel never closes by itself: Windows' signals keep a sender.)
static RUNS: AtomicU64 = AtomicU64::new(0);
static TIMELINE: Mutex<Option<Timeline>> = Mutex::new(None);
// Just after a jump: until then, a place read far from it is Spotify not there yet (ignored)
static JUMPED: Mutex<Option<Instant>> = Mutex::new(None);
const JUMP_WAIT: Duration = Duration::from_secs(2);
// "Float during full screen": the monitor the widget floats on while the strip's taskbar is hidden
// (an HMONITOR; None: the strip shows as usual). Checked each second by the widget's thread.
static FLOATING: Mutex<Option<isize>> = Mutex::new(None);

// Checked each second (the widget's thread): a change draws the strip again (the widget is being
// drawn already)
// The black screen came or went (black_screen.rs): the widget's full-screen checks done now
pub fn recheck_full_screen() {
  widget::recheck();
}

fn check_floating() {
  let place = lock(&CONFIG).as_ref().filter(|config| config.show_as == "strip" && config.float_full_screen).map(|config| config.place);
  // Kept while Spotify is closed too: the floating widget fades out like the widget does (song_gone)
  let monitor = place.and_then(crate::widget_place::float_monitor).map(|monitor| monitor as isize);
  let changed = std::mem::replace(&mut *lock(&FLOATING), monitor) != monitor;
  if changed {
    strip::refresh();
  }
}

// The monitor the widget floats on now (None: not floating), with the settings now
fn floating(config: &Config) -> Option<isize> {
  (*lock(&FLOATING)).filter(|_| config.show_as == "strip" && config.float_full_screen)
}

// Where Spotify is in the song: its place (seconds) when `read`, the song's length and where its
// time starts (100 ns units, for jumps), playing or not, and whether it takes jumps
#[derive(Clone, Copy)]
pub struct Timeline {
  at: f64,
  read: Instant,
  length: f64,
  start: i64,
  playing: bool,
  seekable: bool,
}

impl Timeline {
  // The place now (seconds), counted forward while playing
  pub fn now(&self) -> f64 {
    let at = if self.playing { self.at + self.read.elapsed().as_secs_f64() } else { self.at };
    at.clamp(0.0, self.length)
  }

  pub fn length(&self) -> f64 {
    self.length
  }

  pub fn seekable(&self) -> bool {
    self.seekable
  }
}

// The song's place now (None: unknown, or no song)
pub fn timeline() -> Option<Timeline> {
  *lock(&TIMELINE)
}

// The strip or the widget jumps: shown there at once, Spotify is asked
pub fn seek(seconds: f64) {
  let Some(mut timeline) = timeline() else { return };
  timeline.at = seconds.clamp(0.0, timeline.length);
  timeline.read = Instant::now();
  *lock(&TIMELINE) = Some(timeline);
  *lock(&JUMPED) = Some(Instant::now() + JUMP_WAIT);
  ask(Ask::Seek(timeline.start + (timeline.at * 10_000_000.0) as i64));
  refresh();
}

// "1:24 / 5:13" (or "1:02:03" past an hour), shown while the mouse is on the line
pub fn clock(at: f64, length: f64) -> String {
  let part = |seconds: f64| {
    let whole = seconds.max(0.0) as u64;
    let (hours, minutes, seconds) = (whole / 3600, whole / 60 % 60, whole % 60);
    if hours > 0 { format!("{hours}:{minutes:02}:{seconds:02}") } else { format!("{minutes}:{seconds:02}") }
  };
  format!("{} / {}", part(at), part(length))
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
  mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

// Shared by the strip and the widget: the buttons' icons (Windows' own icon font), their fade, the
// volume shown while the wheel turns
const ICON_FONTS: &[&str] = &["Segoe Fluent Icons", "Segoe MDL2 Assets"]; // Windows 11's, then 10's
const PREVIOUS: &str = "\u{E892}";
const NEXT: &str = "\u{E893}";
const PLAY: &str = "\u{E768}";
const PAUSE: &str = "\u{E769}";
const VEIL: f32 = 0.55; // the cover's dark veil under ⏯
const SLIDE: f32 = 6.0; // room kept: ⏮ ⏭ come this far in from the middle as they fade in (at 100%)
const FRAME_MS: u32 = 15; // the fades: one frame each time
const FADE_SECONDS: f32 = 0.12;
const APPEAR_SECONDS: f32 = 0.25; // the strip or the widget fading in or out as Spotify opens or closes
const VOLUME_MS: u32 = 1500; // the volume goes back to the artist this long after the last notch
// The progress line's strengths (the text's color): the rest of the song, the part played
// (playing, paused; the mouse on the line: full), the faint part up to the mouse
const TRACK: f32 = 0.12;
const PLAYED: f32 = 0.6;
const PLAYED_PAUSED: f32 = 0.35;
const GHOST: f32 = 0.18;

// The progress line as drawn (pixels from its start): the part played, the faint part up to the
// mouse, thick (the mouse over the strip or widget), and the knob (the mouse on it, or dragging)
#[derive(Clone, Copy, PartialEq)]
struct Bar {
  played: i32,
  ghost: Option<i32>,
  thick: bool,
  knob: bool,
}

fn target(on: bool) -> f32 {
  if on { 1.0 } else { 0.0 }
}

// One step of a fade toward `to`, `seconds` after the last frame (all at once: animations off)
fn fade(now: f32, to: f32, seconds: f32, animations: bool) -> f32 {
  if !animations {
    return to;
  }
  let step = seconds / FADE_SECONDS;
  if now < to { (now + step).min(to) } else { (now - step).max(to) }
}

// Slow start and end, like the page's fades
fn ease(progress: f32) -> f32 {
  progress * progress * (3.0 - 2.0 * progress)
}

fn to_byte(progress: f32) -> u8 {
  (progress * 255.0).round().clamp(0.0, 255.0) as u8
}

// A frame's time since the last one, in seconds (at most 2 frames' worth, so a fade starting after
// a quiet while doesn't jump)
fn frame_seconds(last_frame: &mut Option<Instant>) -> f32 {
  let frame = Instant::now();
  let seconds = last_frame.map_or(FRAME_MS as f32 / 1000.0, |last| frame.duration_since(last).as_secs_f32()).min(0.033);
  *last_frame = Some(frame);
  seconds
}

// One step of the strip or the widget fading in (`to` true) or out as Spotify opens or closes:
// how far it's there, 0 to 1 (all at once: animations off)
fn appear(now: f32, to: bool, seconds: f32, animations: bool) -> f32 {
  let step = if animations { seconds / APPEAR_SECONDS } else { 1.0 };
  if to { (now + step).min(1.0) } else { (now - step).max(0.0) }
}

// Spotify closed while this look ("strip" or "widget") is the one picked: it fades out, and back
// in when Spotify opens again. Some(the Animations setting); None: Spotify open, the module off or
// the other look picked (gone and back at once). The widget floating for the strip counts as picked.
fn song_gone(show_as: &str) -> Option<bool> {
  let picked = |config: &&Config| config.show_as == show_as || (show_as == "widget" && floating(config).is_some());
  let animations = lock(&CONFIG).as_ref().filter(picked)?.animations;
  lock(&SONG).is_none().then_some(animations)
}

// Whole notches turned, from a wheel message; the rest is kept for the next one (a smooth wheel
// sends small steps). Up: above 0.
fn wheel_notches(rest: &std::cell::Cell<i32>, wparam: usize) -> i32 {
  let delta = windows_sys::Win32::UI::WindowsAndMessaging::WHEEL_DELTA as i32;
  let turned = rest.get() + ((wparam >> 16) & 0xFFFF) as u16 as i16 as i32;
  let notches = turned / delta;
  rest.set(turned - notches * delta);
  notches
}

// What the strip shows (None: nothing, or it's shown as the widget, or floating as the widget)
struct Shown {
  title: String,
  artist: String,
  playing: bool,
  cover: Option<Arc<Cover>>,
  volume: Option<u8>,
  room: Room,
  size: strip::Size,
  animations: bool,
  scroll: bool, // "Scroll long names"
}

// The strip's room for ⏮ ⏭
#[derive(Clone, Copy, PartialEq)]
pub enum Room {
  Grow, // made on hover, to the left
  Keep, // always there
  None, // no ⏮ ⏭ at all
}

fn strip_shown() -> Option<Shown> {
  let (room, size, animations, scroll) = match lock(&CONFIG).as_ref() {
    Some(config) if config.show_as == "strip" && floating(config).is_none() => {
      let room = match config.room.as_str() {
        "keep" => Room::Keep,
        "none" => Room::None,
        _ => Room::Grow,
      };
      let size = match config.strip_size.as_str() {
        "small" => strip::SMALL,
        "medium" => strip::MEDIUM,
        _ => strip::LARGE,
      };
      (room, size, config.animations, config.scroll_names)
    }
    _ => return None,
  };
  let song = lock(&SONG).clone()?;
  let (cover, volume) = (lock(&COVER).clone(), *lock(&VOLUME));
  Some(Shown { title: song.title, artist: song.artist, playing: song.playing, cover, volume, room, size, animations, scroll })
}

// What the widget shows (None: nothing, or it's shown as the strip)
pub struct WidgetShown {
  title: String,
  artist: String,
  album: String,
  playing: bool,
  cover: Option<Arc<Cover>>,
  volume: Option<u8>,
  buttons: bool, // ⏮ ⏭ on hover, in room always kept ("Strip grows" too: nothing moves on a widget)
  animations: bool,
  place: Option<(i32, i32)>,
  on_top: bool,
  size: u32,
  background: u32,
  box_color: u32,    // the theme's: Dark or Black
  tint: Option<u32>, // the cover's tint, when "Colors from the cover" is on
  frame: Option<[u32; 2]>, // the line around the box: its color on the cover's side, and past the text's start
  scroll: bool,      // "Scroll long names"
  hide_full_screen: bool,
  fade_paused: bool,
  float_on: Option<isize>, // floating for the strip, on this monitor (HMONITOR)
}

// Floating for the strip: always on top (like the strip it stands in for), never steps aside (its
// monitor has no full-screen app), at its saved place only if that's on its monitor, else in that
// monitor's corner
fn widget_shown() -> Option<WidgetShown> {
  let config = lock(&CONFIG).clone()?;
  let float_on = floating(&config);
  if config.show_as != "widget" && float_on.is_none() {
    return None;
  }
  let song = lock(&SONG).clone()?;
  let (cover, volume) = (lock(&COVER).clone(), *lock(&VOLUME));
  let buttons = config.room != "none";
  let main = cover.as_ref().and_then(|cover| cover.color);
  let tint = main.filter(|_| config.cover_colors).map(|main| shade(main, TINT));
  let frame = frame_colors(&config.frame, main);
  let box_color = if config.theme == "black" { widget::BLACK } else { widget::DARK };
  let Config { animations, mut place, mut on_top, size, background, scroll_names: scroll, mut hide_full_screen, fade_paused, .. } = config;
  if let Some(monitor) = float_on {
    place = place.filter(|&(x, y)| crate::widget_place::on_a_monitor(x, y) && crate::widget_place::monitor_at(x, y) as isize == monitor);
    on_top = true;
    hide_full_screen = false;
  }
  Some(WidgetShown {
    title: song.title,
    artist: song.artist,
    album: song.album,
    playing: song.playing,
    cover,
    volume,
    buttons,
    animations,
    place,
    on_top,
    size,
    background,
    box_color,
    tint,
    frame,
    scroll,
    hide_full_screen,
    fade_paused,
    float_on,
  })
}

fn widget_locked() -> bool {
  lock(&CONFIG).as_ref().is_some_and(|config| config.locked)
}

// Dragged there: kept here too, so a widget made again (Explorer
// restarted, "on top" switched) comes back there before the page sends its settings again
fn widget_moved(place: (i32, i32)) {
  if let Some(config) = lock(&CONFIG).as_mut() {
    config.place = Some(place);
  }
}

// A new song, cover, volume or settings: the strip and the widget draw again (each shows only when
// it's the chosen look)
fn refresh() {
  strip::refresh();
  widget::refresh();
}

// A button on the strip (or the widget) was clicked: the reading thread asks Spotify
fn ask(what: Ask) {
  if let Some(worker) = lock(&WORKER).as_ref() {
    let _ = worker.send(what);
  }
}

// "Volume 72%", shown in the artist's place while the wheel turns
fn volume_line(volume: u8) -> String {
  lock(&VOLUME_LINE).replace("{percent}", &volume.to_string())
}

// The battery or air purifier strip moved (taskbar.rs): Spotify's goes along
pub fn strip_refresh() {
  strip::refresh();
}

// Called at start and on every settings change
#[tauri::command]
pub fn spotify_config(app: AppHandle, config: Config) {
  let mut worker = lock(&WORKER);
  if !config.on {
    RUNS.fetch_add(1, Ordering::SeqCst); // before the rest is emptied: the thread fills nothing after this
    *lock(&CONFIG) = None;
    *lock(&SONG) = None;
    *lock(&COVER) = None;
    *lock(&VOLUME) = None;
    *lock(&TIMELINE) = None;
    if worker.take().is_some() {
      strip::stop(); // the reading thread ends at its next wait
      widget::stop();
    }
    return;
  }
  *lock(&CONFIG) = Some(config);
  if worker.is_some() {
    refresh();
    return;
  }
  let (sender, receiver) = mpsc::channel();
  let wake = sender.clone();
  let number = RUNS.fetch_add(1, Ordering::SeqCst) + 1;
  strip::start();
  widget::start(app.clone());
  std::thread::spawn(move || run(app, receiver, wake, number));
  *worker = Some(sender);
}

// The page's words, sent at start and when the language changes
#[tauri::command]
pub fn spotify_words(volume_line: String) {
  *lock(&VOLUME_LINE) = volume_line;
  refresh();
}

// A video in SyncR's players is heard, or no longer (video_window.rs, from video-watch.js)
pub fn video_heard(trailer: bool, video: &str, heard: bool) {
  ask(Ask::Heard { trailer, video: video.to_string(), heard });
}

#[tauri::command]
pub fn spotify_status() -> Option<Song> {
  lock(&SONG).clone()
}

// The Spotify session being followed, with its change signals' tokens (removed when it goes)
struct Followed {
  session: Session,
  tokens: (i64, i64),
}

impl Drop for Followed {
  fn drop(&mut self) {
    let _ = self.session.RemoveMediaPropertiesChanged(self.tokens.0);
    let _ = self.session.RemovePlaybackInfoChanged(self.tokens.1);
  }
}

// The module is still on, and this thread its latest
fn current(number: u64) -> bool {
  RUNS.load(Ordering::SeqCst) == number
}

// What the reading thread found, kept only while it's the current one: the module turned off
// meanwhile emptied it, and it stays empty
fn put<T>(number: u64, place: &Mutex<T>, value: T) {
  let mut now = lock(place);
  if current(number) {
    *now = value;
  }
}

fn run(app: AppHandle, receiver: Receiver<Ask>, wake: Sender<Ask>, number: u64) {
  // COM for the volume (Windows' mixer); undone when the thread ends
  let com = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok();
  let mut told = false;
  while current(number) {
    match Manager::RequestAsync().and_then(|op| op.join()) {
      Ok(manager) => read_loop(&app, &manager, &receiver, &wake, number),
      Err(error) if !told => {
        log::warn!("Spotify: Windows' media info isn't available: {error}");
        told = true;
      }
      Err(_) => {}
    }
    if current(number) {
      std::thread::sleep(MANAGER_RETRY);
    }
  }
  if com {
    unsafe { CoUninitialize() };
  }
}

// Until the module is turned off, or Windows' media info stops answering (run asks for it again)
fn read_loop(app: &AppHandle, manager: &Manager, receiver: &Receiver<Ask>, wake: &Sender<Ask>, number: u64) {
  // Apps playing something come or go: check now. The signals arrive on Windows' threads, so
  // they only send a message; the reading is done here.
  let signal = wake.clone();
  let sessions_token = manager.SessionsChanged(&TypedEventHandler::new(move |_, _| {
    let _ = signal.send(Ask::Check);
    Ok(())
  }));
  let mut followed: Option<Followed> = None;
  let mut cover_key = String::new(); // the song whose cover was read (title, artist, album)
  let mut cover_until = Instant::now();
  let mut hold = video_pause::Hold::default();
  while current(number) {
    let (session, lost) = match spotify_session(manager) {
      Ok(session) => (session, false),
      Err(_) => (None, true),
    };
    match (&session, &followed) {
      (None, Some(_)) => followed = None,
      (Some(session), None) => followed = follow(session, wake),
      _ => {}
    }
    let mut song = session.as_ref().and_then(read_song);
    if let Some(song) = song.as_mut() {
      let key = format!("{}\n{}\n{}", song.title, song.artist, song.album);
      let last = lock(&SONG).clone();
      if key != cover_key {
        cover_key = key;
        cover_until = Instant::now() + COVER_FOR;
      } else if let Some(last) = last {
        song.cover = last.cover;
      }
      if song.cover.is_none() || Instant::now() < cover_until {
        if let Some((cover, pixels)) = session.as_ref().and_then(|session| read_cover(session, song.cover.as_deref())) {
          if let Some(pixels) = pixels {
            put(number, &COVER, Some(Arc::new(pixels)));
          } else if song.cover.as_deref() != Some(cover.as_str()) {
            put(number, &COVER, None); // a new picture Windows couldn't decode
          }
          song.cover = Some(cover);
        }
      }
      if song.cover.is_none() {
        put(number, &COVER, None);
      }
    } else {
      cover_key.clear();
      put(number, &COVER, None);
    }
    let changed = {
      let mut shown = lock(&SONG);
      if !current(number) {
        break; // turned off meanwhile
      }
      let changed = *shown != song;
      *shown = song.clone();
      changed
    };
    hold.spotify(session.as_ref().map(|_| song.as_ref().is_some_and(|song| song.playing)));
    let open = |trailer: bool| {
      if trailer { app.get_webview(crate::trailer_player::TRAILER).is_some() } else { app.get_window(crate::video_window::VIDEO_WINDOW).is_some() }
    };
    if let (Some(video_pause::Do::Play), Some(session)) = (hold.check(open, Instant::now()), &session) {
      control(session, Ask::Play);
    }
    let volume = if session.is_some() { volume::read() } else { None };
    let volume_changed = set_volume(number, volume);
    let timeline = session.as_ref().zip(song.as_ref()).and_then(|(session, song)| read_timeline(session, song.playing));
    let timeline_changed = set_timeline(number, timeline);
    if changed {
      let _ = app.emit("spotify", song);
    }
    if changed || volume_changed || timeline_changed {
      refresh();
    }
    if lost {
      break;
    }
    // A message: something changed (Windows' signals) or a button was clicked. Several at once:
    // each click done, then one read. The session just read is asked, not the followed one, which
    // may be of a Spotify closed and opened again since.
    let mut next = receiver.recv_timeout(CHECK_EVERY).ok();
    while let Some(what) = next {
      match what {
        Ask::Volume(notches) => {
          if let Some(volume) = volume::change(notches) {
            set_volume(number, Some(volume));
            refresh();
          }
        }
        Ask::Heard { trailer, video, heard } => {
          let on = lock(&CONFIG).as_ref().is_some_and(|config| config.pause_for_videos);
          if let (Some(video_pause::Do::Pause), Some(session)) = (hold.heard(trailer, video, heard, on), &session) {
            control(session, Ask::Pause);
          }
        }
        what => {
          if session.as_ref().is_some_and(|session| !control(session, what)) {
            followed = None; // followed again, in case it's another one by now
          }
        }
      }
      next = receiver.try_recv().ok();
    }
  }
  drop(followed);
  if let Ok(token) = sessions_token {
    let _ = manager.RemoveSessionsChanged(token);
  }
}

// true: it differs from the last one
fn set_volume(number: u64, volume: Option<u8>) -> bool {
  let mut known = lock(&VOLUME);
  if !current(number) {
    return false;
  }
  let changed = *known != volume;
  *known = volume;
  changed
}

// Kept unless it differs (same_place). true: it changed.
fn set_timeline(number: u64, read: Option<Timeline>) -> bool {
  let mut known = lock(&TIMELINE);
  if !current(number) {
    return false;
  }
  let jumped = lock(&JUMPED).is_some_and(|until| Instant::now() < until);
  let keep = match (*known, read) {
    (None, None) => true,
    (Some(known), Some(read)) => same_place(&known, &read, jumped),
    _ => false,
  };
  if !keep {
    *known = read;
  }
  !keep
}

// The place read is no news: within a second of where it's counted (Windows' own time steps), or
// just after a jump, far from it (Spotify not there yet). Another length: another song, always news.
fn same_place(known: &Timeline, read: &Timeline, jumped: bool) -> bool {
  let same = (known.length, known.playing, known.seekable, known.start) == (read.length, read.playing, read.seekable, read.start);
  let off = (known.now() - read.now()).abs();
  (same && off < 1.0) || (jumped && known.length == read.length && off > 2.0)
}

// Where Spotify is in the song, from Windows: its place when Windows last heard from it, counted
// forward to now while playing (None: no length known)
fn read_timeline(session: &Session, playing: bool) -> Option<Timeline> {
  let properties = session.GetTimelineProperties().ok()?;
  let start = properties.StartTime().ok()?.Duration;
  let length = (properties.EndTime().ok()?.Duration - start) as f64 / 10_000_000.0;
  if length.is_nan() || length <= 0.0 {
    return None;
  }
  let mut at = (properties.Position().ok()?.Duration - start) as f64 / 10_000_000.0;
  if playing {
    // Windows' time: 100 ns units since 1601
    let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_nanos() as i64 / 100 + 116_444_736_000_000_000;
    let updated = properties.LastUpdatedTime().ok()?.UniversalTime;
    at += (now - updated).max(0) as f64 / 10_000_000.0;
  }
  let seekable = session
    .GetPlaybackInfo()
    .and_then(|info| info.Controls())
    .and_then(|controls| controls.IsPlaybackPositionEnabled())
    .unwrap_or(false);
  Some(Timeline { at: at.clamp(0.0, length), read: Instant::now(), length, start, playing, seekable })
}

// Spotify's session among the apps Windows knows are playing something (its id is "Spotify.exe",
// or longer for the Microsoft Store version). An error: Windows' media info stopped answering.
fn spotify_session(manager: &Manager) -> windows::core::Result<Option<Session>> {
  let sessions = manager.GetSessions()?;
  Ok((0..sessions.Size()?).filter_map(|i| sessions.GetAt(i).ok()).find(|session| {
    session.SourceAppUserModelId().is_ok_and(|id| id.to_string_lossy().to_lowercase().contains("spotify"))
  }))
}

// Spotify does it (like the media keys); its new state comes back through its change signals.
// false: it wasn't taken
fn control(session: &Session, what: Ask) -> bool {
  let done = match what {
    Ask::Check | Ask::Volume(_) | Ask::Heard { .. } => return true,
    Ask::Toggle => session.TryTogglePlayPauseAsync(),
    Ask::Pause => session.TryPauseAsync(),
    Ask::Play => session.TryPlayAsync(),
    Ask::Previous => session.TrySkipPreviousAsync(),
    Ask::Next => session.TrySkipNextAsync(),
    Ask::Seek(place) => session.TryChangePlaybackPositionAsync(place),
  };
  let taken = done.and_then(|op| op.join()).unwrap_or(false);
  if !taken {
    log::warn!("Spotify: the button wasn't taken");
  }
  taken
}

fn follow(session: &Session, wake: &Sender<Ask>) -> Option<Followed> {
  let (first, second) = (wake.clone(), wake.clone());
  let properties = session
    .MediaPropertiesChanged(&TypedEventHandler::new(move |_, _| {
      let _ = first.send(Ask::Check);
      Ok(())
    }))
    .ok()?;
  let playback = session.PlaybackInfoChanged(&TypedEventHandler::new(move |_, _| {
    let _ = second.send(Ask::Check);
    Ok(())
  }));
  match playback {
    Ok(playback) => Some(Followed { session: session.clone(), tokens: (properties, playback) }),
    Err(_) => {
      let _ = session.RemoveMediaPropertiesChanged(properties);
      None
    }
  }
}

// The song without its cover (read separately, only when the song changes)
fn read_song(session: &Session) -> Option<Song> {
  let properties = session.TryGetMediaPropertiesAsync().ok()?.join().ok()?;
  let title = properties.Title().ok()?.to_string_lossy();
  if title.is_empty() {
    return None; // Spotify open but nothing loaded yet
  }
  let playing = session
    .GetPlaybackInfo()
    .and_then(|info| info.PlaybackStatus())
    .is_ok_and(|status| status == PlaybackStatus::Playing);
  Some(Song {
    title,
    artist: properties.Artist().map(|s| s.to_string_lossy()).unwrap_or_default(),
    album: properties.AlbumTitle().map(|s| s.to_string_lossy()).unwrap_or_default(),
    playing,
    cover: None,
  })
}

// The album cover as a data: address (the picture's bytes in base64), and its pixels when it's a
// new picture (not `known`, the address shown now). None: no cover.
fn read_cover(session: &Session, known: Option<&str>) -> Option<(String, Option<Cover>)> {
  let properties = session.TryGetMediaPropertiesAsync().ok()?.join().ok()?;
  let stream = properties.Thumbnail().ok()?.OpenReadAsync().ok()?.join().ok()?;
  let size = u32::try_from(stream.Size().ok()?).ok().filter(|&size| size > 0 && size <= COVER_MAX)?;
  let reader = DataReader::CreateDataReader(&stream).ok()?;
  let loaded = reader.LoadAsync(size).ok()?.join().ok()?;
  let mut bytes = vec![0u8; loaded as usize];
  reader.ReadBytes(&mut bytes).ok()?;
  let kind = stream.ContentType().map(|s| s.to_string_lossy()).ok().filter(|kind| kind.starts_with("image/"));
  let kind = kind.unwrap_or_else(|| "image/jpeg".to_string());
  let address = format!("data:{kind};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes));
  if known == Some(address.as_str()) {
    return Some((address, None));
  }
  let _ = reader.DetachStream();
  let pixels = stream.Seek(0).ok().and_then(|()| decode(&stream.cast().ok()?));
  Some((address, pixels))
}

// The picture's pixels, its middle square made COVER_SIDE wide (Windows' own decoder)
fn decode(stream: &IRandomAccessStream) -> Option<Cover> {
  let decoder = BitmapDecoder::CreateAsync(stream).ok()?.join().ok()?;
  let (width, height) = (decoder.OrientedPixelWidth().ok()?, decoder.OrientedPixelHeight().ok()?);
  if width == 0 || height == 0 {
    return None;
  }
  // Smaller side to COVER_SIDE, then the middle cut out (covers are square: nothing is cut)
  let scale = COVER_SIDE as f64 / width.min(height) as f64;
  let fit = |side: u32| ((side as f64 * scale).round() as u32).max(COVER_SIDE);
  let (scaled_width, scaled_height) = (fit(width), fit(height));
  let transform = BitmapTransform::new().ok()?;
  transform.SetScaledWidth(scaled_width).ok()?;
  transform.SetScaledHeight(scaled_height).ok()?;
  transform.SetInterpolationMode(BitmapInterpolationMode::Fant).ok()?;
  let middle = BitmapBounds { X: (scaled_width - COVER_SIDE) / 2, Y: (scaled_height - COVER_SIDE) / 2, Width: COVER_SIDE, Height: COVER_SIDE };
  transform.SetBounds(middle).ok()?;
  let data = decoder
    .GetPixelDataTransformedAsync(
      BitmapPixelFormat::Bgra8,
      BitmapAlphaMode::Premultiplied,
      &transform,
      ExifOrientationMode::RespectExifOrientation,
      ColorManagementMode::DoNotColorManage,
    )
    .ok()?
    .join()
    .ok()?;
  let pixels = data.DetachPixelData().ok()?.to_vec();
  let side = COVER_SIDE as usize;
  (pixels.len() == side * side * 4).then(|| Cover { color: main_color(&pixels), pixels, side })
}

// The widget's shades of the cover's main color: how light each is (0 to 1)
const TINT: f32 = 0.22; // behind the cover: dark
const FRAME: f32 = 0.38; // the line all around: as strong as the blue one
const FRAME_FADING: f32 = 0.44; // the fading line: lighter, as less of it is colored

// The line around the widget's box, on the cover's side and at the other end (hardware_widget.rs has
// the same gray and blue). A cover with hardly any color: gray.
fn frame_colors(frame: &str, main: Option<(f32, f32)>) -> Option<[u32; 2]> {
  const GRAY: u32 = 0x2a2a2a; // --border
  const BLUE: u32 = 0x2d4f7c; // --accent
  let cover = |lightness| main.map_or(GRAY, |main| shade(main, lightness));
  match frame {
    "gray" => Some([GRAY; 2]),
    "blue" => Some([BLUE; 2]),
    "cover" => Some([cover(FRAME); 2]),
    "coverFading" => Some([cover(FRAME_FADING), GRAY]),
    _ => None,
  }
}

// The cover's main vivid color: its hue (0 to 360) and saturation (0 to 1), for the widget's shades
// of it (None: hardly any color, so the plain dark box). The most common vivid hue, not the average (which turns most covers brown):
// pixels grouped by hue (36 groups of 10°), each counting more the more vivid it is; near-black
// and gray pixels don't count. The winning group's average color, its saturation kept under 55 %
// (calm, the dark theme stays).
fn main_color(pixels: &[u8]) -> Option<(f32, f32)> {
  let mut groups = [[0f32; 4]; 36]; // weight, red, green, blue (red… times weight)
  let mut count = 0f32;
  for pixel in pixels.chunks_exact(4) {
    let alpha = pixel[3] as f32;
    if alpha < 128.0 {
      continue; // mostly see-through: not part of the picture
    }
    count += 1.0;
    // Premultiplied blue, green, red: back to plain 0–255
    let plain = |value: u8| (value as f32 * 255.0 / alpha).min(255.0);
    let (blue, green, red) = (plain(pixel[0]), plain(pixel[1]), plain(pixel[2]));
    let (max, min) = (red.max(green).max(blue), red.min(green).min(blue));
    let (value, saturation) = (max / 255.0, if max > 0.0 { (max - min) / max } else { 0.0 });
    if value < 0.15 || saturation < 0.25 {
      continue;
    }
    let group = &mut groups[(hue(red, green, blue) / 10.0) as usize % 36];
    let weight = saturation * value;
    group[0] += weight;
    group[1] += red * weight;
    group[2] += green * weight;
    group[3] += blue * weight;
  }
  let best = groups.iter().max_by(|a, b| a[0].total_cmp(&b[0]))?;
  if count == 0.0 || best[0] / count < 0.03 {
    return None;
  }
  let (red, green, blue) = (best[1] / best[0], best[2] / best[0], best[3] / best[0]);
  // Its hue and saturation (HSL)
  let (max, min) = (red.max(green).max(blue) / 255.0, red.min(green).min(blue) / 255.0);
  let lightness = (max + min) / 2.0;
  let saturation = if max > min { (max - min) / (1.0 - (2.0 * lightness - 1.0).abs()) } else { 0.0 };
  Some((hue(red, green, blue), saturation.min(0.55)))
}

// A hue and saturation at this lightness (HSL), as 0xRRGGBB
fn shade((hue, saturation): (f32, f32), lightness: f32) -> u32 {
  let chroma = (1.0 - (2.0 * lightness - 1.0).abs()) * saturation;
  let second = chroma * (1.0 - ((hue / 60.0) % 2.0 - 1.0).abs());
  let (r, g, b) = match (hue / 60.0) as u32 {
    0 => (chroma, second, 0.0),
    1 => (second, chroma, 0.0),
    2 => (0.0, chroma, second),
    3 => (0.0, second, chroma),
    4 => (second, 0.0, chroma),
    _ => (chroma, 0.0, second),
  };
  let floor = lightness - chroma / 2.0;
  let byte = |part: f32| (((part + floor) * 255.0).round().clamp(0.0, 255.0)) as u32;
  byte(r) << 16 | byte(g) << 8 | byte(b)
}

// A color's hue, 0 to 360 (0: red, 120: green, 240: blue)
fn hue(red: f32, green: f32, blue: f32) -> f32 {
  let (max, min) = (red.max(green).max(blue), red.min(green).min(blue));
  let range = max - min;
  if range <= 0.0 {
    return 0.0;
  }
  let sixth = if max == red {
    ((green - blue) / range).rem_euclid(6.0)
  } else if max == green {
    (blue - red) / range + 2.0
  } else {
    (red - green) / range + 4.0
  };
  sixth * 60.0
}

// The cover made `side` pixels square (the strip's and the widget's size): each new pixel is the
// average of the ones it covers. Premultiplied blue, green, red as 0–255, alpha as 0–1.
fn shrink(cover: &Cover, side: usize) -> Vec<f32> {
  let mut out = vec![0f32; side * side * 4];
  let from = cover.side;
  for y in 0..side {
    let (top, bottom) = (y * from / side, ((y + 1) * from / side).max(y * from / side + 1).min(from));
    for x in 0..side {
      let (left, right) = (x * from / side, ((x + 1) * from / side).max(x * from / side + 1).min(from));
      let mut sum = [0f32; 4];
      for row in top..bottom {
        for column in left..right {
          let at = (row * from + column) * 4;
          for part in 0..4 {
            sum[part] += cover.pixels[at + part] as f32;
          }
        }
      }
      let count = ((bottom - top) * (right - left)) as f32;
      let at = (y * side + x) * 4;
      for part in 0..3 {
        out[at + part] = sum[part] / count;
      }
      out[at + 3] = sum[3] / count / 255.0;
    }
  }
  out
}

#[cfg(test)]
mod tests {
  use super::{clock, frame_colors, hue, main_color, put, same_place, shade, Timeline, RUNS, TINT};
  use std::sync::atomic::Ordering;
  use std::sync::Mutex;
  use std::time::Instant;

  fn tint(pixels: &[u8]) -> Option<u32> {
    main_color(pixels).map(|main| shade(main, TINT))
  }

  // A 128 px cover: `paint` gives each pixel's red, green, blue from its x and y
  fn cover(paint: impl Fn(usize, usize) -> (u8, u8, u8)) -> Vec<u8> {
    (0..128 * 128).flat_map(|at| {
      let (red, green, blue) = paint(at % 128, at / 128);
      [blue, green, red, 255]
    }).collect()
  }

  fn hue_of(rgb: u32) -> f32 {
    hue(((rgb >> 16) & 0xff) as f32, ((rgb >> 8) & 0xff) as f32, (rgb & 0xff) as f32)
  }

  #[test]
  fn black_with_pink_text_gets_pink() {
    let pixels = cover(|x, y| if (20..100).contains(&x) && (50..80).contains(&y) { (255, 47, 160) } else { (10, 10, 10) });
    let rgb = tint(&pixels).expect("a color");
    assert!((hue_of(rgb) - 325.0).abs() < 8.0, "hue {}", hue_of(rgb));
  }

  #[test]
  fn most_common_color_wins() {
    // dark blue, with a smaller yellow sun
    let pixels = cover(|x, y| if (x as i32 - 64).pow(2) + (y as i32 - 64).pow(2) < 26 * 26 { (244, 196, 48) } else { (26, 58, 122) });
    let rgb = tint(&pixels).expect("a color");
    assert!((hue_of(rgb) - 220.0).abs() < 10.0, "hue {}", hue_of(rgb));
  }

  #[test]
  fn gray_and_see_through_give_none() {
    assert_eq!(tint(&cover(|x, _| (x as u8 * 2, x as u8 * 2, x as u8 * 2))), None);
    assert_eq!(tint(&vec![0; 128 * 128 * 4]), None);
  }

  #[test]
  fn tint_stays_dark_and_calm() {
    let rgb = tint(&cover(|_, _| (255, 0, 0))).expect("a color");
    let (red, green, blue) = ((rgb >> 16) & 0xff, (rgb >> 8) & 0xff, rgb & 0xff);
    // lightness 22 %, saturation 55 %: about (87, 25, 25)
    assert!(red.abs_diff(87) <= 2 && green.abs_diff(25) <= 2 && blue.abs_diff(25) <= 2, "{red} {green} {blue}");
  }

  #[test]
  fn frame_takes_the_cover_color_or_gray() {
    let main = main_color(&cover(|_, _| (255, 0, 0)));
    let [left, right] = frame_colors("coverFading", main).expect("a line");
    assert!(hue_of(left) < 1.0 && right == 0x2a2a2a, "{left:06x} {right:06x}");
    let [left, right] = frame_colors("cover", main).expect("a line");
    // lightness 38 %, saturation 55 %: about (150, 44, 44), the same all around
    assert!(left == right && (left >> 16).abs_diff(150) <= 2 && (left & 0xff).abs_diff(44) <= 2, "{left:06x} {right:06x}");
    // No clear color in the cover, or no cover yet
    assert_eq!(frame_colors("cover", None), Some([0x2a2a2a; 2]));
    assert_eq!(frame_colors("coverFading", None), Some([0x2a2a2a; 2]));
    assert_eq!(frame_colors("none", main), None);
  }

  #[test]
  fn just_after_a_jump_only_the_same_song_waits() {
    let timeline = |at: f64, length: f64| Timeline { at, read: Instant::now(), length, start: 0, playing: false, seekable: true };
    let jumped_to = timeline(100.0, 200.0);
    assert!(same_place(&jumped_to, &timeline(20.0, 200.0), true)); // Spotify not there yet
    assert!(!same_place(&jumped_to, &timeline(20.0, 200.0), false));
    assert!(!same_place(&jumped_to, &timeline(0.0, 180.0), true)); // the next song
    assert!(same_place(&jumped_to, &timeline(100.4, 200.0), false));
  }

  #[test]
  fn a_thread_from_before_fills_nothing() {
    let place = Mutex::new(0);
    let number = RUNS.fetch_add(1, Ordering::SeqCst) + 1;
    put(number, &place, 1);
    assert_eq!(*place.lock().unwrap(), 1);
    RUNS.fetch_add(1, Ordering::SeqCst); // turned off
    put(number, &place, 2);
    assert_eq!(*place.lock().unwrap(), 1);
  }

  #[test]
  fn clock_reads_like_spotify() {
    assert_eq!(clock(84.7, 313.8), "1:24 / 5:13");
    assert_eq!(clock(0.0, 59.0), "0:00 / 0:59");
    assert_eq!(clock(3723.0, 7200.0), "1:02:03 / 2:00:00");
    assert_eq!(clock(-3.0, 10.0), "0:00 / 0:10");
  }
}
