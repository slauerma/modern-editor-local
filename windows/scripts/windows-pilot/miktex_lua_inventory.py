"""Inventory the Lua font-index inputs in one disposable MiKTeX distribution.

Run with the guest's existing Python 3:
  python -I -B miktex_lua_inventory.py <absolute-disposable-distribution-root>

Reads metadata, filesystem attributes and the five bounded Lua 0.4.1 members.
JSON goes to stdout. Exit codes: 0 inventoried files present, 1 missing files,
2 incomplete inventory, 3 conflicting material. No compiler is run.
"""

import argparse
import hashlib
import json
from pathlib import Path, PureWindowsPath
import stat
import sys


# All five files in the authenticated TeX Live 0.4.1 runtime archive.
# The independently computed MiKTeX TDS digest matches the guest catalogue.
UNI_DIR = "tex/luatex/lua-uni-algos/"
UNI_VERSION = "0.4.1"
UNI_TDS_MD5 = "ec1aae9c6289d9f60899a9566b28c75e"
UNI_MEMBERS = {
    "lua-uni-algos.lua": (685, "58794522cd5f67361caea401487f69eff3d5da67c8ea0ebba140e9459346193d"),
    "lua-uni-case.lua": (1921, "00333067f0fb5a161be811dbeaf3213674ad4d8c1c548bb2060a58872994406b"),
    "lua-uni-graphemes.lua": (4538, "f6f43f8a85c97aeaccf39422b3b452d928b99512394182367e9b836c306d6fca"),
    "lua-uni-normalize.lua": (21269, "d00169176c60d90fe3efa0700ce5bf680b77c8c863124e2222427f5f704660bb"),
    "lua-uni-parse.lua": (2115, "a4eaafbf8b791b11e89b6382224bfdde8cc2048c3980e89e92fd3bc77f45bb50"),
}

# luaotfload's platform-independent dependencies in TeX Live 2025's tlpdb,
# plus the unicode-data used directly by Modern Editor. The local MiKTeX
# catalogue supplies the actual file lists for this guest. No binary-package
# equivalence between the two distributions is assumed.
PACKAGES = {
    "luaotfload": ("scripts/luaotfload/luaotfload-tool.lua",
                   "tex/luatex/luaotfload/luaotfload-blacklist.cnf"),
    "lua-alt-getopt": ("tex/luatex/lua-alt-getopt/alt_getopt.lua",),
    "lua-uni-algos": tuple(UNI_DIR + name for name in UNI_MEMBERS),
    "lualibs": ("tex/luatex/lualibs/lualibs.lua",),
    "lm": ("fonts/opentype/public/lm/lmroman10-regular.otf",),
    "unicode-data": ("tex/generic/unicode-data/CaseFolding.txt",
                     "tex/generic/unicode-data/UnicodeData.txt",
                     "tex/generic/unicode-data/emoji-data.txt",
                     "tex/generic/unicode-data/GraphemeBreakProperty.txt",
                     "tex/generic/unicode-data/ScriptExtensions.txt"),
}

RECORD_KEYS = {"version", "timepackaged", "cabsize", "cabmd5", "cabtype",
               "archivesize", "archivemd5", "archivetype", "digest", "md5"}


