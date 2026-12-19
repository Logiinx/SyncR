// The phone's link keeper (link_keeper.rs) in the Android app: one per process, shared by the
// page and the notification reader (LinkReader.kt), made by whichever comes first (after a swipe
// away Android starts the reader alone, in a new process without Tauri). Kotlin calls in through
// PhoneLink.kt (start, reading, nudge, and the reader's notifications for phone_notifications.rs);
// the pairing is read and saved by calling PairingStore.kt straight, and what the PC asks
// (dismiss, the app list, pressing a button) by calling LinkReader.kt, so it works without the page. The page, when
// there is one, hears the link's events. The PC's knocks are heard here too. Copied text
// (phone_clipboard.rs): Share and the tile send through PhoneLink.sendText, what the PC sends goes
// to PhoneClipboard.kt.

use crate::link_keeper::{By, Keeper, Outside};
use crate::link_session::{Event, Links};
use crate::phone_clipboard::Clipboard;
use crate::phone_notifications::{Android, App, PhoneSide};
use crate::phone_service;
use jni::objects::{GlobalRef, JClass, JObject, JString, JValue};
use jni::sys::jboolean;
use jni::{JNIEnv, JavaVM};
use crate::phone_link;
use std::net::{Ipv4Addr, SocketAddr, UdpSocket};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

// What Kotlin hands over at start: the app's context and the classes Rust calls (looked up there:
// the keeper's own threads can't find the app's classes by name)
struct Java {
  vm: JavaVM,
  context: GlobalRef,
  store: GlobalRef,  // PairingStore
  reader: GlobalRef, // LinkReader
  clipboard: GlobalRef, // PhoneClipboard
}

static JAVA: OnceLock<Java> = OnceLock::new();
static APP: Mutex<Option<AppHandle>> = Mutex::new(None);
static PARTS: OnceLock<(Arc<Keeper>, Arc<PhoneSide>, Arc<Clipboard>)> = OnceLock::new();

// How long a send from Share or the tile waits for the link to connect
const CONNECT_TIME: Duration = Duration::from_secs(5);

// The process's keeper, notifications and clipboard parts, on the same link (made the first time)
fn parts() -> &'static (Arc<Keeper>, Arc<PhoneSide>, Arc<Clipboard>) {
  PARTS.get_or_init(|| {
    let links = Links::default();
    let side = PhoneSide::start(links.clone(), OnAndroid);
    let clipboard = Clipboard::start(links.clone());
    clipboard.on_arrived(Arc::new(arrived));
    let keeper = Keeper::start(links, OnAndroid);
    hear_knocks(keeper.clone());
    (keeper, side, clipboard)
  })
}

// A text from the PC: PhoneClipboard.arrived copies it, or opens / announces the link
fn arrived(text: String, link: bool) {
  let done = java(|env, java| {
    let text = JObject::from(env.new_string(&text)?);
    let args = [JValue::Object(java.context.as_obj()), JValue::Object(&text), JValue::Bool(link.into())];
    env.call_static_method(&java.clipboard, "arrived", "(Landroid/content/Context;Ljava/lang/String;Z)V", &args)?;
    Ok(())
  });
  if let Err(error) = done {
    log::info!("phone clipboard: text from the PC not handled: {error}");
  }
}

// The PC's knocks (start, unlock, wake) on the link's port, for the life of the process. The
// port taken (an old process still closing): tried again after a while.
fn hear_knocks(keeper: Arc<Keeper>) {
  std::thread::spawn(move || loop {
    match UdpSocket::bind((Ipv4Addr::UNSPECIFIED, phone_link::PORT)) {
      Ok(socket) => phone_link::hear_knocks(&socket, || keeper.knocked()),
      Err(error) => {
        log::info!("phone link: knocks not heard: {error}");
        std::thread::sleep(Duration::from_secs(30));
      }
    }
  });
}

/// The process's keeper
pub fn keeper() -> Arc<Keeper> {
  parts().0.clone()
}

