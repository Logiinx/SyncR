// The Hardware module's admin helper, seen from SyncR (the helper itself: hardware-helper/, built
// by build.rs and carried in SyncR). The CPU temperature and power need admin rights SyncR doesn't have:
// the helper, set up once through an admin prompt, answers one reading per question over a local
// pipe. Here: asking it, knowing why it can't answer, and setting it up or removing it. It also
// moves the windows of apps run as administrator for Window Layout (move_window), and counts a
// game's pictures for the Performance overlay (Frames).
// Nothing here may panic (panic = "abort").

use super::{registry, wide};
use std::ffi::OsStr;
use std::path::PathBuf;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};

#[allow(dead_code)] // the helper uses some of these that SyncR doesn't
pub mod shared {
  include!("../hardware-helper/src/shared.rs");
}

const HELPER: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/syncr-hardware.exe"));

// Why there's no CPU temperature, for the settings window (hardware.ts has the same names)
pub const OK: &str = "ok";
pub const UNSUPPORTED: &str = "unsupported"; // not a Ryzen: the page doesn't offer it
pub const NO_PAWNIO: &str = "noPawnio";
pub const NO_HELPER: &str = "noHelper"; // not set up (or removed)
pub const NOT_RUNNING: &str = "notRunning"; // set up, but not answering
pub const OUTDATED: &str = "outdated"; // set up by an older SyncR: needs updating
pub const FAILED: &str = "failed"; // this reading failed

