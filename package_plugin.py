from zipfile import ZipFile, ZIP_DEFLATED

name = "decky-nexus-game-saves"
with ZipFile(name + ".zip", "w", ZIP_DEFLATED) as archive:
    for file in ["plugin.json", "package.json", "main.py", "saves.py", "nexus_sources.py", "steam_menu.py", "dist/index.js", "README.md", "LICENSE"]:
        archive.write(file, name + "/" + file)
