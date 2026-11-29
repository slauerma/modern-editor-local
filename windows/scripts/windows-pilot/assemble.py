"""Assemble the two offline test payloads from a built checkout and pinned Electron ZIPs."""
import argparse
import sys
import base64
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import shutil
import struct
import subprocess
import tarfile
import zipfile

here = Path(__file__).resolve().parent
repo = here.parents[1]
# esbuild's npm entry stays a Node script on Windows and can be a native binary on POSIX.
esbuild_entry = str(repo / "node_modules/esbuild/bin/esbuild")
esbuild = ["node", esbuild_entry] if sys.platform == "win32" else [esbuild_entry]
parser = argparse.ArgumentParser()
parser.add_argument("--runtimes", type=Path, required=True)
parser.add_argument("--output", type=Path, required=True)
parser.add_argument("--milestone", choices=[1, 2], type=int, default=1)
parser.add_argument("--codex-archives", type=Path, help="Assemble the Arm64 text pilot with the two lockfile-pinned npm archives")
parser.add_argument("--workflows", nargs="+", choices=["arm64", "x64"],
                    help="Prepare the full Windows pilot for these architectures")
args = parser.parse_args()
if args.workflows and (not args.codex_archives or args.milestone != 2):
    parser.error("Workflow packages require the native CLI archives and milestone 2 storage tests.")
if args.codex_archives and args.milestone != 2:
    parser.error("The Codex text pilot requires the milestone 2 storage tests.")
out = args.output.resolve()
out.mkdir(parents=True, exist_ok=True)
def sha(data):
    return hashlib.sha256(data).hexdigest()

def json_bytes(value):
    return (json.dumps(value, indent=2, sort_keys=True) + "\n").encode()

def machine(header):
    if header[:2] != b"MZ":
        raise ValueError("Missing Windows executable header")
    offset = struct.unpack_from("<I", header, 60)[0]
    if header[offset:offset + 4] != b"PE\0\0":
        raise ValueError("Missing PE signature")
    return struct.unpack_from("<H", header, offset + 4)[0]

def write_zip(filename, files):
    with zipfile.ZipFile(filename, "w") as archive:
        for name, data in sorted(files.items()):
            info = zipfile.ZipInfo(name)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o100644 << 16
            archive.writestr(info, data)

package = json.loads((repo / "package.json").read_bytes())
lock_path = repo / "package-lock.json"
locked = json.loads(lock_path.read_bytes())["packages"]
def add_codex_packages(payload, arch, code):
    packages = {}
    for suffix in ["", "-win32-" + arch]:
        destination = "node_modules/@openai/codex" + suffix
        spec = locked[destination]
        archive_path = args.codex_archives / ("openai-codex-" + spec["version"] + ".tgz")
        with archive_path.open("rb") as file:
            hash512 = base64.b64encode(hashlib.file_digest(file, "sha512").digest()).decode()
        if "sha512-" + hash512 != spec["integrity"]:
            raise ValueError("Codex package failed lockfile integrity check: " + destination)
        with tarfile.open(archive_path, "r:gz") as archive:
            for member in archive:
                parts = PurePosixPath(member.name).parts
                if parts[:1] != ("package",) or ".." in parts or "\\" in member.name or ":" in member.name:
                    raise ValueError("Invalid Codex archive member")
                if member.isdir():
                    continue
                if not member.isfile() or len(parts) < 2:
                    raise ValueError("Unexpected Codex archive member")
                target = destination + "/" + "/".join(parts[1:])
                if target in payload:
                    raise ValueError("Duplicate Codex archive member")
                data = archive.extractfile(member).read()
                if target.lower().endswith((".exe", ".dll")) and machine(data) != code:
                    raise ValueError("Unexpected architecture: " + target)
                payload[target] = data
        info = json.loads(payload[destination + "/package.json"])
        if info["name"] != "@openai/codex" or info["version"] != spec["version"]:
            raise ValueError("Wrong Codex package identity")
        packages[destination] = {"version": spec["version"], "integrity": spec["integrity"]}
    target = {"arm64": "aarch64", "x64": "x86_64"}[arch]
    native = f"node_modules/@openai/codex-win32-{arch}/vendor/{target}-pc-windows-msvc/bin/"
    for executable in ["codex.exe", "codex-code-mode-host.exe"]:
        if native + executable not in payload:
            raise ValueError("Missing bundled CLI component: " + executable)
    return packages
