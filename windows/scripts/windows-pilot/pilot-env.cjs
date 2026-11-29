// Only the dedicated guest profile survives from one phase to the next. The
// editor launches the default browser through Windows' normal URL association.
const fs = require('node:fs');
const path = require('node:path');

function phaseEnvironment(work, mode, phase, loopbackUrl) {
  if (!['loopback', 'hosted'].includes(mode) || !['review', 'chat', 'verify'].includes(phase) ||
      !path.isAbsolute(work) || (mode === 'hosted' && process.platform !== 'win32')) throw new Error('Invalid pilot environment.');
  if (mode === 'loopback' && (typeof loopbackUrl !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1$/.test(loopbackUrl) ||
      Number(new URL(loopbackUrl).port) < 1)) throw new Error('Invalid pilot loopback address.');
  const env = editorEnvironment(work);
  if (mode === 'hosted') checkHostedConfig(env.CODEX_HOME);
  fs.mkdirSync(env.CODEX_HOME, { recursive: true, mode: 0o700 });
  env.ME_LIVE_PHASE = phase; env.ME_LIVE_MODE = mode; env.ME_LIVE_WORK = work;
  if (mode === 'loopback') {
    env.ME_LIVE_LOOPBACK_URL = loopbackUrl;
    env.NO_PROXY = '127.0.0.1,localhost';
    env.HTTP_PROXY = env.HTTPS_PROXY = 'http://127.0.0.1:1';
  }
  return env;
}

function editorEnvironment(work) {
  if (!path.isAbsolute(work)) throw new Error('Use an absolute editor profile path.');
  const env = minimalEnvironment(work, process.platform, process.env);
  for (const directory of [env.HOME, env.TEMP, env.APPDATA, env.LOCALAPPDATA, env.XDG_CACHE_HOME, env.XDG_CONFIG_HOME, env.XDG_DATA_HOME]) {
    if (directory) fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  }
  // The production editor initializes runtime storage before Codex creates its home.
  env.MODERN_EDITOR_RUNTIME_DIR = path.join(work, 'runtime');
  env.CODEX_HOME = path.join(env.MODERN_EDITOR_RUNTIME_DIR, 'codex-home');
  env.CODEX_SQLITE_HOME = env.CODEX_HOME;
  return env;
}

function personalEnvironment(work) {
  const env = editorEnvironment(work);
  checkHostedConfig(env.CODEX_HOME);
  return env;
}

function checkHostedConfig(codex) {
  const file = path.join(codex, 'config.toml');
  let stat;
  try { stat = fs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
  if (!stat.isFile() || stat.size > 262144 || /modern_editor_loopback|localhost|127\.0\.0\.1|model_provider|base_url/i.test(fs.readFileSync(file, 'utf8'))) {
    throw new Error('The hosted pilot found a provider override in its dedicated Codex home.');
  }
}

function minimalEnvironment(work, platform, inherited) {
  const api = platform === 'win32' ? path.win32 : path.posix;
  const profile = api.join(work, 'profile'), temp = api.join(work, 'temporary');
  const env = { HOME: profile, TEMP: temp, TMP: temp, TMPDIR: temp };
  if (platform !== 'win32') return { ...env, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8',
    XDG_CONFIG_HOME: api.join(profile, 'config'), XDG_CACHE_HOME: api.join(profile, 'cache'), XDG_DATA_HOME: api.join(profile, 'data') };
  // Node treats Windows environment keys case-insensitively. Copy only the
  // OS paths that the native CLI, Chromium and ShellExecuteEx may need.
  for (const name of ['SystemRoot', 'SystemDrive', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432',
    'CommonProgramFiles', 'CommonProgramFiles(x86)', 'CommonProgramW6432', 'PROCESSOR_ARCHITECTURE', 'PROCESSOR_ARCHITEW6432', 'NUMBER_OF_PROCESSORS', 'OS']) {
    const matches = Object.keys(inherited).filter(key => key.toUpperCase() === name.toUpperCase());
    if (matches.length > 1) throw new Error('Ambiguous Windows system environment.');
    if (matches.length) env[name] = inherited[matches[0]];
  }
  const root = env.SystemRoot;
  if (!root || !/^[a-z]:\\[^;]+$/i.test(root)) throw new Error('The Windows system directory is unavailable.');
  const system = api.join(root, 'System32');
  Object.assign(env, { WINDIR: root, ComSpec: api.join(system, 'cmd.exe'), PATHEXT: '.COM;.EXE;.BAT;.CMD',
    PATH: [system, root, api.join(system, 'Wbem'), api.join(system, 'WindowsPowerShell', 'v1.0')].join(';'),
    USERPROFILE: profile, APPDATA: api.join(profile, 'AppData', 'Roaming'), LOCALAPPDATA: api.join(profile, 'AppData', 'Local'),
    HOMEDRIVE: api.parse(profile).root.slice(0, -1), HOMEPATH: profile.slice(api.parse(profile).root.length - 1) });
  return env;
}
module.exports = { phaseEnvironment, minimalEnvironment, personalEnvironment, checkHostedConfig };