def file_state(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return "missing"
    except OSError as error:
        return f"unreadable ({error.__class__.__name__})"
    if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 1024:
        return "link or reparse point"
    if stat.S_ISDIR(info.st_mode):
        return "directory"
    if stat.S_ISREG(info.st_mode):
        return "present" if info.st_size else "empty"
    return "other file type"


def inspect_file(root, relative):
    path = root
    for component in relative.split("/")[:-1]:
        path /= component
        state = file_state(path)
        if state != "directory":
            return "missing" if state == "missing" else f"parent is {state}"
    return file_state(root / relative)


def read_sections(root, filename, selected=PACKAGES, discover_owners=False):
    relative = "miktex/config/" + filename
    state = inspect_file(root, relative)
    if state != "present":
        return {}, state
    sections = {}
    current = None
    name = ""
    anchors = {"texmf/" + path for group in PACKAGES.values() for path in group}
    try:
        with (root / relative).open(encoding="utf-8-sig") as stream:
            for raw in stream:
                line = raw.strip()
                if line.startswith("[") and line.endswith("]"):
                    name = line[1:-1].strip().lower()
                    current = sections.setdefault(name, {}) if name in selected else ({} if discover_owners else None)
                elif current is not None and "=" in line:
                    key, value = line.split("=", 1)
                    key, value = key.strip().lower(), value.strip()
                    current.setdefault(key, []).append(value)
                    if discover_owners and key == "run[]" and value.replace("\\", "/") in anchors:
                        sections[name] = current
    except (OSError, UnicodeError) as error:
        return {}, f"unreadable ({error.__class__.__name__})"
    return sections, "read"


def runtime_path(value):
    # Never pass a drive, UNC name, traversal, NTFS stream, device or
    # Win32-trimmed component from the catalogue to a filesystem API.
    parts = value.replace("\\", "/").split("/")
    if len(parts) < 2 or parts[0].lower() != "texmf":
        raise ValueError("expected texmf-relative run[] path")
    for part in parts[1:]:
        if (not part or part in (".", "..") or part[-1] in " ." or
                PureWindowsPath(part).is_reserved() or
                any(ord(ch) < 32 or ch in '<>:"|?*' for ch in part)):
            raise ValueError("invalid component in run[] path")
    return "/".join(parts[1:])


def in_scope(package, path):
    if package == "lm":
        return path.startswith("fonts/opentype/public/lm/") and path.lower().endswith(".otf")
    return path.startswith(("tex/", "scripts/", "fonts/"))


def verify_unicode(root, anchors, manifest, archive, conflicts, issues):
    for label, expected, values in (
        ("package version", UNI_VERSION, manifest.get("version", []) + archive.get("version", [])),
        ("package digest", UNI_TDS_MD5, manifest.get("digest", []) + archive.get("md5", [])),
    ):
        if not values:
            issues.append({"reason": f"{label} unavailable in the local catalogue"})
        elif {value.lower() for value in values} != {expected}:
            conflicts.append({"reason": label, "expected": expected, "observed": sorted(set(values))})

    # A normal file-size mismatch still identifies a conflict, and reading at
    # most one byte beyond the expected member bounds all content access.
    matched = []
    aggregate = hashlib.md5()
    for name, (size, sha256) in sorted(UNI_MEMBERS.items()):
        relative = UNI_DIR + name
        if anchors.get(relative) != "present":
            continue
        try:
            with (root / relative).open("rb") as stream:
                data = stream.read(size + 1)
        except OSError as error:
            issues.append({"path": relative, "reason": f"content unreadable ({error.__class__.__name__})"})
            continue
        if len(data) != size or hashlib.sha256(data).hexdigest() != sha256:
            conflicts.append({"path": relative, "reason": "bytes differ from verified 0.4.1 member"})
            continue
        matched.append(name)
        # MiKTeX mpc GetTdsDigest: DOS-ordered paths and raw 16-byte hashes.
        aggregate.update(("texmf/" + relative).replace("/", "\\").encode("ascii"))
        aggregate.update(hashlib.md5(data).digest())
    digest = aggregate.hexdigest() if len(matched) == len(UNI_MEMBERS) else None
    if digest is not None and digest != UNI_TDS_MD5:
        conflicts.append({"reason": "computed package digest", "expected": UNI_TDS_MD5, "observed": digest})
    return {"expectedVersion": UNI_VERSION, "expectedTdsMd5": UNI_TDS_MD5,
            "matchedMembers": matched, "computedTdsMd5": digest}


def audit_package(root, package, groups, manifests, installed, install_state, archives):
    record = manifests.get(package, {})
    paths = set()
    issues = []
    conflicts = []
    excluded = 0
    for value in record.get("run[]", []):
        try:
            path = runtime_path(value)
        except ValueError as error:
            issues.append({"catalogEntry": value, "reason": str(error)})
            continue
        if any(in_scope(group, path) for group in groups):
            paths.add(path)
        else:
            excluded += 1
    if not paths:
        issues.append({"reason": "no in-scope runtime list in the local catalogue"})
    anchors = {path: inspect_file(root, path) for group in groups for path in groups[group]}
    if package == "lua-uni-algos" and paths.difference(anchors):
        conflicts.append({"reason": "catalogue adds runtime paths outside the five-member 0.4.1 reference",
                          "paths": sorted(paths.difference(anchors))})
    for path in anchors:
        if path not in paths:
            issues.append({"path": path, "reason": "expected path absent from catalogue list"})
    paths.update(anchors)
    missing = []
    for path in sorted(paths):
        state = anchors[path] if path in anchors else inspect_file(root, path)
        if state in ("missing", "empty"):
            missing.append({"path": path, "reason": state})
        elif state in ("directory", "other file type", "link or reparse point"):
            conflicts.append({"path": path, "reason": state})
        elif state != "present":
            issues.append({"path": path, "reason": state})
    metadata = {}
    for source, section in (("manifest", record), ("archive", archives.get(package, {}))):
        metadata[source] = {k: v for k, v in section.items() if k in RECORD_KEYS}
    result = {
        "packageGroups": sorted(groups),
        "installedListEntry": (package in installed) if install_state == "read" else None,
        "record": metadata,
        "catalogueDependencies": sorted(set(record.get("require[]", []) + record.get("requires[]", []))),
        "excludedRunEntries": excluded,
        "pathsChecked": len(paths), "anchors": anchors,
        "missingOrEmpty": missing, "conflicts": conflicts, "uncertain": issues,
    }
    if package == "lua-uni-algos":
        result["verifiedReference"] = verify_unicode(root, anchors, record, archives.get(package, {}), conflicts, issues)
    return result


def inventory(root):
    if not root.is_absolute() or ".." in root.parts or root.drive.startswith("\\\\"):
        raise ValueError("supply an absolute local disposable root without parent traversal")
    for parent in (*reversed(root.parents), root):
        if file_state(parent) != "directory":
            raise ValueError("root or ancestor is missing, inaccessible, or a link/reparse point")
    manifests, manifest_state = read_sections(root, "package-manifests.ini", discover_owners=True)
    owners = {}
    for name, record in manifests.items():
        for value in record.get("run[]", []):
            owners.setdefault(value.replace("\\", "/"), set()).add(name)
    groups = {}
    for group, anchors in PACKAGES.items():
        if group == "lua-uni-algos":
            groups[group] = {group: anchors}
            continue
        if group in manifests:
            groups.setdefault(group, {})[group] = []
        for path in anchors:
            for owner in owners.get("texmf/" + path, {group}):
                groups.setdefault(owner, {}).setdefault(group, []).append(path)
    installed, install_state = read_sections(root, "packages.ini", selected=groups)
    archives, archive_state = read_sections(root, "mpm.ini", selected=groups)
    packages = {
        name: audit_package(root, name, groups[name], manifests, installed, install_state, archives)
        for name in sorted(groups)
    }
    incomplete = (manifest_state != "read" or install_state != "read" or
                  any(result["uncertain"] for result in packages.values()))
    summary = {kind: [] for kind in ("missing", "empty", "conflict", "unknown")}
    for name, result in packages.items():
        for state in {entry["reason"] for entry in result["missingOrEmpty"]}:
            summary[state].append(name)
        if result["uncertain"]:
            summary["unknown"].append(name)
        if result["conflicts"]:
            summary["conflict"].append(name)
    if summary["conflict"]:
        status = "files-conflict"
    elif incomplete:
        status = "incomplete"
    elif summary["missing"] or summary["empty"]:
        status = "files-missing"
    else:
        status = "files-present"
    report = {
        "status": status,
        "affectedPackages": summary,
        "scope": "Lua font-index inputs from the six named packages. Latin Modern covers OpenType only. "
                 "Generated formats, binary packages, documentation and dynamic resolution are outside this check.",
        "records": {"package-manifests.ini": manifest_state, "packages.ini": install_state, "mpm.ini": archive_state},
        "packages": packages,
    }
    return report, {"files-present": 0, "files-missing": 1, "incomplete": 2, "files-conflict": 3}[status]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("distribution", type=Path)
    try:
        result, code = inventory(parser.parse_args().distribution)
    except ValueError as error:
        result, code = {"status": "incomplete", "reason": str(error)}, 2
    print(json.dumps(result, indent=2))
    sys.exit(code)
