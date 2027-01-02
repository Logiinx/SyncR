// Every command of the app needs a permission, per window (capabilities/): without this list any
// page of the app's own addresses can call all of them. A new command goes here and in the
// capability of each window that calls it.
// The Windows app manifest is our own (windows-app-manifest.xml: Tauri's + supported Windows versions).
fn main() {
  build_hardware_helper();
  println!("cargo:rerun-if-changed=windows-app-manifest.xml");
  let windows = tauri_build::WindowsAttributes::new().app_manifest(include_str!("windows-app-manifest.xml"));
  tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows).app_manifest(tauri_build::AppManifest::new().commands(&[
    "started_hidden",
    "set_tray_texts",
    "show_tray",
    "google_sign_in",
    "protect_secret",
    "unprotect_secret",
    "update_permission",
    "update_progress",
    "download_update",
    "install_update",
    "open_attachment",
    "save_attachment",
    "download_image",
    "vesync_request",
    "open_messages_window",
    "messages_bar",
    "open_video_player",
    "video_bar",
    "video_menu",
    "video_menu_pov",
    "video_menu_rewatch",
    "video_player_way",
    "video_player_note",
    "video_player_live",
    "video_player_next",
    "video_player_watched",
    "video_player_fit",
    "video_player_upcoming",
    "video_player_moments",
    "close_video_player",
    "open_trailer_player",
    "place_trailer_player",
    "show_trailer_player",
    "close_trailer_player",
    "video_extensions_list",
    "video_extension_add",
    "video_extension_remove",
    "video_extension_enable",
    "video_extension_settings",
    "video_extensions_done",
    "save_muted_sound",
    "tidy_muted_sound",
    "muted_sound_space",
    "delete_muted_sound",
    "shortcut_keys",
    "link_shortcut",
    "app_locked",
    "lock_config",
    "popup_place",
    "quick_card_config",
    "quick_card",
    "quick_card_save",
    "quick_card_saved",
    "quick_card_notes",
    "virustotal_file",
    "virustotal_look",
    "virustotal_upload",
    "virustotal_rescan",
    "virustotal_close",
    "virustotal_cancel",
    "virustotal_open",
    "virustotal_cards",
    "virustotal_files",
    "virustotal_card_closed",
    "virustotal_size",
    "virustotal_settings",
    "virustotal_config",
    "virustotal_page",
    "virustotal_folder",
    "virustotal_list_shown",
    "virustotal_menu",
    "quick_card_moment",
    "screen_names",
    "black_screen_config",
    "badge_config",
    "keyboard_language_config",
    "keyboard_language_apps",
    "window_layout_config",
    "mouse_battery_config",
    "mouse_battery_status",
    "mouse_battery_tip",
    "air_purifier_strip",
    "spotify_config",
    "spotify_status",
    "spotify_words",
    "hardware_config",
    "hardware_readings",
    "hardware_helper_setup",
    "hardware_helper_remove",
    "hardware_helper_state",
    "hardware_widget",
    "performance_overlay_config",
    "performance_overlay_pick_app",
    "performance_recordings",
    "performance_recordings_open",
    "performance_recordings_delete",
    "performance_sessions",
    "performance_session_line",
    "game_settings_read",
    "game_settings_write",
    "note_problem",
    "widget_menu",
    "hardware_graph_apps",
    "phone_pair_start",
    "phone_pair_cancel",
    "phone_link_key",
    "local_network",
    "phone_notification_state",
    "phone_open_page",
    "phone_background",
    "phone_keyboard_shown",
    "phone_lock_state",
    "phone_lock_open",
    "phone_lock_set",
    "phone_purifier_link",
    "phone_purifier_entries",
    "phone_shared_cards",
    "phone_shared_card_saved",
    "phone_pairing",
    "phone_save_pairing",
    "pc_find",
    "pc_pair",
    "link_wanted",
    "link_connected",
    "link_ping",
    "link_forget",
    "link_queues",
    "phone_notices",
    "phone_chats",
    "phone_notices_dismiss",
    "phone_notice_act",
    "phone_popped",
    "phone_popped_close",
    "phone_apps",
    "phone_notice_apps",
    "phone_mail_accounts",
    "phone_calendar_done",
    "phone_mail_done",
    "phone_clipboard_send",
    "phone_clipboard_shortcut",
    "phone_files_send",
    "phone_files_cancel",
    "phone_files_end",
    "phone_files_pick",
    "phone_files_folder",
    "phone_files_pick_folder",
    "phone_files_open",
    "phone_files_show",
    "phone_files_explorer_take",
    "phone_files_send_to_on",
    "phone_files_send_to",
  ])))
  .expect("failed to build");
}

// The Hardware module's admin helper (hardware-helper/): its own small program, built here and
// carried inside SyncR, which writes it out when the user sets it up (src/hardware_helper.rs).
// Its own target folder, so this build doesn't wait for the one running this script.
fn build_hardware_helper() {
  use std::env::var;
  use std::path::PathBuf;
  for path in ["hardware-helper/src", "hardware-helper/build.rs", "hardware-helper/Cargo.toml", "hardware-helper/Cargo.lock", "hardware-helper/pawnio", "icons/icon.ico"] {
    println!("cargo:rerun-if-changed={path}");
  }
  if var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
    return;
  }
  let here = PathBuf::from(var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
  let target = here.join("target").join("hardware-helper");
  let mut cargo = std::process::Command::new(var("CARGO").unwrap_or_else(|_| "cargo".into()));
  cargo
    .args(["build", "--release", "--locked", "--manifest-path"])
    .arg(here.join("hardware-helper").join("Cargo.toml"))
    .arg("--target-dir")
    .arg(&target);
  // Settings meant for SyncR's own build, not the helper's
  for name in ["CARGO_TARGET_DIR", "CARGO_BUILD_TARGET", "CARGO_ENCODED_RUSTFLAGS", "RUSTFLAGS"] {
    cargo.env_remove(name);
  }
  let status = cargo.status().expect("couldn't start cargo for hardware-helper");
  assert!(status.success(), "hardware-helper didn't build");
  let out = PathBuf::from(var("OUT_DIR").expect("OUT_DIR")).join("syncr-hardware.exe");
  std::fs::copy(target.join("release").join("syncr-hardware.exe"), out).expect("couldn't copy syncr-hardware.exe");
}
