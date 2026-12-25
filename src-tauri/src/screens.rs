// The screens' own names for Settings' pictures of the screens (ScreensDrawing.tsx): the name each
// monitor gives itself ("AOC Q27G3XMN"), and its device path, which stays the same when Windows
// renumbers the screens (used by the Black screen module to remember which ones to cover).
// Nothing here may panic: the app is built with panic = "abort", so a panic would close SyncR.

use std::ptr::null_mut;
use windows_sys::Win32::Devices::Display::{
  DisplayConfigGetDeviceInfo, GetDisplayConfigBufferSizes, QueryDisplayConfig, DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME,
  DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME, DISPLAYCONFIG_MODE_INFO, DISPLAYCONFIG_PATH_INFO, DISPLAYCONFIG_SOURCE_DEVICE_NAME,
  DISPLAYCONFIG_TARGET_DEVICE_NAME, QDC_ONLY_ACTIVE_PATHS,
};

// One active screen
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenName {
  pub device: String, // Windows' name for it ("\\.\DISPLAY2"), the same as Tauri's monitor name; can change
  pub path: String, // the monitor's device path: stays the same
  name: String, // what the monitor calls itself; empty if it doesn't say
}

#[tauri::command]
pub fn screen_names() -> Vec<ScreenName> {
  // None: the screens changed between its two questions, asked again
  (0..3).find_map(|_| ask()).unwrap_or_default()
}

fn ask() -> Option<Vec<ScreenName>> {
  let mut path_count = 0u32;
  let mut mode_count = 0u32;
  if unsafe { GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut path_count, &mut mode_count) } != 0 {
    return None;
  }
  let mut paths: Vec<DISPLAYCONFIG_PATH_INFO> = vec![unsafe { std::mem::zeroed() }; path_count as usize];
  let mut modes: Vec<DISPLAYCONFIG_MODE_INFO> = vec![unsafe { std::mem::zeroed() }; mode_count as usize];
  // The buffers hold the counts just asked for; Windows lowers the counts to what it wrote
  if unsafe { QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS, &mut path_count, paths.as_mut_ptr(), &mut mode_count, modes.as_mut_ptr(), null_mut()) } != 0 {
    return None;
  }
  paths.truncate(path_count as usize);
  let names = paths
    .iter()
    .filter_map(|path| {
      let mut source: DISPLAYCONFIG_SOURCE_DEVICE_NAME = unsafe { std::mem::zeroed() };
      source.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME;
      source.header.size = std::mem::size_of::<DISPLAYCONFIG_SOURCE_DEVICE_NAME>() as u32;
      source.header.adapterId = path.sourceInfo.adapterId;
      source.header.id = path.sourceInfo.id;
      let mut target: DISPLAYCONFIG_TARGET_DEVICE_NAME = unsafe { std::mem::zeroed() };
      target.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME;
      target.header.size = std::mem::size_of::<DISPLAYCONFIG_TARGET_DEVICE_NAME>() as u32;
      target.header.adapterId = path.targetInfo.adapterId;
      target.header.id = path.targetInfo.id;
      // Each header starts its own struct and its size says which one
      let ok = unsafe { DisplayConfigGetDeviceInfo(&mut source.header) == 0 && DisplayConfigGetDeviceInfo(&mut target.header) == 0 };
      ok.then(|| ScreenName { device: wide(&source.viewGdiDeviceName), path: wide(&target.monitorDevicePath), name: wide(&target.monitorFriendlyDeviceName) })
    })
    .collect();
  Some(names)
}

// A Windows text that ends at its first zero
fn wide(text: &[u16]) -> String {
  let end = text.iter().position(|&c| c == 0).unwrap_or(text.len());
  String::from_utf16_lossy(&text[..end])
}
