use std::fs;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};

use super::{login_item, set_open_at_login};

const STEP: &str = "ARDIA_TEST_NIX_LOGIN_STEP";
const LINK: &str = "ARDIA_TEST_NIX_LOGIN_LINK";
const UPGRADE: &str = "ARDIA_TEST_NIX_LOGIN_UPGRADE";

#[test]
fn login_item_of_an_installed_copy() {
    let Ok(step) = std::env::var(STEP) else {
        return;
    };
    crate::control_peer::remember_own_executable();
    if step == "upgraded-while-running" {
        login_item();
        let link = std::env::var_os(LINK).unwrap();
        fs::remove_file(&link).unwrap();
        symlink(std::env::var_os(UPGRADE).unwrap(), &link).unwrap();
    }
    if step != "read" {
        assert!(set_open_at_login(true));
    }
    println!("login item: {:?}", login_item());
}

struct Machine {
    root: tempfile::TempDir,
}

impl Machine {
    fn new() -> Self {
        let binary = std::env::current_exe().unwrap();
        let root = tempfile::tempdir_in(binary.parent().unwrap()).unwrap();
        fs::create_dir_all(root.path().join("profile/bin")).unwrap();
        fs::create_dir_all(root.path().join("config/autostart")).unwrap();
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.path().canonicalize().unwrap().join(name)
    }

    fn package(&self, name: &str, manager: &str) -> PathBuf {
        let package = self.path("store").join(name);
        fs::create_dir_all(package.join("lib/ardia")).unwrap();
        fs::create_dir_all(package.join("bin")).unwrap();
        fs::hard_link(
            std::env::current_exe().unwrap(),
            package.join("lib/ardia/ardia"),
        )
        .unwrap();
        fs::write(package.join("lib/ardia/package-manager"), manager).unwrap();
        for script in ["lib/ardia/ardia-launch", "bin/ardia"] {
            executable(&package.join(script), "#!/bin/sh\n");
        }
        package
    }

    fn link(&self) -> PathBuf {
        self.path("profile/bin/ardia")
    }

    fn install(&self, package: &Path) {
        let _ = fs::remove_file(self.link());
        symlink(package.join("bin/ardia"), self.link()).unwrap();
    }

    fn entry(&self) -> PathBuf {
        self.path("config/autostart/ardia.desktop")
    }

    fn save(&self, command: &str, rest: &str) {
        let text = format!(
            "[Desktop Entry]\nType=Application\nName=Ardia\nExec={command}\nIcon=ardia\n{rest}"
        );
        fs::write(self.entry(), text).unwrap();
    }

    fn exec(&self) -> String {
        let text = fs::read_to_string(self.entry()).unwrap();
        text.lines()
            .find_map(|line| line.strip_prefix("Exec="))
            .unwrap()
            .to_owned()
    }