// Belongs to the reading thread (hardware.rs); dropping it closes the pipe, so the helper rests
pub struct Reader {
  supported: bool,
  client: Option<Client>,
  missing: Option<(Instant, &'static str)>, // no helper to ask: since when, and why
  failures: u32, // failed readings in a row
  answered: Option<SystemTime>, // its last answer
  gaps: Gaps,
}

type Reading = (Option<f64>, Option<f64>, &'static str); // °C, W, why not

// The helper opens PawnIO once per connection: after this many failed readings in a row (PawnIO was
// updated), a new connection opens it again
const MOST_FAILURES: u32 = 5;
// The power is measured since the answer before. Longer ago than this (the PC slept, which can set the
// CPU's own counter back to 0), it's wrong. By the clock on the wall: it goes on during sleep.
const TOO_LONG: Duration = Duration::from_secs(30);

// A missing helper is looked for again only this often (not on every reading), or at once after
// a set-up or removal (RETRY_NOW)
const RETRY: Duration = Duration::from_secs(5);
static RETRY_NOW: AtomicBool = AtomicBool::new(false);

impl Reader {
  pub fn new() -> Reader {
    Reader { supported: ryzen(), client: None, missing: None, failures: 0, answered: None, gaps: Gaps::default() }
  }

  pub fn read(&mut self) -> Reading {
    let asked = Instant::now();
    let reading = self.ask();
    let why = reading.0.is_none().then(|| why_none(reading.2, asked.elapsed()));
    if let Some(line) = self.gaps.after(why, asked, Instant::now()) {
      log::warn!("{line}");
    }
    reading
  }

  fn ask(&mut self) -> Reading {
    if !self.supported {
      return (None, None, UNSUPPORTED);
    }
    if self.client.is_none() {
      if let Some((since, state)) = self.missing {
        if since.elapsed() < RETRY && !RETRY_NOW.swap(false, Ordering::SeqCst) {
          return (None, None, state);
        }
      }
      RETRY_NOW.store(false, Ordering::SeqCst);
      let state = if !pawnio_installed() {
        NO_PAWNIO
      } else {
        self.client = Client::connect(shared::PIPE);
        if self.client.is_some() {
          OK
        } else if installed() {
          NOT_RUNNING
        } else {
          NO_HELPER
        }
      };
      if state != OK {
        self.missing = Some((Instant::now(), state));
        return (None, None, state);
      }
      self.missing = None;
    }
    let answer = self.client.as_ref().and_then(Client::ask);
    let Some(answer) = answer else {
      self.client = None; // gone (stopped, or being updated): tried again next time
      return (None, None, NOT_RUNNING);
    };
    let (celsius, watts, state) = reading_from(&answer);
    let before = self.answered.replace(SystemTime::now());
    let recent = before.is_some_and(|at| at.elapsed().is_ok_and(|ago| ago < TOO_LONG));
    self.failures = if state == FAILED { self.failures + 1 } else { 0 };
    if state == NO_PAWNIO || self.failures >= MOST_FAILURES {
      self.client = None;
      self.missing = Some((Instant::now(), state));
      self.failures = 0;
    }
    (celsius, watts.filter(|_| recent), state)
  }
}

// Why a reading has no temperature, for the problem log. A helper that closed cuts the pipe at once; one
// that's only late (the whole PC hung for a moment) uses up the wait.
fn why_none(state: &str, took: Duration) -> &'static str {
  match state {
    NOT_RUNNING if took >= Duration::from_millis(WAIT_MS as u64 * 9 / 10) => "the helper didn't answer in time",
    NOT_RUNNING => "the helper closed",
    OK => "the sensor was busy (another program reads it too) or gave nothing",
    FAILED => "the reading failed",
    NO_PAWNIO => "PawnIO doesn't answer",
    OUTDATED => "the helper is from another version",
    _ => "no helper",
  }
}

// The times without a temperature after there was one, for the problem log: the widget's line just
// disappears, and nothing else says when, or why. One line when it's back, or once it has lasted.
#[derive(Default)]
struct Gaps {
  had_one: bool, // before the first temperature it isn't a gap: no helper, or not started yet
  gap: Option<Gap>,
}

struct Gap {
  since: Instant,
  why: &'static str, // the first reason: what follows is only the way back
  told: bool,
}

const LASTING: Duration = Duration::from_secs(10); // as the widget's "helper stopped" (hardware.ts)

impl Gaps {
  // After each reading, `why` it has no temperature (None: it has one). The line to log, if any.
  fn after(&mut self, why: Option<&'static str>, asked: Instant, now: Instant) -> Option<String> {
    let Some(why) = why else {
      self.had_one = true;
      let gap = self.gap.take()?;
      return Some(format!("CPU temperature back, missing for {:.1} s: {}", now.duration_since(gap.since).as_secs_f64(), gap.why));
    };
    if !self.had_one {
      return None;
    }
    let gap = self.gap.get_or_insert(Gap { since: asked, why, told: false });
    if gap.told || now.duration_since(gap.since) < LASTING {
      return None;
    }
    gap.told = true;
    Some(format!("CPU temperature still missing after {} s: {}", LASTING.as_secs(), gap.why))
  }
}

// The helper's answer line (shared.rs)
fn reading_from(answer: &str) -> Reading {
  let mut words = answer.split(' ');
  if words.next() != Some(&shared::VERSION.to_string()) {
    return (None, None, OUTDATED);
  }
  // A number, or "-" when the helper couldn't read that one
  let number = |word: &str| word.parse::<f64>().ok().filter(|n| n.is_finite());
  match (words.next(), words.next(), words.next(), words.next()) {
    (Some("ok"), Some(celsius), Some(watts), None) => (number(celsius), number(watts), OK),
    (Some(shared::NO_PAWNIO), None, None, None) => (None, None, NO_PAWNIO),
    (Some(shared::UNSUPPORTED), None, None, None) => (None, None, UNSUPPORTED),
    _ => (None, None, FAILED),
  }
}

// An AMD CPU of the families PawnIO's AMD module reads (0x17-0x1A: every Ryzen so far), as
// Windows describes it: "AMD64 Family 25 Model 33 Stepping 2"
fn ryzen() -> bool {
  let amd = registry::cpu_text("VendorIdentifier").is_some_and(|vendor| vendor == "AuthenticAMD");
  let family = registry::cpu_text("Identifier").and_then(|identifier| {
    let mut words = identifier.split_whitespace().skip_while(|word| *word != "Family");
    words.nth(1)?.parse::<u32>().ok()
  });
  amd && family.is_some_and(|family| (0x17..=0x1A).contains(&family))
}

// One of Windows' own folders, wherever it was moved to
pub fn known_folder(id: &windows_sys::core::GUID) -> Option<PathBuf> {
  use std::os::windows::ffi::OsStringExt;
  use windows_sys::Win32::System::Com::CoTaskMemFree;
  use windows_sys::Win32::UI::Shell::SHGetKnownFolderPath;
  let mut path: windows_sys::core::PWSTR = null_mut();
  // path receives a text ending in 0, freed below (also on failure, as Windows asks)
  let result = unsafe { SHGetKnownFolderPath(id, 0, null_mut(), &mut path) };
  let folder = (result >= 0 && !path.is_null()).then(|| {
    // path is a text ending in 0
    let length = (0..).take_while(|&i| unsafe { *path.add(i) } != 0).count();
    PathBuf::from(std::ffi::OsString::from_wide(unsafe { std::slice::from_raw_parts(path, length) }))
  });
  unsafe { CoTaskMemFree(path.cast()) };
  folder
}

fn program_files() -> Option<PathBuf> {
  known_folder(&windows_sys::Win32::UI::Shell::FOLDERID_ProgramFiles)
}

fn pawnio_installed() -> bool {
  program_files().is_some_and(|folder| folder.join(r"PawnIO\PawnIOLib.dll").is_file())
}

fn installed_exe() -> Option<PathBuf> {
  Some(program_files()?.join(shared::FOLDER).join(shared::EXE))
}

fn installed() -> bool {
  installed_exe().is_some_and(|exe| exe.is_file())
}

// The program at the other end of the pipe is the helper set up in Program Files (only admins
// can put a program there), not another one that took the pipe's name first
fn genuine(pipe: HANDLE) -> bool {
  use windows_sys::Win32::System::Pipes::GetNamedPipeServerProcessId;
  use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
  let Some(wanted) = installed_exe() else { return false };
  let mut id = 0u32;
  // pipe is the open pipe; id receives its server's process id
  if unsafe { GetNamedPipeServerProcessId(pipe, &mut id) } == 0 {
    return false;
  }
  // A handle that may only ask for the program's name, closed below
  let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, id) };
  if process.is_null() {
    return false;
  }
  let mut path = [0u16; 1024];
  let mut size = path.len() as u32;
  // path has room for size characters
  let named = unsafe { QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, path.as_mut_ptr(), &mut size) } != 0;
  unsafe { CloseHandle(process) };
  named && String::from_utf16_lossy(&path[..size as usize]).to_lowercase() == wanted.to_string_lossy().to_lowercase()
}

