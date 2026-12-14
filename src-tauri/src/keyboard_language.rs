// Keyboard language (Settings → Keyboard language, PC): each time the keyboard language changes, a
// "FR" / "EN" badge (badge.rs) shows for a moment. A click on it switches to the next language.
// Its own thread checks the language of the window in front 10 times a second (Windows sends no
// signal to other apps when it changes). Nothing shows when SyncR starts, only on a change.
// Nothing here may panic: the app is built with panic = "abort", so a panic would close SyncR.

use crate::badge::{self, Badge, Click};
use std::cell::RefCell;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::Globalization::LCIDToLocaleName;
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetKeyboardLayout, GetKeyboardLayoutList, HKL};
use windows_sys::Win32::UI::WindowsAndMessaging::{
  CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetForegroundWindow, GetGUIThreadInfo, GetMessageW, GetWindowThreadProcessId,
  GUITHREADINFO, MSG, PostMessageW, PostQuitMessage, SetTimer, TranslateMessage, WM_CLOSE, WM_DESTROY, WM_INPUTLANGCHANGEREQUEST, WM_TIMER,
  WS_EX_TOOLWINDOW, WS_POPUP,
};

const WATCH_TIMER: usize = 1;
const WATCH_MS: u32 = 100;
const CONTROLLER_CLASS: &str = "SyncRKeyboardLanguageControl";

// Settings → Keyboard language: on or off (where and how big: badge.rs)
#[derive(serde::Deserialize, Clone, PartialEq)]
pub struct Config {
  on: bool,
}

static CONFIG: Mutex<Option<Config>> = Mutex::new(None); // None: off
// The running thread's hidden window (0: none), and the number of the latest start or stop (an
// older thread that comes up late closes itself)
static CONTROLLER: Mutex<isize> = Mutex::new(0);
static STARTS: AtomicU64 = AtomicU64::new(0);

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
  mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

// Called at start and on every settings change
#[tauri::command]
pub fn keyboard_language_config(config: Config) {
  let was_on = {
    let mut now = lock(&CONFIG);
    let was_on = now.is_some();
    *now = config.on.then_some(config);
    was_on
  };
  let on = lock(&CONFIG).is_some();
  if on && !was_on {
    let start = STARTS.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || run(start));
  } else if !on && was_on {
    STARTS.fetch_add(1, Ordering::SeqCst);
    let controller = std::mem::take(&mut *lock(&CONTROLLER));
    if controller != 0 {
      unsafe { PostMessageW(controller as HWND, WM_CLOSE, 0, 0) };
    }
  }
}

thread_local! {
  static LAST: RefCell<Option<isize>> = const { RefCell::new(None) }; // the language seen last (None: not read yet)
}

fn run(start: u64) {
  unsafe {
    let instance = GetModuleHandleW(null());
    let controller_class = wide(CONTROLLER_CLASS);
    crate::taskbar::register(instance, &controller_class, Some(controller_proc));
    let controller =
      CreateWindowExW(WS_EX_TOOLWINDOW, controller_class.as_ptr(), null(), WS_POPUP, 0, 0, 0, 0, null_mut(), null_mut(), instance, null());
    if controller.is_null() {
      return;
    }
    {
      let mut registered = lock(&CONTROLLER);
      if STARTS.load(Ordering::SeqCst) != start {
        drop(registered);
        DestroyWindow(controller);
        return;
      }
      *registered = controller as isize;
    }
    SetTimer(controller, WATCH_TIMER, WATCH_MS, None);
    let mut message: MSG = std::mem::zeroed();
    while GetMessageW(&mut message, null_mut(), 0, 0) > 0 {
      TranslateMessage(&message);
      DispatchMessageW(&message);
    }
  }
}

unsafe extern "system" fn controller_proc(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
  match message {
    WM_TIMER if wparam == WATCH_TIMER => {
      watch();
      0
    }
    WM_CLOSE => {
      unsafe { DestroyWindow(window) };
      0
    }
    WM_DESTROY => {
      unsafe { PostQuitMessage(0) };
      0
    }
    _ => unsafe { DefWindowProcW(window, message, wparam, lparam) },
  }
}

// The part of the window in front that has the keyboard (None: no window in front, e.g. while
// switching). Not the window itself: in many apps the part you type in runs apart from the frame
// (SyncR's page in its own Edge process, Windows' newer apps), and only that part's language changes.
fn typing_window() -> Option<HWND> {
  unsafe {
    let window = GetForegroundWindow();
    if window.is_null() {
      return None;
    }
    let mut info: GUITHREADINFO = std::mem::zeroed();
    info.cbSize = size_of::<GUITHREADINFO>() as u32;
    let focus = GetGUIThreadInfo(GetWindowThreadProcessId(window, null_mut()), &mut info) != 0 && !info.hwndFocus.is_null();
    Some(if focus { info.hwndFocus } else { window })
  }
}

// The language of the part you type in
fn language_now() -> Option<HKL> {
  let window = typing_window()?;
  let layout = unsafe { GetKeyboardLayout(GetWindowThreadProcessId(window, null_mut())) };
  (!layout.is_null()).then_some(layout)
}

// Every 100 ms: a new language shows the badge (not the first one read)
fn watch() {
  let Some(layout) = language_now() else { return };
  let before = LAST.with_borrow_mut(|last| last.replace(layout as isize));
  if before.is_some_and(|before| before != layout as isize) {
    badge::show(Badge { mark: None, text: short_name(layout), click: Click::NextLanguage });
  }
}

// "FR", "EN"…: the language part of Windows' name for it ("fr-FR"), else its number
fn short_name(layout: HKL) -> String {
  let language = (layout as usize & 0xFFFF) as u32;
  let mut name = [0u16; 85];
  let length = unsafe { LCIDToLocaleName(language, name.as_mut_ptr(), name.len() as i32, 0) };
  if length > 1 {
    let name = String::from_utf16_lossy(&name[..length as usize - 1]);
    if let Some(part) = name.split('-').next().filter(|part| !part.is_empty()) {
      return part.to_uppercase();
    }
  }
  format!("{language:04X}")
}

// A click on the badge (badge.rs): the next language in Windows' list, for the part you type in
// (as Windows' own shortcut does). It changes, so the badge shows the new one.
pub fn switch_to_next() {
  unsafe {
    let Some(window) = typing_window() else { return };
    let count = GetKeyboardLayoutList(0, null_mut());
    if count < 2 {
      return;
    }
    let mut list: Vec<HKL> = vec![null_mut(); count as usize];
    let count = GetKeyboardLayoutList(count, list.as_mut_ptr()).clamp(0, list.len() as i32) as usize;
    list.truncate(count);
    let current = GetKeyboardLayout(GetWindowThreadProcessId(window, null_mut()));
    let next = list.iter().position(|&layout| layout == current).map_or(0, |index| (index + 1) % list.len());
    if let Some(&layout) = list.get(next) {
      PostMessageW(window, WM_INPUTLANGCHANGEREQUEST, 0, layout as LPARAM);
    }
  }
}

fn wide(text: &str) -> Vec<u16> {
  text.encode_utf16().chain(std::iter::once(0)).collect()
}
