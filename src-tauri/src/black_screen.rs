// The Black screen module (Settings → Black screen, blackScreen.ts): Ctrl+Alt+Shift+B anywhere in
// Windows covers the picked screens with black, pressed again it takes the black away.
// Each screen gets two black windows side by side (left half, right half): Windows never sees one
// app full screen there, so it doesn't turn on Do not disturb. They stay on top (raised again at
// every switch to another window, so over the taskbar too), aren't in alt-tab or the taskbar and
// never take the focus (a game full screen on the other screen keeps it). Darkness: the windows'
// see-through level. Click-through: the clicks go to the windows under them, which also means
// they never hear the mouse, so the pointer can't hide then.
// The pointer hides after a moment without moving over the black, like in the video player.
// SyncR's own pop-ups (reminders and mail, phone notifications) stay above the black: raised again
// right after it each time.
// Its own thread, with a hidden window that gets the shortcut: it runs only while the module is on,
// so the shortcut takes its keys from other apps only then.
// Nothing here may panic: the app is built with panic = "abort", so a panic would close SyncR.

use std::cell::{Cell, RefCell};
use std::ptr::{null, null_mut};
use std::sync::{Mutex, MutexGuard};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows_sys::Win32::Graphics::Gdi::{EnumDisplayMonitors, GetMonitorInfoW, GetStockObject, BLACK_BRUSH, HDC, HMONITOR, MONITORINFO, MONITORINFOEXW};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
use windows_sys::Win32::UI::HiDpi::{SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{RegisterHotKey, UnregisterHotKey, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, MOD_SHIFT};
use windows_sys::Win32::UI::WindowsAndMessaging::{
  CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetAncestor, GetCursorPos, GetMessageW, KillTimer, LoadCursorW, PostMessageW,
  PostQuitMessage, RegisterClassExW, SetCursor, SetLayeredWindowAttributes, SetTimer, SetWindowLongPtrW, SetWindowPos, ShowWindow, TranslateMessage,
  WindowFromPoint, EVENT_SYSTEM_FOREGROUND, GA_ROOT, GWL_EXSTYLE, HWND_TOPMOST, IDC_ARROW, LWA_ALPHA, MA_NOACTIVATE, MSG, SWP_FRAMECHANGED,
  SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOSIZE, SW_SHOWNOACTIVATE, WINEVENT_OUTOFCONTEXT, WM_APP, WM_CLOSE, WM_DESTROY,
  WM_DISPLAYCHANGE, WM_HOTKEY, WM_LBUTTONDOWN, WM_MBUTTONDOWN, WM_MOUSEACTIVATE, WM_MOUSEMOVE, WM_RBUTTONDOWN, WM_SETCURSOR, WM_TIMER,
  WNDCLASSEXW, WNDPROC, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
};

const WM_REFRESH: u32 = WM_APP + 1; // new settings
const SHORTCUT: i32 = 1;
const POINTER_TIMER: usize = 1;
const POINTER_HIDES_AFTER: u32 = 1500; // ms, the video player's (controls.js, QUIET_AFTER)
const CONTROLLER_CLASS: &str = "SyncRBlackScreenControl";
const BLACK_CLASS: &str = "SyncRBlackScreen";
// The pop-up windows that show above the black (popupWindow.ts, POPUP_LABEL and PHONE_POPUP_LABEL)
const POPUPS: [&str; 2] = ["reminder-popup", "phone-popup"];

// The settings from the page (blackScreen.ts)
#[derive(serde::Deserialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Config {
  on: bool,
  screens: Vec<String>, // the monitors' device paths (screens.rs)
  darkness: u32,        // percent: 100 = pure black
  click_through: bool,
}

// Shared with the page's calls: the settings, the thread's hidden window (0: none yet), and the
// number of the latest start or stop (a thread that comes up after a newer start or stop closes itself)
struct Shared {
  config: Option<Config>,
  controller: isize,
  starts: u64,
}

static SHARED: Mutex<Shared> = Mutex::new(Shared { config: None, controller: 0, starts: 0 });
// To find the pop-up windows
static APP: Mutex<Option<tauri::AppHandle>> = Mutex::new(None);

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
  mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[tauri::command]
