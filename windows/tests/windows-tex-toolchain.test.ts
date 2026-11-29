import test from 'node:test';
import assert from 'node:assert/strict';
import { isMiKTeX, kpseRootsArgument, miktexProfilePaths, miktexSupportDirectories, resolveWindowsCompiler, systemFontDirectories, texLookup, texUtility, windowsLatexmk, windowsTexEnvironment } from '../src/main/tex-toolchain.ts';
import { registeredMiKTeX } from '../src/main/windows-tex-registry.ts';
import { parseSyncTexSource } from '../src/main/pdf-navigation.ts';
import { chooseRegisteredTex, findRegisteredTex } from '../scripts/windows-pilot/tex-discovery.ts';

test('registered TeX diagnosis checks only fixed local TeX layouts and recognizes a complete custom distribution', async () => {
  const root = 'D:\\Writing Tools\\TeX', bin = root + '\\bin\\windows', miktex = 'C:\\Programs\\MiKTeX\\miktex\\bin\\x64';
  const present = new Set([root + '\\tlpkg\\texlive.tlpdb', ...['latexmk','pdflatex','bibtex','kpsewhich','synctex']
    .map(tool => bin + '\\' + tool + '.exe'), miktex + '\\initexmf.exe'].map(f => f.toLowerCase()));
  const paths = ['"'+bin+'";'+bin.toLowerCase()+';'+miktex, 'C:\\unrelated;relative\\bin\\windows;\\\\Mac\\share\\bin\\windows;' +
    'Z:\\remote\\bin\\windows;D:\\thing\\..\\bin\\windows;%UNRESOLVED%\\bin\\windows;C:\\Path:bad\\bin\\windows'];
  const visited: string[] = [];
  const file = async (p:string) => { visited.push(p); return present.has(p.toLowerCase()); };
  const results = await findRegisteredTex(paths,['C:\\','D:\\'],file);
  assert.deepEqual(results.texLive, [{ file:bin+'\\latexmk.exe',complete:true }]);
  assert.equal(results.miktexBins.length,1);
  assert(Object.values(results.miktexBins[0]).every(value => !value));
  assert.equal(results.recognizedPerlOnPath,false);
  assert(visited.every(f => f.startsWith(root + '\\') || f.startsWith(miktex + '\\')));
  present.delete((bin+'\\synctex.exe').toLowerCase());
  assert.equal((await findRegisteredTex([bin],['D:\\'],file)).texLive[0].complete,false);
  present.delete((root+'\\tlpkg\\texlive.tlpdb').toLowerCase());
  assert.deepEqual((await findRegisteredTex([bin],['D:\\'],file)).texLive,[]);
});

test('MiKTeX inventory keeps partial installations distinct and checks a registered Perl directory separately', async () => {
  const first = 'C:\\Program Files\\MiKTeX\\miktex\\bin\\x64', second = 'D:\\Apps\\MiKTeX\\miktex\\bin';
  const unmarkedLayout = 'D:\\Unused\\miktex\\bin', perl = 'D:\\Strawberry\\perl\\bin';
  const files = new Set([first+'\\initexmf.exe',first+'\\pdflatex.exe',first+'\\bibtex.exe',
    second+'\\initexmf.exe',second+'\\latexmk.exe',second+'\\synctex.exe',perl+'\\perl.exe',unmarkedLayout+'\\latexmk.exe']);
  const visited: string[] = [];
  const paths = [first+';'+second+';'+first.toUpperCase()+';'+unmarkedLayout+';'+perl+';Z:\\network\\perl\\bin'];
  const result = await findRegisteredTex(paths,['C:\\','D:\\'],async file => { visited.push(file); return files.has(file); });
  assert.deepEqual(result.miktexBins, [
    {latexmk:false,pdflatex:true,bibtex:true,kpsewhich:false,synctex:false,xelatex:false,lualatex:false,perl:false},
    {latexmk:true,pdflatex:false,bibtex:false,kpsewhich:false,synctex:true,xelatex:false,lualatex:false,perl:false}
  ]);
  assert.equal(result.recognizedPerlOnPath,true);
  assert.equal(visited.filter(f => f === first+'\\initexmf.exe').length,1);
  assert.deepEqual(visited.filter(f => f.startsWith(unmarkedLayout)),[unmarkedLayout+'\\initexmf.exe']);
  assert(!visited.some(f => f.startsWith('Z:')));
});

