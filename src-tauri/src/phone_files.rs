// Files sent between the PC and the phone (phase 5, release 2): what happens around a transfer,
// the transfer itself being file_transfer.rs. Phone → PC: the phone opens a file connection and
// sends (PUSH). PC → phone: the PC tells the phone over the link that files wait (OFFER), the
// phone fetches them on a file connection (PULL), which the PC hands to the waiting send
// (`Files::fetched`). The PC's side (below, `pc`): one send at a time (a queue), any number of
// receives, each told to the page as "phone-files" events.
//
// Link messages (first byte), next to the link's own (link_session.rs: A a P p F), the
// notifications' (phone_notifications.rs: N X L R n D x i r l B b C) and the clipboard's
// (phone_clipboard.rs: T t), never reuse those:
// OFFER (8 bytes: the transfer's number, then the JSON `Batch`), PC → phone.

use crate::file_transfer::{Batch, Cancel, Connection, Failure};
use crate::link_session::{Links, Listener};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

const OFFER: u8 = b'O';
/// How long the PC waits for the phone to come for what it was told about
const FETCH_TIME: Duration = if cfg!(test) { Duration::from_millis(500) } else { Duration::from_secs(15) };

/// What the phone does when the PC has files for it: fetch transfer `number` (PULL). Called on
/// the link's thread, so it must be quick.
pub type Offered = Arc<dyn Fn(u64, Batch) + Send + Sync>;

pub struct Files {
  links: Links,
  offered: Mutex<Option<Offered>>,
  waiting: Mutex<HashMap<u64, mpsc::Sender<Connection>>>,
  next: AtomicU64,
}

impl Files {
  /// Made once per process, listening on the link
  pub fn start(links: Links) -> Arc<Files> {
    let files = Arc::new(Files { links: links.clone(), offered: Mutex::default(), waiting: Mutex::default(), next: AtomicU64::new(1) });
    links.listen(files.clone());
    files
  }

  /// The phone's side: what to do with the PC's offers (none until set: they're dropped, and the
  /// PC's send ends with NoAnswer)
  #[cfg_attr(not(any(target_os = "android", test)), allow(dead_code))] // the phone app only
  pub fn on_offered(&self, offered: Offered) {
    *self.offered.lock().unwrap() = Some(offered);
  }

  /// Waits up to `wait` for the link to connect (a send just after SyncR started, or from
  /// Explorer's Send to); true once connected
  pub fn wait_connected(&self, wait: Duration, cancel: &Cancel) -> bool {
    let until = Instant::now() + wait;
    while !self.links.connected() && Instant::now() < until && !cancel.asked() {
      std::thread::sleep(Duration::from_millis(100));
    }
    self.links.connected()
  }

  /// The PC's side: tells the phone that `batch` waits, and gives the phone's connection to send
  /// it on once it comes for it
  pub fn offer(&self, batch: &Batch, cancel: &Cancel) -> Result<Connection, Failure> {
    let number = self.next.fetch_add(1, Ordering::Relaxed);
    let (fetched, connection) = mpsc::channel();
    self.waiting.lock().unwrap().insert(number, fetched);
    let mut message = vec![OFFER];
    message.extend_from_slice(&number.to_be_bytes());
    message.extend_from_slice(&serde_json::to_vec(batch).unwrap());
    let result = if !self.links.send(&message) {
      Err(Failure::NotConnected)
    } else {
      let until = Instant::now() + FETCH_TIME;
      loop {
        if cancel.asked() {
          break Err(Failure::Cancelled);
        }
        match connection.recv_timeout(Duration::from_millis(100)) {
          Ok(connection) => break Ok(connection),
          Err(mpsc::RecvTimeoutError::Disconnected) => break Err(Failure::Lost), // the link ended
          Err(mpsc::RecvTimeoutError::Timeout) if Instant::now() >= until => break Err(Failure::NoAnswer),
          Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
      }
    };
    self.waiting.lock().unwrap().remove(&number);
    result
  }

  /// The PC's side: the phone came for transfer `number`. False: nothing waits for it (too late,
  /// cancelled, unknown), so the connection is dropped.
  pub fn fetched(&self, number: u64, connection: Connection) -> bool {
    let waiting = self.waiting.lock().unwrap().remove(&number);
    waiting.is_some_and(|waiting| waiting.send(connection).is_ok())
  }
}

impl Listener for Files {
  fn connected(&self) {}

