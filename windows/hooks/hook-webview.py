"""Override pywebview's bundled hook, which includes every browser backend."""

from pathlib import Path

from PyInstaller.utils.hooks import copy_metadata, get_package_paths


_, package_path = get_package_paths("webview")
package = Path(package_path)
datas = [(str(package / "js"), "webview/js"), *copy_metadata("pywebview")]
binaries = [
    (str(package / "lib" / name), "webview/lib")
    for name in ("Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll")
]
loader_path = "lib/runtimes/win-x64/native"
binaries.append((str(package / loader_path / "WebView2Loader.dll"), "webview/" + loader_path))
hiddenimports = ["webview.platforms.winforms", "webview.platforms.edgechromium"]
