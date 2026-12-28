import pathlib
import shutil
import sys
import tarfile
import zlib

MAC_METADATA = b"\x00\x05\x16\x07"


def checked(member, into):
    if member.name.startswith("/"):
        raise tarfile.AbsolutePathError(member)
    return tarfile.data_filter(member, into)


def drop_mac_metadata(opened):
    for path in list(opened.rglob("._*")):
        if path.is_symlink() or not path.is_file():
            continue
        with path.open("rb") as file:
            found = file.read(len(MAC_METADATA))
        if found == MAC_METADATA:
            path.unlink()


def unpack(packed):
    folder = packed.parent
    if any(entry != packed for entry in folder.iterdir()):
        return "already has its files"
    opened = folder.with_name(f".{folder.name}")
    shutil.rmtree(opened, ignore_errors=True)
    opened.mkdir()
    try:
        with tarfile.open(packed, "r:gz") as archive:
            archive.extractall(opened, filter=checked)
        drop_mac_metadata(opened)
    except BaseException:
        shutil.rmtree(opened, ignore_errors=True)
        raise
    if not (opened / packed.name).exists():
        packed.rename(opened / packed.name)
    shutil.rmtree(folder)
    opened.rename(folder)
    return "unpacked"


def main(downloads):
    failed = False
    for packed in sorted(pathlib.Path(downloads).glob("*/agent-check-*/artifact.tgz")):
        name = packed.parent.relative_to(downloads).as_posix()
        try:
            print(f"{name}: {unpack(packed)}")
        except (tarfile.TarError, zlib.error, EOFError, OSError) as problem:
            failed = True
            print(f"::error::couldn't unpack {name}: {problem}")
    return failed


sys.exit(main(sys.argv[1]))
