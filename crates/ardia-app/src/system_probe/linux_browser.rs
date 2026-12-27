use std::ffi::OsStr;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use crate::platform::linux_login::{
    autostart_fs::read_desktop_entry, is_executable_file, parse_exec,
};

pub(super) fn installed() -> bool {
    let home = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute())
        .or_else(|| std::env::var_os("HOME").map(|dir| PathBuf::from(dir).join(".local/share")));
    let dirs = std::env::var_os("XDG_DATA_DIRS")
        .filter(|dirs| !dirs.is_empty())
        .unwrap_or_else(|| "/usr/local/share:/usr/share".into());
    let Some(path) = std::env::var_os("PATH") else {
        return false;
    };
    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    let Some(launch) = crate::platform::relaunch::program(&exe) else {
        return false;
    };
    matches_installation(
        home.into_iter().chain(std::env::split_paths(&dirs)),
        &path,
        &exe,
        &launch,
    )
}

fn program(name: &str, path: &OsStr) -> Option<PathBuf> {
    let file = Path::new(name);
    if file.is_absolute() {
        return is_executable_file(file).then(|| file.to_owned());
    }
    if name.is_empty() || name.contains('/') {
        return None;
    }
    std::env::split_paths(path)
        .map(|dir| dir.join(name))
        .find(|candidate| is_executable_file(candidate))
        .filter(|candidate| candidate.is_absolute())
}

fn matches_installation(
    dirs: impl Iterator<Item = PathBuf>,
    path: &OsStr,
    exe: &Path,
    launch: &Path,
) -> bool {
    let entry = Path::new("applications").join(crate::system_setup::desktop_id(None));
    for dir in dirs.filter(|dir| dir.is_absolute()) {
        let file = dir.join(&entry);
        if std::fs::symlink_metadata(&file).is_err_and(|err| err.kind() == ErrorKind::NotFound) {
            continue;
        }
        return read_desktop_entry(&file)
            .and_then(|text| browser_command(&text, path))
            .is_some_and(|command| launches_copy(&command, exe, launch))
            && program("xdg-settings", path).is_some();
    }
    false
}

fn browser_command(text: &str, path: &OsStr) -> Option<PathBuf> {
    if text.contains('\0') {
        return None;
    }
    let mut lines = text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'));
    if lines.next()? != "[Desktop Entry]" {
        return None;
    }
    let mut fields = std::collections::HashMap::new();
    let mut in_entry = true;
    for line in lines {
        if line.starts_with('[') {
            if line == "[Desktop Entry]" || !line.ends_with(']') {
                return None;
            }
            in_entry = false;
        } else if in_entry {
            let (key, value) = line.split_once('=')?;
            if fields.insert(key.trim(), value.trim()).is_some() {
                return None;
            }
        }
    }
    if fields.get("Type") != Some(&"Application")
        || ["Hidden", "DBusActivatable"].iter().any(|key| {
            fields
                .get(key)
                .is_some_and(|value| !value.eq_ignore_ascii_case("false"))
        })
        || !["x-scheme-handler/http", "x-scheme-handler/https"]
            .iter()
            .all(|scheme| {
                fields
                    .get("MimeType")
                    .is_some_and(|types| types.split(';').any(|item| item == *scheme))
            })
    {
        return None;
    }
    if let Some(try_exec) = fields.get("TryExec") {
        program(try_exec, path)?;
    }
    let raw = fields.get("Exec")?;
    if let Some(("ardia", "%u" | "%U")) = raw.split_once(' ') {
        return program("ardia", path);
    }
    let executable = parse_exec(raw, |tail| {
        matches!(tail.trim_matches([' ', '\t']), "%u" | "%U")
    })?;
    program(&executable, path)
}

