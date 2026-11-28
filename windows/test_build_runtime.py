from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import ModuleType, SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch

from launch import Desktop, WEBVIEW2_LOADER, WebView2Unavailable, require_webview2
from stage_resources import resource_names, stage
from stage_webview import MULTI_ARCH_LOOKUP, x64_backend


class StageTests(unittest.TestCase):
    def setUp(self):
        self.temporary = TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.repo = Path(self.temporary.name)
        self.app = self.repo / "app"
        self.app.mkdir()
        (self.repo / "branding").mkdir()
        (self.repo / "branding" / "AppIcon-128.png").write_bytes(b"test icon")
        (self.repo / "branding" / "GaoJiaYao.ico").write_bytes(b"test windows icon")
        (self.app / "index.html").write_text("<link href='./theme.css' rel='stylesheet'><script src=\"main.js\"></script>", encoding="utf-8")
        (self.app / "main.js").write_bytes(b"// test")
        (self.app / "theme.css").write_bytes(b"/* test */")
        (self.app / "unused.js").write_bytes(b"// not in the manifest")
        self.manifest = self.app / "resources.txt"

    def test_stages_only_manifest_and_brand_asset_in_a_new_directory(self):
        self.manifest.write_bytes(b"index.html\r\ntheme.css\r\nmain.js\r\n")
        target = self.repo / "staged"
        stage(self.repo, target)
        self.assertEqual({item.name for item in target.iterdir()}, {"index.html", "theme.css", "main.js", "icon.png"})
        self.assertEqual((target / "icon.png").read_bytes(), b"test icon")
        with self.assertRaises(FileExistsError):
            stage(self.repo, target)

    def test_rejects_wrong_mismatched_or_malformed_manifest(self):
        for data in (b"\xef\xbb\xbfindex.html\ntheme.css\nmain.js", b"index.html\ntheme.css\nmain.js\n\n",
                     b"index.html\ntheme.css\nmain.js\nmain.js", b"index.html\ntheme.css\n../main.js",
                     b"index.html\nmain.js", b"index.html\ntheme.css\nmain.js\nunused.js", b"INDEX.HTML\ntheme.css\nmain.js"):
            with self.subTest(data=data):
                self.manifest.write_bytes(data)
                with self.assertRaises(ValueError):
                    resource_names(self.app)

    def test_rejects_empty_asset_or_brand_icon(self):
        self.manifest.write_bytes(b"index.html\ntheme.css\nmain.js")
        (self.app / "main.js").write_bytes(b"")
        with self.assertRaisesRegex(ValueError, "main.js"):
            stage(self.repo, self.repo / "staged")
        (self.app / "main.js").write_bytes(b"// test")
        (self.repo / "branding" / "AppIcon-128.png").write_bytes(b"")
        with self.assertRaisesRegex(ValueError, "AppIcon-128.png"):
            stage(self.repo, self.repo / "staged")


class StartupTests(unittest.TestCase):
    def setUp(self):
        self.webview = ModuleType("webview")
        self.gui = ModuleType("webview.guilib")
        self.gui.initialize = MagicMock(return_value=SimpleNamespace(renderer="edgechromium"))
        self.spec = SimpleNamespace(origin=str(Path.cwd() / "webview" / "__init__.py"))

    def test_probe_and_selected_renderer_are_both_required(self):
        with (patch.dict(sys.modules, {"webview": self.webview, "webview.guilib": self.gui}),
              patch("launch.find_spec", return_value=self.spec),
              patch("launch.installed_webview2_version", return_value="109.0.0.0") as probe):
            self.assertIs(require_webview2(), self.webview)
            probe.assert_called_once_with(Path(self.spec.origin).parent / WEBVIEW2_LOADER)
            self.gui.initialize.assert_called_once_with("edgechromium")
            self.gui.initialize.return_value = SimpleNamespace(renderer="mshtml")
            with self.assertRaisesRegex(WebView2Unavailable, "WebView2 Evergreen Runtime"):
                require_webview2()

    def test_missing_runtime_stops_before_gui_selection(self):
        with (patch.dict(sys.modules, {"webview": self.webview, "webview.guilib": self.gui}),
              patch("launch.find_spec", return_value=self.spec),
              patch("launch.installed_webview2_version", side_effect=WebView2Unavailable("repair WebView2"))):
            with self.assertRaisesRegex(WebView2Unavailable, "repair WebView2"):
                require_webview2()
            self.gui.initialize.assert_not_called()

    def test_frozen_edge_backend_only_resolves_x64_runtime(self):
        runtime = MagicMock(side_effect=lambda architecture: {"win-x64": r"C:\WebView2\x64"}[architecture])
        environment = {"Path": r"C:\Windows"}
        exec(x64_backend(MULTI_ARCH_LOOKUP), {"os": SimpleNamespace(environ=environment), "interop_dll_path": runtime})
        runtime.assert_called_once_with("win-x64")
        self.assertEqual(environment["Path"], r"C:\Windows;C:\WebView2\x64")
        with self.assertRaisesRegex(ValueError, "pinned pywebview"):
            x64_backend("changed upstream lookup")

    def desktop(self):
        with patch("launch.native.WindowIcons"), patch("launch.native.Tray"):
            webview = MagicMock()
            desktop = Desktop(webview, Path.cwd() / "index.html", Path("GaoJiaYao.ico"), "1.04", SimpleNamespace(name="fixture"),
                              MagicMock(), MagicMock())
            self.assertTrue(webview.create_window.call_args.kwargs["hidden"])
        return desktop

    def test_initialization_failure_keeps_the_window_hidden_and_bridge_unavailable(self):
        desktop = self.desktop()
        desktop._runtime_initialized(None, SimpleNamespace(IsSuccess=False))
        desktop.run()
        self.assertTrue(desktop.startup_failed)
        desktop.window.expose.assert_not_called()
        desktop.window.show.assert_not_called()
        desktop.window.destroy.assert_called_once_with()
        desktop.tray.start.assert_not_called()

    def test_success_exposes_the_bridge_once(self):
        desktop = self.desktop()
        desktop.window.expose.assert_not_called()
        desktop._runtime_initialized(None, SimpleNamespace(IsSuccess=True))
        desktop._runtime_initialized(None, SimpleNamespace(IsSuccess=True))
        self.assertFalse(desktop.startup_failed)
        self.assertTrue(desktop._runtime_ready.is_set())
        self.assertEqual(len(desktop.window.expose.call_args.args), 9)
        desktop.window.expose.assert_called_once()


if __name__ == '__main__':
    unittest.main()
