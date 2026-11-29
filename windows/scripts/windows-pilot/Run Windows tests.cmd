@echo off
setlocal EnableExtensions DisableDelayedExpansion
set "ME_KIT=%~dp0"
set "ME_PILOT_MODE=local"
set "ME_PILOT_SHARE="
if /i "%~nx0"=="Run shared folder tests.cmd" set "ME_PILOT_MODE=shared"
echo Modern Editor - Windows pilot
echo Preparing disposable manuscripts. The editor windows and file checks run automatically.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command ^
  "$ErrorActionPreference='Stop'; $id=[Guid]::NewGuid().ToString('N'); $work=Join-Path $env:LOCALAPPDATA ('Modern Editor Pilot\'+$id); $step='create the test folder'; $rc=1; try {" ^
  " [void][IO.Directory]::CreateDirectory($work); $disk=[IO.DriveInfo]::new([IO.Path]::GetPathRoot($work)); if($disk.DriveType -ne 'Fixed' -or $disk.DriveFormat -ne 'NTFS'){throw 'The disposable paper needs a local NTFS drive.'};" ^
  " $env:ME_LOCAL_FILESYSTEM=$disk.DriveFormat; if($env:ME_PILOT_MODE -eq 'shared'){$step='locate a shared folder'; if(!$env:ME_KIT.StartsWith('\\') -and [IO.DriveInfo]::new([IO.Path]::GetPathRoot($env:ME_KIT)).DriveType -ne 'Network'){throw 'Open this kit on a Windows network share or its mapped drive to test shared manuscripts.'}; $env:ME_PILOT_SHARE=$env:ME_KIT};" ^
  " $step='choose the Windows runtime'; $cpu=if($env:PROCESSOR_ARCHITEW6432){$env:PROCESSOR_ARCHITEW6432}else{$env:PROCESSOR_ARCHITECTURE}; $arch=switch($cpu){'ARM64'{'arm64'} 'AMD64'{'x64'} default{throw ('Unsupported processor '+$cpu)}};" ^
  " $m=Get-Content -Raw -LiteralPath (Join-Path $env:ME_KIT 'kit.json') | ConvertFrom-Json; $kit=$m.$arch; $engine=Join-Path $work 'engine'; $pilot=Join-Path $work 'pilot';" ^
  " $step='check the runtime and pilot archives'; $rz=Join-Path $env:ME_KIT $kit.runtime; $pz=Join-Path $env:ME_KIT $kit.pilot; if((Get-FileHash -LiteralPath $rz -Algorithm SHA256).Hash -ne $kit.runtimeSha256 -or (Get-FileHash -LiteralPath $pz -Algorithm SHA256).Hash -ne $kit.pilotSha256){throw 'A kit archive failed its checksum. Copy the complete kit again.'};" ^
  " $step='unpack the checked test files'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory($rz,$engine); [IO.Compression.ZipFile]::ExtractToDirectory($pz,$pilot);" ^
  " $step='run the editor'; $exe=Join-Path $engine 'electron.exe'; $entry=Join-Path $pilot 'run.cjs'; $env:ELECTRON_RUN_AS_NODE='1'; & $exe $entry $exe $work | Out-Host; $rc=$LASTEXITCODE;" ^
  " $receipt=Join-Path $work 'result.json'; if(!(Test-Path -LiteralPath $receipt)){throw 'The test runner exited before writing a result.'}; $outcome=Get-Content -Raw -LiteralPath $receipt | ConvertFrom-Json; if($outcome.status -ne 'PASS'){$rc=1}; Write-Host ('Windows test: '+$outcome.status);" ^
  "} catch { $rc=1; $failure=$_.Exception.Message.Replace($work,'<test folder>').Replace($env:ME_KIT,'<kit>'); Write-Host ('FAIL - '+$step+' - '+$failure); if(Test-Path -LiteralPath $work){@{test='Modern Editor Windows pilot';mode=$env:ME_PILOT_MODE;status='FAIL';failedStep=$step;error=$failure} | ConvertTo-Json | Out-File -Encoding utf8 -LiteralPath (Join-Path $work 'result.json')} };" ^
  "$result=Join-Path $work 'result.json'; if(Test-Path -LiteralPath $result){try{$out=Join-Path $env:ME_KIT 'Results'; [void][IO.Directory]::CreateDirectory($out); $copy=Join-Path $out ('result-'+$id+'.json'); Copy-Item -LiteralPath $result -Destination $copy; Write-Host ('Result: '+$copy)}catch{Write-Host ('Result on the Windows drive: '+$result)}};" ^
  "if($rc -eq 0){foreach($sub in @('engine','pilot','paper data-electron')){$owned=Join-Path $work $sub; if(Test-Path -LiteralPath $owned){try{[IO.Directory]::Delete($owned,$true)}catch{Write-Host ('Test files retained in '+$work)}}}}; exit $rc"
set "ME_EXIT=%ERRORLEVEL%"
echo.
pause
exit /b %ME_EXIT%