version = package["devDependencies"]["electron"]
checksums = json.loads((repo / "node_modules/electron/checksums.json").read_bytes())
revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=repo, text=True).strip()
if args.codex_archives and subprocess.check_output(["git", "status", "--porcelain", "--untracked-files=all", "--", "."], cwd=repo):
    raise ValueError("Commit the exact sources in the separate pilot checkout before assembling the Codex kit.")
files = {name: (here / name).read_bytes() for name in ["run.cjs", "pilot-main.cjs"]}
if args.milestone == 2:
    files["ui-run.cjs"] = files.pop("run.cjs")
    files["sample-ui.cjs"] = files.pop("pilot-main.cjs")
    files["run.cjs"] = (here / "manuscript-run.cjs").read_bytes()
    files["pilot-main.cjs"] = (here / "manuscript-main.cjs").read_bytes()
    for name in ["manuscript-cases.cjs", "conflict-cases.cjs", "recovery-cases.cjs", "recovery-ui.cjs"]:
        files[name] = (here / name).read_bytes()
    files["dist/pilot-backend.cjs"] = subprocess.check_output([*esbuild,
        str(here / "pilot-backend.ts"), "--bundle", "--platform=node", "--format=cjs", "--target=node22",
        "--define:import.meta.dirname=__dirname", "--external:electron"], cwd=repo)
files["package.json"] = json_bytes({"name": "modern-editor-save-pilot", "version": package["version"], "main": "pilot-main.cjs"})
editor_probe = b"import { EditorView } from '@codemirror/view'; const sourceView=()=>{const host=document.querySelector('.source-pane .cm-content');return host && EditorView.findFromDOM(host)}; window.pilotSource=()=>sourceView()?.state.doc.toString();"
if args.codex_archives:
    editor_probe += b"window.pilotReplaceSource=(from,to,insert)=>sourceView().dispatch({changes:{from,to,insert}});"
    files["storage-main.cjs"] = files.pop("pilot-main.cjs")
    files["pilot-main.cjs"] = b"if (process.env.ME_LIVE_PHASE) require('./live-main.cjs'); else require('./storage-main.cjs');\n"
    for name in ["codex-job-check.cjs", "held-codex.cjs", "live-main.cjs", "live-run.cjs", "live-data.cjs", "loopback.cjs", "service-check.cjs", "codex-kit.cjs", "pilot-env.cjs"]:
        files[name] = (here / name).read_bytes()
    for source, target in [("scripts/windows-pilot/job-api.ts", "pilot-job-api"), ("scripts/windows-pilot/service-suites.ts", "service-suites")]:
        files["dist/" + target + ".cjs"] = subprocess.check_output([*esbuild, source,
            "--bundle", "--platform=node", "--format=cjs", "--target=node22", "--external:electron",
            "--define:import.meta.dirname=__dirname", "--define:import.meta.url=pilotModuleURL",
            "--banner:js=const pilotModuleURL=require('node:url').pathToFileURL(__filename).href;"], cwd=repo)
files["read-editor.js"] = subprocess.check_output([*esbuild,
    "--bundle", "--minify", "--platform=browser", "--legal-comments=inline"], cwd=repo,
    input=editor_probe)
dist = repo / "dist"
assets = ["main.cjs", "preload.cjs", "renderer/index.html", "fixtures/sample/main.tex", "fixtures/sample/review.json",
          "tex-support/tcilatex.tex", "tex-support/README.md"]
