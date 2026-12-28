use std::path::{Path, PathBuf};
use std::time::Duration;

use ardia_shell_migration::names::{CHROMIUM_FOLDER, Direction, LOCAL_STATE};
use ardia_shell_migration::{ChromiumReport, ChromiumStage, Faults, Layout, Outcome, Sealer};

const APP_FOLDER: &str = "Ardia";
const WEBUI_FOLDER: &str = "Ardia WebUI";
const USED_BY_THIS_APP: &str = "ardia.pipes";
const TRIES: u64 = 5;
const WAIT_FOR_ANOTHER_COPY: Duration = Duration::from_secs(600);
const WAIT_FOR_A_CLOSING_APP: Duration = Duration::from_secs(30);
const LOOK_AGAIN: Duration = Duration::from_millis(500);

fn number(data_dir: &Path, name: &str, field: &str) -> Option<u64> {
    let bytes = crate::adopt::read_regular(data_dir, name).ok()?;
    let report: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    report[field].as_u64()
}

fn finished(data_dir: &Path) -> bool {
    crate::adopt::read_regular(data_dir, Direction::BackToApp.marker())
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .is_some_and(|marker| ardia_shell_migration::chromium::valid_chromium_marker(&marker))
}

pub fn due(local: &Path) -> bool {
    let (data_dir, earlier) = (local.join(APP_FOLDER), local.join(WEBUI_FOLDER));
    let file = |path: PathBuf| crate::adopt::regular_file(&path).unwrap_or(false);
    let there = |name: &str| std::fs::symlink_metadata(data_dir.join(name)).is_ok();
    if !file(earlier.join(CHROMIUM_FOLDER).join(LOCAL_STATE))
        || !file(earlier.join(crate::webui_import::SESSION))
        || finished(&data_dir)
    {
        return false;
    }
    let way = Direction::BackToApp;
    there(way.progress())
        || !there(USED_BY_THIS_APP)
        || number(&data_dir, way.attempt(), "attempt").is_some_and(|tried| tried < TRIES)
}

pub fn bring_back(
    local: &Path,
    sealer: &dyn Sealer,
    mut sleep: impl FnMut(Duration),
) -> Option<ChromiumReport> {
    let layout = Layout::back_to_app(local, false);
    let mut waited = Duration::ZERO;
    while due(local) {
        let report = ardia_shell_migration::return_chromium(&layout, sealer, &Faults::default());
        let limit = match report.failed_stage {
            Some(ChromiumStage::Lock) => WAIT_FOR_ANOTHER_COPY,
            _ => WAIT_FOR_A_CLOSING_APP,
        };
        if report.outcome != Outcome::Busy || waited >= limit {
            return Some(report);
        }
        sleep(LOOK_AGAIN);
        waited += LOOK_AGAIN;
    }
    None
}

pub fn returned_from(config: &crate::cli::LaunchConfig) -> Option<PathBuf> {
    if config.scratch || config.data_dir_from_env || !finished(&config.data_dir) {
        return None;
    }
    Some(config.data_dir.parent()?.join(WEBUI_FOLDER))
}

pub fn ready(local: &Path, sealer: &dyn Sealer) -> bool {
    bring_back(local, sealer, std::thread::sleep).is_none_or(|report| {
        !matches!(
            report.outcome,
            Outcome::Failed | Outcome::Refused | Outcome::Busy
        )
    })
}

#[cfg(test)]
mod tests;
