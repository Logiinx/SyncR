// The VirusTotal module (PC): right-click a file in Explorer, "Analyze with VirusTotal". Explorer starts
// SyncR with the file (from_explorer), as its Send to does (phone_files.rs), so no other program is needed.
// The file is looked up by its fingerprint (SHA-256), which says nothing about what's in it. The file itself
// is only sent after the user's yes in the window (virustotal_upload).
// The answer shows in a small window with a page of its own (virustotal.html, virustotalWindow.tsx). That
// page never gives a path: it can only act on a file Explorer gave, by its number. Nor does it see the key.
// Closed, or taken by another file, an upload and a check go on (virustotal_jobs.rs): the pop-up tells the
// result (virustotalCards.ts), and brings the window back. Settings' list of files (virustotal_files) shows
// it in place, without the window.
// The key is the user's own (secrets.ts): the main window gives it (virustotal_config), once unlocked, and it
// goes to VirusTotal only. Never in the log: the key, a file's name.
// Nothing here may panic: the app is built with panic = "abort", so a panic would close SyncR.

use crate::virustotal_jobs::{replaced, version, Card, Jobs, Stage};
use bytes::Bytes;
use http_body::{Body, Frame, SizeHint};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_opener::OpenerExt;

pub const WINDOW: &str = "virustotal";
/// What the menu item adds before the file's path
const ARG: &str = "--virustotal";
const API: &str = "https://www.virustotal.com/api/v3";
const FILE_PAGE: &str = "https://www.virustotal.com/gui/file/";
const PAGE: &str = "virustotal.html";

const BIGGEST: u64 = 650_000_000; // VirusTotal takes no more
const BIGGEST_DIRECT: u64 = 30_000_000; // from 32 MB it wants a one-time address
const PIECE: usize = 64 * 1024;
// A free key may ask 4 times a minute: a lookup, then once every 20 s, all files together
const ASK_AGAIN: Duration = Duration::from_secs(20);
const GIVE_UP: Duration = Duration::from_secs(60 * 60);
// An upload with nothing sent nor answered for that long: the connection is gone. VirusTotal takes its time
// to answer after a big file.
const SILENT: Duration = Duration::from_secs(5 * 60);

// ---------- The files ----------

static JOBS: Mutex<Jobs> = Mutex::new(Jobs::new());

// Never held while calling Tauri: that waits for the main thread, which may itself wait for the lock
// (WINDOW_WORK is the exception: the main thread never takes it)
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
  mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn jobs() -> MutexGuard<'static, Jobs> {
  lock(&JOBS)
}

// From the main window (virustotal.ts)
#[derive(serde::Deserialize, Clone)]
pub struct Config {
  on: bool,
  key: Option<String>,
  upload: bool, // "Files it doesn't know": false = never sent
}

static CONFIG: Mutex<Option<Config>> = Mutex::new(None); // none: SyncR is starting, or locked

fn key() -> Result<String, Problem> {
  let config = lock(&CONFIG);
  let config = config.as_ref().ok_or_else(|| problem("locked", ""))?;
  config.key.clone().ok_or_else(|| problem("no-key", ""))
}

/// The settings and the key: once SyncR is unlocked, and at each change. None: it got locked (what
/// runs goes on, it has its key).
#[tauri::command]
pub fn virustotal_config(app: AppHandle, config: Option<Config>) {
  let on = config.as_ref().map(|config| config.on);
  *lock(&CONFIG) = config;
  match on {
    Some(true) => {
      // One may have waited for this: SyncR unlocked, or the key right now
      let waiting = match jobs().shown() {
        Some(job) if job.stage == Stage::New => true,
        Some(job) if matches!(&job.stage, Stage::Problem { problem } if matches!(problem.why, "locked" | "no-key" | "key")) => {
          job.stage = Stage::New;
          false
        }
        _ => false,
      };
      if waiting || app.get_webview_window(WINDOW).is_none() {
        open(&app);
      } else {
        look_if_new(&app);
        tell_window(&app); // whether it may be uploaded
      }
    }
    Some(false) => {
      jobs().clear();
      tell_cards(&app);
      close_window(&app);
    }
    None => {}
  }
}

/// SyncR started, or started again (single instance), by the menu item. False: it wasn't.
/// Still locked, a running SyncR shows its window, for the unlock (a starting one shows it anyway).
pub fn from_explorer(app: &AppHandle, args: &[String], starting: bool) -> bool {
  let Some(at) = args.iter().position(|arg| arg == ARG) else { return false };
  let Some(path) = args.get(at + 1).map(PathBuf::from).filter(|path| path.is_file()) else { return true };
  let on = lock(&CONFIG).as_ref().map(|config| config.on);
  if on == Some(false) {
    return true; // turned off, its menu item is on its way out
  }
  jobs().give(path);
  tell_cards(app);
  match on {
    Some(_) => open(app),
    None if !starting => crate::show_main(app),
    None => {}
  }
  true
}

// The window asks for its file again (virustotal_file)
fn tell_window(app: &AppHandle) {
  if let Some(window) = app.get_webview_window(WINDOW) {
    let _ = window.eval("window.virusTotalChanged?.()");
  }
}

// So do the main window (is the pop-up needed) and the pop-up (virustotal_cards)
fn tell_cards(app: &AppHandle) {
  for window in ["main", "reminder-popup"] {
    let _ = app.emit_to(window, "virustotal-cards", ());
  }
  tell_list(app);
}

// And Settings' list (virustotal_files)
fn tell_list(app: &AppHandle) {
  let _ = app.emit_to("main", "virustotal-files", ());
}

// How far a file is, told while it runs
fn teller(app: &AppHandle, id: u64) -> impl Fn(Stage) + Clone + Send + Sync + 'static {
  let app = app.clone();
  move |stage| {
    let card = jobs().step(id, stage);
    tell_window(&app);
    if card {
      tell_cards(&app);
    } else {
      tell_list(&app);
    }
  }
}

// Hidden characters can make "evil.exe" read like a picture: shown as "?"
pub fn shown_name(path: &Path) -> String {
  static HIDDEN: OnceLock<Option<regex::Regex>> = OnceLock::new();
  let name = path.file_name().unwrap_or_default().to_string_lossy();
  match HIDDEN.get_or_init(|| regex::Regex::new(r"[\p{Cc}\p{Cf}]").ok()) {
    Some(hidden) => hidden.replace_all(&name, "?").into_owned(),
    None => name.into_owned(),
  }
}

// ---------- What the page gets ----------

#[derive(serde::Serialize)]
pub struct Picked {
  id: u64,
  name: String,
  size: u64,
  upload: bool, // it may be sent, if VirusTotal doesn't know it
  view: Stage,
}

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Answer {
  /// `found` of `total` antivirus programs found something; checked: when (seconds, Unix)
  Known { found: u64, total: u64, checked: Option<i64>, names: Vec<Found>, threat: Threat },
  Unknown { too_big: bool },
}

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub struct Found {
  by: String,
  what: String,
}

