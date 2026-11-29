import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ReviewRecovery } from '../src/main/review-recovery.ts';
import { ProjectService } from '../src/main/project-service.ts';
import { digest } from '../src/main/files.ts';

async function fixture(t: TestContext) {
  const root = path.resolve('.test-runs', 'review-recovery-' + randomUUID());
  await fs.mkdir(root, { recursive: true });
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root,'paper.tex'), cache = path.join(root,'cache');
  const disk = '\uFEFFThe saved manuscript.\r\n', draft = 'The revised manuscript.\n';
  await fs.writeFile(file,disk);
  const service = new ProjectService(cache), p = await service.open(file);
  const accepted = { id:'fix', title:'Revise wording', explanation:'Recorded change.', original:'saved', replacement:'revised',
    decision:'applied', appliedText:'revised', from:4, to:11, replyDraft:'Review later.',
    messages:[{role:'user',text:'Keep the discussion.',createdAt:'2026-11-28T00:00:00Z'}] };
  await service.persist({projectId:p.id, text:draft, review:{...p.review,comments:[accepted],activeId:'fix'}} as any);
  const state = await service.stateDirectory(p.id), sidecar = path.join(state,'review.json');
  const session = path.join(state,'recovery','session.json'), saved = await fs.readFile(session);
  const damaged = Buffer.from([0x7b,0x62,0x00,0xff,0x21]);
  await fs.writeFile(sidecar,damaged);
  return {file,cache,disk,draft,sidecar,session,saved,damaged,store:new ReviewRecovery()};
}

test('only explicit confirmation restores the complete matching review and preserves the actual damaged bytes', async t => {
  const f = await fixture(t);
  await assert.rejects(new ProjectService(f.cache).open(f.file),/Recover source/);
  const {offer} = await f.store.offer(f.file);
  assert(offer?.unsavedDraft && offer.comments===1 && offer.applied===1 && offer.notes===1);
  assert.deepEqual(await fs.readFile(f.sidecar),f.damaged);
  await assert.rejects(f.store.confirm(randomUUID()),/Inspect recovery again/);
  const savedAt = await f.store.confirm(offer.id);
  assert.deepEqual(await fs.readFile(savedAt),f.damaged);
  assert.deepEqual(await fs.readFile(f.session),f.saved);
  assert.deepEqual(JSON.parse(await fs.readFile(f.sidecar,'utf8')), JSON.parse(f.saved.toString()).review);
  const reopened = await new ProjectService(f.cache).open(f.file);
  assert(reopened.recovered); assert.equal(reopened.text,f.draft); assert.equal(reopened.review.activeId,'fix');
  assert.equal(reopened.review.comments[0].appliedText,'revised');
  assert.equal(reopened.review.comments[0].messages[0].text,'Keep the discussion.');
  assert.equal(reopened.review.comments[0].replyDraft,'Review later.');
  assert.equal(await fs.readFile(f.file,'utf8'),f.disk);
  await assert.rejects(f.store.confirm(offer.id),/Inspect recovery again/);
});

test('review restoration refuses a changed disk, stale record, foreign owner and disagreement between active records', async t => {
  const f=await fixture(t), active=JSON.parse(f.saved.toString());
  const {offer} = await f.store.offer(f.file); assert(offer);
  await fs.writeFile(f.file,'Changed elsewhere.\n');
  await assert.rejects(f.store.confirm(offer.id),/different manuscript bytes/);
  assert(!((await f.store.offer(f.file)).offer));
  await fs.writeFile(f.file,f.disk);
  const {offer:again}=await f.store.offer(f.file); assert(again);
  await fs.writeFile(f.session,JSON.stringify({...active,revision:active.revision+1}));
  await assert.rejects(f.store.confirm(again.id),/changed/);
  await fs.writeFile(f.session,JSON.stringify({...active,review:{...active.review,rootFile:'other.tex'}}));
  assert(!((await f.store.offer(f.file)).offer));
  await fs.writeFile(f.session,f.saved);
  const journal=path.join(path.dirname(f.session),'save.json');
  await fs.writeFile(journal,JSON.stringify({...active,text:'Another draft.',review:{...active.review,sourceHash:digest('Another draft.')}}));
  assert.match((await f.store.offer(f.file)).notice!,/different versions/);
  assert.deepEqual(await fs.readFile(f.sidecar),f.damaged);
});