pub fn black_screen_config(app: tauri::AppHandle, config: Config) {
  *lock(&APP) = Some(app);
  let mut shared = lock(&SHARED);
  let was_on = shared.config.as_ref().is_some_and(|c| c.on);
  if !config.on {
    shared.config = None;
    if was_on {
      shared.starts += 1;
      let controller = std::mem::take(&mut shared.controller);
      if controller != 0 {
        unsafe { PostMessageW(controller as HWND, WM_CLOSE, 0, 0) };
      }
    }
    return;
  }
  shared.config = Some(config);
  if was_on {
    if shared.controller != 0 {
      unsafe { PostMessageW(shared.controller as HWND, WM_REFRESH, 0, 0) };
    }
    return;
  }
  shared.starts += 1;
  let start = shared.starts;
  std::thread::spawn(move || run(start));
}

fn config() -> Option<Config> {
  lock(&SHARED).config.clone()
}

// This thread's own state (only the black screen thread touches it)
struct Local {
  controller: HWND,
  blacks: Vec<(HWND, RECT)>, // empty: the black is off
  hook: HWINEVENTHOOK,       // hears the switches to another window while the black is on
}

thread_local! {
  static LOCAL: RefCell<Local> = const { RefCell::new(Local { controller: null_mut(), blacks: Vec::new(), hook: null_mut() }) };
  // Apart from LOCAL: Windows asks for the pointer while LOCAL may be busy (windows being made)
  static POINTER_HIDDEN: Cell<bool> = const { Cell::new(false) };
  static LAST_POINT: Cell<(i32, i32)> = const { Cell::new((i32::MIN, i32::MIN)) };
}

fn run(start: u64) {
  unsafe {
    // The screens' real pixels, whatever their scale
    SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    let instance = GetModuleHandleW(null());
    let controller_class = wide(CONTROLLER_CLASS);
    let black_class = wide(BLACK_CLASS);
    register(instance, &controller_class, Some(controller_proc));
    register(instance, &black_class, Some(black_proc));
    // Hidden and never shown: gets the shortcut, the new settings and screen changes
    let controller = CreateWindowExW(WS_EX_TOOLWINDOW, controller_class.as_ptr(), null(), WS_POPUP, 0, 0, 0, 0, null_mut(), null_mut(), instance, null());
    if controller.is_null() {
      return;
    }
    {
      let mut shared = lock(&SHARED);
      if shared.starts != start {
        drop(shared);
        DestroyWindow(controller);
        return;
      }
      shared.controller = controller as isize;
    }
    LOCAL.with_borrow_mut(|local| local.controller = controller);
    if RegisterHotKey(controller, SHORTCUT, MOD_CONTROL | MOD_ALT | MOD_SHIFT | MOD_NOREPEAT, u32::from(b'B')) == 0 {
      log::warn!("Black screen: Ctrl+Alt+Shift+B is already taken by another app");
    }
    let mut message: MSG = std::mem::zeroed();
    while GetMessageW(&mut message, null_mut(), 0, 0) > 0 {
      TranslateMessage(&message);
      DispatchMessageW(&message);
    }
  }
}

unsafe extern "system" fn controller_proc(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
  match message {
    WM_HOTKEY => {
      if is_on() {
        hide();
      } else {
        show();
      }
      0
    }
    // New settings, or the screens changed (one more, one less, another size): placed again
    WM_REFRESH | WM_DISPLAYCHANGE => {
      if is_on() {
        show();
      }
      0
    }
    WM_TIMER if wparam == POINTER_TIMER => {
      unsafe { KillTimer(window, POINTER_TIMER) };
      POINTER_HIDDEN.set(true);
      // Only over the black: elsewhere it's another app's pointer, which would stay hidden until it moves
      if pointer_on_black() {
        unsafe { SetCursor(null_mut()) };
      }
      0
    }
    WM_CLOSE => {
      hide();
      unsafe {
        UnregisterHotKey(window, SHORTCUT);
        DestroyWindow(window);
      }
      0
    }
    WM_DESTROY => {
      unsafe { PostQuitMessage(0) };
      0
    }
    _ => unsafe { DefWindowProcW(window, message, wparam, lparam) },
  }
}

