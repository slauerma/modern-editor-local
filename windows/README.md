# Modern Codex Editor for Windows

Modern Codex Editor 1.9.0 edits LaTeX source, builds and displays PDFs, and offers Codex Review and Side Chat. This folder contains the Windows fork. The main macOS application lives at the repository root. Windows has its own source, dependency lockfile, tests and build. Port changes from the main application into this folder as needed.

## Run from source

Use Windows 11 with Node.js 24 and npm. For PDF compilation, install MiKTeX with the packages your papers use. Open **Command Prompt** in the repository’s `windows` folder and run these commands in order.

```bat
npm ci --ignore-scripts
npm rebuild esbuild
node node_modules/electron/install.js
npm run build
npm start
```

On later launches, run `npm start` from the same folder. Choose **Try the working sample** to practice editing and saving. Select your MiKTeX `pdflatex.exe` under **File → Settings → LaTeX compiler** and press **Ctrl+B** to compile. For live Review and Side Chat, choose **Sign in for ME…** in Settings. The editor uses its pinned Codex CLI. [Setup and troubleshooting](docs/SETUP.md)

Windows 11 Arm64 under Parallels has been tested with MiKTeX for pdfLaTeX and ordinary BibTeX, Beamer, and LuaLaTeX with Latin Modern. Fresh XeLaTeX format generation can fail with MiKTeX 25.4 on Arm64. The fork includes x64 helpers, but a clean Intel/AMD Windows trial remains outstanding.

[User guide](docs/USER_GUIDE.md) · [FAQ](docs/FAQ.md) · [Privacy and local storage](PRIVACY.md) · [Developer tests](TESTING.md)

The source and original documentation use the [MIT license](LICENSE). Modern Codex Editor builds on [Kevin Bryan’s original ModernEditor](https://github.com/kevincure/ModernEditor) and the [Modern-Editor-w-Import browser port](https://github.com/slauerma/Modern-Editor-w-Import). See the [third-party notices](THIRD_PARTY_NOTICES.md) for additional licenses and attribution.
