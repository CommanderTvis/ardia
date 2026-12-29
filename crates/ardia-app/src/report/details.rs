use std::sync::Arc;

use ardia_state::BrowserState;
use ardia_state::windows::WindowKind;
use parking_lot::Mutex;
use serde_json::{Map, Value, json};

use super::{ReportHub, ReportView, UploadState, build_payload};

pub(super) type EngineVersionReader = Arc<dyn Fn() -> Option<String> + Send + Sync>;

#[derive(Default)]
pub(super) struct Details {
    engine_reader: Mutex<Option<EngineVersionReader>>,
    engine: Mutex<Option<String>>,
    read: Mutex<Option<Read>>,
}

#[derive(Clone)]
struct Read {
    system: Map<String, Value>,
    settings: Option<Map<String, Value>>,
}

impl Details {
    pub(super) fn read_engine_with(&self, reader: EngineVersionReader) {
        *self.engine_reader.lock() = Some(reader);
    }

    fn read_engine(&self) {
        let reader = self.engine_reader.lock().clone();
        if let Some(version) = reader.and_then(|read| read()).filter(|v| !v.is_empty()) {
            *self.engine.lock() = Some(version);
        }
    }
}

impl ReportHub {
    pub fn preview_payload(&self) -> String {
        let view = self.view();
        let id = self
            .identity
            .lock()
            .clone()
            .unwrap_or_else(|| "<anonymous id, made when you send>".into());
        serde_json::to_string_pretty(&build_payload(
            &view.draft,
            &self.context(&view, &view.upload, &id, self.files()),
        ))
        .unwrap_or_default()
    }

    pub(super) fn read_details(&self) {
        self.details.read_engine();
        let read = self.details_now();
        *self.details.read.lock() = Some(read);
    }

    fn details_now(&self) -> Read {
        let engine = self.details.engine.lock().clone();
        let state = self.store.as_ref().map(|store| store.snapshot());
        Read {
            system: system(state.as_deref(), engine),
            settings: state.map(|state| crate::telemetry_snapshot::settings_props(&state.settings)),
        }
    }

    pub(super) fn add_details(
        &self,
        view: &ReportView,
        upload: &UploadState,
        diagnostics: &mut Map<String, Value>,
    ) {
        let read = self.details.read.lock().clone();
        let read = read.unwrap_or_else(|| self.details_now());
        let posted = match upload {
            UploadState::Uploading { created, .. }
            | UploadState::Completing { created }
            | UploadState::Failed {
                created: Some(created),
                ..
            } if created.asked["app_version"] == json!(crate::cli::current_app_version()) => {
                Some(&created.asked["diagnostics"])
            }
            _ => None,
        };
        let mut add = |key: &str, now: Map<String, Value>| {
            let kept = posted.and_then(|posted| posted.get(key)).cloned();
            diagnostics.insert(key.into(), kept.unwrap_or(Value::Object(now)));
        };
        if view.draft.attach.system {
            add("system", read.system);
        }
        if view.draft.attach.settings
            && let Some(settings) = read.settings
        {
            add("settings", settings);
        }
    }
}

fn system(state: Option<&BrowserState>, engine: Option<String>) -> Map<String, Value> {
    let os = std::env::consts::OS;
    let mut system = crate::telemetry_events::hardware_props();
    system.retain(|_, value| !value.is_null());
    let known = [
        (
            "app",
            Some(json!(format!(
                "Ardia {}",
                crate::cli::current_app_version()
            ))),
        ),
        ("engine", engine.map(|v| json!(format!("Chromium {v}")))),
        ("os", Some(json!(os))),
        (os, crate::telemetry::os_version().map(Value::from)),
        ("arch", Some(json!(std::env::consts::ARCH))),
        ("model", crate::telemetry::model().map(Value::from)),
        ("memory_gb", crate::telemetry::memory_gb().map(Value::from)),
        ("locale", ardia_ui::i18n::system_tag().map(Value::from)),
    ];
    for (key, value) in known {
        if let Some(value) = value {
            system.insert(key.into(), value);
        }
    }
    if let Some(state) = state {
        let private = state
            .windows
            .values()
            .filter(|w| w.kind == WindowKind::Incognito)
            .count();
        let with_tabs = state.windows.values().filter(|w| w.kind.has_tabs()).count();
        let profiles = state.profile_order.iter().filter(|p| !p.is_incognito());
        system.insert("windows".into(), json!(with_tabs - private));
        system.insert("private_windows".into(), json!(private));
        system.insert("tabs".into(), json!(state.tabs.len()));
        system.insert("profiles".into(), json!(profiles.count()));
    }
    system
}

