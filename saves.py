import base64
import io
import fcntl
import hashlib
import json
import os
import re
import shutil
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from steam_menu import shortcut_game
from nexus_sources import active, sources, running_titles

FOLDERS = ("XodusGameSave", "XodusGameSaveFiles", "XodusGameSaveFilesCache",
           "XodusPersistentLocalStorage")
VERSION = re.compile(r"[0-9]{19}")


def read(path):
    if not path.exists():
        return {}
    return json.loads(path.read_bytes())


def installed_game_title_id(game: dict) -> str:
    if game.get("installState") != "ready" or not isinstance(game.get("path"), str):
        return ""
    try:
        directory = Path(game["path"])
        config = next((entry for entry in directory.iterdir() if entry.name.lower() == "microsoftgame.config"), None)
        if config is None or not config.is_file() or config.stat().st_size > 1_000_000:
            return ""
        raw = config.read_bytes()
        if len(raw) > 1_000_000 or b"<!DOCTYPE" in raw.upper():
            return ""
        # Decky's embedded Python omits xml.etree. Only read this bounded,
        # literal hexadecimal field; do not interpret entities or declarations.
        xml = raw.decode("utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig")
        if "<!DOCTYPE" in xml.upper() or "<!ENTITY" in xml.upper():
            return ""
        xml = re.sub(r"<!--.*?-->", "", xml, flags=re.DOTALL)
        titles = re.findall(r"<((?:[A-Za-z_][\w.-]*:)?TitleId)\s*>\s*([a-fA-F0-9]{1,8})\s*</\1\s*>", xml)
        if len(titles) == 1 and int(titles[0][1], 16) > 0:
            return str(int(titles[0][1], 16))
    except (OSError, ValueError, UnicodeError):
        pass
    return ""


def catalog_json(path):
    try:
        data = read(path)
        return data if isinstance(data, dict) else {}
    except (ValueError, OSError):
        return {}


def steam_cover(home, app_id):
    if type(app_id) is not int or not 0 < app_id <= 0xffffffff:
        return None
    for steam in (home / ".local/share/Steam", home / ".steam/steam", home / ".var/app/com.valvesoftware.Steam/data/Steam"):
        for grid in (steam / "userdata").glob("*/config/grid"):
            for suffix in ("p.jpg", "p.png", "p.webp", ".jpg", ".png", "_icon.png"):
                path = grid / f"{app_id}{suffix}"
                try:
                    if not path.is_file() or path.is_symlink() or path.stat().st_size > 12_000_000:
                        continue
                    try:
                        from PIL import Image
                    except ImportError:
                        mime = "jpeg" if suffix.endswith("jpg") else path.suffix[1:]
                        raw = path.read_bytes()
                    else:
                        with Image.open(path) as image:
                            if image.width * image.height > 32_000_000:
                                continue
                            image.thumbnail((144, 144))
                            buffer = io.BytesIO()
                            image.convert("RGB").save(buffer, "JPEG", quality=88)
                            mime, raw = "jpeg", buffer.getvalue()
                    return f"data:image/{mime};base64," + base64.b64encode(raw).decode("ascii")
                except (OSError, ValueError, SyntaxError):
                    continue
    return None