unsafe extern "system" fn black_proc(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
  match message {
    WM_SETCURSOR => {
      unsafe { SetCursor(if POINTER_HIDDEN.get() { null_mut() } else { LoadCursorW(null_mut(), IDC_ARROW) }) };
      1
    }
    // Windows also sends a move when windows change under a still pointer: only a real move shows it
    WM_MOUSEMOVE => {
      let mut point = POINT { x: 0, y: 0 };
      if unsafe { GetCursorPos(&mut point) } != 0 && LAST_POINT.replace((point.x, point.y)) != (point.x, point.y) {
        wake_pointer();
      }
      0
    }
    WM_LBUTTONDOWN | WM_RBUTTONDOWN | WM_MBUTTONDOWN => {
      wake_pointer();
      0
    }
    WM_MOUSEACTIVATE => MA_NOACTIVATE as LRESULT,
    _ => unsafe { DefWindowProcW(window, message, wparam, lparam) },
  }
}

// Shows the pointer and hides it again after a moment without moving
fn wake_pointer() {
  POINTER_HIDDEN.set(false);
  unsafe { SetCursor(LoadCursorW(null_mut(), IDC_ARROW)) };
  let controller = LOCAL.with_borrow(|local| local.controller);
  unsafe { SetTimer(controller, POINTER_TIMER, POINTER_HIDES_AFTER, None) };
}

fn pointer_on_black() -> bool {
  let mut point = POINT { x: 0, y: 0 };
  if unsafe { GetCursorPos(&mut point) } == 0 {
    return false;
  }
  let under = unsafe { GetAncestor(WindowFromPoint(point), GA_ROOT) };
  LOCAL.with_borrow(|local| local.blacks.iter().any(|(black, _)| *black == under))
}

fn is_on() -> bool {
  LOCAL.with_borrow(|local| !local.blacks.is_empty())
}

// Covers the picked screens, or follows new settings while the black is on. Windows already in
// the right place stay (no flash while the darkness slider moves); they're made again otherwise.
fn show() {
  let Some(config) = config() else { return };
  let places = halves(&config.screens);
  let alpha = (config.darkness.clamp(0, 100) * 255 / 100) as u8;
  let style = WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST | if config.click_through { WS_EX_TRANSPARENT } else { 0 };
  let same = LOCAL.with_borrow(|local| local.blacks.len() == places.len() && local.blacks.iter().zip(&places).all(|((_, a), b)| same_rect(a, b)));
  if same {
    LOCAL.with_borrow(|local| {
      for (black, _) in &local.blacks {
        unsafe {
          SetWindowLongPtrW(*black, GWL_EXSTYLE, style as isize);
          SetLayeredWindowAttributes(*black, 0, alpha, LWA_ALPHA);
          SetWindowPos(*black, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_FRAMECHANGED);
        }
      }
    });
    raise_popups();
    return;
  }
  hide();
  if places.is_empty() {
    return;
  }
  let class = wide(BLACK_CLASS);
  let instance = unsafe { GetModuleHandleW(null()) };
  let mut blacks = Vec::new();
  for place in places {
    let black = unsafe {
      CreateWindowExW(
        style,
        class.as_ptr(),
        null(),
        WS_POPUP,
        place.left,
        place.top,
        place.right - place.left,
        place.bottom - place.top,
        null_mut(),
        null_mut(),
        instance,
        null(),
      )
    };
    if black.is_null() {
      continue;
    }
    unsafe {
      SetLayeredWindowAttributes(black, 0, alpha, LWA_ALPHA);
      ShowWindow(black, SW_SHOWNOACTIVATE);
    }
    blacks.push((black, place));
  }
  if blacks.is_empty() {
    return;
  }
  let hook = unsafe { SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, null_mut(), Some(window_switched), 0, 0, WINEVENT_OUTOFCONTEXT) };
  LOCAL.with_borrow_mut(|local| {
    local.blacks = blacks;
    local.hook = hook;
  });
  raise_popups();
  LAST_POINT.set((i32::MIN, i32::MIN));
  wake_pointer();
}