    fn run(&self, package: &Path, step: &str, environment: &[(&str, &str)]) -> String {
        let search = std::env::join_paths([
            package.join("bin"),
            self.path("profile/bin"),
            "/usr/bin".into(),
            "/bin".into(),
        ])
        .unwrap();
        let name = concat!(module_path!(), "::login_item_of_an_installed_copy");
        let (_, name) = name.split_once("::").unwrap();
        let mut copy = std::process::Command::new(package.join("lib/ardia/ardia"));
        copy.args(["--exact", name, "--nocapture"])
            .env("HOME", self.path("home"))
            .env("XDG_CONFIG_HOME", self.path("config"))
            .env("PATH", search)
            .env_remove(ardia_state::persistence::DATA_DIR_ENV)
            .env_remove("APPIMAGE")
            .env_remove("APPDIR")
            .env_remove("FLATPAK_ID")
            .env(STEP, step)
            .envs(environment.iter().copied())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        let output = crate::spawn::spawn(&mut copy)
            .unwrap()
            .wait_with_output()
            .unwrap();
        let said = String::from_utf8_lossy(&output.stdout).into_owned();
        assert!(
            output.status.success(),
            "{said}{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let (_, item) = said.split_once("login item: ").expect(&said);
        item.lines().next().unwrap().to_owned()
    }
}

fn executable(path: &Path, text: &str) {
    fs::write(path, text).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

fn text(path: &Path) -> &str {
    path.to_str().unwrap()
}

#[test]
fn a_nix_install_opens_at_login_through_the_profile_link_after_an_upgrade() {
    let machine = Machine::new();
    let first = machine.package("aaaa-ardia-1.0", "nix\n");
    machine.install(&first);
    assert_eq!(machine.run(&first, "turn-on", &[]), "Enabled");
    assert_eq!(
        machine.exec(),
        text(&machine.link()),
        "Open at Login must name the profile link, not a store path"
    );

    let second = machine.package("bbbb-ardia-2.0", "nix\n");
    machine.install(&second);
    fs::remove_dir_all(&first).unwrap();
    assert_eq!(machine.run(&second, "read", &[]), "Enabled");
    assert_eq!(
        Path::new(&machine.exec()).canonicalize().unwrap(),
        second.join("bin/ardia")
    );
}

#[test]
fn an_entry_saved_with_a_store_path_moves_to_the_profile_link() {
    let machine = Machine::new();
    let old = machine.package("aaaa-ardia-1.0", "nix\n");
    let current = machine.package("bbbb-ardia-2.0", "nix\n");
    machine.install(&current);
    let gone = machine.path("store/cccc-ardia-0.9");
    for saved in [
        old.join("lib/ardia/ardia-launch"),
        gone.join("lib/ardia/ardia-launch"),
        gone.join("lib/ardia/ardia"),
        gone.join("bin/ardia"),
    ] {
        machine.save(text(&saved), "X-Delay=5\n");
        assert_eq!(machine.run(&current, "read", &[]), "Enabled", "{saved:?}");
        assert_eq!(
            fs::read_to_string(machine.entry()).unwrap(),
            format!(
                "[Desktop Entry]\nType=Application\nName=Ardia\nExec={}\nIcon=ardia\nX-Delay=5\n",
                text(&machine.link())
            ),
            "{saved:?}"
        );
    }

    let saved = old.join("lib/ardia/ardia-launch");
    let switch = "--ozone-platform=wayland";
    machine.save(&format!("{} {switch}", text(&saved)), "Hidden=true\n");
    assert_eq!(machine.run(&current, "read", &[]), "NotRegistered");
    assert_eq!(
        machine.exec(),
        format!("{} {switch}", text(&machine.link()))
    );
    assert!(
        fs::read_to_string(machine.entry())
            .unwrap()
            .ends_with("Hidden=true\n")
    );
}

#[test]
fn other_entries_keep_the_program_they_name() {
    let machine = Machine::new();
    let old = machine.package("aaaa-ardia-1.0", "nix\n");
    let current = machine.package("bbbb-ardia-2.0", "nix\n");
    let other = machine.package("cccc-helium-1.0", "nix\n");
    let tarball = machine.package("dddd-ardia-3.0", "");
    let own_wrapper = machine.package("eeee-my-ardia-wrapper", "nix\n");
    machine.install(&current);
    let launcher = old.join("lib/ardia/ardia-launch");

    for saved in [
        "ardia".to_owned(),
        "/usr/bin/ardia".to_owned(),
        "/opt/store/aaaa-ardia-1.0/lib/ardia/ardia-launch".to_owned(),
        text(&other.join("lib/ardia/ardia-launch")).to_owned(),
        text(&old.join("lib/ardia/chrome-sandbox")).to_owned(),
        text(&own_wrapper.join("bin/ardia")).to_owned(),
    ] {
        machine.save(&saved, "");
        machine.run(&current, "read", &[]);
        assert_eq!(machine.exec(), saved);
    }

    machine.save(text(&launcher), "");
    let scratch = [(ardia_state::persistence::DATA_DIR_ENV, "a-scratch-dir")];
    machine.run(&current, "read", &scratch);
    assert_eq!(machine.exec(), text(&launcher));
    machine.run(&tarball, "read", &[]);
    assert_eq!(machine.exec(), text(&launcher));

    let managed = machine.path("home-manager.desktop");
    fs::rename(machine.entry(), &managed).unwrap();
    symlink(&managed, machine.entry()).unwrap();
    machine.run(&current, "read", &[]);
    assert!(machine.entry().is_symlink());
    assert_eq!(machine.exec(), text(&launcher));
}

#[test]
fn a_copy_still_running_after_an_upgrade_keeps_naming_the_profile_link() {
    let machine = Machine::new();
    let first = machine.package("aaaa-ardia-1.0", "nix\n");
    let second = machine.package("bbbb-ardia-2.0", "nix\n");
    machine.install(&first);
    let link = machine.link();
    let upgrade = second.join("bin/ardia");
    let environment = [(LINK, text(&link)), (UPGRADE, text(&upgrade))];
    assert_eq!(
        machine.run(&first, "upgraded-while-running", &environment),
        "Enabled"
    );
    assert_eq!(machine.exec(), text(&link));
}

#[test]
fn without_a_profile_link_the_package_wrapper_is_saved() {
    let machine = Machine::new();
    let first = machine.package("aaaa-ardia-1.0", "nix\n");
    assert_eq!(machine.run(&first, "turn-on", &[]), "Enabled");
    let wrapper = first.join("bin/ardia");
    assert_eq!(machine.exec(), text(&wrapper));

    let second = machine.package("bbbb-ardia-2.0", "nix\n");
    machine.run(&second, "read", &[]);
    assert_eq!(machine.exec(), text(&wrapper));

    machine.save(text(&first.join("lib/ardia/ardia-launch")), "");
    assert_eq!(machine.run(&first, "read", &[]), "Enabled");
    assert_eq!(machine.exec(), text(&wrapper));

    fs::remove_dir_all(&first).unwrap();
    assert_eq!(machine.run(&second, "read", &[]), "Enabled");
    assert_eq!(machine.exec(), text(&second.join("bin/ardia")));
}