/// VirusTotal's own summary of all those names: "trojan", "redline". Often only one of them, or none.
#[derive(serde::Serialize, Clone, Debug, PartialEq, Default)]
pub struct Threat {
  category: Option<String>,
  family: Option<String>,
}

/// why: "key" (refused), "limit" (too many requests), "offline", "file" (can't be read), "slow" (no
/// result yet), "no-key" (none saved), "locked" (SyncR is), "busy" (VirusTotal has a problem of its own),
/// "other"
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub struct Problem {
  pub why: &'static str,
  pub detail: String,
}

fn problem(why: &'static str, detail: impl ToString) -> Problem {
  Problem { why, detail: detail.to_string() }
}

// ---------- The commands ----------

/// The file in the window, and how far it is
#[tauri::command]
pub fn virustotal_file() -> Option<Picked> {
  let upload = lock(&CONFIG).as_ref().is_some_and(|config| config.upload);
  let mut jobs = jobs();
  let job = jobs.shown()?;
  let size = std::fs::metadata(&job.path).map(|file| file.len()).unwrap_or_default();
  Some(Picked { id: job.id, name: shown_name(&job.path), size, upload, view: job.stage.clone() })
}

/// The pop-up's cards: uploads whose window was closed, and results nobody saw yet
#[tauri::command]
pub fn virustotal_cards() -> Vec<Card> {
  jobs().cards()
}

/// Settings' list: the uploads and checks going on, then the last results
#[tauri::command]
pub fn virustotal_files() -> Vec<Card> {
  jobs().files()
}

/// Tries again, after a problem: in the window, or in Settings' list
#[tauri::command]
pub fn virustotal_look(app: AppHandle, id: u64) {
  look_up(&app, id);
}

// Its fingerprint, then what VirusTotal knows about it
fn look_up(app: &AppHandle, id: u64) {
  let Some((path, stop)) = jobs().get(id).map(|job| (job.path.clone(), job.stop.clone())) else { return };
  let (key, tell) = (key(), teller(app, id));
  start(app, id, Stage::Looking { part: 0.0 }, async move {
    let key = key?;
    let size = std::fs::metadata(&path).map_err(|e| problem("file", e))?.len();
    let now = version(&path);
    let known = jobs().get(id).and_then(|job| job.hash_of(now));
    let hash = match known {
      Some(hash) => hash, // tried again
      None => {
        let hash = crate::phone_service::off_main(move || fingerprint(&path, &stop, |part| tell(Stage::Looking { part })))
          .await
          .map_err(|e| problem("other", e))?
          .map_err(|e| problem("file", e))?;
        if let Some(job) = jobs().get(id) {
          job.hash = Some(hash.clone());
        }
        hash
      }
    };
    look(API, &key, &hash, size).await
  });
}

fn look_if_new(app: &AppHandle) {
  let new = jobs().shown().filter(|job| job.stage == Stage::New).map(|job| job.id);
  if let Some(id) = new {
    look_up(app, id);
  }
}

// Another file took its place since: what's known was about the old one, and so was the user's yes.
// The new one is looked up first.
fn look_up_if_replaced(app: &AppHandle, id: u64) -> bool {
  let file = jobs().get(id).map(|job| job.file());
  let replaced = file.is_some_and(replaced);
  if replaced {
    look_up(app, id);
  }
  replaced
}

/// After the user's yes: sends the file, then waits for the result
#[tauri::command]
pub async fn virustotal_upload(app: AppHandle, id: u64) {
  if look_up_if_replaced(&app, id) {
    return;
  }
  let allowed = lock(&CONFIG).as_ref().is_some_and(|config| config.upload);
  let Some((path, hash)) = jobs().get(id).map(|job| (job.path.clone(), job.hash.clone())) else { return };
  let (key, tell) = (key(), teller(&app, id));
  start(&app, id, Stage::Uploading { part: 0.0 }, async move {
    let key = key?;
    if !allowed {
      return Err(problem("other", "Uploading is off"));
    }
    let sent = tell.clone();
    let analysis = upload(API, &key, &path, BIGGEST_DIRECT, move |part| sent(Stage::Uploading { part })).await?;
    tell(Stage::Waiting);
    result(API, &key, &analysis, hash.as_deref(), ASK_AGAIN).await
  });
}

/// A file VirusTotal knows, checked again by today's antivirus programs: it has it, nothing is uploaded
#[tauri::command]
pub async fn virustotal_rescan(app: AppHandle, id: u64) {
  if look_up_if_replaced(&app, id) {
    return;
  }
  let Some(hash) = jobs().get(id).and_then(|job| job.hash.clone()) else { return };
  let key = key();
  start(&app, id, Stage::Waiting, async move {
    let key = key?;
    let analysis = rescan(API, &key, &hash).await?;
    result(API, &key, &analysis, Some(&hash), ASK_AGAIN).await
  });
}

// Runs it, unless something runs for that file already. Forgetting the file (virustotal_jobs.rs) stops it.
fn start(app: &AppHandle, id: u64, stage: Stage, work: impl Future<Output = Result<Answer, Problem>> + Send + 'static) {
  let ended = app.clone();
  {
    let mut jobs = jobs();
    let Some(job) = jobs.get(id).filter(|job| !job.runs()) else { return };
    job.begin(stage);
    let running = tauri::async_runtime::spawn(async move {
      let result = work.await;
      if let Err(Problem { why: why @ ("other" | "slow" | "busy"), .. }) = &result {
        log::warn!("VirusTotal: {why}");
      }
      let window = in_front(&ended, WINDOW);
      // Locked, SyncR covers it
      let list = LIST_SHOWN.load(Ordering::SeqCst) && lock(&CONFIG).is_some() && in_front(&ended, "main");
      crate::virustotal::jobs().finish(id, result, window, list);
      tell_window(&ended);
      tell_cards(&ended);
    });
    job.running = Some(running.inner().abort_handle());
  }
  tell_window(app);
  tell_list(app);
}

/// Closes the window: a lookup stops, an upload or a check goes on. Not if another file just took it over.
#[tauri::command]
pub fn virustotal_close(app: AppHandle, id: Option<u64>) {
  if jobs().shown().is_none_or(|job| id.is_none_or(|id| job.id == id)) {
    close(&app);
  }
}

/// Cancel, in the window, on an upload's card or in Settings: it stops
#[tauri::command]
pub fn virustotal_cancel(app: AppHandle, id: u64) {
  let shown = jobs().remove(id);
  tell_cards(&app);
  if shown {
    close_window(&app);
  }
}

