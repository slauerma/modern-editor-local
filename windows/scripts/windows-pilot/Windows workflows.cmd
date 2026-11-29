@echo off
setlocal EnableExtensions DisableDelayedExpansion
set "ME_KIT=%~dp0"
set "ME_ACTION="
if /i "%~nx0"=="4 - Run remaining Windows checks.cmd" set "ME_ACTION=checks"
if /i "%~nx0"=="7 - Test MiKTeX compilation.cmd" set "ME_ACTION=miktex"
if /i "%~nx0"=="8 - Test MiKTeX headless.cmd" set "ME_ACTION=miktex-headless"
if /i "%~nx0"=="6 - Finish installer check.cmd" set "ME_ACTION=install-check"
if /i "%~nx0"=="5 - Check installation and TeX.cmd" set "ME_ACTION=install-tex"
if /i "%~nx0"=="Open Modern Editor.cmd" set "ME_ACTION=editor"
if /i "%~nx0"=="Install Modern Editor for me.cmd" set "ME_ACTION=install"
if /i "%~nx0"=="Uninstall Modern Editor for me.cmd" set "ME_ACTION=uninstall"
if not defined ME_ACTION (
  echo Unrecognized launcher filename. Use the named launcher from the kit.
  exit /b 2
)
set "ME_TEX_ARG=%~1"
set "ME_SELECTION=%~2"
if not "%~3"=="" exit /b 2
echo Modern Editor - Windows pilot
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command ^
 "$env:PSModulePath=[IO.Path]::Combine($PSHOME,'Modules');" ^
 "$ErrorActionPreference='Stop'; $kit=$env:ME_KIT; $mode=$env:ME_ACTION; $isMiKTeX=$mode -in @('miktex','miktex-headless'); $isTest=$isMiKTeX -or $mode -in @('checks','install-tex','install-check'); $latex=$env:ME_TEX_ARG; $selectionArgs=@(); $selection=$env:ME_SELECTION; $id=[Guid]::NewGuid().ToString('N'); $base=Join-Path $env:LOCALAPPDATA 'Modern Editor Pilot'; $work=Join-Path $base ('r '+$id.Substring(0,14)); $data=Join-Path $env:LOCALAPPDATA 'Modern Editor Personal'; $receipt=Join-Path $work 'result.json'; $created=$false; $rc=1; $step='verify guest and package'; try {" ^
 "if($selection){if($mode -ne 'miktex-headless' -or $selection -cne 'lua-only' -or !$latex){throw 'For the Lua-only check use the headless launcher, the disposable pdflatex.exe path, and lua-only.'}; $selectionArgs=@('lua-only')}; if($isMiKTeX){Write-Host 'Verifying the Windows editor and runtime...'}; if(Test-Path -LiteralPath $work){throw 'The new run folder already exists.'}; $drive=[IO.DriveInfo]::new([IO.Path]::GetPathRoot($base)); if($drive.DriveType -ne 'Fixed' -or $drive.DriveFormat -ne 'NTFS'){throw 'Use a guest-local NTFS profile.'}; $cpu=if($env:PROCESSOR_ARCHITEW6432){$env:PROCESSOR_ARCHITEW6432}else{$env:PROCESSOR_ARCHITECTURE}; $arch=switch($cpu){'AMD64'{'x64'} 'ARM64'{'arm64'} default{throw 'Requires x64 or Arm64 Windows.'}}; $mf=Join-Path $kit 'windows-builds.json'; if((Get-FileHash -Algorithm SHA256 -LiteralPath $mf).Hash -ne '__MANIFEST_SHA256__'){throw 'Build manifest checksum mismatch.'}; $entry=(Get-Content -LiteralPath $mf -Raw|ConvertFrom-Json).$arch; if(!$entry){throw ('This kit has no '+$arch+' build.')};" ^
 "$rz=Join-Path $kit $entry.runtime; $pz=Join-Path $kit $entry.pilot; if((Get-FileHash -Algorithm SHA256 -LiteralPath $rz).Hash -ne $entry.runtimeSha256 -or (Get-FileHash -Algorithm SHA256 -LiteralPath $pz).Hash -ne $entry.pilotSha256){throw 'Application or runtime checksum mismatch.'}; $expectedTool=if($isMiKTeX){'pdflatex.exe'}else{'latexmk.exe'}; if($latex -and (!([IO.Path]::IsPathRooted($latex)) -or [IO.Path]::GetFileName($latex) -ne $expectedTool -or !(Test-Path -LiteralPath $latex -PathType Leaf))){throw ('Choose the full path to '+$expectedTool+' for this check.')};" ^
 "$step='unpack to guest-local disk'; if($isMiKTeX){Write-Host 'Extracting to a fresh Windows-local test folder...'}; [void][IO.Directory]::CreateDirectory($work); $created=$true; $engine=Join-Path $work 'engine'; $app=Join-Path $work 'app'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory($rz,$engine); [IO.Compression.ZipFile]::ExtractToDirectory($pz,$app); $share=$null; if($kit.StartsWith('\\') -or [IO.DriveInfo]::new([IO.Path]::GetPathRoot($kit)).DriveType -eq 'Network'){$share=$kit};" ^
 "Get-ChildItem Env: | Where-Object {$_.Name -match '^(CODEX|OPENAI|CHATGPT|ELECTRON|NODE_|ME_|MODERN_EDITOR|LD_|DYLD_|SSL_|GIT_|NPM_|AWS_|AZURE_|GOOGLE_|OTEL_|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|RUST_LOG)'} | ForEach-Object {[Environment]::SetEnvironmentVariable($_.Name,$null,'Process')}; $env:ME_ARCHIVE_SHA=$entry.pilotSha256; $env:ME_SHARED_FOLDER=$share; $env:ME_SELECTED_LATEXMK=$latex; $env:ME_PERSONAL_DIR=$data; $env:ELECTRON_RUN_AS_NODE='1'; $exe=Join-Path $engine 'electron.exe'; $step='start editor or run checks'; Push-Location -LiteralPath $work; try{& $exe (Join-Path $app 'windows-workflows.cjs') $mode $exe $work @selectionArgs | Out-Host; $rc=$LASTEXITCODE}finally{Pop-Location}; if($isTest -and !(Test-Path -LiteralPath $receipt)){throw 'No test result was written.'}" ^
 "}catch{Write-Host ('Stopped at '+$step+' - '+$_.Exception.Message); $rc=1; if($isTest -and !(Test-Path -LiteralPath $receipt)){if(!$created){$work=Join-Path $base ('failed '+$id); [void][IO.Directory]::CreateDirectory($work); $receipt=Join-Path $work 'result.json'}; @{status='FAIL';scope=$mode;stage=$step}|ConvertTo-Json|Out-File -Encoding utf8 -LiteralPath $receipt}};" ^
 "if($isTest -and (Test-Path -LiteralPath $receipt)){Write-Host ('Final result: '+(Get-Content -Raw -LiteralPath $receipt|ConvertFrom-Json).status); try{$results=Join-Path $kit 'Results'; [void][IO.Directory]::CreateDirectory($results); $prefix=if($mode -eq 'miktex-headless'){'miktex-headless-'}elseif($isMiKTeX){'miktex-'}elseif($mode -eq 'install-check'){'installer-'}elseif($mode -eq 'install-tex'){'install-tex-'}else{'port-'}; $copy=Join-Path $results ($prefix+$id+'.json'); Copy-Item -LiteralPath $receipt -Destination $copy; Write-Host ('Result: '+$copy)}catch{Write-Host ('Local result: '+$receipt)}}; if($created){foreach($name in @('engine','app')){$owned=Join-Path $work $name; if(Test-Path -LiteralPath $owned){try{[IO.Directory]::Delete($owned,$true)}catch{Write-Host ('Extracted files retained at '+$owned)}}}}; exit $rc"
set "ME_EXIT=%ERRORLEVEL%"
if not "%ME_ACTION%"=="editor" if not "%ME_ACTION%"=="miktex-headless" pause
if "%ME_ACTION%"=="editor" if not "%ME_EXIT%"=="0" pause
exit /b %ME_EXIT%