test('a sole matching interrupted Save can supply a complete review, while uncertain Windows staging blocks restoration', async t => {
  const f=await fixture(t), active=JSON.parse(f.saved.toString());
  const journal=path.join(path.dirname(f.session),'save.json'), stage=path.join(path.dirname(f.session),'win-save-unresolved');
  const editedBytes='\uFEFF'+f.draft.replaceAll('\n','\r\n');
  await fs.unlink(f.session); await fs.writeFile(f.file,editedBytes);
  await fs.writeFile(journal,JSON.stringify({...active,targetDiskHash:digest(editedBytes)}));
  await fs.mkdir(stage);
  assert.match((await f.store.offer(f.file)).notice!,/replacement files/); await fs.rmdir(stage);
  const {offer}=await f.store.offer(f.file); assert(offer && !offer.unsavedDraft);
  const savedAt=await f.store.confirm(offer.id);
  assert.deepEqual(await fs.readFile(savedAt),f.damaged);
  assert.equal(await fs.readFile(f.file,'utf8'),editedBytes);
  const reopened=await new ProjectService(f.cache).open(f.file); assert.equal(reopened.review.comments[0].decision,'applied');
});

test('interruption with a missing sidecar blocks normal open and offers the same explicit restore on restart', async t => {
  const f=await fixture(t);
  const {offer}=await f.store.offer(f.file); assert(offer);
  // On both platforms the damaged file is moved inside this unique archive
  // before exclusive publication. Stop exactly at the following identity read.
  const actual=fs.lstat.bind(fs);
  let fault=true;
  const wrapped=t.mock.method(fs,'lstat',async (...args:Parameters<typeof fs.lstat>)=>{
    if (fault && String(args[0]).endsWith(path.sep+'damaged-review.json') &&
        await actual(f.sidecar).then(()=>false,()=>true)) {
      fault=false; throw new Error('Fixture interruption at moved review');
    }
    return actual(...args);
  });
  await assert.rejects(f.store.confirm(offer.id),/interrupted/); wrapped.mock.restore();
  assert.equal(fault,false); await assert.rejects(fs.lstat(f.sidecar),{code:'ENOENT'});
  await assert.rejects(new ProjectService(f.cache).open(f.file),/review restoration was interrupted/);
  const next=new ReviewRecovery(), resumed=await next.offer(f.file);
  assert(resumed.offer && resumed.offer.unsavedDraft && resumed.notice?.includes('resumes'));
  const archive=await next.confirm(resumed.offer.id);
  assert.deepEqual(await fs.readFile(archive),f.damaged);
  assert.deepEqual(await fs.readFile(f.session),f.saved);
  const restored=await new ProjectService(f.cache).open(f.file); assert.equal(restored.review.comments[0].replyDraft,'Review later.');
  await assert.rejects(fs.lstat(path.join(path.dirname(f.session),'review-restore.pending.json')),{code:'ENOENT'});
});

test('a competing review during an interrupted restoration stays intact and ordinary Open reports the mismatch', async t=>{
  const f=await fixture(t), {offer}=await f.store.offer(f.file); assert(offer);
  const actual=fs.lstat.bind(fs);
  const competitor=Buffer.from(JSON.stringify({...JSON.parse(f.saved.toString()).review,comments:[]}));
  let injected=false;
  const wrapped=t.mock.method(fs,'lstat',async (...args:Parameters<typeof fs.lstat>)=>{
    if (!injected && String(args[0]).endsWith(path.sep+'damaged-review.json') &&
        await actual(f.sidecar).then(()=>false,()=>true)) {
      injected=true; await fs.writeFile(f.sidecar,competitor,{flag:'wx'});
    }
    return actual(...args);
  });
  await assert.rejects(f.store.confirm(offer.id),/displaced review/); wrapped.mock.restore(); assert(injected);
  assert.deepEqual(await fs.readFile(f.sidecar),competitor);
  assert.match((await new ReviewRecovery().offer(f.file)).notice!,/Another review/);
  await assert.rejects(new ProjectService(f.cache).open(f.file),/different review or paper/);
  const token=JSON.parse(await fs.readFile(path.join(path.dirname(f.session),'review-restore.pending.json'),'utf8'));
  assert.deepEqual(await fs.readFile(path.join(path.dirname(f.session),token.archive,'damaged-review.json')),f.damaged);
});
