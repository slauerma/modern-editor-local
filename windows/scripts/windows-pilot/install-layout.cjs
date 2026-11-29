// Install immutable versions inside one owned per-user directory. The active
// pointer and ownership record live independently of the application tree.
// Electron exposes .asar packages as virtual directories through node:fs.
// The installer verifies, copies and removes the actual files in its inventory.
const fs = process.versions.electron ? require('original-fs') : require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { execFileSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const product = 'Modern Editor Pilot';
const fail = code => { throw Object.assign(new Error(code), { check: code }); };
const check = (test, code) => { if (!test) fail(code); };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const json = file => {
  plain(file,'file'); check(fs.statSync(file).size <= 8_000_000,'oversized-install-record');
  return JSON.parse(fs.readFileSync(file,'utf8'));
};
const present = file => { try { return fs.lstatSync(file); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
function plain(file, kind) {
  const st = fs.lstatSync(file);
  check((kind === 'file' ? st.isFile() : st.isDirectory()) && !st.isSymbolicLink() &&
    path.relative(path.resolve(file), fs.realpathSync.native(file)) === '', 'unexpected-link-or-file-type');
}
function safeName(name) {
  check(typeof name === 'string' && name.length < 420 && name.split('/').every(p => p && p !== '.' && p !== '..' &&
    !/[:\\<>"|?*\x00-\x1f]/.test(p) && !/[. ]$/.test(p) && !/^(?:con|nul|prn|aux|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)), 'unsafe-package-path');
}
function fileHash(file) {
  plain(file, 'file');
  const fd = fs.openSync(file, 'r'), hash = createHash('sha256'), buf = Buffer.allocUnsafe(1024 * 1024);
  try { let count; while ((count = fs.readSync(fd, buf)) !== 0) hash.update(buf.subarray(0,count)); }
  finally { fs.closeSync(fd); }
  return hash.digest('hex');
}
function mkdir(dir) {
  if (!present(dir)) { mkdir(path.dirname(dir)); try { fs.mkdirSync(dir, { mode: 0o700 }); } catch(e) { if (e.code !== 'EEXIST') throw e; } }
  plain(dir, 'directory');
}
function locations(base, menu) {
  check(path.isAbsolute(base) && path.isAbsolute(menu), 'invalid-per-user-location');
  const root = path.join(base, 'Programs', product);
  return { base, root, profile: path.join(base, 'Modern Editor Personal', 'runtime'),
    state: path.join(base, product + ' Installation.json'), launcher: path.join(root, 'Open Modern Editor.cmd'),
    shortcut: path.join(menu, product + '.lnk') };
}
const launcher = [
  '@echo off', 'setlocal EnableExtensions DisableDelayedExpansion', 'set "ME_INSTALLED_ROOT=%~dp0"',
  '"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command "' +
    "$ErrorActionPreference='Stop'; $dir=[IO.DirectoryInfo]::new($env:ME_INSTALLED_ROOT.TrimEnd([IO.Path]::DirectorySeparatorChar)); $root=$dir.FullName; if($dir.Name -ne 'Modern Editor Pilot' -or $dir.Parent.Name -ne 'Programs'){throw 'Unrecognized installation directory'}; $base=$dir.Parent.Parent.FullName; " +
    "$guard=[IO.File]::Open((Join-Path $root 'owner.txt'),'Open','Read','Read'); $ledger=Get-Content -Raw -LiteralPath (Join-Path $base 'Modern Editor Pilot Installation.json')|ConvertFrom-Json; " +
    "if($ledger.product -ne 'Modern Editor Pilot' -or $ledger.root -ne $root -or $ledger.active -cnotmatch '^v-[a-f0-9]{20}$' -or (Get-Content -Raw -LiteralPath (Join-Path $root 'owner.txt')) -ne $ledger.owner){throw 'Unrecognized installation'}; " +
    "$v=Join-Path $root $ledger.active; $app=Join-Path $v 'app'; $proc=New-Object Diagnostics.ProcessStartInfo; $proc.FileName=Join-Path $v 'engine\\electron.exe'; " +
    "$proc.UseShellExecute=$false; $proc.WorkingDirectory=$app; $q=([char]34).ToString(); $personal=Join-Path $base 'Modern Editor Personal'; $proc.Arguments=$q+(Join-Path $app 'launch-installed.cjs')+$q+' '+$q+$personal+$q; " +
    "$proc.EnvironmentVariables.Clear(); foreach($k in @('SystemRoot','SystemDrive','ProgramData','ProgramFiles','ProgramFiles(x86)','ProgramW6432','CommonProgramFiles','CommonProgramFiles(x86)','CommonProgramW6432','PROCESSOR_ARCHITECTURE','PROCESSOR_ARCHITEW6432','NUMBER_OF_PROCESSORS','OS')){$val=[Environment]::GetEnvironmentVariable($k);if($val){$proc.EnvironmentVariables[$k]=$val}}; " +
    "$proc.EnvironmentVariables['ELECTRON_RUN_AS_NODE']='1'; $tmp=Join-Path $personal 'temporary'; [void][IO.Directory]::CreateDirectory($tmp); $proc.EnvironmentVariables['TEMP']=$tmp; $proc.EnvironmentVariables['TMP']=$tmp; " +
    '$session=[Diagnostics.Process]::Start($proc); $session.WaitForExit(); $guard.Dispose(); exit $session.ExitCode"', 'exit /b %ERRORLEVEL%', ''
].join('\r\n');

const bootstrap = Buffer.from([
  "const path = require('node:path'), {spawnSync} = require('node:child_process');",
  "const personal = process.argv[2]; if (process.platform !== 'win32' || !personal || !path.isAbsolute(personal)) throw Error('Invalid per-user profile');",
  "const env = require('./pilot-env.cjs').personalEnvironment(personal);",
  "const child = spawnSync(process.execPath, [__dirname], {env,cwd:personal,stdio:'ignore',windowsHide:false});",
  "if (child.error) throw child.error; process.exitCode = child.status ?? 1;", ''
].join('\n'));
const manifestHash = files => sha(JSON.stringify(Object.entries(files).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0)));
const versionId = files => 'v-' + manifestHash(files).slice(0,20);
function describe(entries) {
  const files = {};
  for (const [name, source] of Object.entries(entries)) {
    safeName(name); check(digest(source.hash) && /^(app|engine)\//.test(name), 'invalid-package-entry');
    files[name] = source.hash;
  }
  check(files['app/package.json'] && files['app/dist/main.cjs'] && files['engine/electron.exe'], 'missing-production-entry');
  return { entries, files, id: versionId(files) };
}
function shippingPayload(engine, app) {
  const inventoryFile = path.join(app,'inventory.json'), build = json(path.join(app,'build.json'));
  plain(inventoryFile,'file');
  const inventory = json(inventoryFile), runtimeFile = path.join(app,'runtime-inventory.json');
  check(build.kitKind === 'windows-pilot' && build.target === process.arch && path.basename(engine).toLowerCase() === 'electron.exe' &&
    fileHash(runtimeFile) === inventory['runtime-inventory.json'], 'wrong-windows-package');
  const runtime = json(runtimeFile), entries = {};
  for (const [name, hash] of Object.entries(runtime)) {
    safeName(name); entries['engine/' + name] = { file: path.join(path.dirname(engine),name), hash };
  }
  inspectVersion(path.dirname(engine),runtime,true);
  for (const [name, hash] of Object.entries(inventory)) {
    safeName(name);
    const pdf = /^node_modules\/pdfjs-dist\/(?:LICENSE|package\.json|legacy\/build\/pdf(?:\.worker)?\.mjs)$/.test(name);
    const [modules,scope,dir] = name.split('/');
    const codex = modules === 'node_modules' && scope === '@openai' && ['codex','codex-win32-' + build.target].includes(dir);
    const productionDist = name.startsWith('dist/') && !/^dist\/(?:pilot-backend|pilot-job-api|service-suites|tex-acceptance)\.cjs$/.test(name);
    if (pdf || codex || productionDist) entries['app/' + name] = { file: path.join(app,name), hash };
  }
  for (const name of ['engine/LICENSE','engine/LICENSES.chromium.html','app/dist/preload.cjs','app/dist/renderer/index.html',
    'app/dist/windows-storage/' + build.target + '.exe','app/dist/windows-codex-job/' + build.target + '.exe',
    'app/node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs','app/node_modules/@openai/codex/package.json',
    'app/node_modules/@openai/codex-win32-' + build.target + '/package.json']) check(entries[name], 'incomplete-production-package');
  const bytes = Buffer.from(JSON.stringify({ name:'modern-codex-editor',productName:'Modern Codex Editor',version:build.editor,main:'dist/main.cjs' }) + '\n');
  entries['app/package.json'] = { bytes, hash:sha(bytes) };
  entries['app/launch-installed.cjs'] = { bytes:bootstrap, hash:sha(bootstrap) };
  entries['app/pilot-env.cjs'] = { file:path.join(app,'pilot-env.cjs'), hash:inventory['pilot-env.cjs'] };
  for (const [name,item] of Object.entries(entries)) if (name.startsWith('app/') && item.file)
    check(fileHash(item.file) === item.hash,'source-package-hash-mismatch');
  return describe(entries);
}

function store(p, state, initial = false) {
  const bytes = JSON.stringify(state), temp = p.state + '.' + randomUUID() + '.new';
  fs.writeFileSync(temp, bytes, { flag:'wx', mode:0o600 });
  try { if (initial) fs.linkSync(temp,p.state); else fs.renameSync(temp,p.state); }
  finally { fs.rmSync(temp,{force:true}); }
}
function ownedShortcut(p,s) {
  if (!s.shortcutHash) return false;
  if (fileHash(p.shortcut) === s.shortcutHash) return true;
  if (process.platform !== 'win32') return false;
  // Windows may update link-tracking metadata after a launch. Verify the
  // independent owner tag and all routing fields before removing that link.
  const ps = path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const result = require('node:child_process').spawnSync(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',
    "$ErrorActionPreference='Stop'; $ws=New-Object -ComObject WScript.Shell; $s=$ws.CreateShortcut($env:ME_LINK); if($s.Description -ceq $env:ME_OWNER -and $s.TargetPath -eq $env:ME_CMD -and !$s.Arguments -and $s.WorkingDirectory -eq [IO.Path]::GetDirectoryName($env:ME_CMD)){exit 0}; exit 1"],
    {env:{...process.env,ME_LINK:p.shortcut,ME_OWNER:s.owner,ME_CMD:p.launcher},windowsHide:true,timeout:15000,stdio:'ignore'});
  return result.status === 0;
}
function validateState(p) {
  plain(p.state,'file');
  const s = json(p.state);
  check(s.schema === 1 && s.product === product && s.root === p.root && s.shortcut === p.shortcut &&
    typeof s.owner === 'string' && /^[a-f0-9-]{36}$/.test(s.owner) && s.versions && typeof s.versions === 'object' &&
    (s.active === null || Object.hasOwn(s.versions,s.active)) && (s.shortcutHash === null || digest(s.shortcutHash)), 'foreign-install-record');
  for (const [id, files] of Object.entries(s.versions)) {
    check(/^v-[a-f0-9]{20}$/.test(id) && files && typeof files === 'object' && versionId(files) === id, 'invalid-version-record');
    for (const [name,hash] of Object.entries(files)) { safeName(name); check(/^(app|engine)\//.test(name) && digest(hash), 'invalid-version-file'); }
  }
  plain(p.root,'directory'); plain(path.join(p.root,'owner.txt'),'file');
  check(fs.readFileSync(path.join(p.root,'owner.txt'),'utf8') === s.owner && fileHash(p.launcher) === sha(launcher), 'foreign-install-folder');
  const expected = new Set(['owner.txt','Open Modern Editor.cmd', ...Object.keys(s.versions)]);
  check(fs.readdirSync(p.root).every(name => expected.has(name)), 'unknown-install-content');
  if (present(p.shortcut)) check(ownedShortcut(p,s), 'foreign-start-menu-shortcut');
  return s;
}
function newState(p) {
  check(!present(p.root) && !present(p.shortcut), 'foreign-install-folder-or-shortcut');
  mkdir(path.dirname(p.root)); fs.mkdirSync(p.root, { mode:0o700 });
  const s = { schema:1,product,root:p.root,shortcut:p.shortcut,owner:randomUUID(),active:null,versions:{},shortcutHash:null };
  fs.writeFileSync(path.join(p.root,'owner.txt'),s.owner,{flag:'wx',mode:0o600});
  fs.writeFileSync(p.launcher,launcher,{flag:'wx',mode:0o600});
  store(p,s,true);
  return s;
}
// Verify all entries before removing even one. Only explicitly recorded files
// and their empty parent directories can be removed, including after a retry.
function inspectVersion(dir, files, complete) {
  const presentFiles = [], directories = [], allowedDirs = new Set(['']);
  for (const name of Object.keys(files)) {
    let parent = path.posix.dirname(name);
    while (parent !== '.') { allowedDirs.add(parent); parent = path.posix.dirname(parent); }
  }
  function visit(prefix) {
    const folder = path.join(dir,prefix); plain(folder,'directory');
    for (const child of fs.readdirSync(folder)) {
      const rel = prefix ? prefix + '/' + child : child, file = path.join(dir,rel);
      if (allowedDirs.has(rel)) visit(rel);
      else {
        check(Object.hasOwn(files,rel) && fileHash(file) === files[rel], 'unknown-or-changed-version-content');
        const stat = fs.lstatSync(file,{bigint:true}); presentFiles.push({file,stat,rel});
      }
    }
    directories.push(folder);
  }
  if (present(dir)) visit('');
  check(!complete || presentFiles.length === Object.keys(files).length, 'installed-version-incomplete');
  return {presentFiles,directories};
}
function removeVersion(dir, files) {
  const owned = inspectVersion(dir,files,false);
  for (const {file,stat} of owned.presentFiles) {
    const now = fs.lstatSync(file,{bigint:true});
    check(now.isFile() && now.dev === stat.dev && now.ino === stat.ino && now.mtimeNs === stat.mtimeNs && now.size === stat.size,
      'version-file-changed-during-removal');
    fs.unlinkSync(file);
  }
  for (const folder of owned.directories) { plain(folder,'directory'); fs.rmdirSync(folder); }
}
function linkShortcut(p,s) {
  if (present(p.shortcut)) return;
  mkdir(path.dirname(p.shortcut));
  const temp = path.join(path.dirname(p.shortcut), product + ' ' + randomUUID() + '.lnk');
  if (process.platform === 'win32') {
    const ps = path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    execFileSync(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',
      "$ErrorActionPreference='Stop'; $ws=New-Object -ComObject WScript.Shell; $s=$ws.CreateShortcut($env:ME_NEW_LINK); $s.TargetPath=$env:ME_START_CMD; $s.WorkingDirectory=[IO.Path]::GetDirectoryName($env:ME_START_CMD); $s.Description=$env:ME_OWNER; $s.WindowStyle=7; $s.Save(); if($ws.CreateShortcut($env:ME_NEW_LINK).TargetPath -ne $env:ME_START_CMD){throw 'Shortcut target differs'}"],
      {env:{...process.env,ME_NEW_LINK:temp,ME_START_CMD:p.launcher,ME_OWNER:s.owner},windowsHide:true,timeout:15000,stdio:'ignore'});
  } else fs.writeFileSync(temp,JSON.stringify({target:p.launcher}),{flag:'wx',mode:0o600});
  try {
    // Publish without replacing a shortcut someone added during installation.
    s.shortcutHash = fileHash(temp); store(p,s);
    fs.linkSync(temp,p.shortcut);
  } finally { fs.rmSync(temp,{force:true}); }
}
function appIsClosed(p) {
  if (process.platform !== 'win32') return true;
  const ps = path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const result = require('node:child_process').spawnSync(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',
    "$ErrorActionPreference='Stop'; try{$g=[IO.File]::Open((Join-Path $env:ME_INSTALL_ROOT 'owner.txt'),'Open','Read','None');$g.Dispose()}catch{exit 11}; " +
    "$prefix=$env:ME_INSTALL_ROOT+[IO.Path]::DirectorySeparatorChar; foreach($p in [Diagnostics.Process]::GetProcessesByName('electron')){try{$exe=$p.MainModule.FileName}catch{continue}; if($exe -and $exe.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)){exit 11}}; exit 0"],
    {env:{...process.env,ME_INSTALL_ROOT:p.root},windowsHide:true,timeout:15000,stdio:'ignore'});
  if (result.status === 11) return false;
  check(result.status === 0,'could-not-check-running-editor'); return true;
}
async function locked(p, action) {
  mkdir(p.base);
  if (process.platform === 'win32') {
    const name = '\\\\.\\pipe\\ModernEditorPrivateInstaller-' + sha(p.root.toLowerCase());
    const lock = net.createServer(socket => socket.destroy());
    await new Promise((resolve,reject) => { lock.once('error',reject); lock.listen(name,resolve); });
    try { return await action(); } finally { await new Promise(resolve => lock.close(resolve)); }
  }
  // The macOS rehearsal uses only a disposable per-test root.
  const lock = path.join(p.base,'.modern-editor-install-operation');
  fs.writeFileSync(lock,'rehearsal',{flag:'wx',mode:0o600});
  try { return await action(); } finally { fs.unlinkSync(lock); }
}
async function install(p,payload,beforeActivation) {
  return locked(p,() => {
    const s = present(p.state) ? validateState(p) : newState(p);
    for (const [key,files] of Object.entries(s.versions)) inspectVersion(path.join(p.root,key),files,key===s.active);
    const {id,files,entries} = payload, dir = path.join(p.root,id);
    check(id === versionId(files), 'invalid-release-identity');
    if (Object.hasOwn(s.versions,id)) check(manifestHash(s.versions[id]) === manifestHash(files),'release-identity-collision');
    if (!Object.hasOwn(s.versions,id)) { s.versions[id] = files; store(p,s); }
    mkdir(dir);
    for (const [rel, item] of Object.entries(entries)) {
      const target = path.join(dir,rel);
      if (present(target)) continue; // Recorded bytes were verified above.
      mkdir(path.dirname(target));
      if (item.bytes) fs.writeFileSync(target,item.bytes,{flag:'wx',mode:0o600});
      else {
        plain(item.file,'file');
        fs.copyFileSync(item.file,target,fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
      }
    }
    inspectVersion(dir,files,true);
    if (beforeActivation) beforeActivation();
    linkShortcut(p,s); s.active = id; store(p,s);
    const retired = Object.entries(s.versions).filter(([key]) => key !== id);
    if (retired.length && appIsClosed(p)) for (const [key,old] of retired) {
      removeVersion(path.join(p.root,key),old); delete s.versions[key]; store(p,s);
    }
    return id;
  });
}
async function uninstall(p) {
  return locked(p,() => {
    const s = validateState(p);
    for (const [id,files] of Object.entries(s.versions)) inspectVersion(path.join(p.root,id),files,id===s.active);
    const active = s.active; s.active = null; store(p,s);
    try { check(appIsClosed(p),'close-the-installed-editor-first'); }
    catch (error) { s.active = active; store(p,s); throw error; }
    for (const [id,files] of Object.entries(s.versions)) removeVersion(path.join(p.root,id),files);
    if (present(p.shortcut)) { check(ownedShortcut(p,s),'foreign-start-menu-shortcut'); fs.unlinkSync(p.shortcut); }
    fs.unlinkSync(p.launcher); fs.unlinkSync(path.join(p.root,'owner.txt')); fs.rmdirSync(p.root); fs.unlinkSync(p.state);
  });
}
module.exports = { sha, fileHash, describe, shippingPayload, locations, install, uninstall, validateState };
