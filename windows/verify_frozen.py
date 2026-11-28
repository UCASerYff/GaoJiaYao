"""Check the actual frozen Windows archive without running its executable."""

import json
from pathlib import Path
import re
import sys

from PyInstaller.archive.readers import CArchiveReader


EDGE_MODULES = {"webview.platforms.edgechromium", "webview.platforms.winforms"}
EDGE_LOADER = "webview/lib/runtimes/win-x64/native/WebView2Loader.dll"
EDGE_ASSEMBLIES = {"webview/lib/Microsoft.Web.WebView2.Core.dll", "webview/lib/Microsoft.Web.WebView2.WinForms.dll"}
CLR_LOADER = "clr_loader/ffi/dlls/amd64/ClrLoader.dll"
TEST_PAYLOAD = re.compile(r"(?:^|[/.])(?:tests|fixtures|test_[^/.]+|smoke-[^/.]+)(?:[/.]|$)|\.(?:webm|mp4)$", re.I)


def verify(executable: Path, staged: Path) -> dict:
    archive = CArchiveReader(str(executable))
    names = {name.replace("\\", "/"): name for name in archive.toc}
    app_files = {name for name in names if name.startswith("app/")}
    expected = {"app/" + file.name: file for file in staged.iterdir()}
    if app_files != set(expected) or any(archive.extract(names[name]) != file.read_bytes() for name, file in expected.items()):
        raise ValueError("The frozen application resources differ from the staged manifest.")

    pyz = next(name for name, record in archive.toc.items() if record[-1] == "z")
    embedded = archive.open_embedded_archive(pyz)
    modules = embedded.toc
    backends = {module for module in modules if module.startswith("webview.platforms.")}
    if backends != EDGE_MODULES or any(name.startswith("webview/platforms/") for name in names):
        raise ValueError(f"The frozen package contains unexpected WebView backends: {sorted(backends - EDGE_MODULES)}.")
    edge_constants = embedded.extract("webview.platforms.edgechromium").co_consts
    if "win-x64" not in edge_constants or {"win-arm64", "win-x86"}.intersection(edge_constants):
        raise ValueError("The frozen Edge backend did not receive the x64-only runtime lookup.")
    loaders = {name for name in names if name.casefold().endswith("/webview2loader.dll")}
    if loaders != {EDGE_LOADER} or not EDGE_ASSEMBLIES.issubset(names) or any("webbrowserinterop" in name.casefold() for name in names):
        raise ValueError("The frozen package must contain only the x64 Edge WebView2 redistributable components.")
    if {name for name in names if name.casefold().endswith("/clrloader.dll")} != {CLR_LOADER}:
        raise ValueError("The frozen package must contain only the x64 native .NET Framework loader.")
    tests = sorted(name for name in (*names, *modules) if TEST_PAYLOAD.search(name))
    if tests:
        raise ValueError(f"The frozen package contains a test payload: {tests}.")
    return {"resources": sorted(app_files), "webviewBackends": sorted(backends), "webviewLoader": EDGE_LOADER,
            "archiveEntries": len(archive.toc), "pythonModules": len(modules)}


if __name__ == "__main__":
    print(json.dumps(verify(*(Path(value) for value in sys.argv[1:])), ensure_ascii=True))
