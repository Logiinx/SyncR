use tauri::Manager;

// The PC parts (tray, widgets, Video, Mail files, Windows encryption): Windows only, not in the
// Android app
#[cfg(windows)]
mod screens;
#[cfg(windows)]
mod black_screen;
#[cfg(windows)]
mod hardware;
#[cfg(windows)]
mod badge;
#[cfg(windows)]
mod background_apps;
#[cfg(windows)]
mod keyboard_language;
#[cfg(windows)]
mod hotkeys;
#[cfg(windows)]
mod link_shortcut;
#[cfg(windows)]
mod drawing_process;
#[cfg(windows)]
mod dlss;
#[cfg(windows)]
mod game_files;
#[cfg(windows)]
mod performance_coach;
#[cfg(windows)]
mod performance_coach_box;
#[cfg(windows)]
mod performance_overlay;
#[cfg(windows)]
mod performance_record;
#[cfg(windows)]
mod performance_sessions;
#[cfg(windows)]
mod problem_log;
#[cfg(windows)]
mod popup_window;
#[cfg(windows)]
mod quick_card;
#[cfg(windows)]
mod app_lock;
#[cfg(windows)]
mod win_clipboard;
#[cfg(windows)]
mod mouse_battery;
// The air purifier's taskbar strip (PC); its VeSync talk is vesync.rs
#[cfg(windows)]
mod air_purifier;
#[cfg(windows)]
mod muted_sound;
#[cfg(windows)]
mod spotify;
#[cfg(windows)]
mod taskbar;
#[cfg(windows)]
mod trailer_player;
#[cfg(windows)]
mod video_extensions;
#[cfg(windows)]
mod video_places;
#[cfg(windows)]
mod messages_window;
#[cfg(windows)]
mod video_window;
#[cfg(windows)]
mod widget_menu;
#[cfg(windows)]
mod widget_place;
#[cfg(windows)]
mod window_layout;
#[cfg(desktop)]
mod window_place;
// The PC <-> phone link on the home Wi-Fi, in both apps (the network parts; the commands in
// phone_service.rs; the live connection in link_session.rs; on the phone, what keeps it up in
// link_keeper.rs, shared with the notification reader by link_android.rs). Parts of it are only
// used by one of the two apps.
#[cfg(target_os = "android")]
mod link_android;
#[cfg(any(target_os = "android", test))]
mod link_keeper;
mod link_session;
#[allow(dead_code)]
mod phone_link;
mod phone_clipboard;
#[allow(dead_code)] // until the apps use it (phase 5, release 2, steps 2 and 3)
mod file_transfer;
#[allow(dead_code)] // the phone's half until phase 5, release 2, step 3
mod phone_files;
mod phone_notifications;
mod phone_queues;
mod phone_service;
// The air purifier module (vesync.ts): PC and Android
mod vesync;
#[cfg(windows)]
mod virustotal;
#[cfg(windows)]
mod virustotal_jobs;

// Brings the main window back (from the tray, minimized, or behind other windows)
#[cfg(desktop)]
fn show_main(app: &tauri::AppHandle) {
  if let Some(window) = app.get_webview_window("main") {
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
  }
}

// The tray menu's Quit: the page does the last sync first, like ✕ (WindowControls.tsx, max 5 s),
// then closes its window, which ends the app (on_window_event). If the page doesn't answer
// (it failed to load, or hangs), the app ends after 8 seconds anyway.
#[cfg(desktop)]
fn quit_after_last_sync(app: &tauri::AppHandle) {
  use tauri::Emitter;
  if app.emit_to("main", "tray-quit", ()).is_err() {
    return app.exit(0);
  }
  let app = app.clone();
  std::thread::spawn(move || {
    std::thread::sleep(std::time::Duration::from_secs(8));
    app.exit(0);
  });
}

// "Lock now" (appLock.ts). on: false = gray, locked already
#[cfg(windows)]
#[derive(serde::Deserialize)]
struct TrayLock {
  text: String,
  keys: Option<String>, // none: its shortcut is turned off
  on: bool,
}

