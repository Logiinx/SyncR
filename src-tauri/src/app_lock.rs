// Locking SyncR while it runs (appLock.ts): the page shows the cover, this has the rest. "Lock now"
// comes from the tray menu (lib.rs) or Ctrl+Alt+L anywhere in Windows, held only while the PIN lock
// is on, so the keys go back to other apps otherwise. SyncR also locks by itself, if chosen in
// Settings: when nobody touched the PC for a while, or when Windows locks. One thread does it all:
// it gets the key press, Windows' news (through a hidden window) and the page's changes as messages.
// Nothing here may panic: the app is built with panic = "abort", so a panic would close SyncR.

use crate::badge::{Badge, Click, Mark};
use crate::mouse_battery::wide;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{mpsc, OnceLock};
use tauri::{AppHandle, Emitter};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::RemoteDesktop::{WTSRegisterSessionNotification, NOTIFY_FOR_THIS_SESSION};
use windows_sys::Win32::System::SystemInformation::GetTickCount64;
use windows_sys::Win32::System::Threading::GetCurrentThreadId;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
  GetLastInputInfo, RegisterHotKey, UnregisterHotKey, LASTINPUTINFO, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
  CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, KillTimer, PeekMessageW, PostThreadMessageW, SetTimer, MSG, PBT_APMRESUMEAUTOMATIC,
  PM_NOREMOVE, WM_APP, WM_HOTKEY, WM_POWERBROADCAST, WM_TIMER, WM_WTSSESSION_CHANGE, WS_EX_TOOLWINDOW, WS_POPUP, WTS_SESSION_LOCK,
};

const SHORTCUT: i32 = 1;
const WM_CONFIG: u32 = WM_APP + 1; // the settings changed
const WM_WINDOWS_LOCKED: u32 = WM_APP + 2;
const WM_WOKE_UP: u32 = WM_APP + 3; // the PC, from sleep
const WINDOW_CLASS: &str = "SyncRAppLock";
const CHECK_EVERY: u32 = 15_000;
static LOCK_THREAD: OnceLock<u32> = OnceLock::new();

// What the page last said
static ON: AtomicBool = AtomicBool::new(false); // the PIN lock
static AWAY_MINUTES: AtomicU32 = AtomicU32::new(0); // 0: never
static WITH_WINDOWS: AtomicBool = AtomicBool::new(false);
static LOCKED: AtomicBool = AtomicBool::new(false);
static VIDEO_AT: AtomicU64 = AtomicU64::new(0); // when a video last moved forward in SyncR's players

/// The page locks (it knows whether it can: PIN lock on, not locked yet)
pub fn lock_now(app: &AppHandle) {
  let _ = app.emit_to("main", "lock-now", false);
}

// Nobody asked: no badge
fn lock_by_itself(app: &AppHandle) {
  let _ = app.emit_to("main", "lock-now", true);
}

/// A video moves forward in SyncR's players (video_window.rs, every 5 s): not away
pub fn video_plays() {
  VIDEO_AT.store(unsafe { GetTickCount64() }, Ordering::Relaxed);
}

/// Locked or unlocked, also at start. badge: what it says, when asked by the menu or the shortcut.
#[tauri::command]
pub fn app_locked(app: AppHandle, locked: bool, badge: Option<String>) {
  LOCKED.store(locked, Ordering::Relaxed);
  crate::messages_window::hide_while_locked(&app, locked);
  if let Some(text) = badge {
    crate::badge::show(Badge { mark: Some(Mark::Done), text, click: Click::Nothing });
  }
}

/// At start, and when the PIN lock or its settings change. on: the PIN lock · away: minutes, 0 for never.
#[tauri::command]
pub fn lock_config(app: AppHandle, on: bool, away: u32, with_windows: bool) {
  ON.store(on, Ordering::Relaxed);
  AWAY_MINUTES.store(away, Ordering::Relaxed);
  WITH_WINDOWS.store(with_windows, Ordering::Relaxed);
  if !on && LOCK_THREAD.get().is_none() {
    return;
  }
  let thread = *LOCK_THREAD.get_or_init(|| {
    let (started, id) = mpsc::channel();
    std::thread::spawn(move || listen(app, started));
    id.recv().unwrap_or(0)
  });
  if thread != 0 {
    unsafe { PostThreadMessageW(thread, WM_CONFIG, 0, 0) };
  }
}