/// A click on a card: the window, with that file
#[tauri::command]
pub fn virustotal_open(app: AppHandle, id: u64) {
  let there = jobs().show(id);
  tell_cards(&app);
  if there {
    open(&app);
  }
}

// Settings' list is on the page
static LIST_SHOWN: AtomicBool = AtomicBool::new(false);

#[tauri::command]
pub fn virustotal_list_shown(shown: bool) {
  LIST_SHOWN.store(shown, Ordering::SeqCst);
}

/// "Show in folder", in Settings' list: Explorer with the file selected, or its folder when the file is
/// gone. Never opens the file. An error: the folder is gone too.
#[tauri::command]
pub async fn virustotal_folder(app: AppHandle, id: u64) -> Result<(), String> {
  let path = jobs().get(id).map(|job| job.path.clone()).ok_or("Not in the list")?;
  // Off the main thread: a network drive that's gone answers after a while
  crate::phone_service::off_main(move || {
    if path.exists() {
      return app.opener().reveal_item_in_dir(&path).map_err(|e| e.to_string());
    }
    let folder = path.parent().filter(|folder| folder.is_dir()).ok_or("Its folder is gone")?;
    app.opener().open_path(folder.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
  })
  .await?
}

/// A card closed, or faded
#[tauri::command]
pub fn virustotal_card_closed(app: AppHandle, id: u64) {
  jobs().card_closed(id);
  tell_cards(&app);
}

/// The file's page on VirusTotal, in the browser
#[tauri::command]
pub fn virustotal_page(app: AppHandle, id: u64) -> Result<(), String> {
  let hash = jobs().get(id).and_then(|job| job.hash.clone()).ok_or("No fingerprint yet")?;
  app.opener().open_url(format!("{FILE_PAGE}{hash}"), None::<&str>).map_err(|e| e.to_string())
}

/// The window is as big as what it shows, drawn now: shown at the first call. At 100 % (Windows' scale is
/// added here). color: behind the page, seen for a moment while the window grows.
#[tauri::command]
pub fn virustotal_size(app: AppHandle, width: f64, height: f64, color: String) {
  let Some(window) = app.get_webview_window(WINDOW) else { return };
  if let Some((r, g, b)) = crate::messages_window::rgb(&color) {
    let _ = window.set_background_color(Some(tauri::utils::config::Color(r, g, b, 255)));
  }
  let first = !SHOWN.swap(true, Ordering::SeqCst);
  place(&window, width, height, first);
  if first {
    crate::widget_menu::show_with_keyboard(&window);
  }
}

/// "Open settings": SyncR in front, on the module's page (virustotal.ts)
#[tauri::command]
pub fn virustotal_settings(app: AppHandle) {
  let _ = app.emit_to("main", "virustotal-open", ());
  crate::show_main(&app);
}

// ---------- The window ----------

static SHOWN: AtomicBool = AtomicBool::new(false);
static MADE: Mutex<Option<Instant>> = Mutex::new(None);
// Making the window and closing it, one after the other. Only taken on a thread of its own: both wait
// for the main one.
static WINDOW_WORK: Mutex<()> = Mutex::new(());
// A page that hasn't drawn anything by then never will: the next file makes the window again
const DRAW_LIMIT: Duration = Duration::from_secs(10);

// For the file it has now (virustotal_jobs.rs). Open already: it takes that file, and comes to the front.
fn open(app: &AppHandle) {
  let app = app.clone();
  std::thread::spawn(move || {
    let _work = lock(&WINDOW_WORK);
    if jobs().shown().is_none() {
      return;
    }
    look_if_new(&app);
    if let Some(window) = app.get_webview_window(WINDOW) {
      let shown = SHOWN.load(Ordering::SeqCst);
      if shown || lock(&MADE).is_some_and(|made| made.elapsed() < DRAW_LIMIT) {
        tell_window(&app); // not loaded yet: it asks for the file once it is
        if shown {
          let _ = window.unminimize();
          crate::widget_menu::show_with_keyboard(&window);
        }
        return;
      }
      remove(&app, &window);
    }
    make(&app);
  });
}

fn make(app: &AppHandle) {
  SHOWN.store(false, Ordering::SeqCst);
  *lock(&MADE) = Some(Instant::now());
  let built = WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::App(PAGE.into()))
    .title("VirusTotal")
    .inner_size(380.0, 200.0)
    .decorations(false)
    .shadow(true)
    .resizable(false)
    .maximizable(false)
    .visible(false)
    .focused(false)
    // Same origin as the main window, so it reads the same language and look
    .use_https_scheme(true)
    .on_navigation(|url| url.path().strip_prefix('/') == Some(PAGE))
    .disable_drag_drop_handler() // it takes no files (and see widget_menu.rs)
    .build();
  let window = match built {
    Ok(window) => window,
    Err(e) => return log::warn!("VirusTotal: no window: {e}"),
  };
  round_with_edge(&window);
  let handle = app.clone();
  window.on_window_event(move |event| match event {
    // Alt+F4, or closed from the taskbar
    WindowEvent::CloseRequested { api, .. } => {
      api.prevent_close();
      close(&handle);
    }
    WindowEvent::Focused(true) => {
      if jobs().seen() {
        tell_cards(&handle);
      }
    }
    _ => {}
  });
}

fn in_front(app: &AppHandle, window: &str) -> bool {
  let front = unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow() } as isize;
  let hwnd = app.get_webview_window(window).and_then(|window| window.hwnd().ok());
  hwnd.is_some_and(|hwnd| hwnd.0 as isize == front)
}

// Windows 11's round corners, and --border-strong as its edge: with the black themes nothing else
// tells the window from what's behind it. Windows 10 knows neither, and says no.
fn round_with_edge(window: &WebviewWindow) {
  use windows_sys::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND};
  let Ok(hwnd) = window.hwnd() else { return };
  for (what, value) in [(DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND as u32), (DWMWA_BORDER_COLOR, 0x003a_3a3a)] {
    unsafe { DwmSetWindowAttribute(hwnd.0 as _, what as u32, (&raw const value).cast(), 4) };
  }
}