test('only one complete registered installation and explicit acceptance select a TeX executable', async () => {
  const one = { file:'D:\\Custom\\bin\\windows\\latexmk.exe', complete:true };
  const two = { file:'C:\\Other\\bin\\windows\\latexmk.exe', complete:true };
  const noPrompt = async () => { throw new Error('unexpected prompt'); };
  for (const [tools,offer] of [[[],true], [[one,two],true], [[{ ...one,complete:false }],true], [[one],false]] as const)
    assert.deepEqual(await chooseRegisteredTex([...tools],offer,noPrompt),{ decision:'not-offered',selected:undefined });
  for (const decision of ['accepted','declined','timed-out','prompt-unavailable'] as const) {
    assert.deepEqual(await chooseRegisteredTex([one],true,async file => { assert.equal(file,one.file); return decision; }),
      { decision, selected:decision === 'accepted' ? one.file : undefined });
  }
});

test('Windows detects the newest installed TeX Live edition independently of user PATH', () => {
  const env = { SystemRoot: 'D:\\Windows', PATH: 'C:\\unrelated' };
  const editions = (dir: string) => {
    assert.equal(dir,'D:\\texlive'); return ['2024','latest','2026','2025','9999-malformed'];
  };
  const wanted = 'D:\\texlive\\2025\\bin\\windows\\latexmk.exe';
  assert.equal(windowsLatexmk(env,editions,file => file === wanted),wanted);
  assert.equal(windowsLatexmk(env,() => [],() => false,2026),'D:\\texlive\\2026\\bin\\windows\\latexmk.exe');
});

test('MiKTeX chooses one registered fixed-drive native engine and preserves explicit Windows TeX Live choices', () => {
  const bin = 'C:\\Program Files\\MiKTeX\\miktex\\bin\\x64', other = 'D:\\Programs\\MiKTeX\\miktex\\bin';
  const engine = bin + '\\pdflatex.exe', checked: string[] = [];
  const exists = (file: string) => { checked.push(file); return true; };
  assert.equal(registeredMiKTeX(['Z:\\Network\\miktex\\bin;' + bin + ';' + bin.toUpperCase()], ['C:\\'], exists), engine);
  assert.deepEqual(checked, [bin + '\\initexmf.exe', engine]);
  assert.equal(registeredMiKTeX([bin + ';' + other], ['C:\\', 'D:\\'], exists), null);
  assert.equal(registeredMiKTeX([bin], ['C:\\'], file => file === engine), null);
  const old = 'C:\\texlive\\2025\\bin\\windows\\latexmk.exe', custom = 'C:\\My Tools\\latexmk.exe', env = { SystemRoot: 'C:\\Windows' };
  assert.equal(resolveWindowsCompiler(old, engine, env, () => false), engine);
  assert.equal(resolveWindowsCompiler(old, engine, env, () => true), old);
  assert.equal(resolveWindowsCompiler(custom, engine, env, () => false), custom);
  assert.equal(resolveWindowsCompiler(old.replace('C:', 'D:'), engine, env, () => false), old.replace('C:', 'D:'));
  assert.equal(resolveWindowsCompiler(bin + '\\latexmk.exe', engine, env), engine);
  assert.equal(isMiKTeX(engine, 'win32'), true);
  assert.equal(isMiKTeX(old, 'win32'), false);
  assert.deepEqual(texLookup(engine, 'article.cls', 'win32'), {
    file: bin + '\\findtexmf.exe', args: ['--miktex-disable-installer', '--miktex-disable-maintenance', 'article.cls']
  });
  assert.throws(() => texLookup(engine, '--must-exist', 'win32'), /Invalid/);
});

