// Locking SyncR while it runs (appLock.ts): the page shows the cover, this has the rest. "Lock now"
// comes from the tray menu (lib.rs) or Ctrl+Alt+L anywhere in Windows, held only while the PIN lock
// is on, so the keys go back to other apps otherwise. The shortcut has a thread of its own, which
// gets the key press and the page's on/off as messages.
// Nothing here may panic: the app is built with panic = "abort", so a panic would close SyncR.

use crate::badge::{Badge, Click, Mark};
use std::sync::{mpsc, OnceLock};
use tauri::{AppHandle, Emitter};
use windows_sys::Win32::System::Threading::GetCurrentThreadId;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{RegisterHotKey, UnregisterHotKey, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT};
use windows_sys::Win32::UI::WindowsAndMessaging::{GetMessageW, PeekMessageW, PostThreadMessageW, MSG, PM_NOREMOVE, WM_APP, WM_HOTKEY};

const SHORTCUT: i32 = 1;
const WM_ON: u32 = WM_APP + 1;
const WM_OFF: u32 = WM_APP + 2;
static SHORTCUT_THREAD: OnceLock<u32> = OnceLock::new();

/// The page locks (it knows whether it can: PIN lock on, not locked yet)
pub fn lock_now(app: &AppHandle) {
  let _ = app.emit_to("main", "lock-now", ());
}

/// Locked or unlocked, also at start. badge: what it says, when asked by the menu or the shortcut.
#[tauri::command]
pub fn app_locked(app: AppHandle, locked: bool, badge: Option<String>) {
  crate::messages_window::hide_while_locked(&app, locked);
  if let Some(text) = badge {
    crate::badge::show(Badge { mark: Some(Mark::Done), text, click: Click::Nothing });
  }
}

/// At start, and when the PIN lock is turned on or off
#[tauri::command]
pub fn lock_shortcut(app: AppHandle, on: bool) {
  if !on && SHORTCUT_THREAD.get().is_none() {
    return;
  }
  let thread = *SHORTCUT_THREAD.get_or_init(|| {
    let (started, id) = mpsc::channel();
    std::thread::spawn(move || listen(app, started));
    id.recv().unwrap_or(0)
  });
  if thread != 0 {
    unsafe { PostThreadMessageW(thread, if on { WM_ON } else { WM_OFF }, 0, 0) };
  }
}

fn listen(app: AppHandle, started: mpsc::Sender<u32>) {
  unsafe {
    let mut message: MSG = std::mem::zeroed();
    // Makes the thread's message queue, so the on/off messages posted to it aren't lost
    PeekMessageW(&mut message, std::ptr::null_mut(), 0, 0, PM_NOREMOVE);
    let _ = started.send(GetCurrentThreadId());
    let mut held = false;
    while GetMessageW(&mut message, std::ptr::null_mut(), 0, 0) > 0 {
      match message.message {
        WM_ON if !held => {
          held = RegisterHotKey(std::ptr::null_mut(), SHORTCUT, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, u32::from(b'L')) != 0;
          if !held {
            log::warn!("Lock now: Ctrl+Alt+L is already taken by another app");
          }
        }
        WM_OFF if held => {
          UnregisterHotKey(std::ptr::null_mut(), SHORTCUT);
          held = false;
        }
        WM_HOTKEY => lock_now(&app),
        _ => {}
      }
    }
  }
}
