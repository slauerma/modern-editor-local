const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { sha, fileHash, describe, shippingPayload, locations, install, uninstall, validateState } = require('./install-layout.cjs');
const { minimalEnvironment } = require('./pilot-env.cjs');
const { write } = require('./live-data.cjs');

const check = (ok, code) => { if (!ok) throw Object.assign(new Error(code), {check:code}); };
function fixture(tag) {
  const entries = {};
  const contents = {'engine/electron.exe':'simulated runtime '+tag,'app/package.json':JSON.stringify({name:'modern-codex-editor',version:tag,main:'dist/main.cjs'}),
    'app/dist/main.cjs':'// disposable previous-version fixture '+tag};
  for (const [name,text] of Object.entries(contents)) { const bytes = Buffer.from(text); entries[name] = {bytes, hash:sha(bytes)}; }
  return describe(entries);
}
async function refused(action, reason) {
  try { await action(); } catch(e) { if (e.check === reason) return; throw e; }
  check(false,'expected-refusal-did-not-occur');
}
// Observe the production shortcut through its own top-level window. Its process
// comes from enumeration, so retain a live .NET process handle before posting Close.
const windowCheck = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$state = [ordered]@{ shortcutStarted=$false; matchedWindow=$false; welcomeSeen=$false;
  guiPid=$null; processHandleRetained=$false; closeRequested=$false; processExited=$false;
  exitCode=$null; guardReleased=$false; windowPresentAtTimeout=$null; closeAlertAtTimeout=$null }
