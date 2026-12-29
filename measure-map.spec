# Builds the Windows app: pyinstaller measure-map.spec --noconfirm  ->  dist/Measure Map/Measure Map.exe
from PyInstaller.utils.hooks import collect_all

datas, binaries, hiddenimports = [("app/ui", "app/ui")], [], []
for package in ("pbixray", "xpress8", "xpress9"):  # they load their native parts by name
    d, b, h = collect_all(package)
    datas, binaries, hiddenimports = datas + d, binaries + b, hiddenimports + h

a = Analysis(["run.py"], datas=datas, binaries=binaries, hiddenimports=hiddenimports, excludes=["tkinter", "pytest"])
exe = EXE(PYZ(a.pure), a.scripts, exclude_binaries=True, name="Measure Map", icon="app/ui/app.ico", console=False)
COLLECT(exe, a.binaries, a.datas, name="Measure Map")
