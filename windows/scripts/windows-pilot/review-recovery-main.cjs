'use strict';
const fs = require('node:fs'), path = require('node:path');
const { app, ipcMain, dialog, shell } = require('electron');
const { setTimeout: delay } = require('node:timers/promises');
const { read, write, hash } = require('./live-data.cjs');
const { files, check, note, revised, damaged } = require('./review-recovery.cjs');
const work=process.env.ME_REVIEW_RECOVERY_WORK, id=process.env.ME_REVIEW_RECOVERY_ID;
check(work && path.isAbsolute(work) && process.env.MODERN_EDITOR_RUNTIME_DIR===path.join(work,'runtime'),'use-test-launcher');
const outer=read(path.join(work,'result.json')), f=files(work);
check(outer.runId===id && outer.stage==='native-ui','unexpected-guest-run');
const output=path.join(work,'native.json'), r={runId:id,pid:process.pid,stage:'startup',normalQuit:false};
let failed=false, ending=false, didResume=false, attempted=false, offered, armed=false, restored, reopened;
const step=s=>{r.stage=s;write(output,r);};
function fail(code){if(!failed){failed=true;r.failure=code;write(output,r);app.exit(1);}}
const register=ipcMain.handle.bind(ipcMain);
ipcMain.handle=(channel,handler)=>{
  if(channel==='setup:models')return register(channel,()=>[]);
  if(/^codex:(?:review|reply|chat|feedback|preamble|build-help|changes-plan|arrange-changes|changes-visual)/.test(channel) ||
    ['setup:sign-in','setup:check','usage:limits','build:compile'].includes(channel))return register(channel,()=>fail('unexpected-external-operation'));
  if(!['project:resume','project:open','source:recover','source:restore-review'].includes(channel))return register(channel,handler);
  return register(channel,async(...args)=>{
    if(channel==='source:restore-review')check(armed && offered && args[1]===offered.id,'unrequested-review-change');
    let value;
    try {value=await handler(...args);}
    catch(e) {
      if(channel==='project:open' && r.stage==='open-damaged-review' && /Recover source/.test(e.message))attempted=true;
      else fail(channel.replace(':','-')+'-failed');
      throw e;
    }
    if(channel==='project:resume'){check(!value,'nonempty-runtime');didResume=true;}
    if(channel==='source:recover')offered=value.reviewOffer;
    if(channel==='source:restore-review')restored=value;
    if(channel==='project:open')reopened=value;
    return value;
  });
};
dialog.showErrorBox=()=>fail('editor-error-dialog');
shell.openExternal=async()=>fail('unexpected-external-operation');
dialog.showOpenDialog=async(...args)=>{
  const title=args.at(-1)?.title;
  if(r.stage==='inspect' && /Recover a paper/.test(title))return {canceled:false,filePaths:[f.marker]};
  check(title==='Open a LaTeX or text document' && ['open-damaged-review','open-restored-paper'].includes(r.stage),'unexpected-file-picker');
  return {canceled:false,filePaths:[f.paper]};
};
dialog.showSaveDialog=async(...args)=>{
  check(r.stage==='export-source-only' && args.at(-1)?.title==='Export source to a new file','unexpected-export');
  return {canceled:false,filePath:f.copy};
};
async function until(probe){
  const end=Date.now()+15000;
  while(!failed && Date.now()<end){if(await probe())return;await delay(60);}
  check(false,r.stage+'-timeout');
}
async function drive(win){
  const js=s=>win.webContents.executeJavaScript(s);
  const click=label=>until(()=>js(`(label=>{const b=[...document.querySelectorAll('button')].find(x=>
    x.textContent.trim()===label && !x.disabled && !x.closest('[inert]') && x.getClientRects().length);
    if (b) b.click(); return !!b;})(`+JSON.stringify(label)+')'));
  await js(fs.readFileSync(path.join(__dirname,'read-editor.js'),'utf8'));
  await until(()=>didResume);
  step('open-damaged-review'); win.webContents.send('menu:command','open');
  await until(async()=>attempted && await js("document.querySelector('.welcome [role=alert]')?.textContent.includes('Recover source')"));
  step('inspect'); await click('Actions ▾'); await click('Recover source…');
  await until(async()=>offered && await js("document.querySelector('.source-recovery')?.innerText.includes('only the selected source text')"));
  check(offered.comments===2 && offered.applied===1 && offered.notes===1 && !offered.unsavedDraft,'wrong-reviewed-record');
  check(fs.readFileSync(f.sidecar).equals(damaged),'inspection-changed-review');
  step('export-source-only'); await click('Export selected source…');
  await until(()=>fs.existsSync(f.copy) && fs.readFileSync(f.copy,'utf8')===revised);
  check(fs.readFileSync(f.sidecar).equals(damaged) && !fs.existsSync(path.join(work,'.modern-editor')),'export-changed-review');
  r.sourceOnlyExport=true;
  step('explicit-review-restore'); armed=true; await click('Restore verified review');
  await until(async()=>restored && await js("document.querySelector('.welcome [role=status]')?.textContent.includes('Open the original paper')"));
  check(path.dirname(path.dirname(restored))===f.recovery && fs.readFileSync(restored).equals(damaged),'damaged-review-not-archived');
  check(hash(JSON.stringify(read(f.sidecar)))===outer.reviewSha256 && hash(fs.readFileSync(f.session))===outer.sessionSha256 &&
    hash(fs.readFileSync(f.paper))===outer.sourceSha256,'restore-did-not-preserve-records');
  r.archivedDamageVerified=true; r.explicitRestore=true;
  step('open-restored-paper');win.webContents.send('menu:command','open');
  await until(async()=>reopened?.path===f.paper && await js('window.pilotSource()')===revised);
  const [first,second]=reopened.review.comments;
  check(first.id==='wording' && first.decision==='applied' && first.appliedText==='revised' && first.replyDraft===note &&
    first.messages[0]?.text==='Retain the discussion.' && second.id==='remaining' && second.decision==='open','reopened-review-mismatch');
  await until(()=>js("document.querySelector('footer')?.textContent.includes('1 open · 1 applied')"));
  r.reviewAndNotesReopened=true; ending=true; step('normal-quit');
  app.once('will-quit',()=>{r.normalQuit=true;write(output,r);});app.quit();
}
if(process.platform==='darwin'){app.once('ready',()=>app.setActivationPolicy('prohibited'));app.focus=()=>{};}
app.once('browser-window-created',(_e,win)=>{
  if(process.platform==='darwin'){win.setFocusable(false);win.hide();win.show=()=>{};win.focus=()=>{};win.webContents.setBackgroundThrottling(false);}
  win.webContents.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,done)=>{done({cancel:true});fail('unexpected-network-request');});
  win.webContents.once('render-process-gone',()=>{if(!ending)fail('renderer-exited');});
  win.webContents.once('did-finish-load',()=>drive(win).catch(e=>fail(e.check || r.stage+'-failed')));
});
try{step('startup');require('./dist/main.cjs');}catch{fail('startup-failed');}