// The pipe, with a time limit on each question: a stuck helper must not stop the other readings
pub struct Client {
  pipe: HANDLE,
  event: HANDLE,
}

// Asks the helper to move a window Windows won't let SyncR move (window_layout.rs). False when it
// can't: no helper, one of another version, or Windows refuses it too.
pub fn move_window(asked: &shared::Move) -> bool {
  Client::connect(shared::MOVE_PIPE).is_some_and(|client| client.ask_move(asked))
}

// Asks the helper how many pictures a game shows (performance_overlay.rs). It listens to that game from
// the first question until `rest` (or until this is dropped).
#[derive(Default)]
pub struct Frames {
  client: Option<Client>,
  missing: Option<Instant>, // no helper to ask, since when
}

#[derive(Clone)]
pub struct Count {
  pub shown: f64,        // pictures a second
  pub real: Option<f64>, // of which the game's own; None: not known
  pub low1: Option<f64>,  // the slowest 1 % of the last minute, as pictures a second; None: too few pictures
  pub low01: Option<f64>, // the slowest 0.1 %
  pub waits: Vec<u32>, // the longest wait in each tenth of a second of the last 10 s, in tenths of a ms (0: nothing yet)
}

impl Count {
  // Pictures for each real frame: the waits are already divided by it, by the same rule (frames.rs, stats)
  pub fn together(&self) -> u32 {
    self.real.filter(|real| *real > 0.0).map_or(1, |real| (self.shown / real).round().clamp(1.0, 8.0) as u32)
  }

  // The game's own frames a second: all of them, unless some are generated
  pub fn own(&self) -> f64 {
    self.real.filter(|_| self.together() > 1).unwrap_or(self.shown)
  }
}

impl Frames {
  // None: that program shows nothing right now, or no helper of this version answers. card: the helper
  // follows the graphics card's work too, for `minute`.
  pub fn count(&mut self, program: u32, card: bool) -> Option<Count> {
    if self.client.is_none() {
      if self.missing.is_some_and(|since| since.elapsed() < RETRY) {
        return None;
      }
      self.client = Client::connect(shared::FRAMES_PIPE);
      self.missing = self.client.is_none().then(Instant::now);
    }
    count_from(&self.ask(program, if card { shared::COUNT_CARD } else { shared::COUNT }, FRAMES_LONGEST)?)
  }

  // Its last minute, picture by picture, as the helper writes it (shared.rs, MINUTE)
  pub fn minute(&mut self, program: u32) -> Option<String> {
    minute_from(&self.ask(program, shared::MINUTE, MINUTE_LONGEST)?).map(str::to_string)
  }

  fn ask(&mut self, program: u32, asked: u16, longest: usize) -> Option<String> {
    let mut question = [0u8; shared::FRAMES_BYTES];
    // The version's upper half is 0: there is room for what is asked
    question[..4].copy_from_slice(&(shared::VERSION | u32::from(asked) << 16).to_le_bytes());
    question[4..].copy_from_slice(&program.to_le_bytes());
    let answer = self.client.as_ref()?.line(&mut question, longest);
    if answer.is_none() {
      self.rest(); // gone (stopped, or being updated)
      self.missing = Some(Instant::now());
    }
    answer
  }