// The tray menu's words, in the app's language: the page sends them at start and when it changes
#[cfg(windows)]
#[tauri::command]
fn set_tray_texts(app: tauri::AppHandle, open: String, quit: String, send: Option<String>, lock: Option<TrayLock>) -> Result<(), String> {
  #[cfg(desktop)]
  {
    use tauri::menu::{IsMenuItem, Menu, MenuItem};
    let open = MenuItem::with_id(&app, "open", open, true, None::<&str>).map_err(|e| e.to_string())?;
    let quit = MenuItem::with_id(&app, "quit", quit, true, None::<&str>).map_err(|e| e.to_string())?;
    // "Send clipboard to phone": only while a phone is paired (the page sends no text otherwise)
    let send = send.map(|send| MenuItem::with_id(&app, "phone-clipboard", send, true, None::<&str>)).transpose().map_err(|e| e.to_string())?;
    let mut items: Vec<&dyn IsMenuItem<tauri::Wry>> = vec![&open];
    if let Some(send) = &send {
      items.push(send);
    }
    // Only with the PIN lock on. Its keys only show here: hotkeys.rs holds them. After a tab Windows
    // puts them on the right; given as an accelerator, names like "Maj" or "é" would be refused.
    let lock = lock.map(|lock| {
      let text = lock.keys.map_or(lock.text.clone(), |keys| format!("{}\t{keys}", lock.text));
      MenuItem::with_id(&app, "lock-now", text, lock.on, None::<&str>)
    }).transpose().map_err(|e| e.to_string())?;
    if let Some(lock) = &lock {
      items.push(lock);
    }
    items.push(&quit);
    let menu = Menu::with_items(&app, &items).map_err(|e| e.to_string())?;
    if let Some(tray) = app.tray_by_id("main") {
      tray.set_menu(Some(menu)).map_err(|e| e.to_string())?;
    }
  }
  Ok(())
}

// The tray icon shows only while a setting uses it: the page says at start and when one changes
// (desktop.ts, showTray)
#[cfg(windows)]
#[tauri::command]
fn show_tray(app: tauri::AppHandle, shown: bool) -> Result<(), String> {
  #[cfg(desktop)]
  {
    if let Some(tray) = app.tray_by_id("main") {
      tray.set_visible(shown).map_err(|e| e.to_string())?;
    }
  }
  Ok(())
}

// The page asked how SyncR started, so it runs and shows its window itself (the safety net in setup)
#[cfg(windows)]
static PAGE_RUNS: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

// True when Windows started SyncR at sign-in ("Start with Windows" adds --hidden):
// then the window stays hidden in the tray if "Start hidden in the tray" is on
// (WindowControls.tsx asks this and decides)
#[cfg(windows)]
#[tauri::command]
fn started_hidden() -> bool {
  PAGE_RUNS.store(true, std::sync::atomic::Ordering::Relaxed);
  hidden_start()
}

#[cfg(windows)]
fn hidden_start() -> bool {
  std::env::args().any(|arg| arg == "--hidden")
}

// Google Calendar sign-in (google.ts). Google doesn't allow its sign-in page inside an app
// window, so it opens in the normal browser, and Google sends the browser back to
// http://localhost:47615/?code=… (a redirect address of SyncR's Google client). This listens
// there for that one visit, shows a short "you can close this tab" page, brings SyncR to the
// front and returns the part after "?" to the app. Gives up after 5 minutes (e.g. the browser
// tab was closed without signing in), or as soon as another sign-in starts: the newest one counts.
// Errors: "replaced", "timeout", "busy" (another program holds the address), put in words by google.ts.
#[cfg(windows)]
static GOOGLE_SIGN_INS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[cfg(windows)]
fn newer_google_sign_in(run: u64) -> bool {
  GOOGLE_SIGN_INS.load(std::sync::atomic::Ordering::SeqCst) != run
}

#[cfg(windows)]
#[tauri::command]
async fn google_sign_in(app: tauri::AppHandle, url: String) -> Result<String, String> {
  use tauri_plugin_opener::OpenerExt;
  let run = GOOGLE_SIGN_INS.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
  // Listening before the browser opens, so Google's answer can't come too early
  let listener = tauri::async_runtime::spawn_blocking(move || listen_for_google(run))
    .await
    .map_err(|e| e.to_string())??;
  app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())?;
  let query = tauri::async_runtime::spawn_blocking(move || wait_for_google(listener, run))
    .await
    .map_err(|e| e.to_string())??;
  #[cfg(desktop)]
  show_main(&app);
  Ok(query)
}

// An older sign-in still waiting lets go of the address within 0.1 s (5 s if a browser connection
// that says nothing holds it), so it's tried for a few seconds
#[cfg(windows)]
fn listen_for_google(run: u64) -> Result<std::net::TcpListener, String> {
  use std::time::{Duration, Instant};
  let deadline = Instant::now() + Duration::from_secs(7);
  loop {
    if newer_google_sign_in(run) {
      return Err("replaced".to_string());
    }
    match std::net::TcpListener::bind("127.0.0.1:47615") {
      Ok(listener) => return Ok(listener),
      Err(_) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(100)),
      Err(_) => return Err("busy".to_string()),
    }
  }
}

