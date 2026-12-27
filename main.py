import asyncio
import json
import os
import subprocess
from pathlib import Path

import decky
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from nexus_sources import running_titles


def worker(action, game, version):
    home = Path(os.getenv("DECKY_USER_HOME") or decky.DECKY_USER_HOME)
    identity = home.stat()
    options = {}
    if os.geteuid() == 0:
        if not identity.st_uid:
            raise ValueError("errUser")
        options.update(user=identity.st_uid, group=identity.st_gid, extra_groups=[])
    env = {"HOME": str(home), "XDG_DATA_HOME": os.getenv("XDG_DATA_HOME", ""), "NEXUS_ACHIEVEMENTS_DIR": os.getenv("NEXUS_ACHIEVEMENTS_DIR", "")}
    result = subprocess.run(
        ["/usr/bin/python3", "-I", str(Path(__file__).with_name("saves.py")),
         str(home), action, game, version], capture_output=True, env=env, **options)
    if result.returncode:
        raise RuntimeError(result.stderr.decode(errors="replace")[-500:])
    return json.loads(result.stdout)


class Plugin:
    async def _watch(self):
        previous = set()
        pending = {}
        loop = asyncio.get_running_loop()
        while True:
            try:
                home = Path(os.getenv("DECKY_USER_HOME") or decky.DECKY_USER_HOME)
                current = await asyncio.to_thread(running_titles, home)
                for title in previous - current:
                    pending[title] = (loop.time() + 6, 0)
                for title in current:
                    pending.pop(title, None)
                previous = current
                for title, (due, attempts) in list(pending.items()):
                    if loop.time() < due:
                        continue
                    result = await self.request("resolve", title, "")
                    if result.get("game"):
                        result = await self.request("exit", result["game"], "")
                    if result.get("error") and attempts < 2:
                        pending[title] = (loop.time() + 10, attempts + 1)
                    else:
                        del pending[title]
                        if not result.get("versions") and not result.get("skipped"):
                            decky.logger.warning("Auto backup %s: %s", title, result.get("error", "unknown game"))
            except Exception:
                decky.logger.exception("Game monitoring failed")
            await asyncio.sleep(2)

    async def _main(self):
        self.task = asyncio.create_task(self._watch())

    async def _unload(self):
        self.task.cancel()
        await asyncio.gather(self.task, return_exceptions=True)

    async def request(self, action: str, game: str, version: str):
        try:
            return await asyncio.to_thread(worker, action, game, version)
        except Exception as error:
            return {"error": str(error)}
