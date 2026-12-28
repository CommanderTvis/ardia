use std::path::Path;
use std::time::Duration;

use super::*;
use zeroize::Zeroizing;

struct Plain;

impl Sealer for Plain {
    fn seal(&self, plain: &[u8], _: &str) -> std::io::Result<Vec<u8>> {
        Ok(plain.to_vec())
    }

    fn open(&self, sealed: &[u8], _: &str) -> Option<Zeroizing<Vec<u8>>> {
        Some(Zeroizing::new(sealed.to_vec()))
    }
}

fn write(path: &Path, body: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, body).unwrap();
}

fn earlier_app() -> tempfile::TempDir {
    let local = tempfile::tempdir().unwrap();
    let folder = local.path().join(WEBUI_FOLDER);
    write(&folder.join("session.json"), "{}");
    write(&folder.join("Chromium/Local State"), "{}");
    write(
        &folder.join("Chromium/Ardia default/History"),
        "web history",
    );
    local
}

fn history(local: &Path) -> Option<String> {
    std::fs::read_to_string(local.join("Ardia/User Data/Default/History")).ok()
}

#[test]
fn it_is_due_only_until_this_app_was_used_or_has_the_data() {
    let nothing = tempfile::tempdir().unwrap();
    assert!(!due(nothing.path()));
    let local = earlier_app();
    assert!(due(local.path()));
    write(&local.path().join("Ardia/session.json"), "{}");
    assert!(
        due(local.path()),
        "0.2.47 left a session here, and it is older"
    );
    write(&local.path().join("Ardia").join(USED_BY_THIS_APP), "");
    assert!(
        !due(local.path()),
        "what somebody did here since is never replaced"
    );
    write(
        &local
            .path()
            .join("Ardia")
            .join(Direction::BackToApp.progress()),
        "{}",
    );
    assert!(due(local.path()), "a stopped copy is finished");
    for missing in ["session.json", "Chromium/Local State"] {
        let local = earlier_app();
        std::fs::remove_file(local.path().join(WEBUI_FOLDER).join(missing)).unwrap();
        assert!(!due(local.path()), "{missing}");
    }
}

#[test]
fn a_failed_copy_is_tried_again_a_few_starts_and_then_left_alone() {
    let local = earlier_app();
    write(&local.path().join("Ardia").join(USED_BY_THIS_APP), "");
    let attempt = local
        .path()
        .join("Ardia")
        .join(Direction::BackToApp.attempt());
    for (tried, again) in [
        (1, true),
        (TRIES - 1, true),
        (TRIES, false),
        (TRIES + 1, false),
    ] {
        write(&attempt, &format!(r#"{{"attempt":{tried}}}"#));
        assert_eq!(due(local.path()), again, "after {tried} tries");
    }
}

#[test]
fn the_profile_comes_back_once() {
    let local = earlier_app();
    let report = bring_back(local.path(), &Plain, |_| panic!("nothing to wait for")).unwrap();
    assert!(
        matches!(
            report.outcome,
            Outcome::Migrated | Outcome::MigratedWithSkips
        ),
        "{}",
        report.to_json()
    );
    assert_eq!(history(local.path()).as_deref(), Some("web history"));
    assert!(finished(&local.path().join("Ardia")));
    write(
        &local.path().join("Ardia/User Data/Default/History"),
        "browsed since",
    );
    assert!(bring_back(local.path(), &Plain, |_| ()).is_none());
    assert!(ready(local.path(), &Plain));
    assert_eq!(history(local.path()).as_deref(), Some("browsed since"));
}

#[test]
fn a_start_beside_a_running_copy_waits_and_never_goes_on_forever() {
    let local = earlier_app();
    let held = local.path().join("Ardia").join("rnw-migration.lock");
    write(&held, "");
    let lock = std::fs::File::options()
        .read(true)
        .write(true)
        .open(&held)
        .unwrap();
    lock.lock().unwrap();
    let mut waited = Duration::ZERO;
    let report = bring_back(local.path(), &Plain, |time| waited += time).unwrap();
    assert_eq!(report.outcome, Outcome::Busy);
    assert_eq!(waited, WAIT_FOR_ANOTHER_COPY);
    assert_eq!(history(local.path()), None);
    let mut holder = Some(lock);
    let mut looks = 0;
    let report = bring_back(local.path(), &Plain, |_| {
        looks += 1;
        if looks == 3 {
            drop(holder.take());
        }
    });
    assert_eq!(
        history(local.path()).as_deref(),
        Some("web history"),
        "{:?}",
        report.map(|r| r.outcome)
    );
}

#[test]
fn the_documents_follow_only_once_the_profile_is_there() {
    let local = earlier_app();
    let session = crate::webui_import::tests::session(Some(11));
    write(
        &local.path().join(WEBUI_FOLDER).join("session.json"),
        &session,
    );
    let data_dir = local.path().join(APP_FOLDER);
    write(&data_dir.join("session.json"), "from 0.2.47");
    let folder = data_dir.to_string_lossy().into_owned();
    let args = ["ardia", "--data-dir", &folder].map(std::ffi::OsString::from);
    let crate::cli::CliOutcome::Run(parsed) = crate::cli::parse(args, &|_| None) else {
        panic!("a normal start");
    };
    let config = |scratch, data_dir_from_env| crate::cli::LaunchConfig {
        scratch,
        data_dir_from_env,
        kept_engine_dir: None,
        ..(*parsed).clone()
    };
    let start = |config| {
        crate::webui_import::import_for_start(&config).unwrap();
        std::fs::read_to_string(data_dir.join("session.json")).unwrap()
    };
    assert_eq!(start(config(false, false)), "from 0.2.47");
    assert!(ready(local.path(), &Plain));
    assert_eq!(start(config(true, false)), "from 0.2.47", "a test folder");
    assert_eq!(start(config(false, true)), "from 0.2.47", "a named folder");
    assert_eq!(start(config(false, false)), session);
    write(&data_dir.join("session.json"), "used since");
    assert_eq!(start(config(false, false)), "used since");
}