#[cfg(windows)]
fn wait_for_google(listener: std::net::TcpListener, run: u64) -> Result<String, String> {
  use std::io::{ErrorKind, Read, Write};
  use std::time::{Duration, Instant};
  listener.set_nonblocking(true).map_err(|e| e.to_string())?; // so the 5-minute limit works
  let deadline = Instant::now() + Duration::from_secs(300);
  while Instant::now() < deadline {
    if newer_google_sign_in(run) {
      return Err("replaced".to_string());
    }
    match listener.accept() {
      Ok((mut stream, _)) => {
        let _ = stream.set_nonblocking(false);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        let mut buffer = [0u8; 8192];
        let length = stream.read(&mut buffer).unwrap_or(0);
        let request = String::from_utf8_lossy(&buffer[..length]);
        // The first line: "GET /?state=google&code=… HTTP/1.1"
        let path = request.lines().next().and_then(|line| line.split(' ').nth(1)).unwrap_or("");
        let Some(query) = path.strip_prefix("/?") else {
          // Something else, e.g. the browser asking for /favicon.ico
          let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
          continue;
        };
        let page = "<!doctype html><meta charset=\"utf-8\"><title>SyncR</title>\
          <body style=\"background:#161616;color:#e4e4e4;font-family:system-ui;text-align:center;padding-top:20vh\">\
          <h2>Back to SyncR</h2><p>You can close this tab.</p></body>";
        let _ = write!(
          stream,
          "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
          page.len(),
          page
        );
        return Ok(query.to_string());
      }
      Err(error) if error.kind() == ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(100)),
      Err(error) => return Err(error.to_string()),
    }
  }
  Err("timeout".to_string())
}

// Secrets on the PC (secrets.ts): Windows DPAPI encrypts them with a key tied to this Windows
// user, so another user (or the files copied to another PC) can't read them. Windows keeps
// the key itself; nothing to store or type. The extra "entropy" bytes must be the same to
// decrypt, so other programs can't just ask Windows to decrypt SyncR's secrets.
#[cfg(windows)]
mod dpapi {
  use std::ptr::{null, null_mut};
  use windows_sys::Win32::Foundation::LocalFree;
  use windows_sys::Win32::Security::Cryptography::{
    CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
  };

  const ENTROPY: &[u8] = b"SyncR secrets";

  fn blob(bytes: &[u8]) -> CRYPT_INTEGER_BLOB {
    CRYPT_INTEGER_BLOB { cbData: bytes.len() as u32, pbData: bytes.as_ptr() as *mut u8 }
  }

  // Copies Windows' result out and frees it
  fn take(output: CRYPT_INTEGER_BLOB) -> Vec<u8> {
    let bytes = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec();
    unsafe { LocalFree(output.pbData as _) };
    bytes
  }

