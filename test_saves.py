import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from saves import request


class Saves(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        self.share = self.home / ".local/share"
        state = self.home / ".config/xodus-nexus/launcher-state.json"
        state.parent.mkdir(parents=True)
        game = dict(id="game", path=str(self.home), title="Test", installState="ready")
        state.write_text(json.dumps({"games": [game]}))
        (self.home / "MicrosoftGame.config").write_text("<TitleId>FF</TitleId>")
        self.local = self.share / "xodus-nexus/compatdata/game/pfx/drive_c/users/steamuser/AppData/Local"
        self.file = self.local / "XodusGameSave/123/slot"
        self.file.parent.mkdir(parents=True)
        self.file.write_text("first")
        env = patch.dict(os.environ, NEXUS_ACHIEVEMENTS_DIR="", XDG_DATA_HOME="")
        env.start()
        self.addCleanup(env.stop)

    def call(self, action, version=""):
        return request(self.home, action, "game", version)

    def test_list_summary(self):
        def summary():
            row = self.call("list")["games"][0]
            return row["backupCount"], row["lastBackupMs"]

        self.assertEqual(summary(), (0, None))
        first = self.call("backup")["versions"][0]["id"]
        latest = self.call("exit")["versions"][0]["id"]
        self.assertEqual(summary(), (2, int(latest[:13])))
        self.call("delete", latest)
        self.assertEqual(summary(), (1, int(first[:13])))
        self.call("delete_all", first)
        self.assertEqual(summary(), (0, None))

    def test_versions(self):
        first = self.call("backup")["versions"][0]["id"]
        self.file.write_text("second")
        self.call("backup")
        self.file.write_text("third")
        extra = self.local / "XodusGameSaveFiles"
        extra.mkdir()
        (extra / "new").write_text("test")
        versions = self.call("restore", first)["versions"]
        self.assertEqual(len(versions), 3)
        self.assertTrue(versions[0]["auto"])
        self.assertEqual(self.file.read_text(), "first")
        self.assertFalse(extra.exists())
        self.call("restore", versions[0]["id"])
        self.assertEqual(self.file.read_text(), "third")
        self.assertTrue(extra.exists())

    def test_active(self):
        directory = self.share / "nexus-launcher/achievements"
        directory.mkdir(parents=True)
        (directory / "running.json").write_text(json.dumps(dict(titleId="255", launcherPid=os.getpid())))
        self.assertTrue(self.call("list")["games"][0]["active"])
        with self.assertRaises(ValueError):
            self.call("backup")

    def test_corrupt(self):
        version = self.call("backup")["versions"][0]["id"]
        (self.share / "decky-nexus-game-saves/game" / version / "data/unexpected").touch()
        for key in (version, "../game"):
            with self.assertRaises(ValueError):
                self.call("restore", key)
        self.assertEqual(self.file.read_text(), "first")

    def test_link(self):
        (self.file.parent / "link").symlink_to(self.home)
        with self.assertRaises(ValueError):
            self.call("backup")

    def test_rollback(self):
        version = self.call("backup")["versions"][0]["id"]
        self.file.write_text("latest")
        rename = Path.rename

        def fail(source, dest):
            if source.parent.name == "new":
                raise OSError("test")
            return rename(source, dest)

        with patch.object(Path, "rename", fail), self.assertRaises(OSError):
            self.call("restore", version)
        self.assertEqual(self.file.read_text(), "latest")

    def test_retention(self):
        self.assertEqual(self.call("list")["limit"], 10)
        self.call("limit", "2")
        for bad in ["0", "101", "../"]:
            with self.assertRaises(ValueError):
                self.call("limit", bad)
        manual = self.call("backup")["versions"][0]
        self.call("exit")
        recent = self.call("exit")["versions"][0]
        self.assertTrue(recent["onExit"])
        versions = self.call("exit")["versions"]
        self.assertEqual(versions[1:], [recent, manual])
        with self.assertRaises(ValueError):
            self.call("delete", "../game")
        self.assertEqual(self.call("delete", recent["id"])["versions"], [versions[0], manual])
        self.call("limit", "1")
        self.assertEqual(self.call("restore", manual["id"])["versions"][1:], [manual])

    def test_unifideck_and_cleanup(self):
        xbox = self.share / "unifideck/xbox_pc"
        (xbox / "installed").mkdir(parents=True)
        (xbox / "achievements").mkdir()
        record = xbox / "installed/ABC.json"
        record.write_text(json.dumps(dict(state="installed", productId="ABC", titleId="ff", title="Example")))
        title = "unifideck.255"
        (xbox / "achievements/unifideck.255.json").write_text(json.dumps(dict(titleId=title, titleName="Example")))
        marker = xbox / "achievements/running.json"
        marker.write_text(json.dumps(dict(titleId=title, launcherPid=os.getpid())))
        gid = "unifideck.ABC"
        self.assertEqual(request(self.home, "resolve", title)["game"], gid)
        self.assertEqual([g["id"] for g in self.call("list")["games"] if g["active"]], [gid])
        with self.assertRaises(ValueError):
            request(self.home, "backup", gid)
        marker.unlink()
        slot = xbox.parent / "prefixes/ABC/drive_c/users/steamuser/AppData/Local/XodusGameSave/save"
        slot.parent.mkdir(parents=True)
        slot.write_text("original")
        self.call("backup")
        first = request(self.home, "backup", gid)["versions"][0]
        slot.write_text("new")
        versions = request(self.home, "restore", gid, first["id"])["versions"]
        self.assertEqual(slot.read_text(), "original")
        record.unlink()
        archived = [g for g in self.call("list")["games"] if g.get("archived")]
        self.assertEqual([g["name"] for g in archived], ["Example"])
        self.assertEqual(archived[0]["backupCount"], len(versions))
        self.assertEqual(archived[0]["lastBackupMs"], int(versions[0]["id"][:13]))
        with self.assertRaises(ValueError):
            request(self.home, "delete_all", gid, first["id"])
        with self.assertRaises(ValueError):
            request(self.home, "delete_all", "../game", first["id"])
        ids = ",".join(v["id"] for v in versions)
        self.assertEqual(request(self.home, "delete_all", gid, ids)["versions"], [])
        self.assertEqual(slot.read_text(), "original")
        self.assertEqual(len(self.call("versions")["versions"]), 1)
        self.assertFalse(any(g.get("archived") for g in self.call("list")["games"]))

    def test_old_filter_no_longer_hides_games(self):
        directory = self.share / "nexus-launcher/achievements"
        directory.mkdir(parents=True)
        (directory / "index.json").write_text(json.dumps({"titles": [{"titleId": "777"}]}))
        self.call("backup")
        store = self.share / "decky-nexus-game-saves"
        (store / "game").rename(store / "removed")
        self.call("limit", "4")
        (store / "settings.json").write_text(json.dumps(dict(installed_games_only=True, limit=4)))
        result = self.call("list")
        self.assertEqual({g["id"] for g in result["games"]}, {"game", "removed", "history.777"})
        self.assertEqual(result["limit"], 4)
        self.assertTrue(request(self.home, "versions", "removed")["archived"])

    def test_auto_backup_setting(self):
        self.assertTrue(self.call("list")["autoBackup"])
        self.call("auto_backup", "false")
        self.call("limit", "4")
        self.assertFalse(self.call("list")["autoBackup"])
        self.assertTrue(self.call("exit")["skipped"])
        manual = self.call("backup")["versions"][0]
        self.assertEqual(len(self.call("restore", manual["id"])["versions"]), 2)
        self.assertEqual(self.call("auto_backup", "true")["limit"], 4)
        self.assertTrue(self.call("exit")["versions"][0]["onExit"])

    def test_exit_monitor(self):
        import asyncio
        import sys
        import logging
        import types
        directory = self.share / "nexus-launcher/achievements"
        directory.mkdir(parents=True)
        marker = directory / "running.json"
        marker.write_text(json.dumps(dict(titleId="255", launcherPid=os.getpid())))
        with patch.dict(sys.modules, decky=types.SimpleNamespace(logger=logging)), patch.dict(os.environ, DECKY_USER_HOME=str(self.home)):
            import main
            async def simulate():
                plugin = main.Plugin()
                await plugin._main()
                try:
                    await asyncio.sleep(0.25)
                    marker.write_text("{}")
                    await asyncio.sleep(8.8)
                    self.assertEqual([v["onExit"] for v in self.call("versions")["versions"]], [True])
                finally:
                    await plugin._unload()
            asyncio.run(simulate())

    def test_steam_art_before_first_launch(self):
        import base64
        u = self.share / "unifideck"
        installed = u / "xbox_pc/installed"
        installed.mkdir(parents=True)
        (installed / "ABC.json").write_text(json.dumps(dict(state="installed", productId="ABC", titleId="AA")))
        (u / "shortcuts_registry.json").write_text(json.dumps({"microsoft:ABC": {"appid_unsigned": 123}}))
        grid = self.share / "Steam/userdata/42/config/grid"
        grid.mkdir(parents=True)
        (grid / "123p.png").write_bytes(base64.b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="))
        row = next(g for g in self.call("list")["games"] if g["id"] == "unifideck.ABC")
        self.assertTrue(row["cover"].startswith("data:image/"))

    def test_locales(self):
        import re
        root = Path(__file__).parent / "src/i18n"
        locales = [json.loads((root / f"{lang}.json").read_text()) for lang in ("en", "ru", "uk")]
        for messages in locales:
            self.assertEqual(messages.keys(), locales[0].keys())
            for key, value in messages.items():
                self.assertTrue(value.strip())
                self.assertEqual(sorted(re.findall(r"{\w+}", value)),
                                 sorted(re.findall(r"{\w+}", locales[0][key])))

    def test_language_preference(self):
        self.assertEqual(self.call("list")["language"], "system")
        self.call("limit", "3")
        for value in ("en", "ru", "uk", "system"):
            self.assertEqual(self.call("language", value)["language"], value)
            self.call("auto_backup", "false")
            result = self.call("list")
            self.assertEqual(result["language"], value)
            self.assertEqual(result["limit"], 3)
        with self.assertRaises(ValueError):
            self.call("language", "unknown")
        self.assertEqual(self.call("list")["language"], "system")

    def test_overlay_and_menu_preferences(self):
        self.assertTrue(self.call("menu_settings")["steamMenu"])
        xbox = self.share / "unifideck/xbox_pc"
        (xbox / "installed").mkdir(parents=True)
        (xbox / "achievements").mkdir()
        (xbox / "installed/ABC.json").write_text(json.dumps(dict(state="installed", productId="ABC", titleId="ff")))
        (xbox.parent / "shortcuts_registry.json").write_text(json.dumps({"microsoft:ABC":{"appid_unsigned":123}}))
        def target():
            return request(self.home, "overlay", "123").get("target")
        self.assertIsNone(target())
        marker = xbox / "achievements/running.json"
        marker.write_text(json.dumps(dict(titleId="unifideck.255", launcherPid=os.getpid())))
        self.assertEqual(target()["id"], "unifideck.ABC")
        self.assertFalse(request(self.home, "overlay", "321"))
        self.call("steam_menu", "false")
        self.assertTrue(target())
        self.call("game_menu", "false")
        self.assertIsNone(target())
        self.assertFalse(self.call("list")["steamMenu"])
        self.call("game_menu", "true")
        self.assertTrue(target())
        marker.unlink()
        self.assertIsNone(target())

    def test_xodus_overlay(self):
        import struct
        directory = self.share / "nexus-launcher/achievements"
        directory.mkdir(parents=True)
        (directory / "running.json").write_text(json.dumps(dict(titleId="255", launcherPid=os.getpid())))
        path = self.share / "Steam/userdata/1/config/shortcuts.vdf"
        path.parent.mkdir(parents=True)
        path.write_bytes(b'\x00shortcuts\x00\x000\x00\x02appid\x00' + struct.pack('<I', 4321)
                         + b'\x01LaunchOptions\x00--launch-game game\x00\x08\x08\x08')
        self.assertEqual(request(self.home, "overlay", "4321")["target"]["id"], "game")
        self.assertFalse(request(self.home, "overlay", "4322"))