// In the middle of the screen the mouse is on, then each new height grows from the window's own middle,
// so it stays centered, or where the user moved it. What's seen counts: Windows keeps an invisible edge
// around it, wider on some sides.
fn place(window: &WebviewWindow, width: f64, height: f64, first: bool) {
  use windows_sys::Win32::Foundation::{POINT, RECT};
  use windows_sys::Win32::Graphics::Gdi::{ClientToScreen, MonitorFromPoint, MonitorFromWindow, MONITOR_DEFAULTTONEAREST};
  use windows_sys::Win32::UI::HiDpi::GetDpiForWindow;
  use windows_sys::Win32::UI::WindowsAndMessaging::{GetClientRect, GetCursorPos, GetWindowRect, SetWindowPos, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER};
  let Ok(hwnd) = window.hwnd() else { return };
  let hwnd = hwnd.0 as _;
  let mut mouse = POINT { x: 0, y: 0 };
  let monitor = unsafe {
    if first {
      GetCursorPos(&mut mouse);
      MonitorFromPoint(mouse, MONITOR_DEFAULTTONEAREST)
    } else {
      MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST)
    }
  };
  let Some(area) = crate::widget_place::work_area(monitor) else { return };
  let empty = RECT { left: 0, top: 0, right: 0, bottom: 0 };
  let (mut outside, mut inside, mut corner) = (empty, empty, POINT { x: 0, y: 0 });
  let scale = unsafe {
    if first {
      // Over there first: it takes that monitor's scale
      SetWindowPos(hwnd, std::ptr::null_mut(), area.left, area.top, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
    }
    GetWindowRect(hwnd, &mut outside);
    GetClientRect(hwnd, &mut inside);
    ClientToScreen(hwnd, &mut corner);
    f64::from(GetDpiForWindow(hwnd).max(96)) / 96.0
  };
  let (w, h) = ((width * scale).round() as i32, (height * scale).round() as i32);
  let (x, y) = if first {
    (around((area.left + area.right) / 2, w, area.left, area.right), around((area.top + area.bottom) / 2, h, area.top, area.bottom))
  } else {
    (corner.x, around(corner.y + inside.bottom / 2, h, area.top, area.bottom))
  };
  let edge_x = outside.right - outside.left - inside.right;
  let edge_y = outside.bottom - outside.top - inside.bottom;
  unsafe {
    SetWindowPos(hwnd, std::ptr::null_mut(), x - (corner.x - outside.left), y - (corner.y - outside.top), w + edge_x, h + edge_y, SWP_NOZORDER | SWP_NOACTIVATE);
  }
}

// Where something this long starts, to have its middle there and stay between start and end
fn around(middle: i32, size: i32, start: i32, end: i32) -> i32 {
  middle.saturating_sub(size / 2).min(end.saturating_sub(size)).max(start)
}

fn close(app: &AppHandle) {
  jobs().leave();
  tell_cards(app);
  close_window(app);
}

fn close_window(app: &AppHandle) {
  let app = app.clone();
  std::thread::spawn(move || {
    let _work = lock(&WINDOW_WORK);
    // Another file came meanwhile: the window is its own now
    if jobs().shown().is_none() {
      if let Some(window) = app.get_webview_window(WINDOW) {
        remove(&app, &window);
      }
    }
  });
}

// Waits until it's gone: a new one can't have its name before
fn remove(app: &AppHandle, window: &WebviewWindow) {
  let _ = window.destroy();
  for _ in 0..100 {
    if app.get_webview_window(WINDOW).is_none() {
      break;
    }
    std::thread::sleep(Duration::from_millis(20));
  }
  SHOWN.store(false, Ordering::SeqCst);
}

// ---------- The fingerprint ----------

fn fingerprint(path: &Path, stop: &AtomicBool, tell: impl Fn(f64)) -> io::Result<String> {
  let mut file = File::open(path)?;
  let size = file.metadata()?.len().max(1);
  let mut sha = Sha256::new();
  let mut piece = vec![0; 1024 * 1024];
  let mut steps = Steps::default();
  let mut done = 0;
  loop {
    if stop.load(Ordering::Relaxed) {
      return Err(io::ErrorKind::Interrupted.into());
    }
    let read = match file.read(&mut piece) {
      Ok(0) => break,
      Ok(read) => read,
      Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
      Err(e) => return Err(e),
    };
    sha.update(piece.get(..read).unwrap_or_default());
    done += read as u64;
    steps.at(done, size, &tell);
  }
  Ok(sha.finalize().iter().map(|byte| format!("{byte:02x}")).collect())
}

// Tells the page once per percent, not for each piece
#[derive(Default)]
struct Steps(u64);

impl Steps {
  fn at(&mut self, done: u64, total: u64, tell: impl Fn(f64)) {
    let percent = done.saturating_mul(100) / total.max(1);
    if percent > self.0 {
      self.0 = percent;
      tell((percent as f64 / 100.0).min(1.0));
    }
  }
}

// ---------- VirusTotal ----------

fn client() -> &'static reqwest::Client {
  static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
  CLIENT.get_or_init(|| {
    // Same as the updater and the video player, which may or may not have done this first
    if rustls::crypto::CryptoProvider::get_default().is_none() {
      let _ = rustls::crypto::ring::default_provider().install_default();
    }
    reqwest::Client::builder()
      .user_agent("SyncR")
      .connect_timeout(Duration::from_secs(15))
      .redirect(reqwest::redirect::Policy::none()) // the key never follows to another site
      .build()
      .unwrap_or_default()
  })
}

async fn send(request: reqwest::RequestBuilder, key: &str) -> Result<Value, Problem> {
  if key.len() != 64 || !key.bytes().all(|c| c.is_ascii_hexdigit()) {
    return Err(problem("key", ""));
  }
  // Without its address: it holds the file's fingerprint
  let offline = |e: reqwest::Error| problem("offline", e.without_url());
  let response = request.header("x-apikey", key).header("accept", "application/json").send().await.map_err(offline)?;
  let status = response.status().as_u16();
  let body = response.bytes().await.map_err(offline)?;
  let body: Value = serde_json::from_slice(&body).unwrap_or_default();
  let said = || body["error"]["message"].as_str().map_or(format!("HTTP {status}"), str::to_string);
  match status {
    200 => Ok(body),
    401 => Err(problem("key", "")),
    404 => Err(problem("unknown", "")),
    429 => Err(problem("limit", "")),
    500..=599 => Err(problem("busy", said())),
    _ => Err(problem("other", said())),
  }
}

async fn get(address: String, key: &str) -> Result<Value, Problem> {
  send(client().get(address).timeout(Duration::from_secs(20)), key).await
}

async fn look(api: &str, key: &str, hash: &str, size: u64) -> Result<Answer, Problem> {
  match get(format!("{api}/files/{hash}"), key).await {
    Ok(body) => {
      let about = &body["data"]["attributes"];
      let summary = &about["popular_threat_classification"];
      // Sorted, the most common first
      let first = |list: &str| summary[list][0]["value"].as_str().map(str::to_string);
      let threat = Threat { category: first("popular_threat_category"), family: first("popular_threat_name") };
      Ok(known(&about["last_analysis_stats"], &about["last_analysis_results"], about["last_analysis_date"].as_i64(), threat))
    }
    Err(e) if e.why == "unknown" => Ok(Answer::Unknown { too_big: size > BIGGEST }),
    Err(e) => Err(e),
  }
}