fn listen(app: AppHandle, started: mpsc::Sender<u32>) {
  unsafe {
    let mut message: MSG = std::mem::zeroed();
    // Makes the thread's message queue, so the on/off messages posted to it aren't lost
    PeekMessageW(&mut message, null_mut(), 0, 0, PM_NOREMOVE);
    let _ = started.send(GetCurrentThreadId());
    let window = hidden_window();
    let mut held = false;
    let mut told = false; // Windows tells this window when it locks
    let mut timer = 0;
    let mut away = Away::new(GetTickCount64());
    while GetMessageW(&mut message, null_mut(), 0, 0) > 0 {
      let on = ON.load(Ordering::Relaxed);
      match message.message {
        WM_CONFIG => {
          if on && !held {
            held = RegisterHotKey(null_mut(), SHORTCUT, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, u32::from(b'L')) != 0;
            if !held {
              log::warn!("Lock now: Ctrl+Alt+L is already taken by another app");
            }
          } else if !on && held {
            UnregisterHotKey(null_mut(), SHORTCUT);
            held = false;
          }
          away = Away::new(GetTickCount64());
        }
        WM_HOTKEY => lock_now(&app),
        WM_WINDOWS_LOCKED if on && WITH_WINDOWS.load(Ordering::Relaxed) => lock_by_itself(&app),
        WM_TIMER | WM_WOKE_UP if message.hwnd.is_null() => {
          let limit = u64::from(AWAY_MINUTES.load(Ordering::Relaxed)) * 60_000;
          let now = GetTickCount64();
          if away.check(now, last_touched(now), limit) && on && !LOCKED.load(Ordering::Relaxed) {
            lock_by_itself(&app);
          }
        }
        _ => {
          DispatchMessageW(&message);
          continue;
        }
      }
      // Started with Windows, SyncR can come too early for this one: tried again at each check
      let with_windows = on && WITH_WINDOWS.load(Ordering::Relaxed);
      if with_windows && !told && !window.is_null() {
        told = WTSRegisterSessionNotification(window, NOTIFY_FOR_THIS_SESSION) != 0;
      }
      let checks = on && (AWAY_MINUTES.load(Ordering::Relaxed) > 0 || (with_windows && !told));
      if checks && timer == 0 {
        timer = SetTimer(null_mut(), 0, CHECK_EVERY, None);
      } else if !checks && timer != 0 {
        KillTimer(null_mut(), timer);
        timer = 0;
      }
    }
  }
}

// Never shown: Windows tells windows, not threads, that it locks or that the PC woke up
unsafe fn hidden_window() -> HWND {
  unsafe {
    let instance = GetModuleHandleW(null());
    let class = wide(WINDOW_CLASS);
    crate::taskbar::register(instance, &class, Some(window_proc));
    CreateWindowExW(WS_EX_TOOLWINDOW, class.as_ptr(), null(), WS_POPUP, 0, 0, 0, 0, null_mut(), null_mut(), instance, null())
  }
}

// On the same thread as the loop above, which does the rest
unsafe extern "system" fn window_proc(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
  unsafe {
    match message {
      WM_WTSSESSION_CHANGE if wparam as u32 == WTS_SESSION_LOCK => {
        PostThreadMessageW(GetCurrentThreadId(), WM_WINDOWS_LOCKED, 0, 0);
      }
      WM_POWERBROADCAST if wparam as u32 == PBT_APMRESUMEAUTOMATIC => {
        PostThreadMessageW(GetCurrentThreadId(), WM_WOKE_UP, 0, 0);
      }
      _ => {}
    }
    DefWindowProcW(window, message, wparam, lparam)
  }
}

// The last mouse move, key press or moment of video. Windows counts the first two in 32 bits, which
// start again from 0 every 49 days: only the difference is used.
fn last_touched(now: u64) -> u64 {
  let mut info = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
  let input = if unsafe { GetLastInputInfo(&mut info) } != 0 {
    now.saturating_sub(u64::from((now as u32).wrapping_sub(info.dwTime)))
  } else {
    now // unknown: never away
  };
  input.max(VIDEO_AT.load(Ordering::Relaxed))
}

// Whether you were away long enough (times in ms since Windows started, sleep included)
struct Away {
  touched: u64, // the PC, as known at the last check
  checked: u64,
}

impl Away {
  fn new(now: u64) -> Self {
    Away { touched: now, checked: now }
  }

  // The PC slept since the last check: the key that woke it up doesn't count as being there
  fn check(&mut self, now: u64, touched: u64, limit: u64) -> bool {
    let slept = now.saturating_sub(self.checked) > 4 * u64::from(CHECK_EVERY);
    let since = if slept { self.touched } else { touched };
    self.touched = touched;
    self.checked = now;
    limit > 0 && now.saturating_sub(since) >= limit
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  const MINUTE: u64 = 60_000;
  const STEP: u64 = CHECK_EVERY as u64;

  // Checks from `from` to `to`, nobody touching the PC since `touched`: when it locks
  fn locks_at(away: &mut Away, from: u64, to: u64, touched: u64, limit: u64) -> Option<u64> {
    (from..=to).step_by(STEP as usize).find(|&now| away.check(now, touched, limit))
  }

  #[test]
  fn locks_once_the_time_is_up() {
    let mut away = Away::new(MINUTE);
    assert_eq!(locks_at(&mut away, MINUTE, 20 * MINUTE, MINUTE, 5 * MINUTE), Some(6 * MINUTE));
  }

  #[test]
  fn never_means_never() {
    let mut away = Away::new(0);
    assert_eq!(locks_at(&mut away, 0, 600 * MINUTE, 0, 0), None);
  }

  #[test]
  fn touching_the_pc_starts_again() {
    let mut away = Away::new(0);
    assert_eq!(locks_at(&mut away, 0, 4 * MINUTE, 0, 5 * MINUTE), None);
    assert_eq!(locks_at(&mut away, 4 * MINUTE + STEP, 20 * MINUTE, 4 * MINUTE, 5 * MINUTE), Some(9 * MINUTE));
  }

  #[test]
  fn the_key_that_wakes_the_pc_doesnt_count() {
    let mut away = Away::new(0);
    away.check(STEP, STEP, 5 * MINUTE);
    let woke = 60 * MINUTE;
    assert!(away.check(woke, woke - 100, 5 * MINUTE));
    // Unlocked, then used: no second lock
    assert!(!away.check(woke + STEP, woke + STEP, 5 * MINUTE));
  }

  #[test]
  fn a_short_sleep_doesnt_lock() {
    let mut away = Away::new(0);
    away.check(STEP, STEP, 5 * MINUTE);
    assert!(!away.check(3 * MINUTE, 3 * MINUTE, 5 * MINUTE));
  }
}
