import json
import os
from pathlib import Path


def sources(home):
    share = home / ".local/share"
    data = Path(os.getenv("XDG_DATA_HOME", ""))
    xbox = (data if data.is_absolute() else share) / "unifideck/xbox_pc"
    nexus = Path(os.getenv("NEXUS_ACHIEVEMENTS_DIR") or share / "nexus-launcher/achievements")
    return nexus, xbox / "achievements"


def active(directory):
    try:
        data = json.loads((directory / "running.json").read_bytes())
    except FileNotFoundError:
        return ""
    pid = data.get("launcherPid")
    if type(pid) is int and pid > 0:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return ""
        return str(data.get("titleId") or "")
    return ""


def running_titles(home):
    return {title for directory in sources(home) if (title := active(directory))}