function Record { [IO.File]::WriteAllText($env:ME_WINDOW_RECEIPT,($state | ConvertTo-Json -Compress)) }
Record
$scope = [Windows.Automation.TreeScope]::Descendants
$name = [Windows.Automation.AutomationElement]::NameProperty
$welcome = [Windows.Automation.PropertyCondition]::new($name,'Try the working sample')
Start-Process -FilePath $env:ME_EXPECTED_LINK
$state.shortcutStarted=$true
Record
$gui = $null
$deadline = [DateTime]::UtcNow.AddSeconds(60)
while (!$gui -and [DateTime]::UtcNow -lt $deadline) {
  foreach ($candidate in [Diagnostics.Process]::GetProcessesByName('electron')) {
    try {
      if ($candidate.MainModule.FileName -ne $env:ME_EXPECTED_EXE -or $candidate.MainWindowHandle -eq 0 -or
          $candidate.MainWindowTitle -notlike '*Modern*Editor*') {continue}
      if (!$state.matchedWindow) {$state.matchedWindow=$true; Record}
      $window = [Windows.Automation.AutomationElement]::FromHandle($candidate.MainWindowHandle)
      if (!$window.FindFirst($scope,$welcome)) {continue}
    } catch {continue}
    $state.welcomeSeen=$true
    $state.guiPid=$candidate.Id
    Record
    try {
      if ($candidate.Handle -eq [IntPtr]::Zero) {exit 24}
      $gui=$candidate
      $state.processHandleRetained=$true
      Record
    } catch {exit 24}
    break
  }
  if (!$gui) {Start-Sleep -Milliseconds 200}
}
if (!$gui) {exit 22}
if (!$gui.CloseMainWindow()) {exit 21}
$state.closeRequested=$true
Record
if (!$gui.WaitForExit(15000)) {
  $gui.Refresh()
  $state.windowPresentAtTimeout=($gui.MainWindowHandle -ne 0)
  if ($state.windowPresentAtTimeout) {
    try {
      $window = [Windows.Automation.AutomationElement]::FromHandle($gui.MainWindowHandle)
      $items = $window.FindAll($scope,[Windows.Automation.Condition]::TrueCondition)
      $state.closeAlertAtTimeout=$false
      foreach ($item in $items) {
        if ($item.Current.Name -like 'The window stayed open because closing could not finish*' -or
            $item.Current.Name -like 'Finish the current close or cleanup operation*') {$state.closeAlertAtTimeout=$true; break}
      }
    } catch {$state.closeAlertAtTimeout=$null}
  }
  Record
  exit 25
}
$state.processExited=$true
Record
try {
  $value=$gui.ExitCode
  if ($null -eq $value) {exit 26}
  $state.exitCode=[int]$value
} catch {exit 26}
Record
if ($state.exitCode -ne 0) {exit 27}
$deadline=[DateTime]::UtcNow.AddSeconds(10)
while ([DateTime]::UtcNow -lt $deadline) {
  try {
    $guard=[IO.File]::Open($env:ME_EXPECTED_GUARD,'Open','Read','None')
    $guard.Dispose()
    $state.guardReleased=$true
    Record
    exit 0
  } catch [IO.IOException] {Start-Sleep -Milliseconds 100}
}
exit 23
`;

// If a test stage fails, stop only processes whose executable is in this
// disposable version. Verify that its processes and install lock are gone
// before the caller restores the old profile or proceeds to uninstall.
const releaseFailedFixture = String.raw`
$ErrorActionPreference='Stop'
$deadline=[DateTime]::UtcNow.AddSeconds(15)
do {
  $owned=0
  foreach ($p in [Diagnostics.Process]::GetProcessesByName('electron')) {
    try {
      if ($p.MainModule.FileName -ne $env:ME_EXPECTED_EXE) {continue}
      $handle=$p.Handle
      if ($p.HasExited) {continue}
      $owned++
      $p.Kill()
    } catch {continue}
  }
  if ($owned -eq 0) {
    try {
      $guard=[IO.File]::Open($env:ME_EXPECTED_GUARD,'Open','Read','None')
      $guard.Dispose()
      exit 0
    } catch [IO.IOException] {}
  }
  Start-Sleep -Milliseconds 200
} while ([DateTime]::UtcNow -lt $deadline)
exit 1
`;

function installedWindow(p, version, work) {
  const env = minimalEnvironment(work,'win32',process.env);
  for (const name of ['HOME','TEMP','APPDATA','LOCALAPPDATA']) fs.mkdirSync(env[name],{recursive:true});
  Object.assign(env,{ME_EXPECTED_LINK:p.shortcut, ME_EXPECTED_GUARD:path.join(p.root,'owner.txt'),
    ME_EXPECTED_EXE:path.join(p.root,version,'engine','electron.exe'), ME_WINDOW_RECEIPT:path.join(work,'observations.json'),
    NODE_OPTIONS:'--require=unavailable-installer-synthetic-canary.cjs', ME_LIVE_MODE:'invalid-disposable-canary'});
  function powershell(script, timeout) {
    return spawnSync(path.join(env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
      ['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{env,cwd:work,timeout,windowsHide:true,stdio:'ignore'});
  }
  const run = powershell(windowCheck,95000);
  let observations = {};
  try { observations=JSON.parse(fs.readFileSync(env.ME_WINDOW_RECEIPT,'utf8').replace(/^\uFEFF/,'')); } catch { /* Setup or host timeout can precede the first observation. */ }
  const success = run.status===0 && observations.welcomeSeen && observations.closeRequested &&
    observations.processExited && observations.exitCode===0 && observations.guardReleased;
  const clean = success || powershell(releaseFailedFixture,20000).status===0;
  const failures = {21:'window-close-request-declined',22:'installed-welcome-control-unseen',23:'installed-launcher-still-open',
    24:'could-not-retain-gui-handle',25:'gui-exit-timeout',26:'gui-exit-code-unavailable',27:'gui-exit-nonzero'};
  const failure = success ? null : failures[run.status] ||
    (run.error?.code==='ETIMEDOUT' ? 'installed-launch-test-timeout' : 'installed-shortcut-launch-unverified');
  return { ...observations, failure, fixtureReleased:clean,
    profileStayedInInstallBase:!fs.existsSync(path.join(env.LOCALAPPDATA,'Modern Editor Personal')) };
}

async function acceptance(engine, work) {
  check(path.isAbsolute(engine) && path.isAbsolute(work) && ['win32','darwin'].includes(process.platform),'invalid-test-arguments');
  fs.mkdirSync(work,{recursive:true}); check(fs.readdirSync(work).length===0,'fresh-test-folder-required');
  const guest = process.platform === 'win32', p = locations(path.join(work,'user'),path.join(work,'private-start-menu'));
  const report = {test:'Per-user install, update, and uninstall',platform:process.platform,status:'INCOMPLETE',runId:randomUUID(),
    started:new Date().toISOString(),previousVersion:'synthetic',newVersion:guest?'verified-production-package':'synthetic',checks:{}};
  const result = path.join(work,'result.json'), mark = name => { report.checks[name] = true; write(result,report); };
  const stage = name => { report.stage = name; write(result,report); };
  stage('verify-installation-payload');
  try {
    const old = fixture('1.0.0'), next = guest ? shippingPayload(engine,__dirname) : fixture('1.1.0');
    stage('prepare-disposable-profile');
    if (guest) await require('./dist/pilot-backend.cjs').prepareRuntimeStorage({directory:p.profile,isolated:true});
    const papers = path.join(work,'Documents','manuscript.tex'), settings = path.join(p.profile,'tool-settings.json');
    const history = path.join(p.profile,'help-chats',sha('synthetic-paper-owner')+'.json');
    const credential = path.join(p.profile,'codex-home','installer-private-canary.json');
    const manuscript='A disposable manuscript.';
    const saved = new Map([[papers,manuscript],[settings,JSON.stringify({codexSource:'managed',codexPath:'previous-managed-location',
      latexmkPath:'C:\\texlive\\2026\\bin\\windows\\latexmk.exe',codexModel:null})],
      [history,JSON.stringify({version:1,owner:'synthetic-paper-owner',turns:[{id:randomUUID(),createdAt:new Date().toISOString(),
        message:'Which draft is this?',context:'Disposable paper',labels:[],images:[],status:'complete',reply:'The installer fixture.',sourceHash:sha(manuscript)}]})],
      [credential,'SYNTHETIC-'+randomUUID()]]);
    for (const [file,bytes] of saved) { fs.mkdirSync(path.dirname(file),{recursive:true}); fs.writeFileSync(file,bytes,{flag:'wx',mode:0o600}); }
    function preserved() { return [...saved].every(([file,bytes])=>fileHash(file)===sha(bytes)); }
    stage('check-existing-directory-and-shortcut');
    fs.mkdirSync(p.root,{recursive:true}); const foreign=path.join(p.root,'foreign.txt');
    fs.writeFileSync(foreign,'foreign',{flag:'wx'}); await refused(()=>install(p,old),'foreign-install-folder-or-shortcut');
    check(fs.readFileSync(foreign,'utf8')==='foreign','foreign-file-changed'); fs.unlinkSync(foreign); fs.rmdirSync(p.root); mark('refusedForeignInstallRoot');
    fs.mkdirSync(path.dirname(p.shortcut),{recursive:true});fs.writeFileSync(p.shortcut,'foreign shortcut',{flag:'wx'});
    await refused(()=>install(p,old),'foreign-install-folder-or-shortcut');
    check(fs.readFileSync(p.shortcut,'utf8')==='foreign shortcut','foreign-shortcut-changed');fs.unlinkSync(p.shortcut);mark('refusedForeignShortcut');
    stage('install-previous-version');
    await install(p,old); const oldState=validateState(p);
    check(oldState.active===old.id && fileHash(p.shortcut)===oldState.shortcutHash && preserved(),'previous-install-failed'); mark('previousVersionInstalled');
    stage('interrupt-update');
    await refused(()=>install(p,next,()=>{throw Object.assign(new Error('interrupt'),{check:'simulated-update-interruption'});}),
      'simulated-update-interruption');
    check(validateState(p).active===old.id && fileHash(path.join(p.root,old.id,'app','dist','main.cjs'))===old.files['app/dist/main.cjs'] && preserved(),
      'interruption-changed-active-release'); mark('interruptionKeptPreviousReleaseActive');
    stage('complete-update');
    const id=await install(p,next), state=validateState(p), active=path.join(p.root,id);
    check(id!==old.id && state.active===id && Object.keys(state.versions).length===1 && !fs.existsSync(path.join(p.root,old.id)) &&
      JSON.parse(fs.readFileSync(path.join(active,'app','package.json'))).main==='dist/main.cjs' &&
      fileHash(p.shortcut)===oldState.shortcutHash && preserved(),'update-did-not-retain-profile');
    mark('updateActivatedVerifiedFiles'); mark('stableShortcutAndProfile'); report.verifiedInstalledFiles=Object.keys(next.files).length;
    check(!Object.values(next.files).includes(sha(saved.get(credential))),'private-data-in-installed-files'); mark('credentialCanaryExcluded');
    const launchFailures = [];
    if (guest) {
      report.windows = {};
      function recordWindow(label, directory) {
        stage(label);
        const observed = installedWindow(p,id,path.join(work,directory));
        report.windows[label] = observed;
        write(result,report);
        check(observed.fixtureReleased,'installed-fixture-still-in-use');
        if (observed.failure) launchFailures.push({stage:label,failure:observed.failure});
        if (!observed.profileStayedInInstallBase) launchFailures.push({stage:label,failure:'profile-written-outside-installation-base'});
        return !observed.failure && observed.profileStayedInInstallBase;
      }
      // Exercise fresh storage and the existing upgrade profile independently.
      // Never move a profile still held by its test process.
      const personal = path.dirname(p.profile), previous = path.join(work,'prior-profile');
      fs.renameSync(personal,previous);
      check(!fs.existsSync(personal),'fresh-profile-already-exists');
      const fresh = 'open-start-menu-with-fresh-profile';
      recordWindow(fresh,'first-start');
      let ready;
      try { ready=JSON.parse(fs.readFileSync(path.join(p.profile,'.storage-ready.json'),'utf8')); } catch {}
      if (ready?.schemaVersion===1 && ready.migratedFrom===null) mark('firstLaunchInitializedNewProfile');
      else launchFailures.push({stage:fresh,failure:'first-launch-storage-unverified'});
      if (fs.existsSync(personal)) fs.renameSync(personal,path.join(work,'first-profile'));
      fs.renameSync(previous,personal);
      if (recordWindow('open-start-menu-after-upgrade','upgrade-start')) mark('productionWelcomeSeenAndClosed');
      check(preserved(),'installed-launch-changed-user-files');
    }
    stage('verify-uninstall-ownership');
    const ownerFile=path.join(p.root,'owner.txt'), owner=fs.readFileSync(ownerFile);
    fs.writeFileSync(ownerFile,randomUUID()); await refused(()=>uninstall(p),'foreign-install-folder'); fs.writeFileSync(ownerFile,owner);mark('refusedMismatchedOwnershipRecord');
    // File injection and modification are simulated only in the disposable installation.
    const unknown=path.join(active,'app','foreign-notes.tex'); fs.writeFileSync(unknown,'unowned',{flag:'wx'});
    await refused(()=>uninstall(p),'unknown-or-changed-version-content');
    check(fs.readFileSync(unknown,'utf8')==='unowned' && validateState(p).active===id,'refusal-changed-install');
    fs.unlinkSync(unknown); mark('uninstallRefusedUnknownContents');
    const known=path.join(active,'app','package.json'), approved=fs.readFileSync(known);
    fs.appendFileSync(known,'changed'); await refused(()=>uninstall(p),'unknown-or-changed-version-content'); fs.writeFileSync(known,approved);
    mark('uninstallRefusedChangedFile');
    stage('uninstall');
    await uninstall(p);
    check(!fs.existsSync(p.root) && !fs.existsSync(p.state) && !fs.existsSync(p.shortcut) && preserved(),'uninstall-changed-user-data');
    mark('uninstallRemovedOnlyOwnedFiles'); mark('settingsHistoryAndManuscriptPreserved');
    if (launchFailures.length) {
      report.status='FAIL'; report.launchFailures=launchFailures; Object.assign(report, launchFailures[0]);
    } else { report.status=guest?'INSTALL_PASS':'MAC_REHEARSAL_PASS'; report.stage='complete'; }
  } catch(e) {
    report.status='FAIL';report.failure=e.check || (typeof e.code==='string' && /^[A-Z0-9_]+$/.test(e.code)?e.code:'installer-check-failed');
  }
  report.finished=new Date().toISOString(); write(result,report); console.log(report.status);
  return report.status!=='FAIL';
}
async function main(args) {
  if (args[0]!=='--install' && args[0]!=='--uninstall') return acceptance(...args);
  check(process.platform==='win32' && process.env.LOCALAPPDATA && process.env.APPDATA,'requires-windows-user-profile');
  const p=locations(process.env.LOCALAPPDATA,path.join(process.env.APPDATA,'Microsoft','Windows','Start Menu','Programs'));
  if (args[0]==='--install') {
    check(args.length===2 && path.isAbsolute(args[1]),'verified-package-required');
    await install(p,shippingPayload(args[1],__dirname));
    console.log('Installed. Open Modern Editor Pilot from Start.');
  } else {
    check(args.length===1,'uninstall-takes-no-path'); await uninstall(p);
    console.log('Uninstalled. Manuscripts, editor settings and history were preserved.');
  }
  return true;
}
if (require.main===module) main(process.argv.slice(2)).then(ok=>{process.exitCode=ok?0:1;},error=>{
  console.error('Installer stopped: '+(error.check || error.code || 'installation-incomplete')); process.exitCode=1;
});
