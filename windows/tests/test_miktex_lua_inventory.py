"""Read-only Windows inventory tests. Run with python3 -B."""

import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch


CHECKOUT = Path(__file__).resolve().parents[1]
SCRIPT = CHECKOUT / "scripts" / "windows-pilot" / "miktex_lua_inventory.py"
spec = importlib.util.spec_from_file_location("inventory_script", SCRIPT)
inventory_script = importlib.util.module_from_spec(spec)
spec.loader.exec_module(inventory_script)
# Paths transcribed from the Windows findings, local tlpdb and editor staging code.
INPUTS = {
    "luaotfload": ["scripts/luaotfload/luaotfload-tool.lua",
                   "tex/luatex/luaotfload/luaotfload-blacklist.cnf",
                   "tex/luatex/luaotfload/luaotfload-database.lua"],
    "lua-alt-getopt": ["tex/luatex/lua-alt-getopt/alt_getopt.lua"],
    "lua-uni-algos": ["tex/luatex/lua-uni-algos/lua-uni-algos.lua",
                      "tex/luatex/lua-uni-algos/lua-uni-case.lua",
                      "tex/luatex/lua-uni-algos/lua-uni-graphemes.lua",
                      "tex/luatex/lua-uni-algos/lua-uni-normalize.lua",
                      "tex/luatex/lua-uni-algos/lua-uni-parse.lua"],
    "lualibs": ["tex/luatex/lualibs/lualibs.lua"],
    "lm": ["fonts/opentype/public/lm/lmroman10-regular.otf"],
    "unicode-data": ["tex/generic/unicode-data/CaseFolding.txt",
                     "tex/generic/unicode-data/UnicodeData.txt",
                     "tex/generic/unicode-data/emoji-data.txt",
                     "tex/generic/unicode-data/GraphemeBreakProperty.txt",
                     "tex/generic/unicode-data/ScriptExtensions.txt"],
}