def library(home, include_art):
    nexus, xbox = sources(home)
    state = catalog_json(home / ".config/xodus-nexus/launcher-state.json")
    default = home / ".local/share/xodus-nexus/runtimes"
    root = Path(state.get("settings", {}).get("runtimeRoot") or default).parent.resolve()
    games = {}
    for game in state.get("games", []):
        if (isinstance(game, dict) and game.get("installState") == "ready"
                and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", game.get("id", ""))):
            gid = game["id"]
            games[gid] = (installed_game_title_id(game), root, gid, nexus,
                          game.get("title") or gid, game.get("coverUrl") or game.get("coverDataUrl"))
    unifideck = xbox.parent.parent.resolve()
    registry = catalog_json(unifideck / "shortcuts_registry.json") if include_art else {}
    for path in (xbox.parent / "installed").glob("*.json"):
        record = catalog_json(path)
        product = path.stem
        raw = record.get("titleId")
        if (record.get("state") != "installed" or record.get("productId") != product
                or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", product)
                or not isinstance(raw, str) or not re.fullmatch("[a-fA-F0-9]{1,8}", raw) or not int(raw, 16)):
            continue
        title = f"unifideck.{int(raw, 16)}"
        shortcut = registry.get("microsoft:" + (record.get("storeGameId") or product))
        name = shortcut.get("title") if isinstance(shortcut, dict) else None
        games["unifideck." + product] = (title, unifideck, product, xbox, name or record.get("title") or product,
                                        shortcut.get("appid_unsigned") if isinstance(shortcut, dict) else None)
    return games


def summaries(home):
    nexus, xbox = sources(home)
    result = {}
    for item in catalog_json(nexus / "index.json").get("titles", []):
        if isinstance(item, dict) and re.fullmatch(r"[0-9]+", str(item.get("titleId"))):
            result[str(item["titleId"])] = item
    for path in xbox.glob("unifideck.*.json"):
        item = catalog_json(path)
        if item.get("titleId") == path.stem and re.fullmatch(r"unifideck\.[0-9]+", path.stem):
            result[path.stem] = item
    return result


def locations(root, key):
    prefixes = [root / "compatdata" / key / "pfx", root / "prefixes" / key]
    for base in (root / "runtime-prefixes").glob("*/*/" + key):
        prefixes.extend([base / "compatdata/pfx", base / "wine"])
    for prefix in prefixes:
        for local in (prefix / "drive_c/users").glob("*/AppData/Local"):
            if local.is_dir() and local.resolve() == local:
                yield local


def digest(folder):
    files = {}
    for path in sorted(folder.rglob("*")):
        if path.is_symlink() or not (path.is_dir() or path.is_file()):
            raise ValueError("errFile")
        key = str(path.relative_to(folder))
        if path.is_dir():
            files[key] = None
            continue
        checksum = hashlib.sha256()
        with path.open("rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                checksum.update(chunk)
        files[key] = [path.stat().st_size, checksum.hexdigest()]
    return files


def snapshot(store, local, root, automatic=False, on_exit=False):
    version = str(time.time_ns())
    with tempfile.TemporaryDirectory(dir=store) as temp:
        stage = Path(temp) / "version"
        data = stage / "data"
        data.mkdir(parents=True)
        for name in FOLDERS:
            source = local / name
            if source.is_symlink():
                raise ValueError("errLink")
            if source.exists():
                shutil.copytree(source, data / name, symlinks=True)
        files = digest(data)
        if not automatic and not any(files.values()):
            raise ValueError("errEmpty")
        info = dict(location=str(local.relative_to(root)), automatic=automatic, on_exit=on_exit,
                    size=sum(v[0] for v in files.values() if v), files=files)
        (stage / "meta.json").write_text(json.dumps(info))
        stage.rename(store / version)


def restore(store, version, root, locals_, check):
    if not VERSION.fullmatch(version):
        raise ValueError("errVersion")
    saved = store / version
    info = read(saved / "meta.json")
    local = next((p for p in locals_ if str(p.relative_to(root)) == info.get("location")), None)
    if not local:
        raise ValueError("errPrefix")
    with tempfile.TemporaryDirectory(dir=local) as temp:
        stage = Path(temp) / "new"
        shutil.copytree(saved / "data", stage, symlinks=True)
        if digest(stage) != info["files"]:
            raise ValueError("errCorrupt")
        check()
        snapshot(store, local, root, True)
        check()
        moved, installed = [], []
        try:
            for name in FOLDERS:
                target = local / name
                if target.exists():
                    target.rename(Path(temp) / name)
                    moved.append(name)
                if (stage / name).exists():
                    (stage / name).rename(target)
                    installed.append(name)
        except Exception:
            for name in reversed(installed):
                (local / name).rename(stage / name)
            for name in reversed(moved):
                (Path(temp) / name).rename(local / name)
            raise


def backup_summary(store):
    # Version names are creation timestamps in nanoseconds. Avoid loading file manifests on each refresh.
    ids = []
    if store.is_dir() and store.resolve() == store:
        ids = [p.name for p in store.iterdir()
               if VERSION.fullmatch(p.name) and not p.is_symlink() and p.is_dir()]
    latest = max(ids, default=None)
    return dict(backupCount=len(ids), lastBackupMs=int(latest[:13]) if latest else None)


def history(store):
    versions = []
    for path in sorted(store.iterdir(), reverse=True):
        if VERSION.fullmatch(path.name) and not path.is_symlink():
            try:
                info = read(path / "meta.json")
                versions.append(dict(id=path.name, size=info["size"], auto=info["automatic"],
                                     onExit=info.get("on_exit", False)))
            except (KeyError, ValueError, OSError, TypeError):
                if path.is_dir():
                    versions.append(dict(id=path.name, size=0, auto=False, damaged=True))
    return versions


def remove_version(store, version):
    if not VERSION.fullmatch(version) or (store / version).is_symlink():
        raise ValueError("errVersion")
    with tempfile.TemporaryDirectory(dir=store) as temp:
        (store / version).rename(Path(temp) / "removed")


def update_settings(base, **changes):
    base.mkdir(parents=True, exist_ok=True)
    config = base / "settings.json"
    with (base / ".settings.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        settings = read(config)
        settings.update(changes)
        with tempfile.TemporaryDirectory(dir=base) as temp:
            path = Path(temp) / "settings.json"
            path.write_text(json.dumps(settings))
            path.replace(config)


STORE_KEY = re.compile(r"(?:unifideck\.)?[A-Za-z0-9_-]{1,128}")


def archives(base, games):
    if not base.is_dir() or base.resolve() != base:
        return
    for store in base.iterdir():
        if (store.name in games or not STORE_KEY.fullmatch(store.name)
                or store.is_symlink() or not store.is_dir()):
            continue
        if any(VERSION.fullmatch(p.name) and p.is_dir() and not p.is_symlink() for p in store.iterdir()):
            yield store.name, catalog_json(store / "game.json")


LANGUAGES = ("system", "en", "ru", "uk")


def menu_settings(settings):
    return dict(steamMenu=settings.get("steam_menu", True) is True,
                gameMenu=settings.get("game_menu", True) is True)


def overlay_game(home, app_id):
    if not app_id.isdecimal() or not 0 < int(app_id) <= 0xffffffff:
        return {}
    running = running_titles(home)
    if not running:
        return {}
    games = library(home, True)
    matches = []
    launcher = []
    for gid, (title, _, _, _, name, art) in games.items():
        if title not in running:
            continue
        if gid.startswith("unifideck."):
            if art == int(app_id):
                matches.append(dict(id=gid, name=name))
        else:
            launcher.append(dict(id=gid, title=name))
    if launcher:
        game = shortcut_game(home, int(app_id), launcher)
        if game:
            matches.append(dict(id=game["id"], name=game["title"]))
    return dict(target=matches[0]) if len(matches) == 1 else {}


def request(home, action, key="", version=""):
    share = home / ".local/share"
    base = share / "decky-nexus-game-saves"
    if action in ("steam_menu", "game_menu"):
        if version not in ("true", "false"):
            raise ValueError("errMenu")
        update_settings(base, **{action: version == "true"})
        return menu_settings(read(base / "settings.json"))
    if action == "language":
        if version not in LANGUAGES:
            raise ValueError("errLanguage")
        update_settings(base, plugin_language=version)
        return dict(language=version)
    if action == "limit":
        limit = int(version)
        if not 1 <= limit <= 100:
            raise ValueError("errLimit")
        update_settings(base, limit=limit)
        return dict(limit=limit)
    if action == "auto_backup":
        if version not in ("true", "false"):
            raise ValueError("errAuto")
        update_settings(base, auto_backup=version == "true")
        action = "list"
    settings = read(base / "settings.json")
    if action == "menu_settings":
        return dict(**menu_settings(settings), language=settings.get("plugin_language", "system"))
    if action == "overlay":
        return overlay_game(home, key) if menu_settings(settings)["gameMenu"] else {}
    auto_backup = settings.get("auto_backup", True) is True
    if action == "exit" and not auto_backup:
        return dict(skipped=True)
    limit = settings.get("limit", 10)
    if type(limit) is not int or not 1 <= limit <= 100:
        raise ValueError("errLimit")
    games = library(home, action == "list")
    if action == "resolve":
        matches = [gid for gid, game in games.items() if key and game[0] == key]
        return dict(game=matches[0] if len(matches) == 1 else "")
    if action == "list":
        running = running_titles(home)
        snapshots = summaries(home)
        installed = set()
        rows = []
        for gid, (title, _, _, _, name, cover) in games.items():
            installed.add(title)
            item = snapshots.get(title, {})
            if gid.startswith("unifideck."):
                cover = item.get("coverUrl") or steam_cover(home, cover)
            rows.append(dict(id=gid, titleId=title, name=item.get("titleName") or name,
                             cover=item.get("coverUrl") or cover, installed=True, active=title in running))
        for gid, meta in archives(base, games):
            title = meta.get("titleId", "")
            installed.add(title)
            item = snapshots.get(title, {})
            rows.append(dict(id=gid, titleId=title, name=item.get("titleName") or meta.get("name") or gid,
                             cover=item.get("coverUrl"), installed=False, archived=True, active=False))
        for title, item in snapshots.items():
            if title not in installed:
                rows.append(dict(id="history." + title, titleId=title, name=item.get("titleName") or title,
                                 cover=item.get("coverUrl"), installed=False, active=title in running))
        for row in rows:
            row.update(backup_summary(base / row["id"]))
        language = settings.get("plugin_language")
        return dict(**menu_settings(settings), language=language if language in LANGUAGES else "system",
                    limit=limit, autoBackup=auto_backup, games=sorted(rows, key=lambda g: g["name"].casefold()))
    if not STORE_KEY.fullmatch(key):
        raise ValueError("errGame")
    store = base / key
    installed_game = key in games
    if installed_game:
        title, root, prefix, directory, name, _ = games[key]
        running = active(directory)
    elif action not in ("versions", "delete", "delete_all") or not store.is_dir():
        raise ValueError("errMissing")
    if store.resolve() != store:
        raise ValueError("errStore")
    store.mkdir(parents=True, exist_ok=True)
    with (store / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if action in ("delete", "delete_all"):
            if action == "delete":
                remove_version(store, version)
            else:
                ids = [v["id"] for v in history(store)]
                if not ids or version != ",".join(ids):
                    raise ValueError("errChanged")
                for vid in ids:
                    remove_version(store, vid)
        if not installed_game:
            return dict(versions=history(store), blocked=False, archived=True)
        if action in ("backup", "exit", "restore"):
            with tempfile.TemporaryDirectory(dir=store) as temp:
                meta = Path(temp) / "game.json"
                meta.write_text(json.dumps(dict(titleId=title, name=name)))
                meta.replace(store / "game.json")
            paths = list(locations(root, prefix))

        def check():
            current = active(directory)
            if current and (not title or title == current):
                raise ValueError("errRunning")

        if action in ("backup", "exit"):
            check()
            sources = [p for p in paths if any((p / n).exists() for n in FOLDERS)]
            if len(sources) != 1:
                raise ValueError("errNoSaves" if not sources else "errProfiles")
            snapshot(store, sources[0], root, on_exit=action == "exit")
        elif action == "restore":
            check()
            restore(store, version, root, paths, check)
        versions = history(store)
        if action in ("exit", "restore"):
            automatic = [v for v in versions if v["onExit"] is True or v["auto"] is True]
            for old in automatic[limit:]:
                remove_version(store, old["id"])
            versions = history(store)
        return dict(versions=versions, blocked=bool(running and (not title or running == title)))


if __name__ == "__main__":
    os.umask(0o077)
    try:
        print(json.dumps(request(Path(sys.argv[1]), *sys.argv[2:])))
    except Exception as error:
        print(json.dumps({"error": str(error)}))