fn known(stats: &Value, results: &Value, checked: Option<i64>, threat: Threat) -> Answer {
  let count = |kind: &str| stats[kind].as_u64().unwrap_or_default();
  let found = count("malicious") + count("suspicious");
  let mut names: Vec<Found> = results
    .as_object()
    .into_iter()
    .flatten()
    .filter(|(_, result)| matches!(result["category"].as_str(), Some("malicious" | "suspicious")))
    .map(|(by, result)| Found { by: by.clone(), what: result["result"].as_str().unwrap_or_default().to_string() })
    .collect();
  names.sort_by_key(|name| name.by.to_lowercase());
  Answer::Known { found, total: found + count("undetected") + count("harmless"), checked, names, threat }
}

async fn rescan(api: &str, key: &str, hash: &str) -> Result<String, Problem> {
  // An empty request without its length is refused by some servers
  let request = client().post(format!("{api}/files/{hash}/analyse")).timeout(Duration::from_secs(20)).header("content-length", "0");
  analysis_number(&send(request, key).await?)
}

// The result of an analysis, then what VirusTotal calls the threat: only the file's own page has that.
// Without it (too many requests, offline), the antivirus programs' names are enough.
async fn result(api: &str, key: &str, analysis: &str, hash: Option<&str>, again: Duration) -> Result<Answer, Problem> {
  let mut answer = wait_for(api, key, analysis, again).await?;
  if let (Answer::Known { found: 1.., threat, .. }, Some(hash)) = (&mut answer, hash) {
    if let Ok(Answer::Known { threat: summary, .. }) = look(api, key, hash, 0).await {
      *threat = summary;
    }
  }
  Ok(answer)
}

// When to ask about an analysis: each file in turn, so that all of them together stay under the limit
fn next_turn(last: &mut Option<Instant>, now: Instant, again: Duration) -> Instant {
  let turn = last.map_or(now, |last| last.max(now)) + again;
  *last = Some(turn);
  turn
}

// The result of an analysis, asked for until it's there
async fn wait_for(api: &str, key: &str, analysis: &str, again: Duration) -> Result<Answer, Problem> {
  static LAST_TURN: Mutex<Option<Instant>> = Mutex::new(None);
  let since = Instant::now();
  while since.elapsed() < GIVE_UP {
    let turn = next_turn(&mut lock(&LAST_TURN), Instant::now(), again);
    tokio::time::sleep_until(turn.into()).await;
    match get(format!("{api}/analyses/{analysis}"), key).await {
      Ok(body) => {
        let about = &body["data"]["attributes"];
        if about["status"] == "completed" {
          return Ok(known(&about["stats"], &about["results"], about["date"].as_i64(), Threat::default()));
        }
      }
      // It's sent already: a full minute, a short cut in the connection or a problem at VirusTotal only means waiting
      Err(e) if matches!(e.why, "limit" | "offline" | "unknown" | "busy") => {}
      Err(e) => return Err(e),
    }
  }
  Err(problem("slow", ""))
}

// Sends the file; the number of its analysis
async fn upload(api: &str, key: &str, path: &Path, biggest_direct: u64, tell: impl Fn(f64) + Send + Sync + 'static) -> Result<String, Problem> {
  let file = File::open(path).map_err(|e| problem("file", e))?;
  let size = file.metadata().map_err(|e| problem("file", e))?.len();
  let address = if size > biggest_direct {
    let body = get(format!("{api}/files/upload_url"), key).await?;
    upload_address(api, body["data"].as_str().unwrap_or_default()).ok_or_else(|| problem("other", "Not an address of VirusTotal"))?
  } else {
    format!("{api}/files")
  };

  let line = format!("----SyncR{}", random_text());
  // Windows allows no " in a file's name
  let name = path.file_name().unwrap_or_default().to_string_lossy().replace(['"', '\r', '\n'], "_");
  let head = format!("--{line}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\nContent-Type: application/octet-stream\r\n\r\n");
  let unread = Arc::new(AtomicBool::new(false));
  let moved = Arc::new(Mutex::new(Instant::now()));
  let body = FileBody {
    head: Some(head.into()),
    tail: Some(format!("\r\n--{line}--\r\n").into()),
    file,
    left: size,
    size,
    steps: Steps::default(),
    unread: unread.clone(),
    moved: moved.clone(),
    tell: Box::new(tell),
  };
  let request = client().post(address).header("content-type", format!("multipart/form-data; boundary={line}")).body(reqwest::Body::wrap(body));
  let body = while_it_moves(send(request, key), &moved, SILENT).await.map_err(|e| if unread.load(Ordering::Relaxed) { problem("file", e.detail) } else { e })?;
  analysis_number(&body)
}

// Waits as long as something moves: a connection can end without a word. No limit for the whole: a big file
// takes hours on a slow line.
async fn while_it_moves<T>(work: impl Future<Output = Result<T, Problem>>, moved: &Mutex<Instant>, longest: Duration) -> Result<T, Problem> {
  let mut work = std::pin::pin!(work);
  loop {
    let left = longest.saturating_sub(lock(moved).elapsed());
    if let Ok(done) = tokio::time::timeout(left, work.as_mut()).await {
      return done;
    }
    if lock(moved).elapsed() >= longest {
      return Err(problem("offline", "No answer"));
    }
  }
}

fn analysis_number(body: &Value) -> Result<String, Problem> {
  // It goes in an address: nothing but its letters
  let id = body["data"]["id"].as_str().filter(|id| !id.is_empty() && id.bytes().all(|c| c.is_ascii_alphanumeric() || b"+_=-".contains(&c)));
  id.map(str::to_string).ok_or_else(|| problem("other", "No analysis number"))
}

// Nothing in the file can look like the line between the form's parts
fn random_text() -> String {
  let mut random = [0; 16];
  let _ = getrandom::fill(&mut random);
  random.iter().map(|byte| format!("{byte:02x}")).collect()
}

// The one-time address VirusTotal gives for a big file: only one of its own, and encrypted
fn upload_address(api: &str, given: &str) -> Option<String> {
  let (api, mut given) = (reqwest::Url::parse(api).ok()?, reqwest::Url::parse(given).ok()?);
  if api.scheme() == "https" && given.scheme() == "http" {
    given.set_scheme("https").ok()?;
  }
  let host = given.host_str()?;
  let own = Some(host) == api.host_str() || host == "virustotal.com" || host.ends_with(".virustotal.com");
  (own && given.scheme() == api.scheme()).then(|| given.to_string())
}

// The form with the file in it, read piece by piece while it's sent
struct FileBody {
  head: Option<Bytes>,
  file: File,
  left: u64,
  size: u64,
  tail: Option<Bytes>,
  steps: Steps,
  unread: Arc<AtomicBool>, // the file couldn't be read to its end
  moved: Arc<Mutex<Instant>>, // when the last piece was asked for: those before are on their way
  tell: Box<dyn Fn(f64) + Send + Sync>,
}

impl Body for FileBody {
  type Data = Bytes;
  type Error = io::Error;