class InventoryTest(unittest.TestCase):
    def setUp(self):
        scratch = CHECKOUT / ".test-runs"
        scratch.mkdir(exist_ok=True)
        temp = tempfile.TemporaryDirectory(prefix="lua-inventory-", dir=scratch)
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / "probe-distribution"
        self.config = self.root / "miktex/config"
        self.config.mkdir(parents=True)
        for files in INPUTS.values():
            for relative in files:
                path = self.root / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b"synthetic")
        # Use synthetic reference material for the portable unit tests. A
        # separate CLI case uses the local authenticated source when available.
        self.member_pins = {Path(p).name: (9, hashlib.sha256(b"synthetic").hexdigest())
                            for p in INPUTS["lua-uni-algos"]}
        digest_input = b"".join(("texmf/" + p).replace("/", "\\").encode() + hashlib.md5(b"synthetic").digest()
                                for p in INPUTS["lua-uni-algos"])
        self.package_digest = hashlib.md5(digest_input).hexdigest()
        self.catalog = self.config / "package-manifests.ini"
        self.catalog.write_text("".join(
            f"[{package}]\n" + (f"version=0.4.1\ndigest={self.package_digest}\n" if package == "lua-uni-algos"
                                  else "version=2.0\n") + "".join(f"run[]=texmf/{p}\n" for p in files) +
            ("require[]=lualibs\n" if package == "luaotfload" else "") +
            "run[]=texmf/tpm/packages/metadata.tpm\ndoc[]=texmf/doc/manual.pdf\n"
            for package, files in INPUTS.items()), encoding="utf-8-sig")
        self.installed = self.config / "packages.ini"
        self.installed.write_text("".join(f"[{p}]\nTimeInstalled=123\n" for p in INPUTS if p != "lua-alt-getopt"))
        (self.config / "mpm.ini").write_text("[lua-alt-getopt]\nCabSize=5606\nCabMD5=a836917886c767099a004b1a670afbe5\n")

    def run_cli(self, expected, root=None):
        run = subprocess.run([sys.executable, "-I", "-B", str(SCRIPT), str(root or self.root)],
                             capture_output=True, text=True, check=False)
        self.assertEqual(run.returncode, expected, run.stderr + run.stdout)
        return json.loads(run.stdout)

    def check(self, expected):
        with patch.object(inventory_script, "UNI_MEMBERS", self.member_pins), \
             patch.object(inventory_script, "UNI_TDS_MD5", self.package_digest):
            result, code = inventory_script.inventory(self.root)
        self.assertEqual(code, expected, result)
        return result

    def test_copied_runtime_is_present_without_registration(self):
        report = self.check(0)
        self.assertEqual(report["status"], "files-present")
        self.assertEqual(set(report["packages"]), set(INPUTS))
        parser = report["packages"]["lua-alt-getopt"]
        self.assertFalse(parser["installedListEntry"])
        self.assertEqual(parser["pathsChecked"], 1)
        self.assertEqual(parser["record"]["archive"]["cabsize"], ["5606"])
        self.assertEqual(parser["record"]["manifest"]["version"], ["2.0"])
        self.assertEqual(report["packages"]["luaotfload"]["catalogueDependencies"], ["lualibs"])
        reference = report["packages"]["lua-uni-algos"]["verifiedReference"]
        self.assertEqual(reference["computedTdsMd5"], self.package_digest)
        self.assertEqual(len(reference["matchedMembers"]), 5)

    def test_known_missing_across_groups_and_empty_files(self):
        (self.root / INPUTS["lualibs"][0]).unlink()
        for rel in INPUTS["lua-uni-algos"]:
            (self.root / rel).write_bytes(b"")
        result = self.check(1)
        self.assertEqual(result["affectedPackages"]["missing"], ["lualibs"])
        self.assertEqual(result["affectedPackages"]["empty"], ["lua-uni-algos"])
        report = result["packages"]
        self.assertEqual(report["lualibs"]["missingOrEmpty"], [{"path": INPUTS["lualibs"][0], "reason": "missing"}])
        self.assertEqual(report["lua-uni-algos"]["missingOrEmpty"],
                         [{"path": rel, "reason": "empty"} for rel in INPUTS["lua-uni-algos"]])

    def test_local_package_name_owns_selected_inputs(self):
        self.catalog.write_text(self.catalog.read_text().replace("[lm]", "[local-opentype]"))
        result = self.check(0)["packages"]
        self.assertNotIn("lm", result)
        self.assertEqual(result["local-opentype"]["packageGroups"], ["lm"])
        self.assertFalse(result["local-opentype"]["installedListEntry"])

    def test_missing_registration_and_catalogue_are_distinct_from_missing_files(self):
        self.installed.unlink()
        self.catalog.unlink()
        report = self.check(2)
        self.assertEqual(report["records"]["package-manifests.ini"], "missing")
        group = report["packages"]["lua-uni-algos"]
        self.assertIsNone(group["installedListEntry"])
        self.assertEqual(group["anchors"][INPUTS["lua-uni-algos"][0]], "present")
        self.assertEqual(group["missingOrEmpty"], [])
        self.assertTrue(group["uncertain"])

    def test_invalid_catalogue_path_and_link_do_not_count_as_present(self):
        with self.catalog.open("a") as stream:
            stream.write("run[]=texmf/../outside.lua\nrun[]=texmf/tex/C:alternate\n")
        anchor = self.root / INPUTS["lualibs"][0]
        outside = self.root.parent / "external.lua"
        outside.write_bytes(b"outside")
        anchor.unlink()
        anchor.symlink_to(outside)
        result = self.check(3)
        self.assertEqual(result["affectedPackages"]["conflict"], ["lualibs"])
        self.assertEqual(result["affectedPackages"]["unknown"], ["unicode-data"])
        report = result["packages"]
        self.assertEqual(report["lualibs"]["anchors"][INPUTS["lualibs"][0]], "link or reparse point")
        self.assertEqual(len(report["unicode-data"]["uncertain"]), 2)
        self.assertEqual(outside.read_bytes(), b"outside")

    def test_explicit_root_required(self):
        self.assertIn("absolute", self.run_cli(2, Path("relative"))["reason"])

    def test_wrong_bytes_and_version_identify_conflict(self):
        relative = "tex/luatex/lua-uni-algos/lua-uni-normalize.lua"
        (self.root / relative).write_bytes(b"modified!")
        self.catalog.write_text(self.catalog.read_text().replace("version=0.4.1", "version=0.4.2"))
        result = self.check(3)
        group = result["packages"]["lua-uni-algos"]
        self.assertEqual(result["affectedPackages"]["conflict"], ["lua-uni-algos"])
        self.assertIn("package version", [entry["reason"] for entry in group["conflicts"]])
        self.assertIn(relative, [entry.get("path") for entry in group["conflicts"]])
        self.assertIsNone(group["verifiedReference"]["computedTdsMd5"])
        self.assertEqual(len(group["verifiedReference"]["matchedMembers"]), 4)

    def test_complete_local_source_archive_through_real_cli(self):
        archive = CHECKOUT.parent / "candidate-verification/lua-uni-algos-0.4.1/lua-uni-algos.tar.xz"
        if not archive.is_file():
            self.skipTest("optional local 0.4.1 reference archive unavailable")
        reference = "ec1aae9c6289d9f60899a9566b28c75e"
        self.catalog.write_text(self.catalog.read_text().replace(self.package_digest, reference))
        with tarfile.open(archive) as tar:
            for relative in INPUTS["lua-uni-algos"]:
                member = tar.getmember(relative)
                self.assertTrue(member.isfile())
                with tar.extractfile(member) as stream:
                    (self.root / relative).write_bytes(stream.read())
        result = self.run_cli(0)["packages"]["lua-uni-algos"]["verifiedReference"]
        self.assertEqual(result["computedTdsMd5"], reference)


if __name__ == "__main__":
    unittest.main()
