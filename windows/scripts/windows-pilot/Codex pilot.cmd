@echo off
setlocal EnableExtensions DisableDelayedExpansion
set "ME_KIT=%~dp0"
set "ME_ACTION=offline"
if /i "%~nx0"=="2 - Run signed-in pilot.cmd" set "ME_ACTION=hosted"
if /i "%~nx0"=="Run shared folder tests.cmd" set "ME_ACTION=shared"
echo Modern Editor - Windows Arm64 Codex text pilot
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command ^
 "$ErrorActionPreference='Stop'; $id=[Guid]::NewGuid().ToString('N'); $mode=$env:ME_ACTION; $kitDir=$env:ME_KIT; $work=Join-Path $env:LOCALAPPDATA ('Modern Editor Pilot\'+[char]0x03B1+' '+$id.Substring(0,14)); $step='prepare local Windows NTFS folder'; $rc=1; try {" ^
 "if(Test-Path -LiteralPath $work){throw 'Choose a new run.'}; [void][IO.Directory]::CreateDirectory($work); $disk=[IO.DriveInfo]::new([IO.Path]::GetPathRoot($work)); if($disk.DriveType -ne 'Fixed' -or $disk.DriveFormat -ne 'NTFS'){throw 'A guest-local NTFS drive is required.'};" ^
 "$step='select Arm64 runtime'; $cpu=if($env:PROCESSOR_ARCHITEW6432){$env:PROCESSOR_ARCHITEW6432}else{$env:PROCESSOR_ARCHITECTURE}; if($cpu -ne 'ARM64'){throw 'This pilot requires native Windows Arm64.'};" ^
 "$manifest=Get-Content -Raw -LiteralPath (Join-Path $kitDir 'kit.json') | ConvertFrom-Json; $kit=$manifest.arm64; $engine=Join-Path $work 'engine'; $pilot=Join-Path $work 'pilot'; $step='verify both archive hashes'; $rz=Join-Path $kitDir $kit.runtime; $pz=Join-Path $kitDir $kit.pilot; if((Get-FileHash -LiteralPath $rz -Algorithm SHA256).Hash -ne $kit.runtimeSha256 -or (Get-FileHash -LiteralPath $pz -Algorithm SHA256).Hash -ne $kit.pilotSha256){throw 'Checksum mismatch. Copy the complete kit again.'};" ^
 "$step='unpack checked archives'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory($rz,$engine); [IO.Compression.ZipFile]::ExtractToDirectory($pz,$pilot);" ^
 "Get-ChildItem Env: | Where-Object {$_.Name -match '^(CODEX|OPENAI|CHATGPT|ELECTRON|NODE_|ME_|MODERN_EDITOR|LD_|DYLD_|SSL_|GIT_|NPM_|AWS_|AZURE_|GOOGLE_|OTEL_|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|RUST_LOG)'} | ForEach-Object {[Environment]::SetEnvironmentVariable($_.Name,$null,'Process')};" ^
 "$env:ME_LOCAL_FILESYSTEM='NTFS'; $env:ME_ARCHIVE_SHA=$kit.pilotSha256; $env:ELECTRON_RUN_AS_NODE='1'; $exe=Join-Path $engine 'electron.exe'; $step='run '+$mode+' checks'; Push-Location -LiteralPath $work; try { if($mode -eq 'shared'){if(!$kitDir.StartsWith('\\') -and [IO.DriveInfo]::new([IO.Path]::GetPathRoot($kitDir)).DriveType -ne 'Network'){throw 'For this optional test open the kit on the shared drive.'}; $env:ME_PILOT_MODE='shared'; $env:ME_PILOT_SHARE=$kitDir; & $exe (Join-Path $pilot 'run.cjs') $exe $work | Out-Host}else{& $exe (Join-Path $pilot 'codex-kit.cjs') $exe $work $mode | Out-Host}; $rc=$LASTEXITCODE }finally{Pop-Location};" ^
 "$receipt=Join-Path $work 'result.json'; if(!(Test-Path -LiteralPath $receipt)){throw 'No result was written.'}; $outcome=Get-Content -Raw -LiteralPath $receipt | ConvertFrom-Json; $expect=if($mode -eq 'offline'){'LOOPBACK_PASS'}else{'PASS'}; if($outcome.status -ne $expect){$rc=1}; Write-Host ($mode+' result: '+$outcome.status);" ^
 "}catch{$rc=1; Write-Host ('Stopped at '+$step+' - '+$_.Exception.Message); $receipt=Join-Path $work 'result.json'; if((Test-Path -LiteralPath $work) -and !(Test-Path -LiteralPath $receipt)){@{status='FAIL';mode=$mode;failedStage=$step}|ConvertTo-Json|Out-File -Encoding utf8 -LiteralPath $receipt}};" ^
 "$result=Join-Path $work 'result.json'; if(Test-Path -LiteralPath $result){try{$out=Join-Path $kitDir 'Results'; [void][IO.Directory]::CreateDirectory($out); $copy=Join-Path $out ($mode+'-'+$id+'.json'); Copy-Item -LiteralPath $result -Destination $copy; Write-Host ('Return this file: '+$copy)}catch{Write-Host ('Return this guest-local file: '+$result)}}; Write-Host ('Private run folder: '+$work);" ^
 "foreach($sub in @('engine','pilot')){$p=Join-Path $work $sub; if(Test-Path -LiteralPath $p){try{[IO.Directory]::Delete($p,$true)}catch{Write-Host 'Extracted runtime retained in private run folder.'}}}; exit $rc"
set "ME_EXIT=%ERRORLEVEL%"
echo.
pause
exit /b %ME_EXIT%
