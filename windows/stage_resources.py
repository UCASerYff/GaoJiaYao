"""Stage exactly the shared app manifest and brand icon for a Windows build."""

from html.parser import HTMLParser
from pathlib import Path
import re
import shutil
import stat
import sys


RESOURCE_NAME = re.compile(r"[a-z0-9][a-z0-9.-]*\.(?:html|css|js)")


class IndexReferences(HTMLParser):
    def __init__(self):
        super().__init__()
        self.names = []

    def handle_starttag(self, tag, attributes):
        attrs = dict(attributes)
        if tag == "script" and "src" in attrs:
            self.names.append(attrs["src"])
        if tag == "link" and "stylesheet" in (attrs.get("rel") or "").casefold().split():
            self.names.append(attrs.get("href"))


def require_input(path: Path, directory: bool = False) -> None:
    info = path.lstat()
    reparse = getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    right_type = stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode) and info.st_size > 0
    if not right_type or reparse or stat.S_ISLNK(info.st_mode):
        raise ValueError(f"Unexpected package input {path}; use ordinary directories and nonempty files.")


def resource_names(app: Path) -> list[str]:
    require_input(app, directory=True)
    manifest = app / "resources.txt"
    require_input(manifest)
    text = manifest.read_bytes().decode("utf-8")
    names = text.replace("\r\n", "\n").removesuffix("\n").split("\n")
    if (not all(RESOURCE_NAME.fullmatch(name) for name in names)
            or "index.html" not in names or len(names) != len(set(names))):
        raise ValueError("app/resources.txt must contain unique bare resource names, including index.html.")
    for name in names:
        require_input(app / name)
    index = IndexReferences()
    index.feed((app / "index.html").read_text(encoding="utf-8"))
    references = [name.removeprefix("./") if name else "" for name in index.names]
    if set(names) != {"index.html", *references} or len(references) != len(set(references)):
        raise ValueError("app/resources.txt does not match the script and stylesheet references in index.html.")
    return names


def stage(repo: Path, output: Path) -> None:
    app = repo / "app"
    names = resource_names(app)
    brand = repo / "branding"
    require_input(brand, directory=True)
    require_input(brand / "AppIcon-128.png")
    require_input(brand / "GaoJiaYao.ico")
    output.mkdir()
    for name in names:
        shutil.copyfile(app / name, output / name)
    shutil.copyfile(brand / "AppIcon-128.png", output / "icon.png")


if __name__ == "__main__":
    stage(*(Path(value) for value in sys.argv[1:]))