  fn poll_frame(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Option<io::Result<Frame<Bytes>>>> {
    let this = self.get_mut();
    *lock(&this.moved) = Instant::now();
    if let Some(head) = this.head.take() {
      return Poll::Ready(Some(Ok(Frame::data(head))));
    }
    if this.left == 0 {
      return Poll::Ready(this.tail.take().map(|tail| Ok(Frame::data(tail))));
    }
    let mut piece = vec![0; PIECE.min(usize::try_from(this.left).unwrap_or(PIECE))];
    let read = match this.file.read(&mut piece) {
      Ok(0) => Err(io::ErrorKind::UnexpectedEof.into()), // it got shorter meanwhile
      other => other,
    };
    match read {
      Ok(read) => {
        piece.truncate(read);
        this.left = this.left.saturating_sub(read as u64);
        this.steps.at(this.size - this.left, this.size, &this.tell);
        Poll::Ready(Some(Ok(Frame::data(piece.into()))))
      }
      Err(e) => {
        this.unread.store(true, Ordering::Relaxed);
        Poll::Ready(Some(Err(e)))
      }
    }
  }

  fn size_hint(&self) -> SizeHint {
    let around = [&self.head, &self.tail].into_iter().flatten().map(|part| part.len() as u64).sum::<u64>();
    SizeHint::with_exact(around + self.left)
  }
}

// ---------- Explorer's menu ----------

const ICON: &[u8] = include_bytes!("../icons/virustotal.ico");

// "SyncR.VirusTotal"; the test app has its own. Also in windows/hooks.nsh (uninstalling SyncR).
fn menu_key(app: &AppHandle) -> String {
  format!(r"Software\Classes\*\shell\{}.VirusTotal", app.package_info().name.replace(' ', ""))
}

/// The module turned on or off, and at each start while it's on: puts the item in the menu of every
/// file (this Windows user's), in SyncR's language, or takes it away (`name` None)
#[tauri::command]
pub async fn virustotal_menu(app: AppHandle, name: Option<String>) -> Result<(), String> {
  crate::phone_service::off_main(move || {
    let key = menu_key(&app);
    let Some(name) = name else { return remove_key(&key) };
    let folder = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    let icon = folder.join("virustotal.ico");
    if std::fs::read(&icon).ok().as_deref() != Some(ICON) {
      std::fs::create_dir_all(&folder).and_then(|()| std::fs::write(&icon, ICON)).map_err(|e| e.to_string())?;
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    add_item(&key, &name, &icon.to_string_lossy(), &exe.to_string_lossy())
  })
  .await?
}

fn add_item(key: &str, name: &str, icon: &str, exe: &str) -> Result<(), String> {
  set_value(key, "", name)?;
  set_value(key, "Icon", icon)?;
  set_value(key, "MultiSelectModel", "Single")?; // not there with several files selected
  set_value(key, "NeverDefault", "")?; // a double-click never runs it
  set_value(&format!(r"{key}\command"), "", &format!("\"{exe}\" {ARG} \"%1\""))
}

fn wide(text: &str) -> Vec<u16> {
  text.encode_utf16().chain([0]).collect()
}

fn set_value(key: &str, name: &str, text: &str) -> Result<(), String> {
  use windows_sys::Win32::System::Registry::{RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ};
  let (key, name, text) = (wide(key), wide(name), wide(text));
  let size = u32::try_from(text.len() * 2).map_err(|e| e.to_string())?;
  match unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr(), REG_SZ, text.as_ptr().cast(), size) } {
    0 => Ok(()),
    code => Err(io::Error::from_raw_os_error(code as i32).to_string()),
  }
}