#[cfg(test)]
mod tests {
    use ardia_state::ids::IdGen;
    use ardia_state::{Action, NewTab, WindowId};
    use ardia_ui::report::sheet::attached_rows;
    use ardia_ui::report::state::{Recorded, RecordingState, ReportCommand, ReportSource};

    use super::*;
    use crate::net::Reply;
    use crate::net::stub::StubTransport;

    #[test]
    fn every_switch_on_the_sheet_changes_what_is_sent() {
        let store = Arc::new(crate::test_fixtures::fresh_store(IdGen::with_launch(
            "report-switches",
        )));
        let window = store
            .dispatch(Action::OpenWindow {
                kind: WindowKind::Main,
                profile: None,
                url: None,
                frame: None,
            })
            .expect("window")
            .window
            .expect("id");
        store
            .dispatch(Action::NewTab {
                window: window.clone(),
                tab: NewTab {
                    url: Some("https://example.com/".into()),
                    ..NewTab::default()
                },
            })
            .expect("tab");
        let hub = ReportHub::new(None, Some(store), None, None);
        hub.command(ReportCommand::Open {
            window,
            source: ReportSource::Menu,
        });
        let rows = attached_rows(&hub.view());
        assert!(rows.iter().all(|row| !row.disabled));
        for row in rows {
            let before = hub.preview_payload();
            assert_eq!(hub.preview_payload(), before);
            hub.command(ReportCommand::SetAttach {
                key: row.key,
                on: !row.on,
            });
            assert_ne!(
                hub.preview_payload(),
                before,
                "the \"{}\" switch changes nothing that is sent",
                row.title
            );
        }
    }

    struct Failing {
        hub: Arc<ReportHub>,
        store: Arc<ardia_state::BrowserStore>,
        window: WindowId,
        stub: Arc<StubTransport>,
        _dir: tempfile::TempDir,
    }

    impl Failing {
        fn new(launch: &str) -> Failing {
            let store = Arc::new(crate::test_fixtures::fresh_store(IdGen::with_launch(
                launch,
            )));
            let window = store
                .dispatch(Action::OpenWindow {
                    kind: WindowKind::Main,
                    profile: None,
                    url: None,
                    frame: None,
                })
                .expect("window")
                .window
                .expect("id");
            open_tab(&store, &window);
            let stub = StubTransport::new(Box::new(|_, url, _| Reply {
                status: if url.ends_with("/complete") { 429 } else { 201 },
                body: json!({"id": "FB-1", "upload_token": "tok"})
                    .to_string()
                    .into_bytes(),
                ..Reply::default()
            }));
            let hub = ReportHub::new(Some(stub.clone()), Some(Arc::clone(&store)), None, None);
            hub.command(ReportCommand::Open {
                window: window.clone(),
                source: ReportSource::Menu,
            });
            hub.command(ReportCommand::SetTitle("Black picture".into()));
            hub.command(ReportCommand::SetDescription("Sound only.".into()));
            let dir = tempfile::tempdir().expect("dir");
            let path = dir.path().join("recording.mp4");
            std::fs::write(&path, b"abc").expect("recording");
            hub.set(|v| {
                v.recording = RecordingState::Ready(Recorded {
                    path: path.to_string_lossy().into_owned(),
                    thumbnail: None,
                    seconds: 1.0,
                    bytes: 3,
                    include_pages: false,
                    picture_in_picture: false,
                    withheld_windows: 0,
                });
            });
            Failing {
                hub,
                store,
                window,
                stub,
                _dir: dir,
            }
        }

        fn send(&self) -> Vec<Value> {
            self.hub.command(ReportCommand::Send);
            self.hub.settle();
            let calls = self.stub.calls.lock();
            calls
                .iter()
                .filter(|call| call.1.ends_with("/feedback"))
                .map(|call| serde_json::from_slice(call.3.as_deref().expect("body")).expect("json"))
                .collect()
        }