assets += ["help/" + name for name in ["USER_GUIDE.md", "SETUP.md", "FAQ.md", "CHANGELOG.md"]]
assets += ["licenses/" + name for name in ["LICENSE", "dependencies.json", "modern-editor-predecessor-MIT.txt",
           "THIRD_PARTY_LICENSES.txt", "THIRD_PARTY_NOTICES.md", "electron-LICENSE.txt", "electron-LICENSES.chromium.html"]]
for pattern in [r"index-[\w-]+\.js", r"index-[\w-]+\.css", r"pdf\.worker-[\w-]+\.mjs", r"cursor-editorTextHighlight-[\w-]+\.svg"]:
    matches = [p for p in (dist / "renderer/assets").iterdir() if re.fullmatch(pattern, p.name)]
    if len(matches) != 1:
        raise ValueError("Expected exactly one compiled renderer asset matching " + pattern)
    assets.append(matches[0].relative_to(dist).as_posix())
for name in assets:
    source = dist / name
    if not source.is_file() or source.resolve() != source:
        raise ValueError("Unexpected asset path " + name)
    files["dist/" + name] = source.read_bytes()

if args.workflows:
    subprocess.run(["node", "scripts/generate-compile-fixtures.mjs"], cwd=repo, check=True)
    for name in ["main.tex", "references.bib", "sections/appendix.tex", "figures/allocation.pdf"]:
        files["pilot-examples/Paper/" + name] = (repo / "fixtures/audit-paper" / name).read_bytes()
    for name in ["allocation-slides.tex", "grid.bmp"]:
        files["pilot-examples/SWP deck/" + name] = (here / "examples/SWP deck" / name).read_bytes()
    # Production PDF attachment and comparison workers import these as ES modules.
    pdf = repo / "node_modules/pdfjs-dist"
    pdf_spec = locked["node_modules/pdfjs-dist"]
    if json.loads((pdf / "package.json").read_bytes())["version"] != pdf_spec["version"]:
        raise ValueError("PDF.js must match the editor lockfile.")
    for name in ["LICENSE", "package.json", "legacy/build/pdf.mjs", "legacy/build/pdf.worker.mjs"]:
        files["node_modules/pdfjs-dist/" + name] = (pdf / name).read_bytes()
    for name in ["windows-workflows.cjs", "draft-recovery.cjs", "draft-recovery-main.cjs",
                 "parallel-run.cjs", "parallel-provider.cjs", "parallel-main.cjs", "tex-ui-main.cjs",
                 "install-layout.cjs", "install-run.cjs", "review-recovery.cjs", "review-recovery-main.cjs"]:
        files[name] = (here / name).read_bytes()
    files["dist/tex-acceptance.cjs"] = subprocess.check_output([*esbuild,
        str(here / "tex-acceptance.ts"), "--bundle", "--platform=node", "--format=cjs", "--target=node22",
        "--external:electron", "--define:import.meta.dirname=__dirname"], cwd=repo)
