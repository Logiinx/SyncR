// The pop-up windows (popupWindow.ts): size, place and the part of them that exists, in one go.
// Cards come and go by unfolding, an email opens from its card. A window that grew with them would show
// its last picture in the wrong place for a moment, at every change (it grows upward and to the side, the
// page draws a little later). So it stays as tall as the screen allows, as wide as the widest email, and
// never moves; `shown` is the part with the cards or the email: outside it the window isn't there for the
// mouse, which reaches what's behind.
use windows_sys::Win32::Foundation::{HWND, RECT};
use windows_sys::Win32::Graphics::Gdi::{CreateRectRgn, DeleteObject, SetWindowRgn};
use windows_sys::Win32::UI::WindowsAndMessaging::{GetWindowRect, SetWindowPos, SWP_NOACTIVATE, SWP_NOOWNERZORDER, SWP_NOZORDER};

#[derive(serde::Deserialize, Clone, Copy)]
pub struct Shown {
  left: i32,
  top: i32,
  width: i32,
  height: i32,
}

// In screen pixels. No `shown`: all of it (the phone's frame moved by hand).
#[tauri::command]
pub fn popup_place(window: tauri::WebviewWindow, x: i32, y: i32, width: i32, height: i32, shown: Option<Shown>) -> Result<(), String> {
  let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as HWND;
  // Twice at most: moved to a screen with another scale, it's resized for that scale
  for _ in 0..2 {
    let mut now = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    unsafe { GetWindowRect(hwnd, &mut now) };
    if (now.left, now.top, now.right - now.left, now.bottom - now.top) == (x, y, width, height) {
      break;
    }
    if unsafe { SetWindowPos(hwnd, std::ptr::null_mut(), x, y, width, height, SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOOWNERZORDER) } == 0 {
      return Err(std::io::Error::last_os_error().to_string());
    }
  }
  let Some(Shown { left, top, width, height }) = shown else {
    unsafe { SetWindowRgn(hwnd, std::ptr::null_mut(), 0) };
    return Ok(());
  };
  // Windows owns it once it's set
  let part = unsafe { CreateRectRgn(left, top, left + width, top + height) };
  if part.is_null() || unsafe { SetWindowRgn(hwnd, part, 0) } == 0 {
    let error = std::io::Error::last_os_error().to_string();
    unsafe {
      DeleteObject(part);
      // Never a big window nobody sees over the screen's clicks: only the cards' part then
      SetWindowPos(hwnd, std::ptr::null_mut(), x + left, y + top, width, height, SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOOWNERZORDER);
    }
    return Err(error);
  }
  Ok(())
}