fn remove_key(key: &str) -> Result<(), String> {
  use windows_sys::Win32::Foundation::ERROR_FILE_NOT_FOUND;
  use windows_sys::Win32::System::Registry::{RegDeleteTreeW, HKEY_CURRENT_USER};
  match unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, wide(key).as_ptr()) } {
    0 | ERROR_FILE_NOT_FOUND => Ok(()),
    code => Err(io::Error::from_raw_os_error(code as i32).to_string()),
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::io::Write;
  use std::net::TcpListener;
  use tauri::async_runtime::block_on;

  const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

  struct Asked {
    line: String,
    head: String,
    body: Vec<u8>,
  }

  // A fake VirusTotal: gives these answers one after the other, then says what it was asked
  fn server(answers: Vec<(u16, String)>) -> (String, std::thread::JoinHandle<Vec<Asked>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let api = format!("http://{}", listener.local_addr().unwrap());
    let own = api.clone();
    let asked = std::thread::spawn(move || {
      answers
        .into_iter()
        .map(|(status, answer)| {
          let (mut stream, _) = listener.accept().unwrap();
          let mut head = Vec::new();
          let mut byte = [0];
          while !head.ends_with(b"\r\n\r\n") {
            stream.read_exact(&mut byte).unwrap();
            head.push(byte[0]);
          }
          let head = String::from_utf8(head).unwrap().to_lowercase();
          let size = head.lines().find_map(|line| line.strip_prefix("content-length: ")).map_or(0, |size| size.parse().unwrap());
          let mut body = vec![0; size];
          stream.read_exact(&mut body).unwrap();
          let answer = answer.replace("{api}", &own);
          write!(stream, "HTTP/1.1 {status} x\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{answer}", answer.len()).unwrap();
          Asked { line: head.lines().next().unwrap().to_string(), head, body }
        })
        .collect()
    });
    (api, asked)
  }

  fn file(name: &str, bytes: &[u8]) -> PathBuf {
    let folder = std::env::temp_dir().join(format!("syncr-virustotal-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join(name), bytes).unwrap();
    folder.join(name)
  }

  const RESULTS: &str = r#"{"malicious":2,"suspicious":1,"undetected":60,"harmless":0,"timeout":3}"#;
  const NAMES: &str = r#"{"Zed":{"category":"malicious","result":"Trojan.X"},"Abc":{"category":"suspicious","result":null},"Ok":{"category":"undetected","result":null}}"#;

  fn three_of_63(checked: i64) -> Answer {
    let found = |by: &str, what: &str| Found { by: by.into(), what: what.into() };
    Answer::Known { found: 3, total: 63, checked: Some(checked), names: vec![found("Abc", ""), found("Zed", "Trojan.X")], threat: Threat::default() }
  }

  const SUMMARY: &str = r#"{"suggested_threat_label":"trojan.redline/x","popular_threat_category":[{"count":9,"value":"trojan"},{"count":2,"value":"pua"}],"popular_threat_name":[{"count":7,"value":"redline"}]}"#;

  fn with_summary(answer: Answer) -> Answer {
    let Answer::Known { found, total, checked, names, .. } = answer else { return answer };
    Answer::Known { found, total, checked, names, threat: Threat { category: Some("trojan".into()), family: Some("redline".into()) } }
  }

  #[test]
  fn a_rescan_asks_then_names_the_threat() {
    let analysis = (200, r#"{"data":{"type":"analysis","id":"ab12=="}}"#.to_string());
    let done = (200, format!(r#"{{"data":{{"attributes":{{"status":"completed","date":9,"stats":{RESULTS},"results":{NAMES}}}}}}}"#));
    // The file's page may still show the old result: only its summary is taken
    let page = (200, format!(r#"{{"data":{{"attributes":{{"last_analysis_date":1,"last_analysis_stats":{{"malicious":9}},"popular_threat_classification":{SUMMARY}}}}}}}"#));
    let (api, asked) = server(vec![analysis, done.clone(), page, done, (429, String::new())]);
    let quick = Duration::from_millis(1);
    let number = block_on(rescan(&api, KEY, "abcd")).unwrap();
    assert_eq!(block_on(result(&api, KEY, &number, Some("abcd"), quick)), Ok(with_summary(three_of_63(9))));
    assert_eq!(block_on(result(&api, KEY, &number, Some("abcd"), quick)), Ok(three_of_63(9))); // no summary: still the result
    let asked = asked.join().unwrap();
    assert_eq!(asked[0].line, "post /files/abcd/analyse http/1.1");
    assert_eq!(asked[0].head.matches("content-length: 0").count(), 1);
    assert_eq!(asked[1].line, "get /analyses/ab12== http/1.1");
    assert_eq!(asked[2].line, "get /files/abcd http/1.1");
  }

  #[test]
  fn nothing_found_needs_no_name() {
    let clean = (200, r#"{"data":{"attributes":{"status":"completed","date":9,"stats":{"undetected":70}}}}"#.to_string());
    let (api, asked) = server(vec![clean]);
    let answer = block_on(result(&api, KEY, "a", Some("abcd"), Duration::from_millis(1)));
    assert_eq!(answer, Ok(Answer::Known { found: 0, total: 70, checked: Some(9), names: vec![], threat: Threat::default() }));
    assert_eq!(asked.join().unwrap().len(), 1);
  }

  #[test]
  fn the_fingerprint_is_right() {
    let go = AtomicBool::new(false);
    let abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    assert_eq!(fingerprint(&file("abc.txt", b"abc"), &go, |_| {}).unwrap(), abc);
    let none = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    assert_eq!(fingerprint(&file("empty.txt", b""), &go, |_| {}).unwrap(), none);
    assert!(fingerprint(&file("stopped.txt", b"abc"), &AtomicBool::new(true), |_| {}).is_err());
  }

  #[test]
  fn a_known_file_and_its_names() {
    let (api, asked) = server(vec![(200, format!(r#"{{"data":{{"attributes":{{"last_analysis_date":5,"last_analysis_stats":{RESULTS},"last_analysis_results":{NAMES}}}}}}}"#))]);
    assert_eq!(block_on(look(&api, KEY, "abcd", 1)), Ok(three_of_63(5)));
    let asked = asked.join().unwrap();
    assert_eq!(asked[0].line, "get /files/abcd http/1.1");
    let (api, asked) = server(vec![(200, format!(r#"{{"data":{{"attributes":{{"last_analysis_date":5,"last_analysis_stats":{RESULTS},"last_analysis_results":{NAMES},"popular_threat_classification":{SUMMARY}}}}}}}"#))]);
    assert_eq!(block_on(look(&api, KEY, "abcd", 1)), Ok(with_summary(three_of_63(5))));
    let asked = asked.join().unwrap();
    assert!(asked[0].head.contains(&format!("x-apikey: {KEY}")));
  }

  #[test]
  fn an_unknown_file_and_the_problems() {
    let error = |status| (status, r#"{"error":{"message":"Busy"}}"#.to_string());
    let (api, asked) = server(vec![error(404), error(404), error(401), error(429), error(503), (500, String::new()), error(400)]);
    assert_eq!(block_on(look(&api, KEY, "a", BIGGEST)), Ok(Answer::Unknown { too_big: false }));
    assert_eq!(block_on(look(&api, KEY, "a", BIGGEST + 1)), Ok(Answer::Unknown { too_big: true }));
    assert_eq!(block_on(look(&api, KEY, "a", 1)), Err(problem("key", "")));
    assert_eq!(block_on(look(&api, KEY, "a", 1)), Err(problem("limit", "")));
    assert_eq!(block_on(look(&api, KEY, "a", 1)), Err(problem("busy", "Busy")));
    assert_eq!(block_on(look(&api, KEY, "a", 1)), Err(problem("busy", "HTTP 500")));
    assert_eq!(block_on(look(&api, KEY, "a", 1)), Err(problem("other", "Busy")));
    asked.join().unwrap();
    let offline = block_on(look(&api, KEY, "secret-print", 1)).unwrap_err();
    assert_eq!(offline.why, "offline");
    assert!(!offline.detail.contains("secret-print"));
    // Not a key: nothing is sent
    assert_eq!(block_on(look("http://127.0.0.1:1", "not a key\r\n", "a", 1)), Err(problem("key", "")));
  }

  #[test]
  fn a_file_is_sent_whole_with_its_name() {
    let bytes: Vec<u8> = (0..300_000u32).map(|n| (n * 7 % 251) as u8).collect();
    let path = file("été & 🎮.exe", &bytes);
    let (api, asked) = server(vec![(200, r#"{"data":{"type":"analysis","id":"ab12=="}}"#.into())]);
    let told = Arc::new(Mutex::new(Vec::new()));
    let tell = told.clone();
    let id = block_on(upload(&api, KEY, &path, BIGGEST_DIRECT, move |part| tell.lock().unwrap().push(part)));
    assert_eq!(id, Ok("ab12==".to_string()));
    let asked = asked.join().unwrap();
    assert_eq!(asked[0].line, "post /files http/1.1");
    let start = asked[0].body.windows(4).position(|four| four == b"\r\n\r\n").unwrap();
    assert!(String::from_utf8_lossy(&asked[0].body[..start]).contains("name=\"file\"; filename=\"été & 🎮.exe\""));
    assert_eq!(asked[0].body[start + 4..][..bytes.len()], bytes);
    assert!(asked[0].body.ends_with(b"--\r\n"));
    let told = told.lock().unwrap();
    assert_eq!(told.last(), Some(&1.0));
    assert!(told.len() <= 100);
  }

  #[test]
  fn an_empty_file_can_be_sent() {
    let (api, asked) = server(vec![(200, r#"{"data":{"id":"x"}}"#.into())]);
    assert_eq!(block_on(upload(&api, KEY, &file("nothing.txt", b""), BIGGEST_DIRECT, |_| {})), Ok("x".to_string()));
    asked.join().unwrap();
  }

  #[test]
  fn a_big_file_goes_to_the_one_time_address() {
    let answers = vec![(200, r#"{"data":"{api}/_ah/upload/x?y=1&z=2"}"#.to_string()), (200, r#"{"data":{"id":"x"}}"#.to_string())];
    let (api, asked) = server(answers);
    assert_eq!(block_on(upload(&api, KEY, &file("big.bin", &[1; 2000]), 1000, |_| {})), Ok("x".to_string()));
    let lines: Vec<String> = asked.join().unwrap().into_iter().map(|asked| asked.line).collect();
    assert_eq!(lines, ["get /files/upload_url http/1.1", "post /_ah/upload/x?y=1&z=2 http/1.1"]);
  }

  #[test]
  fn the_one_time_address_is_virustotals() {
    let right = |given| upload_address(API, given);
    assert_eq!(right("https://www.virustotal.com/_ah/x").as_deref(), Some("https://www.virustotal.com/_ah/x"));
    assert_eq!(right("http://www.virustotal.com/_ah/x").as_deref(), Some("https://www.virustotal.com/_ah/x"));
    assert_eq!(right("https://upload.virustotal.com/x").as_deref(), Some("https://upload.virustotal.com/x"));
    for wrong in ["https://evilvirustotal.com/x", "https://virustotal.com.evil.com/x", "https://virustotal.com@evil.com/", "file:///c:/x", ""] {
      assert_eq!(right(wrong), None, "{wrong}");
    }
  }

  #[test]
  fn files_take_turns() {
    let (now, again, mut last) = (Instant::now(), Duration::from_secs(20), None);
    let mut turn = |after: u64| next_turn(&mut last, now + Duration::from_secs(after), again).duration_since(now).as_secs();
    assert_eq!([turn(0), turn(1), turn(20), turn(40)], [20, 40, 60, 80]);
    assert_eq!(turn(200), 220); // nothing for a while
  }

  #[test]
  fn waits_for_the_result() {
    let state = |status: &str| (200, format!(r#"{{"data":{{"attributes":{{"status":"{status}","date":9,"stats":{RESULTS},"results":{NAMES}}}}}}}"#));
    let (api, asked) = server(vec![state("queued"), (429, String::new()), (503, "<html>".to_string()), (500, String::new()), state("in-progress"), state("completed")]);
    assert_eq!(block_on(wait_for(&api, KEY, "ab12==", Duration::from_millis(1))), Ok(three_of_63(9)));
    assert_eq!(asked.join().unwrap()[0].line, "get /analyses/ab12== http/1.1");
  }

  #[test]
  fn a_silent_connection_is_given_up() {
    let longest = Duration::from_millis(400);
    let since = Instant::now();
    let never = std::future::pending::<Result<(), Problem>>();
    assert_eq!(block_on(while_it_moves(never, &Mutex::new(since), longest)), Err(problem("offline", "No answer")));
    assert!(since.elapsed() >= longest);
    // Slow, but it moves: as long as it takes
    let moved = Mutex::new(Instant::now());
    let since = Instant::now();
    let slow = async {
      for _ in 0..6 {
        tokio::time::sleep(Duration::from_millis(150)).await;
        *lock(&moved) = Instant::now();
      }
      Ok(7)
    };
    assert_eq!(block_on(while_it_moves(slow, &moved, longest)), Ok(7));
    assert!(since.elapsed() > longest * 2);
    // Its own problem comes through
    let refused = async { Err::<(), _>(problem("limit", "")) };
    assert_eq!(block_on(while_it_moves(refused, &Mutex::new(Instant::now()), longest)), Err(problem("limit", "")));
  }

  // Each piece sent counts, up to the last one
  #[test]
  fn the_pieces_say_it_moves() {
    let long_ago = Instant::now().checked_sub(Duration::from_secs(60)).unwrap();
    let moved = Arc::new(Mutex::new(long_ago));
    let file = File::open(file("moves.bin", &[1; 10])).unwrap();
    let mut body = FileBody { head: Some(Bytes::from_static(b"a")), file, left: 10, size: 10, tail: Some(Bytes::from_static(b"z")), steps: Steps::default(), unread: Arc::default(), moved: moved.clone(), tell: Box::new(|_| {}) };
    for _ in 0..3 {
      *lock(&moved) = long_ago;
      assert!(matches!(Pin::new(&mut body).poll_frame(&mut Context::from_waker(std::task::Waker::noop())), Poll::Ready(Some(Ok(_)))));
      assert!(lock(&moved).elapsed() < Duration::from_secs(30));
    }
  }

  #[test]
  fn the_window_stays_on_its_screen() {
    assert_eq!(around(500, 300, 0, 1000), 350);
    assert_eq!(around(950, 300, 0, 1000), 700); // too low: moved up
    assert_eq!(around(-990, 300, -1000, -700), -1000); // a screen above
    assert_eq!(around(300, 900, 0, 600), 0); // taller than the screen
  }

  #[test]
  fn no_key_until_syncr_gives_it() {
    let set = |config| *lock(&CONFIG) = config;
    assert_eq!(key(), Err(problem("locked", "")));
    set(Some(Config { on: true, key: None, upload: true }));
    assert_eq!(key(), Err(problem("no-key", "")));
    set(Some(Config { on: true, key: Some(KEY.into()), upload: true }));
    assert_eq!(key(), Ok(KEY.to_string()));
    set(None); // locked again
    assert_eq!(key(), Err(problem("locked", "")));
  }

  #[test]
  fn hidden_characters_show() {
    assert_eq!(shown_name(Path::new("C:\\a\\photo\u{202e}gpj.exe")), "photo?gpj.exe");
    assert_eq!(shown_name(Path::new("C:\\a\\l'été 🎮.exe")), "l'été 🎮.exe");
  }

  // On a key of its own, not Explorer's
  #[test]
  fn the_menu_item_comes_and_goes() {
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_SZ};
    let read = |key: &str| {
      let (mut text, mut size) = ([0u16; 200], 400u32);
      let code = unsafe { RegGetValueW(HKEY_CURRENT_USER, wide(key).as_ptr(), wide("").as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), text.as_mut_ptr().cast(), &mut size) };
      (code == 0).then(|| String::from_utf16_lossy(&text[..(size as usize / 2) - 1]))
    };
    let key = format!(r"Software\SyncR tests {}", std::process::id());
    let command = format!(r"{key}\command");
    add_item(&key, "Analyser avec VirusTotal é", "C:\\i.ico", "C:\\a b\\SyncR.exe").unwrap();
    assert_eq!(read(&key).as_deref(), Some("Analyser avec VirusTotal é"));
    assert_eq!(read(&command).as_deref(), Some(r#""C:\a b\SyncR.exe" --virustotal "%1""#));
    remove_key(&key).unwrap();
    assert_eq!(read(&command), None);
    remove_key(&key).unwrap(); // not there: fine
  }
}
