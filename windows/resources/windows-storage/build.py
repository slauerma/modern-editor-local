"""Rebuild both small Windows executables with clang and LLVM's COFF linker."""
import argparse
from pathlib import Path
import subprocess
import tempfile

parser = argparse.ArgumentParser()
parser.add_argument("--clang", default="clang")
parser.add_argument("--lld", default="lld")
args = parser.parse_args()
root = Path(__file__).resolve().parent
libraries = {
    "kernel32": ["GetCommandLineW", "GetLastError", "GetFileAttributesW", "MoveFileExW", "ReplaceFileW", "LocalFree", "ExitProcess"],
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
             "-Werror", "-ffreestanding", "-fno-stack-protector", "-c", str(root / "storage.c"), "-o", "storage.obj"])
        run([args.lld, "-flavor", "link", f"/machine:{arch}", "/entry:storage_main", "/subsystem:console",
             "/nodefaultlib", "/dynamicbase", "/nxcompat", "/timestamp:0", "storage.obj",
             "kernel32.lib", "shell32.lib", "/out:storage.exe"])
        (root / (arch + ".exe")).write_bytes((work / "storage.exe").read_bytes())