fn notifications() -> &'static PhoneSide {
  &parts().1
}

/// The page is there: it hears the link's events from now on
pub fn page(app: AppHandle) {
  *APP.lock().unwrap() = Some(app);
}

struct OnAndroid;

// Runs `work` on this thread with Java (attached if it's one of ours). A Java exception becomes
// the error, and is cleared.
fn java<T>(work: impl FnOnce(&mut JNIEnv, &Java) -> jni::errors::Result<T>) -> Result<T, String> {
  let java = JAVA.get().ok_or("phone link: Android not ready yet")?;
  let mut env = java.vm.attach_current_thread().map_err(|e| e.to_string())?;
  let result = work(&mut *env, java);
  if env.exception_check().unwrap_or(false) {
    let _ = env.exception_describe(); // in Android's log
    let _ = env.exception_clear();
  }
  result.map_err(|e| e.to_string())
}

impl Outside for OnAndroid {
  fn load(&self) -> Result<Option<String>, String> {
    java(|env, java| {
      let args = [JValue::Object(java.context.as_obj())];
      let text = env.call_static_method(&java.store, "read", "(Landroid/content/Context;)Ljava/lang/String;", &args)?.l()?;
      if text.is_null() {
        return Ok(None);
      }
      let text = JString::from(text);
      let text: String = env.get_string(&text)?.into();
      Ok(Some(text))
    })
  }

  fn save(&self, pairing: Option<&str>) -> Result<(), String> {
    java(|env, java| {
      let text = match pairing {
        Some(pairing) => JObject::from(env.new_string(pairing)?),
        None => JObject::null(),
      };
      let args = [JValue::Object(java.context.as_obj()), JValue::Object(&text)];
      env.call_static_method(&java.store, "write", "(Landroid/content/Context;Ljava/lang/String;)V", &args)?;
      Ok(())
    })
  }

  fn find(&self) -> Vec<(SocketAddr, String)> {
    phone_service::phone::find_local().unwrap_or_default()
  }

  fn tell(&self, event: Event) {
    if let Some(app) = APP.lock().unwrap().as_ref() {
      phone_service::emit(app, event);
    }
  }

  fn moved(&self, pairing: &str) {
    if let Some(app) = APP.lock().unwrap().as_ref() {
      let _ = app.emit_to("main", "link-moved", pairing);
    }
  }
}

impl Android for OnAndroid {
  fn dismiss(&self, keys: &[String]) {
    let keys = serde_json::to_string(keys).unwrap_or_default();
    let done = java(|env, java| {
      let keys = JObject::from(env.new_string(&keys)?);
      env.call_static_method(&java.reader, "dismiss", "(Ljava/lang/String;)V", &[JValue::Object(&keys)])?;
      Ok(())
    });
    if let Err(error) = done {
      log::info!("phone notifications: not dismissed: {error}");
    }
  }

  fn apps(&self) -> Vec<App> {
    let json = java(|env, java| {
      let args = [JValue::Object(java.context.as_obj())];
      let text = env.call_static_method(&java.reader, "apps", "(Landroid/content/Context;)Ljava/lang/String;", &args)?.l()?;
      let text: String = env.get_string(&JString::from(text))?.into();
      Ok(text)
    });
    match json.map(|json| serde_json::from_str(&json)) {
      Ok(Ok(apps)) => apps,
      Ok(Err(error)) => {
        log::info!("phone notifications: app list didn't read: {error}");
        vec![]
      }
      Err(error) => {
        log::info!("phone notifications: no app list: {error}");
        vec![]
      }
    }
  }

  fn access(&self) -> bool {
    let on = java(|env, java| {
      let args = [JValue::Object(java.context.as_obj())];
      env.call_static_method(&java.reader, "access", "(Landroid/content/Context;)Z", &args)?.z()
    });
    on.unwrap_or_else(|error| {
      log::info!("phone notifications: access unknown: {error}");
      false
    })
  }

