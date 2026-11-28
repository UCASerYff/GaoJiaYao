"""Windows library file with atomic replacement and fail-closed loading."""

from __future__ import annotations

import json
import os
from pathlib import Path
import tempfile
from threading import Lock


def validate(raw: str) -> None:
    def invalid_constant(value: str):
        raise ValueError(value)

    data = json.loads(raw, parse_constant=invalid_constant)
    if (not isinstance(data, dict) or type(data.get("schema")) is not int
            or data["schema"] not in (1, 2)
            or not all(isinstance(data.get(key), list) for key in ("recipes", "meals", "purchases"))):
        raise ValueError("资料格式无法读取或版本较新。")
    if data["schema"] == 2:
        collections = ("stock", "stockTransactions", "manualItems", "shoppingAdjustments", "cookLogs", "timers")
        cooking = data.get("cooking")
        if (not all(isinstance(data.get(key), list) for key in collections)
                or not isinstance(data.get("shoppingOptions"), dict) or "cooking" not in data
                or (cooking is not None and not isinstance(cooking, dict))):
            raise ValueError("新版资料库结构不完整。")


class Library:
    def __init__(self, directory: Path):
        self.directory = directory
        self.path = directory / "library.json"
        self.lock = Lock()
        self.loaded = False
        self.current = None

    def _read(self) -> str | None:
        if self.path.is_symlink():
            raise ValueError("资料文件为链接，无法安全写入。")
        try:
            raw = self.path.read_bytes().decode("utf-8")
        except FileNotFoundError:
            if self.directory.exists() and any(self.directory.iterdir()):
                raise ValueError("资料目录存在其他文件，找不到 library.json。")
            return None
        validate(raw)
        return raw

    def load(self) -> dict:
        with self.lock:
            try:
                self.current = self._read()
                self.loaded = True
                return {"ok": True, "value": self.current}
            except (ValueError, OSError, RecursionError, TypeError):
                self.loaded = False
                return {"ok": False, "error": "无法读取资料。请检查权限、文件格式和资料版本。"}

    def save(self, raw: str) -> dict:
        with self.lock:
            try:
                validate(raw)
                if not self.loaded or self._read() != self.current:
                    return {"ok": False, "error": "资料在当前会话中发生变化。请重新打开搞佳肴。"}
                self.directory.mkdir(parents=True, exist_ok=True)
                path = None
                try:
                    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", newline="\n",
                                                     dir=self.directory, prefix=".library-", delete=False) as stream:
                        path = Path(stream.name)
                        stream.write(raw)
                        stream.flush()
                        os.fsync(stream.fileno())
                    path.replace(self.path)
                    self.current = raw
                finally:
                    if path is not None:
                        path.unlink(missing_ok=True)
                return {"ok": True}
            except (ValueError, OSError, RecursionError, TypeError):
                return {"ok": False, "error": "无法保存资料。请检查文件和目录权限。"}