  fn message(&self, message: &[u8]) {
    let Some((&OFFER, rest)) = message.split_first() else { return };
    if rest.len() < 8 {
      return;
    }
    let (number, json) = rest.split_at(8);
    let Ok(batch) = serde_json::from_slice::<Batch>(json) else { return };
    let offered = self.offered.lock().unwrap().clone();
    if let Some(offered) = offered {
      offered(u64::from_be_bytes(number.try_into().unwrap()), batch);
    }
  }

  // Offers waiting for the phone stop at once: it can't come for them any more
  fn ended(&self) {
    self.waiting.lock().unwrap().clear();
  }
}

/// The PC's side: the page's sends (upload arrow, drop on 📱, Explorer's Send to) go one after
/// another; the phone's files are saved in the folder chosen in Settings → Phone
/// (Downloads\SyncR by default). Everything is told to the page as "phone-files" events, to every
/// window (the receiving card shows in the phone's pop-up): `id`, `out` (sending or receiving),
/// `what` = queued (with `batch`; sending: `paths`), progress (`done`, `total`), done (receiving: `items` saved,
/// `folder`, `files`, `bytes`; both: `missed`, how many files couldn't be read, `name` the first one's),
/// failed (`reason`: a `Failure` name, `name` for "unreadable").
#[cfg(desktop)]
pub mod pc {
  use super::*;
  use crate::file_transfer::{self, Asked, Progress};
  use crate::phone_link::Key;
  use serde_json::json;
  use std::net::TcpStream;
  use std::path::PathBuf;
  use std::sync::atomic::AtomicBool;
  use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
  use tauri_plugin_dialog::DialogExt;
  use tauri_plugin_opener::OpenerExt;

  /// How long a send waits for the phone to connect before it fails
  const CONNECT_TIME: Duration = Duration::from_secs(10);
  /// How long closing SyncR waits for the transfers to stop (a stuck one is cut after 2 s)
  const END_TIME: Duration = Duration::from_secs(3);

  struct Job {
    id: u64,
    outgoing: file_transfer::Outgoing,
    cancel: Arc<Cancel>,
  }

  #[derive(Default)]
  pub struct PcFiles {
    queue: Mutex<Option<mpsc::Sender<Job>>>,
    cancels: Mutex<HashMap<u64, Arc<Cancel>>>,
    folder: Mutex<Option<PathBuf>>,
    next: AtomicU64,
    explorer: Mutex<Vec<Vec<PathBuf>>>, // Explorer's sends the page hasn't taken yet
    page_ready: AtomicBool,
  }

  impl PcFiles {
    fn id(&self) -> u64 {
      self.next.fetch_add(1, Ordering::Relaxed) + 1
    }

    fn cancel_for(&self, id: u64) -> Arc<Cancel> {
      let cancel = Arc::new(Cancel::default());
      self.cancels.lock().unwrap().insert(id, cancel.clone());
      cancel
    }
  }

  fn tell(app: &AppHandle, event: serde_json::Value) {
    let _ = app.emit("phone-files", event);
  }

  fn failed(app: &AppHandle, id: u64, out: bool, failure: &Failure) {
    let name = match failure {
      Failure::Unreadable(name) => Some(name.clone()),
      _ => None,
    };
    tell(app, json!({ "id": id, "out": out, "what": "failed", "reason": failure.name(), "name": name }));
  }

  fn progress(app: &AppHandle, id: u64, out: bool) -> impl FnMut(Progress) + '_ {
    move |progress| tell(app, json!({ "id": id, "out": out, "what": "progress", "done": progress.done, "total": progress.total }))
  }

  // While it's kept: Windows doesn't put the PC to sleep by itself (files coming or going don't count
  // as use, and a sleep cuts the transfer, which removes everything it had saved). The screen may
  // still turn off. For the thread that made it.
  struct Awake;

