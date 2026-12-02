// The phone's link keeper (link_keeper.rs) in the Android app: one per process, shared by the
// page and the notification reader (LinkReader.kt), made by whichever comes first (after a swipe
// away Android starts the reader alone, in a new process without Tauri). Kotlin calls in through
// PhoneLink.kt (start, reading, nudge); the pairing is read and saved by calling PairingStore.kt
// straight, so it works without the page. The page, when there is one, hears the link's events.

use crate::link_keeper::{By, Keeper, Outside};
use crate::link_session::{Event, Links};
use crate::phone_service;
use jni::objects::{GlobalRef, JClass, JObject, JString, JValue};
use jni::sys::jboolean;
use jni::{JNIEnv, JavaVM};
use std::net::SocketAddr;
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

// What Kotlin hands over at start: the app's context and the PairingStore class (looked up there:
// the keeper's own threads can't find the app's classes by name)
struct Java {
  vm: JavaVM,
  context: GlobalRef,
  store: GlobalRef,
}

static JAVA: OnceLock<Java> = OnceLock::new();
static APP: Mutex<Option<AppHandle>> = Mutex::new(None);
static KEEPER: OnceLock<Arc<Keeper>> = OnceLock::new();

/// The process's keeper (made the first time)
pub fn keeper() -> Arc<Keeper> {
  KEEPER.get_or_init(|| Keeper::start(Links::default(), OnAndroid)).clone()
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

/// PhoneLink.start(context): Android's side is ready (the app or the reader starting)
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_logiinx_syncr_PhoneLink_start(mut env: JNIEnv, _: JClass, context: JObject) {
  if JAVA.get().is_none() {
    let handed = (|| -> jni::errors::Result<Java> {
      let store = env.find_class("com/logiinx/syncr/PairingStore")?;
      Ok(Java { vm: env.get_java_vm()?, context: env.new_global_ref(&context)?, store: env.new_global_ref(&store)? })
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