test('both the discovered binary and a selected Portable tree use editor-owned writable MiKTeX roots', () => {
  const home = 'C:\\Editor fixture\\private', foreign = 'C:\\swp55\\TCITeX';
  const inherited = { SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\Writer', MIKTEX_USERROOTS: foreign,
    MIKTEX_PDFTEX_MPM_AUTOINSTALL: 't', OPENAI_API_KEY: 'unused', TEXINPUTS: foreign };
  for (const packages of ['C:\\Program Files\\MiKTeX', 'D:\\Prepared Portable\\texmfs\\install']) {
    const engine = packages + '\\miktex\\bin\\x64\\pdflatex.exe';
    const env = windowsTexEnvironment(engine, home, home, inherited, miktexProfilePaths);
    assert.equal(env.MIKTEX_USERROOTS, packages);
    for (const key of ['USERDATA','USERCONFIG','USERINSTALL','COMMONDATA','COMMONCONFIG','COMMONINSTALL','COMMONSTARTUPFILE','USERSTARTUPFILE'])
      assert(env['MIKTEX_' + key]?.startsWith(home + '\\'));
    assert.equal(env.MIKTEX_COMMONSTARTUPFILE, env.MIKTEX_USERSTARTUPFILE);
    for (const key of ['HOME','APPDATA','USERPROFILE','LOCALAPPDATA']) assert.equal(env[key], home);
    assert.equal(env.MIKTEX_PDFTEX_MPM_AUTOINSTALL, 'f');
    assert.equal(env.MIKTEX_BIBTEX_CORE_ALLOWUNSAFEOUTPUTFILES, 'false');
    assert.equal(env.MIKTEX_PDFLATEX_CORE_SHELLCOMMANDMODE, 'Forbidden');
    const dirs = miktexSupportDirectories(env);
    assert(dirs.includes(packages + '\\tex') && dirs.includes(packages + '\\bibtex'));
    assert(!dirs.includes(packages) && !dirs.includes(foreign));
    assert.equal(env.TEXINPUTS, undefined);
    assert.equal(env.OPENAI_API_KEY, undefined);
  }
  assert.equal(inherited.MIKTEX_USERROOTS, foreign);
  assert.throws(() => miktexProfilePaths('\\\\Mac\\share\\miktex\\bin\\x64\\pdflatex.exe', home));
});

test('explicit Windows TeX tree with spaces supplies every sibling, root separator and isolated process path', () => {
  const bin = 'D:\\Local Programs\\TeX Live\\bin\\windows';
  const tool = bin + '\\latexmk.exe', home = 'C:\\Paper Tests\\profile', temporary = 'C:\\Paper Tests\\tmp';
  const inherited = { SystemRoot:'C:\\Windows', PATH:'C:\\unrelated', TEXINPUTS:'private', PERL5OPT:'private',
    SYNCTEX_VIEWER:'private', SYNCTEX_EDITOR:'private', USERPROFILE:'private', CODEX_HOME:'private' };
  const env = windowsTexEnvironment(tool,home,temporary,inherited);
  assert.deepEqual(env.PATH?.split(';'),[bin,'C:\\Windows\\System32','C:\\Windows']);
  assert.equal(env.ComSpec,'C:\\Windows\\System32\\cmd.exe');
  assert.equal(env.USERPROFILE,home); assert.equal(env.TMP,temporary); assert.equal(env.TEMP,temporary);
  for (const key of ['TEXINPUTS','PERL5OPT','SYNCTEX_VIEWER','SYNCTEX_EDITOR','CODEX_HOME']) assert.equal(env[key],undefined);
  for (const toolName of ['kpsewhich','pdflatex','xelatex','lualatex','synctex'] as const)
    assert.equal(texUtility(tool,toolName,'win32'),bin + '\\' + toolName + '.exe');
  assert.equal(kpseRootsArgument('win32'),'-expand-path=$TEXMFDIST;$TEXMFLOCAL;$TEXMFSYSVAR;$TEXMFSYSCONFIG');
  assert.equal(texUtility('/Library/TeX/texbin/latexmk','synctex','darwin'),'/Library/TeX/texbin/synctex');
  assert.deepEqual(systemFontDirectories('win32',inherited),['C:\\Windows\\Fonts']);
  assert.deepEqual(parseSyncTexSource('SyncTeX result begin\r\nInput:D:/Paper Tests/é/main.tex\r\nLine:18\r\nColumn:-1\r\n'),
    {input:'D:/Paper Tests/é/main.tex',line:18});
});
