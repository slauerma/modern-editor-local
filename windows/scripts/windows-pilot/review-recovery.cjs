// Create one disposable paper using the actual project store, corrupt only its
// review sidecar, then drive the explicit recovery flow in the shipping window.
'use strict';
const fs = require('node:fs'), path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { minimalEnvironment } = require('./pilot-env.cjs');
const { read, write, hash } = require('./live-data.cjs');
const check = (value, code) => { if (!value) throw Object.assign(new Error(code), {check:code}); };
const original = 'The saved manuscript.\n', revised = 'The revised manuscript.\n', note = 'Check the earlier wording.';
const damaged = Buffer.from([0x7b,0x62,0x00,0xff,0x21]);
function files(work) {
  const paper = path.join(work,'manuscript','paper.tex'), state = path.join(path.dirname(paper),'.modern-editor','documents',hash('paper.tex'));
  const recovery = path.join(state,'recovery');
  return {paper,state,recovery,session:path.join(recovery,'session.json'),sidecar:path.join(state,'review.json'),
    marker:path.join(state,'document.json'),copy:path.join(work,'separate source copy.tex')};
}
async function seed(work) {
  const f=files(work), {ProjectService} = require('./dist/pilot-backend.cjs');
  fs.mkdirSync(path.dirname(f.paper)); fs.writeFileSync(f.paper,original,{flag:'wx'});
  const writer=new ProjectService(path.join(work,'seed-runtime')), p=await writer.open(f.paper);
  const first={id:'wording',title:'Revise wording',explanation:'Retain the revision.',original:'saved',replacement:'revised',
    appliedText:'revised',decision:'applied',from:4,to:11,replyDraft:note,
    messages:[{role:'user',text:'Retain the discussion.',createdAt:'2026-11-28T00:00:00Z'}]};
  const second={id:'remaining',title:'Check the manuscript',explanation:'Keep this open.',original:'manuscript',replacement:null,
    decision:'open',from:12,to:22};
  await writer.save({projectId:p.id,text:revised,review:{...p.review,activeId:'remaining',comments:[first,second]}});
  check(fs.readFileSync(f.paper,'utf8')===revised,'seed-save-failed');
  const session=read(f.session);
  check(session.review.comments[0].replyDraft===note && session.review.comments[0].decision==='applied','seed-review-failed');
  fs.writeFileSync(f.sidecar,damaged);
  return {sourceSha256:hash(revised),damagedSha256:hash(damaged),reviewSha256:hash(JSON.stringify(session.review)),
    sessionSha256:hash(fs.readFileSync(f.session))};
}
async function main() {
  const [engine,work]=process.argv.slice(2);
  check([engine,work].every(p=>typeof p==='string' && path.isAbsolute(p)),'absolute-paths-required');
  if(!fs.existsSync(work))fs.mkdirSync(work,{mode:0o700});
  check(fs.lstatSync(work).isDirectory() && !fs.readdirSync(work).length,'fresh-output-required');
  const id=randomUUID(), result=path.join(work,'result.json'), report={test:'Explicit recovery of a damaged paper review',
    runId:id,platform:process.platform,architecture:process.arch,status:'INCOMPLETE',started:new Date().toISOString(),stage:'seed'};
  write(result,report);
  try {
    check(['darwin','win32'].includes(process.platform) && read(path.join(__dirname,'package.json')).main==='review-recovery-main.cjs','wrong-package');
    Object.assign(report,await seed(work)); report.stage='native-ui'; write(result,report);
    const env=minimalEnvironment(work,process.platform,process.env);
    for(const dir of [env.HOME,env.TEMP,env.APPDATA,env.LOCALAPPDATA].filter(Boolean))fs.mkdirSync(dir,{recursive:true});
    Object.assign(env,{MODERN_EDITOR_RUNTIME_DIR:path.join(work,'runtime'), ME_REVIEW_RECOVERY_WORK:work, ME_REVIEW_RECOVERY_ID:id,
      CODEX_HOME:path.join(work,'unused-codex-home'), CODEX_SQLITE_HOME:path.join(work,'unused-codex-home'),
      HTTP_PROXY:'http://127.0.0.1:1', HTTPS_PROXY:'http://127.0.0.1:1', ALL_PROXY:'http://127.0.0.1:1', NO_PROXY:''});
    const child=spawn(engine,[__dirname],{cwd:work,env,stdio:'ignore',detached:process.platform!=='win32'});
    let timedOut=false;
    const timer=setTimeout(()=>{
      timedOut=true;if(!child.pid)return;
      if(process.platform==='win32')execFile(path.join(env.SystemRoot,'System32','taskkill.exe'),['/PID',String(child.pid),'/T','/F'],
        {windowsHide:true,timeout:10000},e=>{if(e && child.exitCode===null)child.kill();});
      else try{process.kill(-child.pid,'SIGKILL');}catch{/* exited during watchdog cleanup */}
    },90000);
    let code;
    try {code=await new Promise((res,rej)=>{child.once('error',rej);child.once('close',res);});} finally {clearTimeout(timer);}
    check(!timedOut,'ui-watchdog');
    const r=read(path.join(work,'native.json'));
    if(r.failure && /^[a-z0-9-]{1,90}$/.test(r.failure))check(false,r.failure);
    check(code===0 && r.pid===child.pid && r.runId===id && r.normalQuit && r.sourceOnlyExport && r.explicitRestore &&
      r.reviewAndNotesReopened && r.archivedDamageVerified,'native-evidence-incomplete');
    const f=files(work);
    check(hash(fs.readFileSync(f.paper))===report.sourceSha256 && hash(fs.readFileSync(f.copy))===report.sourceSha256 &&
      hash(fs.readFileSync(f.session))===report.sessionSha256,'original-or-export-changed');
    Object.assign(report,{sourceOnlyExport:true,explicitRestore:true,reviewAndNotesReopened:true,archivedDamageVerified:true,normalQuit:true,
      stage:'complete',status:process.platform==='win32'?'PASS':'MAC_REHEARSAL_PASS'});
  } catch(e){report.status='FAIL';report.failure=e.check || report.stage+'-failed';process.exitCode=1;}
  finally {report.finished=new Date().toISOString();write(result,report);console.log(report.status);}
}
module.exports={files,check,note,revised,damaged};
if(require.main===module)main().catch(e=>{console.error(e.check || 'Unable to create the recovery test run.');process.exitCode=1;});
