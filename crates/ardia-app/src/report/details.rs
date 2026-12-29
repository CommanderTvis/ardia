use std::sync::Arc;

use ardia_state::BrowserState;
use ardia_state::windows::WindowKind;
use parking_lot::Mutex;
use serde_json::{Map, Value, json};

use super::{ReportHub, ReportView};

pub(super) type EngineVersionReader = Arc<dyn Fn() -> Option<String> + Send + Sync>;

#[derive(Default)]
pub(super) struct EngineVersion {
    reader: Mutex<Option<EngineVersionReader>>,
    read: Mutex<Option<String>>,
}

impl EngineVersion {
    pub(super) fn read_with(&self, reader: EngineVersionReader) {
        *self.reader.lock() = Some(reader);
    }

    pub(super) fn refresh(&self) {
        let reader = self.reader.lock().clone();
        if let Some(version) = reader.and_then(|read| read()).filter(|v| !v.is_empty()) {
            *self.read.lock() = Some(version);
        }
    }

    fn get(&self) -> Option<String> {
        self.read.lock().clone()
    }
}

impl ReportHub {
    pub(super) fn add_details(&self, view: &ReportView, diagnostics: &mut Map<String, Value>) {
        let state = self.store.as_ref().map(|store| store.snapshot());
        if view.draft.attach.system {
            let system = system(state.as_deref(), self.engine_version.get());
            diagnostics.insert("system".into(), Value::Object(system));
        }
        if view.draft.attach.settings
            && let Some(state) = &state
        {
            let settings = crate::telemetry_snapshot::settings_props(&state.settings);
            diagnostics.insert("settings".into(), Value::Object(settings));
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
    use ardia_ui::report::state::{ReportCommand, ReportSource};

    use super::*;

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
        hub.engine_version
            .read_with(Arc::new(|| Some("149.0.7827.0".into())));
        assert_eq!(
            open()["diagnostics"]["system"]["engine"],
            "Chromium 149.0.7827.0"
        );
    }
}