  // No game any more: closes the pipe, so the helper stops listening
  pub fn rest(&mut self) {
    self.client = None;
  }
}

const MOST_WAITS: usize = 100;
const FRAMES_LONGEST: usize = 1024; // 100 waits of the graph, at most 6 characters each, and the numbers
const MINUTE_LONGEST: usize = 2 * 1024 * 1024; // 20,000 of each at most (frames.rs), usually under 200 KB

fn minute_from(answer: &str) -> Option<&str> {
  let minute = answer.strip_prefix(&format!("{} ok ", shared::VERSION))?;
  // It goes in a file as it is: only what is expected
  (minute.starts_with('P') && minute.bytes().all(|byte| byte.is_ascii_digit() || b"PRGC ,/-".contains(&byte))).then_some(minute)
}

// "<VERSION> ok <shown> <real> <1 % low> <0.1 % low> <graph>" (shared.rs)
fn count_from(answer: &str) -> Option<Count> {
  let mut words = answer.split(' ');
  if words.next()? != shared::VERSION.to_string() || words.next()? != "ok" {
    return None;
  }
  let number = |word: &str| word.parse::<f64>().ok().filter(|n| n.is_finite() && *n >= 0.0);
  let (shown, real) = (number(words.next()?)?, number(words.next()?));
  let (low1, low01) = (number(words.next()?), number(words.next()?));
  let waits = words.next()?.split(',').take(MOST_WAITS).map(|wait| wait.parse().unwrap_or(0)).collect();
  Some(Count { shown, real, low1, low01, waits })
}

// The helper as Settings → App shows it, also while Hardware is off. Asked on the window pipe, which
// only answers the SyncR that set it up: refused there counts as outdated, as Update fixes both.
fn state() -> &'static str {
  if !installed() {
    return if !ryzen() {
      UNSUPPORTED
    } else if !pawnio_installed() {
      NO_PAWNIO
    } else {
      NO_HELPER
    };
  }
  let hello = shared::Move { window: 0, action: shared::Action::Hello, x: 0, y: 0, width: 0, height: 0 };
  match Client::connect(shared::MOVE_PIPE) {
    Some(client) if client.ask_move(&hello) => OK,
    Some(_) => OUTDATED,
    None if pipe_exists(shared::PIPE) => OUTDATED, // before version 5: no window pipe
    None => NOT_RUNNING,
  }
}

fn pipe_exists(name: &str) -> bool {
  use windows_sys::Win32::Foundation::{GetLastError, ERROR_FILE_NOT_FOUND};
  use windows_sys::Win32::System::Pipes::WaitNamedPipeW;
  let name = wide(name);
  // name ends in 0; a busy pipe gives another error than a missing one
  unsafe { WaitNamedPipeW(name.as_ptr(), 1) != 0 || GetLastError() != ERROR_FILE_NOT_FOUND }
}

#[tauri::command]
pub async fn hardware_helper_state() -> &'static str {
  tauri::async_runtime::spawn_blocking(state).await.unwrap_or(NOT_RUNNING)
}

// Used by one thread at a time
unsafe impl Send for Client {}

const WAIT_MS: u32 = 1000;

impl Client {
  fn connect(name: &str) -> Option<Client> {
    use windows_sys::Win32::Foundation::{GetLastError, ERROR_PIPE_BUSY, GENERIC_READ};
    use windows_sys::Win32::Storage::FileSystem::{CreateFileW, FILE_FLAG_OVERLAPPED, FILE_WRITE_DATA, OPEN_EXISTING};
    use windows_sys::Win32::System::Pipes::WaitNamedPipeW;
    use windows_sys::Win32::System::Threading::CreateEventW;
    let name = wide(name);
    // name ends in 0. Read, and write data (the question): exactly what the helper allows.
    let open = || unsafe { CreateFileW(name.as_ptr(), GENERIC_READ | FILE_WRITE_DATA, 0, null(), OPEN_EXISTING, FILE_FLAG_OVERLAPPED, null_mut()) };
    let mut pipe = open();
    // Busy: the helper answers one at a time, and a reading thread that was just stopped (module
    // turned off and on) may still be finishing its question. It lets go within a second.
    if pipe == INVALID_HANDLE_VALUE && unsafe { GetLastError() } == ERROR_PIPE_BUSY {
      // name ends in 0
      if unsafe { WaitNamedPipeW(name.as_ptr(), 1500) } != 0 {
        pipe = open();
      }
    }
    if pipe == INVALID_HANDLE_VALUE {
      return None;
    }
    if !genuine(pipe) {
      unsafe { CloseHandle(pipe) };
      return None;
    }
    // A manual-reset event for the overlapped reads and writes
    let event = unsafe { CreateEventW(null(), 1, 0, null()) };
    if event.is_null() {
      unsafe { CloseHandle(pipe) };
      return None;
    }
    Some(Client { pipe, event })
  }