  fn act(&self, key: &str, index: u32, text: Option<&str>) -> bool {
    let done = java(|env, java| {
      let key = JObject::from(env.new_string(key)?);
      let text = match text {
        Some(text) => JObject::from(env.new_string(text)?),
        None => JObject::null(),
      };
      let args = [JValue::Object(&key), JValue::Int(index as i32), JValue::Object(&text)];
      env.call_static_method(&java.reader, "act", "(Ljava/lang/String;ILjava/lang/String;)Z", &args)?.z()
    });
    done.unwrap_or_else(|error| {
      log::info!("phone notifications: button not pressed: {error}");
      false
    })
  }
}

/// PhoneLink.start(context): Android's side is ready (the app or the reader starting)
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_logiinx_syncr_PhoneLink_start(mut env: JNIEnv, _: JClass, context: JObject) {
  if JAVA.get().is_none() {
    let handed = (|| -> jni::errors::Result<Java> {
      let store = env.find_class("com/logiinx/syncr/PairingStore")?;
      let store = env.new_global_ref(&store)?;
      let reader = env.find_class("com/logiinx/syncr/LinkReader")?;
      let reader = env.new_global_ref(&reader)?;
      let clipboard = env.find_class("com/logiinx/syncr/PhoneClipboard")?;
      let clipboard = env.new_global_ref(&clipboard)?;
      Ok(Java { vm: env.get_java_vm()?, context: env.new_global_ref(&context)?, store, reader, clipboard })
    })();
    match handed {
      Ok(java) => {
        let _ = JAVA.set(java);
      }
      Err(error) => log::info!("phone link: Android's side not handed over: {error}"),
    }
  }
  keeper();
}

/// PhoneLink.reading(on): Android runs the notification reader (or stopped it)
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_logiinx_syncr_PhoneLink_reading(_: JNIEnv, _: JClass, on: jboolean) {
  keeper().want(By::Reader, on != 0);
}

/// PhoneLink.nudge(): a notification came, the screen turned on or the Wi-Fi came back
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_logiinx_syncr_PhoneLink_nudge(_: JNIEnv, _: JClass) {
  keeper().nudge();
}

// A Java string, or None if it can't be read
fn text(env: &mut JNIEnv, text: &JString) -> Option<String> {
  env.get_string(text).ok().map(|text| text.into())
}

/// PhoneLink.posted(json): the reader saw a notification posted or updated
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_logiinx_syncr_PhoneLink_posted(mut env: JNIEnv, _: JClass, json: JString) {
  if let Some(json) = text(&mut env, &json) {
    notifications().posted(&json);
  }
}

/// PhoneLink.removed(key): a notification is gone from the phone
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_logiinx_syncr_PhoneLink_removed(mut env: JNIEnv, _: JClass, key: JString) {
  if let Some(key) = text(&mut env, &key) {
    notifications().removed(&key);
  }
}

/// PhoneLink.cleared(): the reader stopped (notification access turned off)
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_logiinx_syncr_PhoneLink_cleared(_: JNIEnv, _: JClass) {
  notifications().cleared();
}

/// PhoneLink.sendText(text): sends it to the PC (Share, the tile), connecting first if needed (5 s
/// at most), then waits for "it arrived" (5 s). Blocks: never on Android's main thread. Answers
/// "sent", or why not (phone_clipboard::NotSent's names).
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_logiinx_syncr_PhoneLink_sendText<'a>(mut env: JNIEnv<'a>, _: JClass, text: JString) -> JString<'a> {
  let result = match self::text(&mut env, &text) {
    None => "empty",
    Some(text) => {
      let keeper = keeper();
      keeper.want(By::Sender, true);
      let result = parts().2.send_when_connected(&text, CONNECT_TIME);
      keeper.want(By::Sender, false);
      match result {
        Ok(()) => "sent",
        Err(why) => why.name(),
      }
    }
  };
  env.new_string(result).unwrap_or_default()
}