        fn previewed(&self) -> Value {
            self.hub.command(ReportCommand::SetPreview(true));
            let text = self.hub.view().payload_preview.clone().expect("preview");
            serde_json::from_str::<Value>(&text).expect("json")["diagnostics"].clone()
        }
    }

    fn open_tab(store: &ardia_state::BrowserStore, window: &WindowId) {
        store
            .dispatch(Action::NewTab {
                window: window.clone(),
                tab: NewTab {
                    url: Some("https://example.com/".into()),
                    ..NewTab::default()
                },
            })
            .expect("tab");
    }

    #[test]
    fn try_again_after_a_change_on_the_sheet_sends_what_the_sheet_now_says() {
        let failing = Failing::new("report-retry");
        let hub = &failing.hub;
        assert_eq!(failing.send().len(), 1);
        assert_eq!(
            failing.send().len(),
            1,
            "nothing changed, so the report is resumed"
        );
        let changes = attached_rows(&hub.view())
            .into_iter()
            .map(|row| ReportCommand::SetAttach {
                key: row.key,
                on: !row.on,
            })
            .chain([ReportCommand::SetTitle("Black video".into())]);
        for (sent, change) in changes.enumerate() {
            let what = format!("{change:?}");
            hub.command(change);
            let bodies = failing.send();
            assert_eq!(bodies.len(), sent + 2, "{what} was never sent");
            let preview: Value = serde_json::from_str(&hub.preview_payload()).expect("json");
            assert_eq!(bodies.last(), Some(&preview), "after {what}");
        }
    }

    #[test]
    fn try_again_resumes_a_report_saved_without_what_it_asked_for() {
        let failing = Failing::new("report-saved-earlier");
        assert_eq!(failing.send().len(), 1);
        failing.hub.set(|v| {
            if let UploadState::Failed {
                created: Some(created),
                ..
            } = &mut v.upload
            {
                created.asked = Value::Null;
            }
        });
        assert_eq!(failing.send().len(), 1, "it was posted a second time");
    }

    #[test]
    fn preview_keeps_the_posted_details_while_the_report_is_resumed() {
        let failing = Failing::new("report-resuming");
        let posted = failing.send()[0]["diagnostics"].clone();
        open_tab(&failing.store, &failing.window);
        failing.hub.command(ReportCommand::Close);
        failing.hub.command(ReportCommand::Open {
            window: failing.window.clone(),
            source: ReportSource::Menu,
        });
        let UploadState::Failed {
            created: Some(created),
            ..
        } = failing.hub.view().upload.clone()
        else {
            panic!("the send didn't fail");
        };
        for upload in [
            UploadState::Uploading {
                created: created.clone(),
                file: "recording.mp4".into(),
                sent: 0,
                total: 3,
            },
            UploadState::Completing { created },
        ] {
            failing.hub.set(|v| v.upload = upload.clone());
            assert_eq!(failing.previewed(), posted, "during {upload:?}");
        }
    }

    #[test]
    fn send_posts_the_details_that_were_previewed() {
        let failing = Failing::new("report-preview");
        let previewed = failing.previewed();
        open_tab(&failing.store, &failing.window);
        let bodies = failing.send();
        assert_eq!(bodies[0]["diagnostics"], previewed);
        open_tab(&failing.store, &failing.window);
        failing.hub.command(ReportCommand::Close);
        failing.hub.command(ReportCommand::Open {
            window: failing.window.clone(),
            source: ReportSource::Menu,
        });
        assert_eq!(failing.previewed(), previewed, "after reopening the sheet");
        assert_eq!(failing.send().len(), 1, "a new tab isn't a new report");
    }

    #[test]
    fn opening_the_sheet_reads_the_engine_version_for_the_report() {
        let hub = ReportHub::new(None, None, None, None);
        let open = || {
            hub.command(ReportCommand::Open {
                window: WindowId::new("w"),
                source: ReportSource::Menu,
            });
            serde_json::from_str::<Value>(&hub.preview_payload()).expect("json")
        };
        assert_eq!(open()["diagnostics"]["system"].get("engine"), None);
        hub.details
            .read_engine_with(Arc::new(|| Some("149.0.7827.0".into())));
        assert_eq!(
            open()["diagnostics"]["system"]["engine"],
            "Chromium 149.0.7827.0"
        );
    }
}