  // One reading: the helper's answer line, without its end
  fn ask(&self) -> Option<String> {
    self.line(&mut [b'?'], 64)
  }

  // The answer line to a question, without its end; None when it's longer than `longest`
  fn line(&self, question: &mut [u8], longest: usize) -> Option<String> {
    if self.transfer(true, question)? != question.len() {
      return None;
    }
    let mut answer = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
      let read = self.transfer(false, &mut chunk)?;
      if read == 0 || answer.len() + read > longest {
        return None;
      }
      answer.extend_from_slice(&chunk[..read]);
      if chunk[..read].contains(&b'\n') {
        break;
      }
    }
    let line = answer.split(|&byte| byte == b'\n').next()?;
    String::from_utf8(line.to_vec()).ok()
  }

  // One question about a window: done?
  fn ask_move(&self, asked: &shared::Move) -> bool {
    let (mut question, mut answer) = (asked.to_bytes(), [shared::REFUSED]);
    self.transfer(true, &mut question) == Some(question.len()) && self.transfer(false, &mut answer) == Some(1) && answer[0] == shared::MOVED
  }

  // Writes or reads buffer, waiting at most WAIT_MS; the bytes moved
  fn transfer(&self, write: bool, buffer: &mut [u8]) -> Option<usize> {
    use windows_sys::Win32::Foundation::{GetLastError, ERROR_IO_PENDING};
    use windows_sys::Win32::Storage::FileSystem::{ReadFile, WriteFile};
    use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, GetOverlappedResultEx, OVERLAPPED};
    let mut overlapped = OVERLAPPED { hEvent: self.event, ..Default::default() };
    let length = buffer.len() as u32;
    // pipe was opened for overlapped use; buffer and overlapped stay alive until the transfer is
    // over (finished, or cancelled and waited for below)
    unsafe {
      let started = if write {
        WriteFile(self.pipe, buffer.as_ptr(), length, null_mut(), &mut overlapped)
      } else {
        ReadFile(self.pipe, buffer.as_mut_ptr(), length, null_mut(), &mut overlapped)
      };
      if started == 0 && GetLastError() != ERROR_IO_PENDING {
        return None;
      }
      let mut moved = 0u32;
      if GetOverlappedResultEx(self.pipe, &overlapped, &mut moved, WAIT_MS, 0) == 0 {
        CancelIoEx(self.pipe, &overlapped);
        GetOverlappedResult(self.pipe, &overlapped, &mut moved, 1); // waits for the cancel
        return None;
      }
      Some(moved as usize)
    }
  }
}

impl Drop for Client {
  fn drop(&mut self) {
    // both were opened in connect and are closed only here
    unsafe {
      CloseHandle(self.pipe);
      CloseHandle(self.event);
    }
  }
}

// --- Setting up and removing (each one admin prompt) ---

// One admin prompt at a time: a switch turned on twice quickly would open two
static ASKING: Mutex<()> = Mutex::new(());

// Sets up (or updates) the helper. if_missing: only when it isn't set up yet (turning the module
// on). Answers "ok", "declined" (the user said No), "failed", or why it can't (UNSUPPORTED...).
#[tauri::command]
pub async fn hardware_helper_setup(window: tauri::WebviewWindow, if_missing: bool) -> String {
  let result = tauri::async_runtime::spawn_blocking(move || {
    let Ok(_asking) = ASKING.try_lock() else { return "declined" };
    if !ryzen() {
      return UNSUPPORTED;
    }
    if !pawnio_installed() {
      return NO_PAWNIO;
    }
    if if_missing && installed() {
      return OK;
    }
    let Ok(syncr) = std::env::current_exe() else { return "failed" };
    let mut arguments = std::ffi::OsString::from("--install \"");
    arguments.push(syncr.as_os_str());
    arguments.push("\"");
    let result = run_as_admin(&window, &arguments);
    // Windows starts it a moment later: Settings would say "Stopped" until its next look
    if result == OK {
      for _ in 0..30 {
        if state() == OK {
          break;
        }
        std::thread::sleep(Duration::from_millis(100));
      }
    }
    result
  })
  .await;
  RETRY_NOW.store(true, Ordering::SeqCst);
  super::read_now();
  result.unwrap_or("failed").to_string()
}

