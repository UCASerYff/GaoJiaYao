"""Windows desktop entry for GaoJiaYao."""

from __future__ import annotations

import argparse
import ctypes as c
import hashlib
import os
from pathlib import Path
from queue import Empty, SimpleQueue
import sys
import tempfile
import time
from urllib.parse import unquote, urlsplit

from ai_import import AIImport, CredentialStore, credential_path
import native
from storage import Library


def error(message: str) -> None:
    c.windll.user32.MessageBoxW(None, message, native.APP_NAME, 0x10)


class Desktop:
    def __init__(self, webview, entry: Path, icon: Path, version: str, instance: native.SingleInstance, library: Library, ai: AIImport):
        self.commands = SimpleQueue()
        self.stopping = False
        self.waiting_for_save = False
        self.hwnd = None
        self.icons = native.WindowIcons(icon)
        self.tray = native.Tray(instance.name, icon, self.show, self.request_exit)
        self._entry_url = entry.as_uri()
        self._ai = ai
        self.window = webview.create_window(f"{native.APP_NAME} V{version}", self._entry_url,
                                           width=1220, height=820, min_size=(720, 520),
                                           background_color="#f7f3eb", text_select=True)
        self.window.events.closing += self.closing
        self.window.events.before_show += self._lock_navigation
        self.window.expose(library.load, library.save, self.flush_result, self.copy_text)

    def _lock_navigation(self) -> None:
        browser = self.window.native.webview
        browser.NavigationStarting += self._reject_navigation
        if hasattr(browser, "AllowExternalDrop"):
            browser.AllowExternalDrop = False
        self.window.expose(self._ai.ai_status, self._ai.ai_set_key, self._ai.ai_delete_key, self._ai.ai_fetch, self._ai.ai_extract)

    def _reject_navigation(self, _sender, event) -> None:
        def origin(uri):
            parts = urlsplit(uri)
            return parts.scheme, parts.netloc.casefold(), os.path.normcase(unquote(parts.path)), parts.query

        try:
            event.Cancel = origin(str(event.Uri)) != origin(self._entry_url)
        except (ValueError, UnicodeError):
            event.Cancel = True

    def copy_text(self, text: str) -> dict:
        if not isinstance(text, str) or not text or len(text.encode("utf-8")) > 2_000_000:
            return {"ok": False, "error": "分享内容为空或过长。"}
        try:
            from System import Action
            from System.Windows.Forms import Clipboard

            self.window.native.Invoke(Action(lambda: Clipboard.SetText(text)))
            return {"ok": True}
        except Exception:
            return {"ok": False, "error": "剪贴板暂不可用。"}

    def show(self) -> None:
        self.commands.put("show")

    def request_exit(self) -> None:
        self.commands.put("exit")

    def closing(self) -> bool:
        if self.stopping:
            return True
        self.commands.put("hide" if self.tray.active else "exit")
        return False

    def _finish_exit(self, result) -> None:
        self.waiting_for_save = 0
        if result != "saved":
            self.window.show()
            error("保存还未完成，请返回工作台检查后再退出。")
            return
        self.stopping = True
        self.window.destroy()

    def flush_result(self, result) -> None:
        if self.waiting_for_save:
            self.commands.put(result if result in ("saved", "failed") else "failed")

    def _flush(self) -> None:
        if self.waiting_for_save:
            return
        if not self.window.events.loaded.is_set():
            self._finish_exit("saved")
            return
        self.waiting_for_save = time.monotonic() + 8
        try:
            self.window.run_js("Promise.resolve(window.gaoFlushPending?.()).then("
                               "() => window.pywebview.api.flush_result('saved'), "
                               "() => window.pywebview.api.flush_result('failed'))")
        except Exception:
            self._finish_exit("failed")

    def run(self) -> None:
        self.window.events.shown.wait()
        self.hwnd = int(self.window.native.Handle.ToInt64())
        self.icons.refresh(self.hwnd)
        self.tray.start()
        while not self.stopping:
            self.icons.refresh(self.hwnd)
            if self.waiting_for_save and time.monotonic() > self.waiting_for_save:
                self._finish_exit("failed")
            try:
                command = self.commands.get(timeout=0.75)
            except Empty:
                continue
            if command == "show":
                self.window.show()
                if native.is_iconic(self.hwnd):
                    native.show_window(self.hwnd, 9)  # SW_RESTORE
                native.set_foreground(self.hwnd)
            elif command == "hide":
                self.window.hide()
            elif command == "exit":
                self._flush()
            elif self.waiting_for_save and command in ("saved", "failed"):
                self._finish_exit(command)


def main() -> int:
    parser = argparse.ArgumentParser(description=native.APP_NAME)
    parser.add_argument("--data-dir", type=Path)
    args = parser.parse_args()
    directory = (args.data_dir or Path(os.environ["APPDATA"]) / "GaoSeries" / "GaoJiaYao").resolve()
    identity = hashlib.sha256(os.path.normcase(str(directory)).encode("utf-8")).hexdigest()[:24]
    instance = native.SingleInstance(identity)
    try:
        if instance.existing:
            return 0 if instance.activate() else 1

        native.set_process_identity()
        import webview

        webview.settings["ALLOW_FILE_URLS"] = True
        webview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] = False
        webview.settings["ALLOW_DOWNLOADS"] = False
        if getattr(sys, "frozen", False):
            resources = Path(sys._MEIPASS)
            entry = resources / "app" / "index.html"
            icon = resources / "GaoJiaYao.ico"
        else:
            resources = Path(__file__).resolve().parent.parent
            entry = resources / "app" / "index.html"
            icon = resources / "branding" / "GaoJiaYao.ico"

        version = (resources / "VERSION").read_text(encoding="ascii").strip()
        ai = AIImport(CredentialStore(credential_path(directory, identity, args.data_dir is not None)))
        desktop = Desktop(webview, entry, icon, version, instance, Library(directory), ai)
        try:
            with tempfile.TemporaryDirectory(prefix="GaoJiaYao-webview-", ignore_cleanup_errors=True) as profile:
                webview.start(desktop.run, gui="edgechromium", private_mode=True, storage_path=profile)
        finally:
            if desktop.tray.thread.ident is not None:
                desktop.tray.close()
            desktop.icons.close()
        return 0
    finally:
        instance.close()


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception:
        error("搞佳肴无法启动。请确认已安装 Microsoft Edge WebView2 Runtime 后重试。")
        raise
