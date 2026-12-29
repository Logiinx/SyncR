// The air purifier's queues between the PC and the phone, over the link (link_session.rs), the same
// in both apps. The PC keeps and runs them; the phone's Air purifier page shows them and asks for
// changes (phoneQueues.ts, both sides). Here only the way there: a page's message goes to the other
// side's page as it is. No page there (the phone's app closed): dropped, it asks again when it opens.
//
// Message (first byte), next to the link's own and the other parts' (their lists: link_session.rs,
// phone_notifications.rs, phone_clipboard.rs, phone_files.rs), never reuse it: QUEUES (JSON in UTF-8).

use crate::link_session::{Links, Listener};
use std::sync::{Arc, Mutex};
use tauri::State;

const QUEUES: u8 = b'Q';

/// Gives the page a message that arrived
pub type ToPage = Box<dyn Fn(&str) + Send + Sync>;

pub struct Queues {
  links: Links,
  page: Mutex<Option<ToPage>>,
}

impl Queues {
  /// Made once per process, listening on the link
  pub fn start(links: Links) -> Arc<Queues> {
    let queues = Arc::new(Queues { links: links.clone(), page: Mutex::default() });
    links.listen(queues.clone());
    queues
  }

  pub fn on_page(&self, page: ToPage) {
    *self.page.lock().unwrap() = Some(page);
  }

  /// False: not connected (or longer than the link takes)
  pub fn send(&self, text: &str) -> bool {
    self.links.send(&[&[QUEUES], text.as_bytes()].concat())
  }
}

impl Listener for Queues {
  fn connected(&self) {}

  fn message(&self, message: &[u8]) {
    let Some((&QUEUES, text)) = message.split_first() else { return };
    let Ok(text) = std::str::from_utf8(text) else { return };
    if let Some(page) = self.page.lock().unwrap().as_ref() {
      page(text);
    }
  }

  fn ended(&self) {}
}

/// A message for the other side's page ("link-queues" there); false if it didn't go
#[tauri::command]
pub async fn link_queues(queues: State<'_, Arc<Queues>>, text: String) -> Result<bool, String> {
  let queues = queues.inner().clone();
  crate::phone_service::off_main(move || queues.send(&text)).await
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::link_session::tests::halves;
  use crate::link_session::{Event, Side, Tell};
  use std::sync::mpsc;
  use std::time::Duration;

  #[test]
  fn a_message_reaches_the_other_page_both_ways_and_not_once_ended() {
    let ((pc_out, pc_in), (phone_out, phone_in)) = halves();
    let (pc_links, phone_links) = (Links::default(), Links::default());
    let (pc, phone) = (Queues::start(pc_links.clone()), Queues::start(phone_links.clone()));
    let caught = |queues: &Queues| {
      let (got, caught) = mpsc::channel();
      let got = Mutex::new(got);
      queues.on_page(Box::new(move |text| got.lock().unwrap().send(text.to_string()).unwrap()));
      caught
    };
    let on_phone = caught(&phone);
    let on_pc = caught(&pc);
    let quiet: Tell = Arc::new(|_: Event| {});
    pc_links.start(Side::Pc, pc_out, pc_in, quiet.clone()).unwrap();
    phone_links.start(Side::Phone, phone_out, phone_in, quiet.clone()).unwrap();
    let wait = Duration::from_secs(5);
    assert!(phone.send(r#"{"ask":true}"#));
    assert_eq!(on_pc.recv_timeout(wait).unwrap(), r#"{"ask":true}"#);
    assert!(pc.send(r#"{"name":"Soirée"}"#));
    assert_eq!(on_phone.recv_timeout(wait).unwrap(), r#"{"name":"Soirée"}"#);
    pc_links.end(&quiet);
    assert!(!pc.send("{}"));
  }
}