#[tauri::command]
pub async fn hardware_helper_remove(window: tauri::WebviewWindow) -> String {
  let result = tauri::async_runtime::spawn_blocking(move || {
    let Ok(_asking) = ASKING.try_lock() else { return "declined" };
    run_as_admin(&window, OsStr::new("--uninstall"))
  })
  .await;
  RETRY_NOW.store(true, Ordering::SeqCst);
  super::read_now();
  result.unwrap_or("failed").to_string()
}

// Writes the helper to a new temp folder and runs it through the admin prompt, then removes it.
// window: the one the prompt belongs to, so it opens in front of it
fn run_as_admin(window: &tauri::WebviewWindow, arguments: &OsStr) -> &'static str {
  use windows_sys::Win32::Foundation::{GetLastError, ERROR_CANCELLED};
  use windows_sys::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject};
  use windows_sys::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};
  use windows_sys::Win32::UI::WindowsAndMessaging::SW_HIDE;
  let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |since| since.as_nanos());
  let folder = std::env::temp_dir().join(format!("SyncR-hardware-{}-{stamp}", std::process::id()));
  // create_dir (not _all): fails if something made that folder first
  if std::fs::create_dir(&folder).is_err() {
    return "failed";
  }
  let exe = folder.join(shared::EXE);
  let result = (|| {
    std::fs::write(&exe, HELPER).ok()?;
    // Kept open until the helper is done, so no other program can change, replace or delete it
    // before the admin prompt runs it (Windows can still read it to run it); read back through
    // that handle, so what runs is surely ours
    let mut kept = {
      use std::os::windows::fs::OpenOptionsExt;
      use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;
      std::fs::OpenOptions::new().read(true).share_mode(FILE_SHARE_READ).open(&exe).ok()?
    };
    let mut written = Vec::with_capacity(HELPER.len());
    std::io::Read::read_to_end(&mut kept, &mut written).ok()?;
    if written != HELPER {
      return None;
    }
    let (verb, file, parameters) = (wide("runas"), wide(exe.as_os_str()), wide(arguments));
    let mut info = SHELLEXECUTEINFOW {
      cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
      fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC,
      hwnd: window.hwnd().map_or(null_mut(), |hwnd| hwnd.0 as _),
      lpVerb: verb.as_ptr(),
      lpFile: file.as_ptr(),
      lpParameters: parameters.as_ptr(),
      nShow: SW_HIDE,
      ..Default::default()
    };
    // info is filled as Windows asks, its texts end in 0 and outlive the call; on success
    // hProcess is the helper, closed below
    let started = unsafe { ShellExecuteExW(&mut info) } != 0;
    let declined = !started && unsafe { GetLastError() } == ERROR_CANCELLED;
    // The prompt is closed (Yes or No): Windows may put another window in front, so SyncR's comes back
    let _ = window.set_focus();
    if !started {
      return Some(if declined { "declined" } else { "failed" });
    }
    let mut code = 1u32;
    unsafe {
      WaitForSingleObject(info.hProcess, 120_000);
      GetExitCodeProcess(info.hProcess, &mut code);
      CloseHandle(info.hProcess);
    }
    drop(kept);
    Some(if code == 0 { OK } else { "failed" })
  })();
  // The helper may still hold its file for a moment
  for _ in 0..20 {
    if std::fs::remove_dir_all(&folder).is_ok() {
      break;
    }
    std::thread::sleep(std::time::Duration::from_millis(100));
  }
  result.unwrap_or("failed")
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn reads_the_temperature_answer() {
    let read = |answer: &str| reading_from(&format!("{} {answer}", shared::VERSION));
    assert_eq!(read("ok 52.125 88.5"), (Some(52.125), Some(88.5), OK));
    assert_eq!(read("ok 52.125 -"), (Some(52.125), None, OK));
    assert_eq!((read("nopawnio").2, read("unsupported").2, read("failed").2, read("ok 5").2), (NO_PAWNIO, UNSUPPORTED, FAILED, FAILED));
    assert_eq!(reading_from("1 ok 52 88"), (None, None, OUTDATED));
  }

  #[test]
  fn tells_a_late_helper_from_a_closed_one() {
    assert_eq!(why_none(NOT_RUNNING, Duration::from_millis(1003)), "the helper didn't answer in time");
    assert_eq!(why_none(NOT_RUNNING, Duration::from_millis(2)), "the helper closed");
    assert!(why_none(OK, Duration::from_millis(210)).starts_with("the sensor was busy"));
  }

  // Through a real pipe: a helper that takes the question and hangs, and one that closes
  #[test]
  fn a_hung_helper_is_late_and_a_stopped_one_closed() {
    use windows_sys::Win32::Foundation::GENERIC_READ;
    use windows_sys::Win32::Storage::FileSystem::{CreateFileW, ReadFile, FILE_FLAG_OVERLAPPED, FILE_WRITE_DATA, OPEN_EXISTING, PIPE_ACCESS_DUPLEX};
    use windows_sys::Win32::System::Pipes::{ConnectNamedPipe, CreateNamedPipeW, PIPE_TYPE_BYTE, PIPE_WAIT};
    use windows_sys::Win32::System::Threading::CreateEventW;
    for (hangs, why) in [(true, "the helper didn't answer in time"), (false, "the helper closed")] {
      let name = wide(&format!(r"\\.\pipe\SyncR-test-gap-{}-{hangs}", std::process::id()));
      let server = unsafe { CreateNamedPipeW(name.as_ptr(), PIPE_ACCESS_DUPLEX, PIPE_TYPE_BYTE | PIPE_WAIT, 1, 64, 64, 0, null()) } as usize;
      let helper = std::thread::spawn(move || {
        let (server, mut question, mut moved) = (server as HANDLE, [0u8; 1], 0u32);
        unsafe {
          ConnectNamedPipe(server, null_mut());
          ReadFile(server, question.as_mut_ptr(), 1, &mut moved, null_mut());
          if hangs {
            ReadFile(server, question.as_mut_ptr(), 1, &mut moved, null_mut()); // until SyncR gives up
          }
          CloseHandle(server);
        }
      });
      let pipe = unsafe { CreateFileW(name.as_ptr(), GENERIC_READ | FILE_WRITE_DATA, 0, null(), OPEN_EXISTING, FILE_FLAG_OVERLAPPED, null_mut()) };
      assert_ne!(pipe, INVALID_HANDLE_VALUE);
      let mut reader = Reader::new();
      reader.supported = true;
      reader.client = Some(Client { pipe, event: unsafe { CreateEventW(null(), 1, 0, null()) } });
      reader.gaps.had_one = true;
      assert_eq!(reader.read(), (None, None, NOT_RUNNING));
      assert_eq!(reader.gaps.gap.as_ref().map(|gap| gap.why), Some(why));
      helper.join().unwrap();
    }
  }

  #[test]
  fn logs_each_time_without_a_temperature() {
    let start = Instant::now();
    let at = |ms: u64| start + Duration::from_millis(ms);
    let mut gaps = Gaps::default();
    // Not started yet: no gap, however long
    assert_eq!(gaps.after(Some("the helper closed"), at(0), at(0)), None);
    assert_eq!(gaps.after(Some("the helper closed"), at(20_000), at(20_000)), None);
    assert_eq!(gaps.after(None, at(21_000), at(21_001)), None);
    assert_eq!(gaps.after(None, at(22_000), at(22_001)), None);
    // A short one: one line, from the first question without an answer, with the first reason
    assert_eq!(gaps.after(Some("the helper didn't answer in time"), at(23_000), at(24_000)), None);
    assert_eq!(gaps.after(Some("the helper closed"), at(24_100), at(24_101)), None);
    assert_eq!(gaps.after(None, at(24_600), at(24_601)).as_deref(), Some("CPU temperature back, missing for 1.6 s: the helper didn't answer in time"));
    assert_eq!(gaps.after(None, at(25_000), at(25_001)), None);
    // A long one: said once while it lasts, and when it's back
    assert_eq!(gaps.after(Some("the helper closed"), at(30_000), at(30_001)), None);
    assert_eq!(gaps.after(Some("the helper closed"), at(39_000), at(39_001)), None);
    assert_eq!(gaps.after(Some("the helper closed"), at(40_000), at(40_001)).as_deref(), Some("CPU temperature still missing after 10 s: the helper closed"));
    assert_eq!(gaps.after(Some("the helper closed"), at(50_000), at(50_001)), None);
    assert_eq!(gaps.after(None, at(60_000), at(60_000)).as_deref(), Some("CPU temperature back, missing for 30.0 s: the helper closed"));
  }

  #[test]
  fn reads_the_frames_answer() {
    let count = |answer: &str| count_from(&format!("{} {answer}", shared::VERSION)).map(|count| (count.shown, count.real));
    assert_eq!(count("ok 160.2 80.1 128.0 - 62,63,62"), Some((160.2, Some(80.1))));
    assert_eq!(count("ok 60.0 - - - 0,0"), Some((60.0, None)));
    for nothing in ["none", "failed", "ok", "ok -", "ok NaN - - - 0", "ok -5 - - - 0"] {
      assert_eq!(count(nothing), None, "{nothing}");
    }
    let count = count_from(&format!("{} ok 160.2 80.1 128.0 - 62,63,0", shared::VERSION)).unwrap();
    assert_eq!((count.low1, count.low01, &count.waits), (Some(128.0), None, &vec![62, 63, 0]));
    assert!(count_from("1 ok 60.0 - - - 0").is_none()); // another version's
    let minute = "P6000,1000,-1 R G C6000/500/500";
    assert_eq!(minute_from(&format!("{} ok {minute}", shared::VERSION)), Some(minute));
    for wrong in [format!("{} none", shared::VERSION), format!("1 ok {minute}"), format!("{} ok P1\tR", shared::VERSION), format!("{} ok ", shared::VERSION)] {
      assert_eq!(minute_from(&wrong), None, "{wrong}");
    }
    let together = |shown: f64, real: Option<f64>| Count { shown, real, ..count.clone() }.together();
    assert_eq!([together(160.0, None), together(61.0, Some(60.0)), together(158.0, Some(40.0)), together(160.0, Some(0.0)), together(900.0, Some(1.0))], [1, 1, 4, 1, 8]);
    let own = |shown: f64, real: Option<f64>| Count { shown, real, ..count.clone() }.own();
    assert_eq!([own(160.0, None), own(61.0, Some(60.0)), own(61.0, Some(30.0)), own(160.0, Some(0.0))], [160.0, 61.0, 30.0, 160.0]);
  }

  // Longer than the pipe holds at once: it comes in pieces, and too long is refused
  #[test]
  fn a_long_answer_comes_whole() {
    use windows_sys::Win32::Foundation::GENERIC_READ;
    use windows_sys::Win32::Storage::FileSystem::{CreateFileW, ReadFile, WriteFile, FILE_FLAG_OVERLAPPED, FILE_WRITE_DATA, OPEN_EXISTING, PIPE_ACCESS_DUPLEX};
    use windows_sys::Win32::System::Pipes::{ConnectNamedPipe, CreateNamedPipeW, PIPE_TYPE_BYTE, PIPE_WAIT};
    use windows_sys::Win32::System::Threading::CreateEventW;
    let long = format!("{} ok P{} R G C", shared::VERSION, vec!["1000"; 60_000].join(","));
    for (longest, comes) in [(MINUTE_LONGEST, true), (FRAMES_LONGEST, false)] {
      let name = wide(&format!(r"\\.\pipe\SyncR-test-{}-{longest}", std::process::id()));
      // As the helper makes its own (hardware-helper/src/main.rs)
      let server = unsafe { CreateNamedPipeW(name.as_ptr(), PIPE_ACCESS_DUPLEX, PIPE_TYPE_BYTE | PIPE_WAIT, 1, 1024, 1024, 0, null()) } as usize;
      let answer = format!("{long}\n");
      let helper = std::thread::spawn(move || {
        let (server, mut question, mut moved) = (server as HANDLE, [0u8; shared::FRAMES_BYTES], 0u32);
        unsafe {
          ConnectNamedPipe(server, null_mut());
          ReadFile(server, question.as_mut_ptr(), question.len() as u32, &mut moved, null_mut());
          WriteFile(server, answer.as_ptr(), answer.len() as u32, &mut moved, null_mut());
          CloseHandle(server);
        }
      });
      let pipe = unsafe { CreateFileW(name.as_ptr(), GENERIC_READ | FILE_WRITE_DATA, 0, null(), OPEN_EXISTING, FILE_FLAG_OVERLAPPED, null_mut()) };
      assert_ne!(pipe, INVALID_HANDLE_VALUE);
      let client = Client { pipe, event: unsafe { CreateEventW(null(), 1, 0, null()) } };
      let line = client.line(&mut [0; shared::FRAMES_BYTES], longest);
      drop(client); // a helper still writing stops
      assert_eq!(line.as_deref(), comes.then_some(long.as_str()));
      helper.join().unwrap();
    }
  }
}
