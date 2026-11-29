# Set up Modern Codex Editor 1.9.0 on Windows

## 1. Get the Windows source

Download the source ZIP or clone the repository. Use a writable local Windows folder. Inside the extracted or cloned repository, open the `windows` folder in **Command Prompt**. Its `package.json` and `package-lock.json` belong to the Windows fork. [Modern Codex Editor on GitHub](https://github.com/slauerma/modern-editor-local)

## 2. Choose Node.js and MiKTeX

Install Node.js 24 with npm for the architecture of your Windows installation. Use ARM64 on Windows on Arm, including Parallels on Apple silicon, or x64 on Intel and AMD PCs. [Node.js downloads](https://nodejs.org/en/download)

MiKTeX supplies the compiler for local PDFs. You can use an existing installation or a complete MiKTeX Portable tree on a local drive. The Windows compiler uses the packages in the selected tree and disables automatic package installation while compiling. For a new installation, follow the [MiKTeX setup instructions](https://miktex.org/howto/install-miktex).

## 3. Configure Codex if you want AI review

After launching the editor, go to **File → Settings**, keep **Editor-managed CLI**, and choose **Sign in for ME…**. Complete the account sign-in in your browser. Review and Side Chat use your account and send the material included in the request. Editing, saving, compiling and reading prepared comments work offline after setup.

The fork pins Codex CLI 0.170.0 through npm. The terminal command `npm run codex:version` checks the managed binary. `npm run codex:login` signs in to the source application’s Codex store. A source launch uses its own application data under `%APPDATA%\Modern Codex Editor`; the editor shows the actual storage location in Settings. [Privacy and storage](../PRIVACY.md)

## 4. Install, build and launch

Run each command from `windows` and continue after it succeeds.

```bat
npm ci --ignore-scripts
npm rebuild esbuild
node node_modules/electron/install.js
npm run build
npm start
```

The first three commands need internet access for the locked packages and Electron runtime. Include optional dependencies so npm can install the native Windows Codex and build tools. The Electron installer uses the checksums in the pinned package. The build copies the supplied native storage and process helpers into `dist`. Both ARM64 and x64 helpers and their C sources are included.

## Windows pilot

In **File → Settings → LaTeX compiler**, use **Choose…** to select `pdflatex.exe` from your MiKTeX installation’s `miktex\bin` directory or its architecture subdirectory. Choose **Save settings**. Under **Actions → Compile & layout → LaTeX engine**, select the engine required by your manuscript. The editor prepares a private format on first use.

Choose **Try the working sample** or open a copy of a paper with its local bibliography, styles and figures. Press **Ctrl+B** to compile and **Ctrl+S** to save an edit. For questions about one paper, open that paper’s **Codex Side Chat**. [User guide](USER_GUIDE.md)

The Parallels Arm64 pilot used pdfLaTeX with an ordinary BibTeX bibliography and compiled a Beamer deck with a bitmap. Beamer slides require the Beamer packages, and Changes PDF markup uses `ulem`. LuaLaTeX was tested with Latin Modern and requires its OpenType fonts, `luaotfload`, `lualibs`, `lua-alt-getopt`, `lua-uni-algos` and `unicode-data` in the selected installation. **Build details** reports the stage and missing input if a build fails.

MiKTeX 25.4 on Arm64 can fail while creating a fresh XeLaTeX format. A paper that requires XeTeX should use its established XeLaTeX build workflow. The direct MiKTeX compiler supports one ordinary BibTeX bibliography. Biber, separate bibliographies per chapter, generated indices and glossaries need another build workflow. Windows TeX Live and a clean Intel/AMD Windows installation remain unverified. Windows TeX processes run with the file access of your Windows account. Compile source you trust.

## Launch again or update

Run `npm start` from `windows` to reopen the built editor. To update, quit the editor, update the source and repeat the install and build commands in that folder. Keep manuscripts, dependencies such as figures, and their adjacent `.modern-editor` folders together. If you previously used a portable pilot kit, it keeps settings and sign-in under its separate `%LOCALAPPDATA%\Modern Editor Personal` profile. Select your compiler and sign in for the source build on its first use. [FAQ and recovery](FAQ.md)