  pub fn protect(data: &[u8]) -> Result<Vec<u8>, String> {
    let input = blob(data);
    let entropy = blob(ENTROPY);
    let mut output = CRYPT_INTEGER_BLOB { cbData: 0, pbData: null_mut() };
    let ok = unsafe {
      CryptProtectData(&input, null(), &entropy, null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
    };
    if ok == 0 {
      return Err(format!("Windows couldn't encrypt: {}", std::io::Error::last_os_error()));
    }
    Ok(take(output))
  }

  pub fn unprotect(data: &[u8]) -> Result<Vec<u8>, String> {
    let input = blob(data);
    let entropy = blob(ENTROPY);
    let mut output = CRYPT_INTEGER_BLOB { cbData: 0, pbData: null_mut() };
    let ok = unsafe {
      CryptUnprotectData(&input, null_mut(), &entropy, null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
    };
    if ok == 0 {
      return Err(format!("Windows couldn't decrypt: {}", std::io::Error::last_os_error()));
    }
    Ok(take(output))
  }
}

#[cfg(windows)]
#[tauri::command]
fn protect_secret(text: String) -> Result<Vec<u8>, String> {
  dpapi::protect(text.as_bytes())
}

#[cfg(windows)]
#[tauri::command]
fn unprotect_secret(data: Vec<u8>) -> Result<String, String> {
  String::from_utf8(dpapi::unprotect(&data)?).map_err(|e| e.to_string())
}

// Secrets on the phone: the same two commands, done by a key in Android's Keystore
// (KeystorePlugin.kt in gen/android: it stays in the phone's secure hardware). Async, so the
// wait for the Kotlin side never holds the main thread.
#[cfg(target_os = "android")]
mod keystore {
  use base64::{engine::general_purpose::STANDARD, Engine};
  use serde::{Deserialize, Serialize};
  use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
  use tauri::{Manager, State, Wry};

  pub struct Keystore(PluginHandle<Wry>);

  #[derive(Serialize, Deserialize)]
  struct Bytes {
    data: String, // base64
  }

  pub fn init() -> TauriPlugin<Wry> {
    Builder::new("keystore")
      .setup(|app, api| {
        let handle = api.register_android_plugin("com.logiinx.syncr", "KeystorePlugin")?;
        app.manage(Keystore(handle));
        Ok(())
      })
      .build()
  }

  async fn run(keystore: &Keystore, command: &str, data: &[u8]) -> Result<Vec<u8>, String> {
    let answer: Bytes = keystore
      .0
      .run_mobile_plugin_async(command, Bytes { data: STANDARD.encode(data) })
      .await
      .map_err(|e| e.to_string())?;
    STANDARD.decode(answer.data).map_err(|e| e.to_string())
  }

  #[tauri::command]
  pub async fn protect_secret(keystore: State<'_, Keystore>, text: String) -> Result<Vec<u8>, String> {
    run(&keystore, "protect", text.as_bytes()).await
  }

  #[tauri::command]
  pub async fn unprotect_secret(keystore: State<'_, Keystore>, data: Vec<u8>) -> Result<String, String> {
    String::from_utf8(run(&keystore, "unprotect", &data).await?).map_err(|e| e.to_string())
  }
}

// The phone's updater (updater.ts): UpdaterPlugin.kt in gen/android downloads the APK and
// installs it. These commands only pass the calls on.
#[cfg(target_os = "android")]
mod apk_updater {
  use serde_json::{json, Value};
  use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
  use tauri::{Manager, State, Wry};

  pub struct ApkUpdater(PluginHandle<Wry>);

  pub fn init() -> TauriPlugin<Wry> {
    Builder::new("apk-updater")
      .setup(|app, api| {
        let handle = api.register_android_plugin("com.logiinx.syncr", "UpdaterPlugin")?;
        app.manage(ApkUpdater(handle));
        Ok(())
      })
      .build()
  }

  async fn run(updater: &ApkUpdater, command: &str, args: Value) -> Result<Value, String> {
    updater.0.run_mobile_plugin_async(command, args).await.map_err(|e| e.to_string())
  }

  // { allowed }: may SyncR install apps? open: shows Android's switch first
  #[tauri::command]
  pub async fn update_permission(updater: State<'_, ApkUpdater>, open: bool) -> Result<Value, String> {
    run(&updater, "permission", json!({ "open": open })).await
  }

  // { received, total } bytes of the download
  #[tauri::command]
  pub async fn update_progress(updater: State<'_, ApkUpdater>) -> Result<Value, String> {
    run(&updater, "progress", json!({})).await
  }

  #[tauri::command]
  pub async fn download_update(updater: State<'_, ApkUpdater>, url: String) -> Result<(), String> {
    run(&updater, "download", json!({ "url": url })).await.map(|_| ())
  }

  // The one just downloaded
  #[tauri::command]
  pub async fn install_update(updater: State<'_, ApkUpdater>) -> Result<(), String> {
    run(&updater, "install", json!({})).await.map(|_| ())
  }
}

// ---------- An email's attached files (mailFiles.ts) ----------

// The only kinds of files opened with a click: documents, pictures, audio and video, zip,
// invites and contact cards. Anything else (programs, scripts, shortcuts, macro documents, and
// types nobody thought of) can only be saved. Same list as OPENABLE in mailFiles.ts.
#[cfg(windows)]
const OPENABLE: &[&str] = &[
  "pdf", "txt", "md", "rtf", "csv", "docx", "xlsx", "pptx", "odt", "ods", "odp", "jpg", "jpeg", "png", "gif",
  "webp", "bmp", "tif", "tiff", "heic", "avif", "mp3", "m4a", "aac", "wav", "flac", "ogg", "mp4", "m4v", "mov",
  "webm", "mkv", "avi", "zip", "ics", "vcf",
];

// Gmail gives a file as base64url text (with or without the trailing "=")
#[cfg(windows)]
fn attachment_bytes(data: &str) -> Result<Vec<u8>, String> {
  use base64::engine::{general_purpose::GeneralPurposeConfig, DecodePaddingMode, GeneralPurpose};
  use base64::Engine;
  let config = GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent);
  GeneralPurpose::new(&base64::alphabet::URL_SAFE, config)
    .decode(data.trim())
    .map_err(|e| format!("The file came damaged ({e})"))
}

// A name Windows accepts: no folder parts, no forbidden or invisible characters (a right-to-left
// mark could make "photo<RLO>gpj.exe" look like a .jpg), no trailing dots or spaces
#[cfg(windows)]
fn safe_file_name(name: &str) -> String {
  let cleaned: String = name
    .chars()
    .map(|c| {
      let invisible = matches!(c as u32, 0x200E..=0x200F | 0x202A..=0x202E | 0x2066..=0x2069);
      let forbidden = matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*');
      if c.is_control() || invisible || forbidden { '_' } else { c }
    })
    .collect();
  let cleaned = cleaned.trim().trim_end_matches(['.', ' ']);
  if cleaned.is_empty() { "file".to_string() } else { cleaned.to_string() }
}

#[cfg(windows)]
fn can_open(name: &str) -> bool {
  name.rsplit_once('.').is_some_and(|(_, ext)| OPENABLE.contains(&ext.to_ascii_lowercase().as_str()))
}

// Marks a file as downloaded from the internet (like browsers do), so Windows and the programs
// that open it stay careful: SmartScreen, warnings before running what's inside a zip. A drive
// that can't hold the mark (a USB stick) still gets the file.
#[cfg(windows)]
fn mark_from_internet(path: &std::path::Path) {
  let mut mark = path.as_os_str().to_owned();
  mark.push(":Zone.Identifier");
  let _ = std::fs::write(mark, "[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://mail.google.com/\r\n");
}

// Opens a file in its normal program: written to a new folder in Windows' temporary files
// ("SyncR attachments"; folders older than a day are removed then), then opened like a
// double-click would
#[cfg(windows)]
#[tauri::command]
async fn open_attachment(app: tauri::AppHandle, name: String, data: String) -> Result<(), String> {
  use std::time::{Duration, SystemTime, UNIX_EPOCH};
  use tauri_plugin_opener::OpenerExt;
  let name = safe_file_name(&name);
  if !can_open(&name) {
    return Err("This kind of file can only be saved".to_string());
  }
  let bytes = attachment_bytes(&data)?;
  let folder = std::env::temp_dir().join("SyncR attachments");
  if let Ok(entries) = std::fs::read_dir(&folder) {
    for entry in entries.flatten() {
      let old = entry
        .metadata()
        .and_then(|m| m.modified())
        .ok()
        .and_then(|time| time.elapsed().ok())
        .is_some_and(|age| age > Duration::from_secs(24 * 3600));
      if old {
        let _ = std::fs::remove_dir_all(entry.path());
      }
    }
  }
  let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
  let dir = folder.join(stamp.to_string());
  std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
  let path = dir.join(&name);
  std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
  mark_from_internet(&path);
  app.opener().open_path(path.to_string_lossy().to_string(), None::<&str>).map_err(|e| e.to_string())
}

// Saves a file where the user picks ("Save as" window over the window that asked, starting in
// Downloads). False: the user cancelled.
#[cfg(windows)]
#[tauri::command]
async fn save_attachment(
  app: tauri::AppHandle,
  window: tauri::WebviewWindow,
  name: String,
  data: String,
) -> Result<bool, String> {
  use tauri_plugin_dialog::DialogExt;
  let bytes = attachment_bytes(&data)?;
  let mut dialog = app.dialog().file().set_file_name(safe_file_name(&name)).set_parent(&window);
  if let Ok(downloads) = app.path().download_dir() {
    dialog = dialog.set_directory(downloads);
  }
  let (sender, receiver) = std::sync::mpsc::channel();
  dialog.save_file(move |picked| {
    let _ = sender.send(picked);
  });
  let picked = tauri::async_runtime::spawn_blocking(move || receiver.recv().ok().flatten())
    .await
    .map_err(|e| e.to_string())?;
  let Some(path) = picked else { return Ok(false) };
  let path = path.into_path().map_err(|e| e.to_string())?;
  std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
  mark_from_internet(&path);
  Ok(true)
}

// A web picture from an email, for Copy image and Save image… (image.ts, imageBlob): most sites
// don't let the page itself read their pictures. Asked only by a right-click menu, for a picture
// the email already shows. Only http(s), only pictures, at most 30 MB.
#[cfg(windows)]
#[derive(serde::Serialize)]
struct Picture {
  #[serde(rename = "type")]
  kind: String,
  data: String, // base64
}

#[cfg(windows)]
#[tauri::command]
async fn download_image(url: String) -> Result<Picture, String> {
  use base64::Engine;
  use std::sync::OnceLock;
  use std::time::Duration;
  const MAX_BYTES: usize = 30 * 1024 * 1024;
  static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
  let web = |url: &reqwest::Url| matches!(url.scheme(), "http" | "https");
  let address = reqwest::Url::parse(&url).map_err(|e| e.to_string())?;
  if !web(&address) {
    return Err("Not a web address".to_string());
  }
  let client = CLIENT.get_or_init(|| {
    // Same as the updater and the video player, which may or may not have done this first
    if rustls::crypto::CryptoProvider::get_default().is_none() {
      let _ = rustls::crypto::ring::default_provider().install_default();
    }
    // Named like a browser: some sites refuse other programs
    reqwest::Client::builder()
      .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)")
      .connect_timeout(Duration::from_secs(10))
      .read_timeout(Duration::from_secs(30))
      .redirect(reqwest::redirect::Policy::custom(move |attempt| {
        if web(attempt.url()) && attempt.previous().len() < 5 { attempt.follow() } else { attempt.stop() }
      }))
      .build()
      .unwrap_or_default()
  });
  let mut response = client.get(address).send().await.map_err(|e| e.to_string())?.error_for_status().map_err(|e| e.to_string())?;
  let kind = response
    .headers()
    .get(reqwest::header::CONTENT_TYPE)
    .and_then(|value| value.to_str().ok())
    .map(|value| value.split(';').next().unwrap_or("").trim().to_ascii_lowercase())
    .unwrap_or_default();
  if !kind.starts_with("image/") {
    return Err(format!("Not a picture ({kind})"));
  }
  if response.content_length().is_some_and(|size| size as usize > MAX_BYTES) {
    return Err("Picture too big".to_string());
  }
  let mut bytes = Vec::new();
  while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
    bytes.extend_from_slice(&chunk);
    if bytes.len() > MAX_BYTES {
      return Err("Picture too big".to_string());
    }
  }
  Ok(Picture { kind, data: base64::engine::general_purpose::STANDARD.encode(bytes) })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  let builder = tauri::Builder::default();

  // Only one SyncR at a time: starting it again (e.g. from the Start menu while it sits in
  // the tray) shows the running one instead. Must be the first plugin.
  #[cfg(desktop)]
  let builder = builder
    // Started again: Explorer's "Analyze with VirusTotal" or Send to (the files go to the phone), else
    // the window comes back
    .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
      if !virustotal::from_explorer(app, &args, false) && !phone_files::pc::from_explorer(app, &args, false) {
        show_main(app);
      }
    }))
    // "Start with Windows" setting (desktop.ts): starts with --hidden, see started_hidden()
    .plugin(tauri_plugin_autostart::init(
      tauri_plugin_autostart::MacosLauncher::LaunchAgent,
      Some(vec!["--hidden"]),
    ));

  let builder = builder.plugin(tauri_plugin_process::init())
    // Opens links from notes in the normal web browser
    .plugin(tauri_plugin_opener::init());

  // Android: the Dropbox and Google sign-ins come back through a syncr://signin link (signIn.ts)
  #[cfg(target_os = "android")]
  let builder = builder.plugin(tauri_plugin_deep_link::init())
    // Stored secrets encrypted by Android's Keystore (secrets.ts)
    .plugin(keystore::init())
    // Updates from GitHub Releases (updater.ts)
    .plugin(apk_updater::init())
    // The link with the PC: the phone's name, "Nearby devices", the pairing, the connection
    // (phone_service.rs)
    .plugin(phone_service::phone::init())
    .invoke_handler(tauri::generate_handler![
      keystore::protect_secret,
      keystore::unprotect_secret,
      vesync::vesync_request,
      apk_updater::update_permission,
      apk_updater::update_progress,
      apk_updater::download_update,
      apk_updater::install_update,
      phone_service::phone::local_network,
      phone_service::phone::phone_notification_state,
      phone_service::phone::phone_open_page,
      phone_service::phone::phone_background,
      phone_service::phone::phone_keyboard_shown,
      phone_service::phone::phone_lock_state,
      phone_service::phone::phone_lock_open,
      phone_service::phone::phone_lock_set,
      phone_service::phone::phone_purifier_link,
      phone_service::phone::phone_purifier_entries,
      phone_service::phone::phone_shared_cards,
      phone_service::phone::phone_shared_card_saved,
      phone_service::phone::phone_pairing,
      phone_service::phone::phone_save_pairing,
      phone_service::phone::pc_find,
      phone_service::phone::pc_pair,
      phone_service::phone::link_wanted,
      phone_service::phone::phone_files_pick,
      phone_service::phone::phone_files_cancel,
      phone_service::link_connected,
      phone_service::link_ping,
      phone_service::link_forget,
      phone_queues::link_queues
    ]);

  // The link with the phone, shared by its commands and the phone's notifications on it
  #[cfg(windows)]
  let phone_links = link_session::Links::default();
  #[cfg(windows)]
  let builder = builder
    // The own Twitch player's page and video
    .register_asynchronous_uri_scheme_protocol("syncr-video", |context, request, responder| {
      let app = context.app_handle().clone();
      let from = context.webview_label().to_string();
      let uri = request.uri().clone();
      let range = request.headers().get("Range").and_then(|value| value.to_str().ok()).map(str::to_owned);
      let sent = request.into_body();
      tauri::async_runtime::spawn(async move { responder.respond(video_window::player_answer(app, from, uri, range, sent).await) });
    })
    // "Save as" window for an email's attached files (save_attachment)
    .plugin(tauri_plugin_dialog::init())
    .invoke_handler(tauri::generate_handler![
      started_hidden,
      set_tray_texts,
      show_tray,
      google_sign_in,
      protect_secret,
      unprotect_secret,
      open_attachment,
      save_attachment,
      download_image,
      vesync::vesync_request,
      messages_window::open_messages_window,
      messages_window::messages_bar,
      video_window::open_video_player,
      video_window::video_bar,
      video_window::video_player_way,
      video_window::video_player_note,
      video_window::video_player_live,
      video_window::video_player_next,
      video_window::video_player_watched,
      video_window::video_player_fit,
      video_window::video_player_upcoming,
      video_window::video_player_moments,
      video_window::close_video_player,
      trailer_player::open_trailer_player,
      trailer_player::place_trailer_player,
      trailer_player::show_trailer_player,
      trailer_player::close_trailer_player,
      video_extensions::video_menu,
      video_extensions::video_menu_pov,
      video_extensions::video_menu_rewatch,
      video_extensions::video_extensions_list,
      video_extensions::video_extension_add,
      video_extensions::video_extension_remove,
      video_extensions::video_extension_enable,
      video_extensions::video_extension_settings,
      video_extensions::video_extensions_done,
      muted_sound::save_muted_sound,
      muted_sound::tidy_muted_sound,
      muted_sound::muted_sound_space,
      muted_sound::delete_muted_sound,
      hotkeys::shortcut_keys,
      link_shortcut::link_shortcut,
      app_lock::app_locked,
      app_lock::lock_config,
      popup_window::popup_place,
      quick_card::quick_card_config,
      quick_card::quick_card,
      quick_card::quick_card_save,
      quick_card::quick_card_saved,
      quick_card::quick_card_notes,
      virustotal::virustotal_file,
      virustotal::virustotal_look,
      virustotal::virustotal_upload,
      virustotal::virustotal_rescan,
      virustotal::virustotal_close,
      virustotal::virustotal_cancel,
      virustotal::virustotal_open,
      virustotal::virustotal_cards,
      virustotal::virustotal_files,
      virustotal::virustotal_card_closed,
      virustotal::virustotal_size,
      virustotal::virustotal_settings,
      virustotal::virustotal_config,
      virustotal::virustotal_page,
      virustotal::virustotal_folder,
      virustotal::virustotal_list_shown,
      virustotal::virustotal_menu,
      quick_card::quick_card_moment,
      screens::screen_names,
      black_screen::black_screen_config,
      badge::badge_config,
      keyboard_language::keyboard_language_config,
      keyboard_language::keyboard_language_apps,
      window_layout::window_layout_config,
      mouse_battery::mouse_battery_config,
      mouse_battery::mouse_battery_status,
      mouse_battery::mouse_battery_tip,
      air_purifier::air_purifier_strip,
      spotify::spotify_config,
      spotify::spotify_status,
      spotify::spotify_words,
      hardware::hardware_config,
      hardware::hardware_readings,
      hardware::helper::hardware_helper_setup,
      hardware::helper::hardware_helper_remove,
      hardware::helper::hardware_helper_state,
      hardware::widget::hardware_widget,
      performance_overlay::performance_overlay_config,
      performance_overlay::performance_overlay_pick_app,
      performance_overlay::performance_recordings,
      performance_overlay::performance_recordings_open,
      performance_overlay::performance_recordings_delete,
      performance_overlay::performance_sessions,
      performance_overlay::performance_session_line,
      game_files::game_settings_read,
      game_files::game_settings_write,
      problem_log::note_problem,
      widget_menu::widget_menu,
      widget_menu::hardware_graph_apps,
      phone_service::pc::phone_pair_start,
      phone_service::pc::phone_pair_cancel,
      phone_service::pc::phone_link_key,
      phone_service::link_connected,
      phone_service::link_ping,
      phone_service::link_forget,
      phone_queues::link_queues,
      phone_notifications::pc::phone_notices,
      phone_notifications::pc::phone_chats,
      phone_notifications::pc::phone_notices_dismiss,
      phone_notifications::pc::phone_notice_act,
      phone_notifications::pc::phone_popped,
      phone_notifications::pc::phone_popped_close,
      phone_notifications::pc::phone_calendar_done,
      phone_notifications::pc::phone_mail_done,
      phone_notifications::pc::phone_apps,
      phone_notifications::pc::phone_notice_apps,
      phone_notifications::pc::phone_mail_accounts,
      phone_clipboard::pc::phone_clipboard_send,
      phone_clipboard::pc::phone_clipboard_shortcut,
      phone_files::pc::phone_files_send,
      phone_files::pc::phone_files_cancel,
      phone_files::pc::phone_files_end,
      phone_files::pc::phone_files_pick,
      phone_files::pc::phone_files_folder,
      phone_files::pc::phone_files_pick_folder,
      phone_files::pc::phone_files_open,
      phone_files::pc::phone_files_show,
      phone_files::pc::phone_files_explorer_take,
      phone_files::pc::phone_files_send_to_on,
      phone_files::pc::phone_files_send_to
    ])
    // The link with the phone: its port, the pairing code (phone_service.rs), the connection
    // (link_session.rs), the phone's notifications, the clipboard and files on it
    // (phone_notifications.rs, phone_clipboard.rs, phone_files.rs)
    .manage(phone_service::pc::PhoneLink::default())
    .manage(phone_notifications::PcSide::start(phone_links.clone()))
    .manage(phone_clipboard::Clipboard::start(phone_links.clone()))
    .manage(phone_files::Files::start(phone_links.clone()))
    .manage(phone_files::pc::PcFiles::default())
    .manage(phone_queues::Queues::start(phone_links.clone()))
    .manage(phone_links);

  // Remembers the window's size, position (also on another monitor) and maximized state,
  // saved when the app closes and a second after each move (window_place.rs), restored at the
  // next start.
  // Must be registered here, before the window exists: it only looks after windows created
  // after it (registered in setup(), it missed the main window and remembered nothing).
  // Visibility isn't managed by it: the window starts hidden (tauri.conf.json) and the page
  // shows it once it has drawn its first screen (WindowControls.tsx), so it appears in place.
  // The pop-ups (reminders, the phone's own) place themselves (ReminderPopup.tsx), so they're left out, and so do the video
  // and Google Messages windows (window_place::OwnPlace: this plugin only writes to disk when the app quits cleanly), and
  // the widgets' right-click menu (widget_menu.rs), the quick card's box (quick_card.rs) and VirusTotal's window (virustotal.rs).
  #[cfg(desktop)]
  let builder = {
    builder.plugin(
      tauri_plugin_window_state::Builder::default()
        .with_state_flags(window_place::flags())
        .skip_initial_state("main") // put back by window_place::restore (setup below)
        .with_denylist(&["reminder-popup", "phone-popup", video_extensions::HOST, video_extensions::POPUP, video_window::VIDEO_WINDOW, messages_window::MESSAGES_WINDOW, widget_menu::MENU, quick_card::QUICK_CARD, virustotal::WINDOW])
        .build(),
    )
  };

  builder
    .setup(|app| {
      #[cfg(windows)]
      if let Ok(folder) = app.path().app_local_data_dir() {
        problem_log::start(folder, &app.package_info().version.to_string());
      }
      #[cfg(desktop)]
      {
        app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
        widget_menu::init(app.handle().clone());
        phone_notifications::pc::tell_page(app.handle());
        phone_clipboard::pc::init(app.handle());
        use tauri::Emitter;
        let page = app.handle().clone();
        app.state::<std::sync::Arc<phone_queues::Queues>>().on_page(Box::new(move |text| {
          let _ = page.emit_to("main", "link-queues", text);
        }));
        // Started by Explorer's Send to: the files wait for the page
        phone_files::pc::from_explorer(app.handle(), &std::env::args().collect::<Vec<_>>(), true);
        virustotal::from_explorer(app.handle(), &std::env::args().collect::<Vec<_>>(), true);

        // Back to its saved size and place, still hidden (the page shows it)
        if let Some(window) = app.get_webview_window("main") {
          window_place::restore(&window);
          #[cfg(windows)]
          phone_files::pc::watch_drops(&window); // files dropped on the 📱 button
        }

        // Safety net: if the page never shows the window (e.g. it failed to load),
        // show it after 3 seconds anyway, so the app can't run invisibly.
        // Not when started hidden: then the tray icon is the way back. Nor once the page runs: closed
        // to the tray within those 3 seconds, the window came back.
        if !hidden_start() {
          if let Some(window) = app.get_webview_window("main") {
            std::thread::spawn(move || {
              std::thread::sleep(std::time::Duration::from_secs(3));
              if !PAGE_RUNS.load(std::sync::atomic::Ordering::Relaxed) {
                let _ = window.show();
              }
            });
          }
        }

        // Tray icon: click = open SyncR, right-click = menu. Lets SyncR keep running for
        // reminders while its window is hidden. Shown only while a setting uses it (show_tray);
        // at start only when Windows started SyncR hidden, so it's never running unreachable.
        use tauri::menu::{Menu, MenuItem};
        use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
        let open = MenuItem::with_id(app, "open", "Open SyncR", true, None::<&str>)?;
        let quit = MenuItem::with_id(app, "quit", "Quit SyncR", true, None::<&str>)?;
        let menu = Menu::with_items(app, &[&open, &quit])?;
        let mut tray = TrayIconBuilder::with_id("main")
          .tooltip("SyncR")
          .menu(&menu)
          .show_menu_on_left_click(false)
          .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_main(app),
            "quit" => quit_after_last_sync(app),
            "phone-clipboard" => phone_clipboard::pc::send_copied(app),
            "lock-now" => app_lock::lock_now(app),
            _ => {}
          })
          .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
              button: MouseButton::Left,
              button_state: MouseButtonState::Up,
              ..
            } = event
            {
              show_main(tray.app_handle());
            }
          });
        if let Some(icon) = app.default_window_icon() {
          tray = tray.icon(icon.clone());
        }
        let tray = tray.build(app)?;
        if !hidden_start() {
          tray.set_visible(false)?;
        }
      }

      #[cfg(not(windows))] // the PC has its own (problem_log.rs)
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    // When the main window closes for good (Quit), end the app, so an open reminder
    // pop-up can't keep it running invisibly
    .on_window_event(|window, event| {
      #[cfg(windows)]
      if window.label() == "main" {
        trailer_player::follow_window(window, event);
        if matches!(event, tauri::WindowEvent::Resized(_)) {
          static WAS_DOWN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
          widget_menu::keyboard_when_back(window, "main", &WAS_DOWN);
        }
      }
      #[cfg(desktop)]
      if window.label() == "main" && matches!(event, tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_)) {
        window_place::save_soon(window.app_handle());
      }
      if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
        window.app_handle().exit(0);
      }
    })
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}