fn launches_copy(command: &Path, exe: &Path, launch: &Path) -> bool {
    let Ok(command) = command.canonicalize() else {
        return false;
    };
    if launch != exe.with_file_name("ardia-launch") {
        return launch.canonicalize().is_ok_and(|file| file == command);
    }
    if command == exe {
        return true;
    }
    if exe.file_name() != Some(OsStr::new("ardia")) || launch.is_symlink() {
        return false;
    }
    if command == launch {
        return true;
    }
    let Some(prefix) = exe
        .ancestors()
        .nth(3)
        .filter(|prefix| prefix.join("lib/ardia/ardia") == exe)
    else {
        return false;
    };
    command == prefix.join("bin/ardia")
        && read_desktop_entry(&command).is_some_and(|script| {
            script == format!("#!/usr/bin/env sh\nexec \"{}\" \"$@\"\n", launch.display())
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform::linux_login::linux_escape_exec;
    use std::fs;
    use std::os::unix::fs::{PermissionsExt, symlink};

    fn executable(path: &Path, body: &str) {
        fs::write(path, body).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }

    fn entry(command: &str) -> String {
        format!(
            "[Desktop Entry]\nType=Application\nName=Ardia\nExec={command} %U\nMimeType=x-scheme-handler/http;x-scheme-handler/https;\n"
        )
    }

    #[test]
    fn the_first_entry_can_mask_but_never_borrow_a_lower_priority_installation() {
        let root = tempfile::tempdir().unwrap();
        let home = root.path().join("home");
        let system = root.path().join("system");
        let file = |dir: &Path| dir.join("applications/ardia.desktop");
        for dir in [&home, &system] {
            fs::create_dir_all(dir.join("applications")).unwrap();
            executable(&dir.join("ardia"), "");
        }
        executable(&system.join("xdg-settings"), "");
        let running = system.join("ardia");
        let matches = |paths: &[&Path]| {
            matches_installation(
                [home.clone(), system.clone()].into_iter(),
                &std::env::join_paths(paths).unwrap(),
                &running,
                &running,
            )
        };
        let valid = entry("ardia");
        fs::write(file(&system), &valid).unwrap();
        assert!(matches(&[&system]));
        assert!(!matches(&[&home, &system]));
        for bad in [
            entry(home.join("ardia").to_str().unwrap()),
            entry("/missing/ardia"),
            format!("{valid}Hidden=true"),
            format!("{valid}DBusActivatable=true"),
            format!("{valid}TryExec=missing"),
            format!("{valid}Exec=ardia %u"),
            valid.replace("https;", "ftp;"),
            valid.replace("http;", "ftp;"),
            valid.replace("Application", "Link"),
            valid.replace("%U", "%U %u"),
            valid.replace("%U", "--other %u"),
            valid.replace("%U", "%F"),
            format!("{valid}#{}", "a".repeat(65536)),
        ] {
            fs::write(file(&home), &bad).unwrap();
            assert!(!matches(&[&system]), "{:.100}", bad);
        }
        fs::remove_file(file(&home)).unwrap();
        symlink("gone", file(&home)).unwrap();
        assert!(!matches(&[&system]));
    }

    #[test]
    fn the_packaged_launcher_and_integrated_image_identify_different_copies() {
        let root = tempfile::tempdir().unwrap();
        let prefix = root.path();
        for dir in ["bin", "lib/ardia", "applications"] {
            fs::create_dir_all(prefix.join(dir)).unwrap();
        }
        let exe = prefix.join("lib/ardia/ardia");
        let launcher = exe.with_file_name("ardia-launch");
        let wrapper = prefix.join("bin/ardia");
        let image = prefix.join("Ardia 100%.AppImage");
        for path in [&exe, &launcher, &image, &prefix.join("bin/xdg-settings")] {
            executable(path, "");
        }
        let matches = |target: &Path, command: &Path| {
            let exec = linux_escape_exec(command.to_str().unwrap()).unwrap();
            fs::write(prefix.join("applications/ardia.desktop"), entry(&exec)).unwrap();
            matches_installation(
                std::iter::once(prefix.to_owned()),
                prefix.join("bin").as_os_str(),
                &exe,
                target,
            )
        };
        symlink("../lib/ardia/ardia-launch", &wrapper).unwrap();
        assert!(matches(&launcher, &wrapper));
        fs::remove_file(&wrapper).unwrap();
        executable(
            &wrapper,
            &format!(
                "#!/usr/bin/env sh\nexec \"{}\" \"$@\"\n",
                launcher.display()
            ),
        );
        assert!(matches(&launcher, &wrapper));
        assert!(matches(&launcher, &exe));
        assert!(!matches(&image, &wrapper));
        assert!(!matches(&image, &exe));
        assert!(matches(&image, &image));
        assert!(!matches(&launcher, &image));
        executable(&wrapper, "#!/bin/sh\nexec /other/ardia \"$@\"\n");
        assert!(!matches(&launcher, &wrapper));
        fs::remove_file(&image).unwrap();
        assert!(!matches(&image, &image));
    }
}