manifest = {}
architectures = args.workflows or (["arm64"] if args.codex_archives else ["arm64", "x64"])
for arch in architectures:
    code = {"arm64": 0xaa64, "x64": 0x8664}[arch]
    runtime_name = f"electron-v{version}-win32-{arch}.zip"
    runtime = args.runtimes / runtime_name
    digest = sha(runtime.read_bytes())
    if digest != checksums[runtime_name]:
        raise ValueError("Pinned Electron hash mismatch: " + runtime_name)
    # Only read archive contents after independently checking the entire download.
    with zipfile.ZipFile(runtime) as archive:
        runtime_inventory = {}
        if args.workflows:
            for member in archive.infolist():
                parts = PurePosixPath(member.filename).parts
                if not parts or ".." in parts or member.filename.startswith("/") or "\\" in member.filename or ":" in member.filename:
                    raise ValueError("Unexpected runtime archive member")
                if member.is_dir():
                    continue
                if member.filename in runtime_inventory:
                    raise ValueError("Duplicate runtime archive member")
                with archive.open(member) as data:
                    runtime_inventory[member.filename] = hashlib.file_digest(data,"sha256").hexdigest()
        with archive.open("electron.exe") as exe:
            header = exe.read(4096)
        if machine(header) != code or not {"LICENSE", "LICENSES.chromium.html"} <= set(archive.namelist()):
            raise ValueError("Incorrect Electron architecture or missing runtime notices: " + arch)
    helper = (dist / "windows-storage" / (arch + ".exe")).read_bytes()
    if machine(helper) != code:
        raise ValueError("Incorrect storage helper architecture: " + arch)
    payload = {**files, f"dist/windows-storage/{arch}.exe": helper}
    details = {}
    if args.workflows:
        payload["runtime-inventory.json"] = json_bytes(runtime_inventory)
    if args.codex_archives:
        job = (dist / "windows-codex-job" / (arch + ".exe")).read_bytes()
        if machine(job) != code:
            raise ValueError("Incorrect Windows Codex supervisor architecture")
        payload[f"dist/windows-codex-job/{arch}.exe"] = job
        packages = add_codex_packages(payload, arch, code)
        details = {"kitKind": "windows-pilot" if args.workflows else "codex-text", "codexPackages": packages, "jobHelperSha256": sha(job),
                   "sourceDiffSha256": sha(b""), "electronRuntimeSha256": digest,
                   "lockfileSha256": sha(lock_path.read_bytes()), "codex": package["dependencies"]["@openai/codex"]}
        payload["inventory.json"] = json_bytes({name: sha(data) for name, data in payload.items()})
    asset_hash = sha(json_bytes({name: sha(data) for name, data in payload.items()}))
    payload["build.json"] = json_bytes({"sourceCommit": revision, "bundleSha256": asset_hash, "target": arch,
        "electron": version, "editor": package["version"], "storageHelperSha256": sha(helper), "milestone": args.milestone, **details})
    pilot_name = ("modern-editor-" if args.workflows else "pilot-") + arch + ".zip"
    write_zip(out / pilot_name, payload)
    destination = out / runtime_name
    if not destination.exists() or sha(destination.read_bytes()) != digest:
        shutil.copyfile(runtime, destination)
    if sha(destination.read_bytes()) != digest:
        raise ValueError("Packaged runtime failed verification")
    manifest[arch] = {"runtime": runtime_name, "runtimeSha256": digest, "pilot": pilot_name,
                      "pilotSha256": sha((out / pilot_name).read_bytes())}

if args.workflows:
    manifest_data = json_bytes(manifest)
    (out / "windows-builds.json").write_bytes(manifest_data)
    launcher = (here / "Windows workflows.cmd").read_text(encoding="utf8").replace("__MANIFEST_SHA256__", sha(manifest_data))
    for name in ["4 - Run remaining Windows checks.cmd", "5 - Check installation and TeX.cmd", "6 - Finish installer check.cmd",
                 "7 - Test MiKTeX compilation.cmd", "8 - Test MiKTeX headless.cmd", "Open Modern Editor.cmd", "Install Modern Editor for me.cmd", "Uninstall Modern Editor for me.cmd"]:
        (out / name).write_bytes(launcher.replace("\n", "\r\n").encode("ascii"))
    (out / "Windows pilot guide.txt").write_bytes((here / "Windows workflows.txt").read_text(encoding="utf8").replace("\n", "\r\n").encode("utf8"))
    raise SystemExit(0)

(out / "kit.json").write_bytes(json_bytes(manifest))
launchers = ["Run Windows tests.cmd"] if args.milestone == 1 else ["Run manuscript tests.cmd", "Run shared folder tests.cmd"]
if args.codex_archives:
    launchers = ["1 - Run offline checks.cmd", "2 - Run signed-in pilot.cmd", "Run shared folder tests.cmd"]
for name in launchers + ["Read me.txt"]:
    source = "Run Windows tests.cmd" if name in launchers else "Manuscript tests.txt" if args.milestone == 2 else name
    if args.codex_archives:
        source = "Codex pilot.cmd" if name in launchers else "Codex pilot.txt"
    content = (here / source).read_text(encoding="utf8")
    (out / name).write_bytes(content.replace("\n", "\r\n").encode("utf8"))