  impl Awake {
    fn new() -> Awake {
      #[cfg(windows)]
      unsafe {
        use windows_sys::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED};
        SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED);
      }
      Awake
    }
  }

  impl Drop for Awake {
    fn drop(&mut self) {
      #[cfg(windows)]
      unsafe {
        use windows_sys::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS};
        SetThreadExecutionState(ES_CONTINUOUS);
      }
    }
  }

  fn default_folder(app: &AppHandle) -> PathBuf {
    let downloads = app.path().download_dir().unwrap_or_else(|_| std::env::temp_dir());
    downloads.join("SyncR")
  }

  fn folder(app: &AppHandle) -> PathBuf {
    let chosen = app.state::<PcFiles>().folder.lock().unwrap().clone();
    chosen.unwrap_or_else(|| default_folder(app))
  }

  // --- Sending ---------------------------------------------------------------------------------

  /// Sends files and folders to the phone, after the ones already sending. Gives the send's id;
  /// what happens next comes as events (a missing file: "failed" at once).
  #[tauri::command]
  pub async fn phone_files_send(app: AppHandle, paths: Vec<String>, explorer: Option<bool>) -> Result<u64, String> {
    let explorer = explorer.unwrap_or(false);
    crate::phone_service::off_main(move || send(&app, paths.into_iter().map(PathBuf::from).collect(), explorer)).await
  }

  /// The page gets the `paths` with "queued" (or a failure before it), for its Try again, and
  /// `explorer` (sent from Explorer's Send to: the outcome may show as the corner line)
  pub fn send(app: &AppHandle, paths: Vec<PathBuf>, explorer: bool) -> u64 {
    let state = app.state::<PcFiles>();
    let id = state.id();
    let shown: Vec<String> = paths.iter().map(|path| path.to_string_lossy().into_owned()).collect();
    let outgoing = match file_transfer::prepare(&paths) {
      Ok(outgoing) => outgoing,
      Err(failure) => {
        let name = match &failure {
          Failure::Unreadable(name) => Some(name.clone()),
          _ => None,
        };
        tell(app, json!({ "id": id, "out": true, "what": "failed", "reason": failure.name(), "name": name, "paths": shown, "explorer": explorer }));
        return id;
      }
    };
    let cancel = state.cancel_for(id); // before the page knows: its ✕ must find it
    tell(app, json!({ "id": id, "out": true, "what": "queued", "batch": outgoing.batch, "paths": shown, "explorer": explorer }));
    let mut queue = state.queue.lock().unwrap();
    let queue = queue.get_or_insert_with(|| {
      let (queue, jobs) = mpsc::channel();
      let app = app.clone();
      std::thread::spawn(move || {
        for job in jobs {
          run(&app, job);
        }
      });
      queue
    });
    let _ = queue.send(Job { id, outgoing, cancel });
    id
  }

  fn run(app: &AppHandle, job: Job) {
    let Job { id, outgoing, cancel } = job;
    let files = app.state::<Arc<Files>>();
    let _awake = Awake::new();
    let result = if cancel.asked() {
      Err(Failure::Cancelled)
    } else if !files.wait_connected(CONNECT_TIME, &cancel) {
      Err(if cancel.asked() { Failure::Cancelled } else { Failure::NotConnected })
    } else {
      files.offer(&outgoing.batch, &cancel).and_then(|connection| file_transfer::send(connection, &outgoing, &cancel, progress(app, id, true)))
    };
    app.state::<PcFiles>().cancels.lock().unwrap().remove(&id);
    match result {
      Ok(missed) => tell(app, json!({ "id": id, "out": true, "what": "done", "missed": missed.files, "name": missed.name })),
      Err(failure) => failed(app, id, true, &failure),
    }
  }

  /// The ✕ on a send's row or a receiving card (waiting sends too)
  #[tauri::command]
  pub fn phone_files_cancel(app: AppHandle, id: u64) {
    let cancel = app.state::<PcFiles>().cancels.lock().unwrap().get(&id).cloned();
    if let Some(cancel) = cancel {
      std::thread::spawn(move || cancel.cancel()); // may tell the phone: never on the main thread
    }
  }

  /// SyncR is about to close (Quit, an update): every transfer is cancelled, and this waits (3 s at
  /// most) until each has removed what it had saved. Closing in the middle would leave a cut file
  /// under its normal name.
  #[tauri::command]
  pub async fn phone_files_end(app: AppHandle) -> Result<(), String> {
    crate::phone_service::off_main(move || {
      let state = app.state::<PcFiles>();
      let going: Vec<Arc<Cancel>> = state.cancels.lock().unwrap().values().cloned().collect();
      for cancel in going {
        std::thread::spawn(move || cancel.cancel());
      }
      let until = Instant::now() + END_TIME;
      while !state.cancels.lock().unwrap().is_empty() && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(50));
      }
    })
    .await
  }

  /// Windows' file picker (several files; folders go by drop or Send to). None: cancelled.
  #[tauri::command]
  pub async fn phone_files_pick(app: AppHandle, window: WebviewWindow) -> Result<Option<Vec<String>>, String> {
    crate::phone_service::off_main(move || {
      let picked = app.dialog().file().set_parent(&window).blocking_pick_files()?;
      Some(picked.into_iter().filter_map(|path| path.into_path().ok()).map(|path| path.to_string_lossy().into_owned()).collect())
    })
    .await
  }

  /// Files dropped on the 📱 button (mockup phone-send.html 1C). Windows' own drop stays off (so
  /// images still drop into notes), and a page never sees a dropped file's path: the page hands
  /// the dropped files to WebView2 (`postMessageWithAdditionalObjects`, phoneFiles.ts), which
  /// gives their paths here. The message is text, like Tauri's own: Tauri's handler runs first and
  /// fails on anything else, and WebView2 then calls no other handler. Tauri only logs ours in the
  /// page's console.
  #[cfg(windows)]
  pub fn watch_drops(window: &WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs2};
    use webview2_com::{take_pwstr, WebMessageReceivedEventHandler};
    use windows::core::{Interface, PWSTR};

    let app = window.app_handle().clone();
    let _ = window.with_webview(move |webview| unsafe {
      let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
        let Some(args) = args else { return Ok(()) };
        let mut source = PWSTR::null();
        args.Source(&mut source)?;
        // Only the app's own page (a link never opens inside the window, but just in case)
        let own = tauri::Url::parse(&take_pwstr(source))
          .is_ok_and(|url| url.host_str() == Some("tauri.localhost") || (cfg!(debug_assertions) && url.host_str() == Some("localhost")));
        let mut text = PWSTR::null();
        let ours = args.TryGetWebMessageAsString(&mut text).is_ok() && take_pwstr(text) == "syncr-phone-drop";
        if !own || !ours {
          return Ok(());
        }
        let objects = args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>()?.AdditionalObjects()?;
        let mut count = 0;
        objects.Count(&mut count)?;
        let mut paths = Vec::new();
        for index in 0..count {
          let Ok(file) = objects.GetValueAtIndex(index).and_then(|object| object.cast::<ICoreWebView2File>()) else { continue };
          let mut path = PWSTR::null();
          if file.Path(&mut path).is_ok() {
            paths.push(PathBuf::from(take_pwstr(path)));
          }
        }
        if !paths.is_empty() {
          let app = app.clone();
          std::thread::spawn(move || send(&app, paths, false)); // reads folders: not on the window's thread
        }
        Ok(())
      }));
      if let Ok(core) = webview.controller().CoreWebView2() {
        let mut token = Default::default();
        let _ = core.add_WebMessageReceived(&handler, &mut token);
      }
    });
  }

  // --- Receiving -------------------------------------------------------------------------------

  /// A file connection from the paired phone (phone_service.rs, on its own thread): files it
  /// sends, or the files it comes for
  pub fn incoming(app: &AppHandle, stream: TcpStream, key: Key) {
    match file_transfer::answer(stream, &[key]) {
      Ok((Asked::Pull(number), connection)) => {
        if !app.state::<Arc<Files>>().fetched(number, connection) {
          log::info!("phone files: transfer {number} isn't waiting any more");
        }
      }
      Ok((Asked::Push, connection)) => receive(app, connection),
      Err(error) => log::info!("phone files refused: {error}"),
    }
  }

  fn receive(app: &AppHandle, connection: Connection) {
    let state = app.state::<PcFiles>();
    let id = state.id();
    let cancel = state.cancel_for(id);
    let folder = folder(app);
    let _awake = Awake::new();
    let result = file_transfer::receive(
      connection,
      &folder,
      &cancel,
      |batch| tell(app, json!({ "id": id, "out": false, "what": "queued", "batch": batch })),
      progress(app, id, false),
    );
    state.cancels.lock().unwrap().remove(&id);
    match result {
      Ok(saved) => {
        let items: Vec<String> = saved.items.iter().map(|path| path.to_string_lossy().into_owned()).collect();
        let folder = folder.to_string_lossy();
        tell(app, json!({ "id": id, "out": false, "what": "done", "items": items, "folder": folder, "files": saved.files, "bytes": saved.bytes, "missed": saved.missed.files, "name": saved.missed.name }));
      }
      Err(failure) => failed(app, id, false, &failure),
    }
  }

  // --- The save folder, opening ----------------------------------------------------------------

  /// Sets the folder the phone's files go in (None or empty: Downloads\SyncR); gives the one in
  /// use, for Settings
  #[tauri::command]
  pub fn phone_files_folder(app: AppHandle, path: Option<String>) -> String {
    let chosen = path.filter(|path| !path.trim().is_empty()).map(PathBuf::from);
    *app.state::<PcFiles>().folder.lock().unwrap() = chosen;
    folder(&app).to_string_lossy().into_owned()
  }

  /// Windows' folder picker for the save folder. None: cancelled.
  #[tauri::command]
  pub async fn phone_files_pick_folder(app: AppHandle, window: WebviewWindow) -> Result<Option<String>, String> {
    crate::phone_service::off_main(move || {
      let start = folder(&app);
      let mut dialog = app.dialog().file().set_parent(&window);
      if start.is_dir() {
        dialog = dialog.set_directory(start);
      }
      dialog.blocking_pick_folder()?.into_path().ok().map(|path| path.to_string_lossy().into_owned())
    })
    .await
  }

  /// "Open" on a receiving card: the file, or the folder
  #[tauri::command]
  pub fn phone_files_open(app: AppHandle, path: String) -> Result<(), String> {
    app.opener().open_path(path, None::<&str>).map_err(|e| e.to_string())
  }

  /// "Show in folder": Explorer with the item selected
  #[tauri::command]
  pub fn phone_files_show(app: AppHandle, path: String) -> Result<(), String> {
    app.opener().reveal_item_in_dir(path).map_err(|e| e.to_string())
  }

  // --- Explorer's Send to (mockup phone-send.html 1D) ------------------------------------------

  /// What the shortcut adds before the paths Explorer gives
  const SEND_TO_ARG: &str = "--send-to-phone";
  /// The end of the shortcut's name: "<phone> (SyncR).lnk"
  const SEND_TO_END: &str = " (SyncR).lnk";

  /// SyncR started (`starting`) or started again (single instance) by Explorer's Send to: the
  /// paths wait for the page, which sends them once ready (after the PIN unlock: the link needs
  /// the pairing). False: not a Send to, the caller shows the window as usual. A running SyncR
  /// still locked shows its window, for the unlock; a starting one shows it anyway.
  pub fn from_explorer(app: &AppHandle, args: &[String], starting: bool) -> bool {
    let Some(at) = args.iter().position(|arg| arg == SEND_TO_ARG) else { return false };
    let paths: Vec<PathBuf> = args[at + 1..].iter().map(PathBuf::from).collect();
    if paths.is_empty() {
      return true;
    }
    let state = app.state::<PcFiles>();
    state.explorer.lock().unwrap().push(paths);
    let _ = app.emit("phone-files-explorer", ());
    if !starting && !state.page_ready.load(Ordering::Relaxed) {
      crate::show_main(app);
    }
    true
  }

  /// The page (main window, once unlocked) takes Explorer's waiting sends, at start and at each
  /// "phone-files-explorer"
  #[tauri::command]
  pub fn phone_files_explorer_take(app: AppHandle) -> Vec<Vec<String>> {
    let state = app.state::<PcFiles>();
    state.page_ready.store(true, Ordering::Relaxed);
    let taken = std::mem::take(&mut *state.explorer.lock().unwrap());
    taken.into_iter().map(|paths| paths.into_iter().map(|path| path.to_string_lossy().into_owned()).collect()).collect()
  }

  fn send_to_folder(app: &AppHandle) -> Result<PathBuf, String> {
    let roaming = app.path().data_dir().map_err(|e| e.to_string())?;
    Ok(roaming.join("Microsoft").join("Windows").join("SendTo"))
  }

  fn send_to_links(app: &AppHandle) -> Vec<PathBuf> {
    let Ok(folder) = send_to_folder(app) else { return Vec::new() };
    let Ok(entries) = std::fs::read_dir(folder) else { return Vec::new() };
    entries.flatten().map(|entry| entry.path()).filter(|path| path.to_string_lossy().ends_with(SEND_TO_END)).collect()
  }

  /// Settings → Phone's switch: on when a "<phone> (SyncR)" shortcut is in Send to
  #[tauri::command]
  pub fn phone_files_send_to_on(app: AppHandle) -> bool {
    !send_to_links(&app).is_empty()
  }

  /// Puts "<phone> (SyncR)" in Explorer's Send to (pointing at this SyncR), or takes it away
  /// (`phone` None: switched off, or the pairing forgotten). Any older one goes first (another
  /// phone's name, or a SyncR somewhere else).
  #[tauri::command]
  pub async fn phone_files_send_to(app: AppHandle, phone: Option<String>) -> Result<(), String> {
    crate::phone_service::off_main(move || {
      for old in send_to_links(&app) {
        std::fs::remove_file(&old).map_err(|e| e.to_string())?;
      }
      let Some(phone) = phone else { return Ok(()) };
      let folder = send_to_folder(&app)?;
      std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
      let name: String = phone.chars().map(|c| if "<>:\"/\\|?*".contains(c) || c.is_control() { '_' } else { c }).collect();
      let exe = std::env::current_exe().map_err(|e| e.to_string())?;
      make_shortcut(&folder.join(format!("{}{SEND_TO_END}", name.trim())), &exe)
    })
    .await?
  }

  #[cfg(windows)]
  fn make_shortcut(link: &std::path::Path, exe: &std::path::Path) -> Result<(), String> {
    use windows::core::{Interface, HSTRING};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, IPersistFile, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};

    unsafe {
      let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED); // already done on this thread: fine
      let made = (|| -> windows::core::Result<()> {
        let shortcut: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        shortcut.SetPath(&HSTRING::from(exe.as_os_str()))?;
        shortcut.SetArguments(&HSTRING::from(SEND_TO_ARG))?;
        shortcut.SetIconLocation(&HSTRING::from(exe.as_os_str()), 0)?;
        shortcut.cast::<IPersistFile>()?.Save(&HSTRING::from(link.as_os_str()), true)
      })();
      made.map_err(|e| e.to_string())
    }
  }

  #[cfg(not(windows))]
  fn make_shortcut(_link: &std::path::Path, _exe: &std::path::Path) -> Result<(), String> {
    Err("Windows only".into()) // i18n-ok
  }
}