fn hide() {
  let (blacks, hook, controller) = LOCAL.with_borrow_mut(|local| (std::mem::take(&mut local.blacks), std::mem::replace(&mut local.hook, null_mut()), local.controller));
  unsafe {
    if !hook.is_null() {
      UnhookWinEvent(hook);
    }
    KillTimer(controller, POINTER_TIMER);
    for (black, _) in blacks {
      DestroyWindow(black);
    }
  }
  POINTER_HIDDEN.set(false);
}

// Another window came to the front (the taskbar too): the black goes back on top
unsafe extern "system" fn window_switched(_: HWINEVENTHOOK, _: u32, _: HWND, _: i32, _: i32, _: u32, _: u32) {
  LOCAL.with_borrow(|local| {
    for (black, _) in &local.blacks {
      unsafe { SetWindowPos(*black, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER) };
    }
  });
  raise_popups();
}

// SyncR's pop-ups that are open go above the black, without taking the focus. A pop-up opened
// while the black is on is above it already (a new window always on top comes on top).
fn raise_popups() {
  use tauri::Manager;
  let Some(app) = lock(&APP).clone() else { return };
  for label in POPUPS {
    let Some(popup) = app.get_webview_window(label) else { continue };
    if let Ok(hwnd) = popup.hwnd() {
      unsafe { SetWindowPos(hwnd.0 as HWND, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER) };
    }
  }
}

// The two halves of each picked screen that's plugged in, in screen pixels
fn halves(paths: &[String]) -> Vec<RECT> {
  let devices: Vec<String> = crate::screens::screen_names().into_iter().filter(|screen| paths.contains(&screen.path)).map(|screen| screen.device).collect();
  let mut monitors: Vec<(String, RECT)> = Vec::new();
  unsafe { EnumDisplayMonitors(null_mut(), null(), Some(add_monitor), &mut monitors as *mut _ as LPARAM) };
  let mut places = Vec::new();
  for (_, rect) in monitors.iter().filter(|(device, _)| devices.contains(device)) {
    let middle = rect.left + (rect.right - rect.left) / 2;
    places.push(RECT { right: middle, ..*rect });
    places.push(RECT { left: middle, ..*rect });
  }
  places
}

unsafe extern "system" fn add_monitor(monitor: HMONITOR, _: HDC, _: *mut RECT, list: LPARAM) -> windows_sys::core::BOOL {
  let mut info: MONITORINFOEXW = unsafe { std::mem::zeroed() };
  info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
  if unsafe { GetMonitorInfoW(monitor, &mut info as *mut _ as *mut MONITORINFO) } != 0 {
    let monitors = unsafe { &mut *(list as *mut Vec<(String, RECT)>) };
    let end = info.szDevice.iter().position(|&c| c == 0).unwrap_or(info.szDevice.len());
    monitors.push((String::from_utf16_lossy(&info.szDevice[..end]), info.monitorInfo.rcMonitor));
  }
  1
}

fn same_rect(a: &RECT, b: &RECT) -> bool {
  (a.left, a.top, a.right, a.bottom) == (b.left, b.top, b.right, b.bottom)
}

// Black inside, no pointer of its own (WM_SETCURSOR picks it). Fails harmlessly when an earlier
// start already registered it.
unsafe fn register(instance: windows_sys::Win32::Foundation::HMODULE, class: &[u16], procedure: WNDPROC) {
  let info = WNDCLASSEXW {
    cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
    style: 0,
    lpfnWndProc: procedure,
    cbClsExtra: 0,
    cbWndExtra: 0,
    hInstance: instance,
    hIcon: null_mut(),
    hCursor: null_mut(),
    hbrBackground: unsafe { GetStockObject(BLACK_BRUSH) },
    lpszMenuName: null(),
    lpszClassName: class.as_ptr(),
    hIconSm: null_mut(),
  };
  unsafe { RegisterClassExW(&info) };
}

fn wide(text: &str) -> Vec<u16> {
  text.encode_utf16().chain(std::iter::once(0)).collect()
}
