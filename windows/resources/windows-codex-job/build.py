"""Build the Win64 process supervisor with the same clang/lld toolchain as storage."""
import argparse
import re
from pathlib import Path
import subprocess
import tempfile

parser = argparse.ArgumentParser()
parser.add_argument("--clang", default="clang")
parser.add_argument("--lld", default="lld")
args = parser.parse_args()
root = Path(__file__).resolve().parent
# The two import libraries contain only the documented calls used by owner.c.
symbols = re.findall(r"API\s+[\w *]+?\b(\w+)\(", (root / "win64.h").read_text())
libraries = {
    "kernel32": [name for name in symbols if name != "CommandLineToArgvW"],
    "shell32": ["CommandLineToArgvW"],
}

for arch, target in (("arm64", "aarch64"), ("x64", "x86_64")):
    with tempfile.TemporaryDirectory(dir=root) as build:
        work = Path(build)
        def run(command):
            subprocess.run(command, cwd=work, check=True)
        for name, symbols in libraries.items():
            (work / (name + ".def")).write_text(f"LIBRARY {name}.dll\nEXPORTS\n" + "\n".join(symbols) + "\n")
            run([args.lld, "-flavor", "link", "/lib", f"/machine:{arch}", f"/def:{name}.def", f"/out:{name}.lib"])
        run([args.clang, f"--target={target}-pc-windows-msvc", "-std=c11", "-Os", "-Wall", "-Wextra",
             "-Werror", "-ffreestanding", "-fno-stack-protector", "-c", str(root / "owner.c"), "-o", "owner.obj"])
        run([args.lld, "-flavor", "link", f"/machine:{arch}", "/entry:owner_main", "/subsystem:console",
             "/nodefaultlib", "/dynamicbase", "/nxcompat", "/timestamp:0", "owner.obj",
             "kernel32.lib", "shell32.lib", "/out:owner.exe"])
        (root / (arch + ".exe")).write_bytes((work / "owner.exe").read_bytes())