/// The phone's side (Android app): its sends (Share, the pickers in Settings → PC) go one after
/// another, like the PC's; what the PC offers is fetched into Download/SyncR (any number at
/// once). Everything is told as the PC's "phone-files" events (same fields, no `paths`), to the
/// page if there is one and to Android for its notifications (link_android.rs).
#[cfg(target_os = "android")]
pub mod phone {
  use super::*;
  use crate::file_transfer::{self, Listed, Opener, Progress};
  use crate::link_keeper::{By, Keeper};
  use serde_json::{json, Value};
  use std::path::PathBuf;

  /// How long a send waits for the PC to connect before it fails (as on the PC)
  const CONNECT_TIME: Duration = Duration::from_secs(10);

  /// What this needs from Android (link_android.rs)
  pub trait Around: Send + Sync + 'static {
    /// An event, for the page and Android's notifications
    fn tell(&self, event: Value);
    /// Where the PC's files go: Download/SyncR
    fn folder(&self) -> PathBuf;
    /// Opens the files Android listed (content:// addresses, or a copy in the app's cache)
    fn opener(&self) -> Opener;
  }

  struct Job {
    id: u64,
    outgoing: file_transfer::Outgoing,
    cancel: Arc<Cancel>,
  }

  pub struct PhoneFiles {
    files: Arc<Files>,
    keeper: Arc<Keeper>,
    around: Box<dyn Around>,
    queue: Mutex<Option<mpsc::Sender<Job>>>,
    cancels: Mutex<HashMap<u64, Arc<Cancel>>>,
    next: AtomicU64,
  }

  impl PhoneFiles {
    /// Made once per process; takes the PC's offers from now on
    pub fn start(files: Arc<Files>, keeper: Arc<Keeper>, around: impl Around) -> Arc<PhoneFiles> {
      let phone = Arc::new(PhoneFiles {
        files: files.clone(),
        keeper,
        around: Box::new(around),
        queue: Mutex::default(),
        cancels: Mutex::default(),
        // From the clock, not 0: Android's notifications outlive this process and carry their
        // transfer's number, so a new process must not use the same ones again
        next: AtomicU64::new(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |time| time.as_secs())),
      });
      let weak = Arc::downgrade(&phone);
      files.on_offered(Arc::new(move |number, batch| {
        if let Some(phone) = weak.upgrade() {
          std::thread::spawn(move || phone.fetch(number, batch));
        }
      }));
      phone
    }

    fn id(&self) -> u64 {
      self.next.fetch_add(1, Ordering::Relaxed) + 1
    }

    fn cancel_for(&self, id: u64) -> Arc<Cancel> {
      let cancel = Arc::new(Cancel::default());
      self.cancels.lock().unwrap().insert(id, cancel.clone());
      cancel
    }

    fn progress(&self, id: u64, out: bool) -> impl FnMut(Progress) + '_ {
      move |progress| self.around.tell(json!({ "id": id, "out": out, "what": "progress", "done": progress.done, "total": progress.total }))
    }

    fn ended(&self, id: u64, out: bool, result: Result<Value, Failure>) {
      self.cancels.lock().unwrap().remove(&id);
      let event = match result {
        Ok(mut done) => {
          done["id"] = json!(id);
          done["out"] = json!(out);
          done["what"] = json!("done");
          done
        }
        Err(failure) => {
          let name = match &failure {
            Failure::Unreadable(name) => Some(name.clone()),
            _ => None,
          };
          json!({ "id": id, "out": out, "what": "failed", "reason": failure.name(), "name": name })
        }
      };
      self.around.tell(event);
    }

    /// Sends what Android listed, after the sends already going; gives its id (the rest comes as
    /// events)
    pub fn send(self: &Arc<Self>, list: Vec<Listed>) -> u64 {
      let id = self.id();
      let outgoing = file_transfer::listed(list, self.around.opener());
      let cancel = self.cancel_for(id); // before the page knows: its ✕ must find it
      self.around.tell(json!({ "id": id, "out": true, "what": "queued", "batch": outgoing.batch }));
      let mut queue = self.queue.lock().unwrap();
      let queue = queue.get_or_insert_with(|| {
        let (queue, jobs) = mpsc::channel::<Job>();
        let phone = self.clone();
        std::thread::spawn(move || {
          for job in jobs {
            phone.run(job);
          }
        });
        queue
      });
      let _ = queue.send(Job { id, outgoing, cancel });
      id
    }

    fn run(&self, job: Job) {
      let Job { id, outgoing, cancel } = job;
      self.keeper.want(By::Sender, true); // connects at once if needed, and keeps the link meanwhile
      let result = if cancel.asked() {
        Err(Failure::Cancelled)
      } else if !self.files.wait_connected(CONNECT_TIME, &cancel) {
        Err(if cancel.asked() { Failure::Cancelled } else { Failure::NotConnected })
      } else {
        match self.keeper.target() {
          None => Err(Failure::NotConnected),
          Some((address, key)) => file_transfer::open_push(address, &key)
            .map_err(|_| Failure::Lost)
            .and_then(|connection| file_transfer::send(connection, &outgoing, &cancel, self.progress(id, true))),
        }
      };
      self.keeper.want(By::Sender, false);
      self.ended(id, true, result.map(|missed| json!({ "missed": missed.files, "name": missed.name })));
    }

    // The PC has files for the phone: fetches transfer `number` (on its own thread)
    fn fetch(&self, number: u64, batch: Batch) {
      let id = self.id();
      let cancel = self.cancel_for(id);
      self.around.tell(json!({ "id": id, "out": false, "what": "queued", "batch": batch }));
      let folder = self.around.folder();
      let result = match self.keeper.target() {
        None => Err(Failure::Lost),
        Some((address, key)) => file_transfer::open_pull(address, &key, number)
          .map_err(|_| Failure::Lost)
          .and_then(|connection| file_transfer::receive(connection, &folder, &cancel, |_| {}, self.progress(id, false))),
      };
      let result = result.map(|saved| {
        let items: Vec<String> = saved.items.iter().map(|path| path.to_string_lossy().into_owned()).collect();
        json!({ "items": items, "folder": folder.to_string_lossy(), "files": saved.files, "bytes": saved.bytes, "missed": saved.missed.files, "name": saved.missed.name })
      });
      self.ended(id, false, result);
    }

    /// The ✕ on a send's row, Cancel in Android's notification (waiting sends too)
    pub fn cancel(&self, id: u64) {
      let cancel = self.cancels.lock().unwrap().get(&id).cloned();
      if let Some(cancel) = cancel {
        std::thread::spawn(move || cancel.cancel()); // may tell the PC: never on Android's main thread
      }
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::file_transfer::{self, Asked};
  use crate::link_session::tests::halves;
  use crate::link_session::{Event, Side};
  use crate::phone_link::{self, Key};
  use std::net::TcpListener;
  use std::path::PathBuf;
  use std::thread;

  const KEY: Key = [5; 32];

  // Two linked sides on this computer, each with its files part
  fn pair() -> (Links, Arc<Files>, Links, Arc<Files>) {
    let ((pc_out, pc_in), (phone_out, phone_in)) = halves();
    let (pc_links, phone_links) = (Links::default(), Links::default());
    let (pc, phone) = (Files::start(pc_links.clone()), Files::start(phone_links.clone()));
    let quiet: Arc<dyn Fn(Event) + Send + Sync> = Arc::new(|_| {});
    pc_links.start(Side::Pc, pc_out, pc_in, quiet.clone()).unwrap();
    phone_links.start(Side::Phone, phone_out, phone_in, quiet).unwrap();
    (pc_links, pc, phone_links, phone)
  }

  fn temp(name: &str) -> PathBuf {
    let path = std::env::temp_dir().join(format!("syncr-phone-files-test-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&path);
    std::fs::create_dir_all(&path).unwrap();
    path
  }

  #[test]
  fn the_phone_fetches_what_the_pc_offers() {
    let (_pc_links, pc, _phone_links, phone) = pair();
    let from = temp("offer-from");
    let to = temp("offer-to");
    std::fs::write(from.join("a.txt"), b"hello").unwrap();

    // The PC's port: hands the phone's PULL to the waiting offer
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let port_files = pc.clone();
    thread::spawn(move || {
      let mut stream = listener.accept().unwrap().0;
      assert_eq!(phone_link::read_mode(&mut stream).unwrap(), phone_link::FILES);
      let (asked, connection) = file_transfer::answer(stream, &[KEY]).unwrap();
      let Asked::Pull(number) = asked else { panic!("not a pull") };
      assert!(port_files.fetched(number, connection));
    });

    // The phone: fetches when told, saves into `to`
    let (got, received) = mpsc::channel();
    let got = Mutex::new(got);
    let to_folder = to.clone();
    phone.on_offered(Arc::new(move |number, batch| {
      assert_eq!(batch.files, 1);
      let got = got.lock().unwrap().clone();
      let to_folder = to_folder.clone();
      thread::spawn(move || {
        let connection = file_transfer::open_pull(address, &KEY, number).unwrap();
        let saved = file_transfer::receive(connection, &to_folder, &Cancel::default(), |_| {}, |_| {});
        let _ = got.send(saved.map(|saved| saved.files));
      });
    }));

    let outgoing = file_transfer::prepare(&[from.join("a.txt")]).unwrap();
    let cancel = Cancel::default();
    let connection = pc.offer(&outgoing.batch, &cancel).unwrap();
    assert_eq!(file_transfer::send(connection, &outgoing, &cancel, |_| {}), Ok(file_transfer::Missed::default()));
    assert_eq!(received.recv_timeout(Duration::from_secs(5)).unwrap(), Ok(1));
    assert_eq!(std::fs::read(to.join("a.txt")).unwrap(), b"hello");
    let _ = std::fs::remove_dir_all(from);
    let _ = std::fs::remove_dir_all(to);
  }

  fn batch() -> Batch {
    Batch { files: 1, bytes: 5, items: vec!["a.txt".into()], count: 1 }
  }

  #[test]
  fn no_answer_when_the_phone_doesnt_come() {
    let (_pc_links, pc, _phone_links, _phone) = pair();
    let started = Instant::now();
    assert!(matches!(pc.offer(&batch(), &Cancel::default()), Err(Failure::NoAnswer)));
    assert!(started.elapsed() >= FETCH_TIME);
    // Too late: the phone's connection isn't taken (nothing waits for number 1 any more)
    assert!(pc.waiting.lock().unwrap().is_empty());
  }

  #[test]
  fn not_connected_and_cancelled() {
    let (pc_links, pc, _phone_links, _phone) = pair();
    let cancel = Arc::new(Cancel::default());
    let cancelling = cancel.clone();
    thread::spawn(move || {
      thread::sleep(Duration::from_millis(100));
      cancelling.cancel();
    });
    assert!(matches!(pc.offer(&batch(), &cancel), Err(Failure::Cancelled)));
    pc_links.end(&(Arc::new(|_| {}) as Arc<dyn Fn(Event) + Send + Sync>));
    assert!(matches!(pc.offer(&batch(), &Cancel::default()), Err(Failure::NotConnected)));
    let started = Instant::now();
    assert!(!pc.wait_connected(Duration::from_millis(300), &Cancel::default()));
    assert!(started.elapsed() >= Duration::from_millis(300));
  }
}
