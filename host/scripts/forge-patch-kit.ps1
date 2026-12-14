param(
  [Parameter(Mandatory = $true)][string]$TransactionDir,
  [Parameter(Mandatory = $true)][int]$WaitPid,
  [Parameter(Mandatory = $true)][string]$UserData
)

$ErrorActionPreference = 'Stop'
$script:Workspace = $null
$script:ForgeProcess = $null
$script:Applied = $false
$script:Decision = 'rollback'
$script:Remaining = 90

function Get-ForgeProcess {
  # START_FORGE.bat launches Electron with a relative app argument. CommandLine
  # therefore does not reliably contain the absolute workspace path. Detect the
  # actual FORGE/Electron process by following descendants of the launcher PID.
  if (-not $script:ForgeProcess -or -not $script:ForgeProcess.Id) { return @() }
  try {
    $all = @(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop)
    $known = New-Object 'System.Collections.Generic.HashSet[int]'
    [void]$known.Add([int]$script:ForgeProcess.Id)
    $descendants = @{}
    $changed = $true
    while ($changed) {
      $changed = $false
      foreach ($item in $all) {
        $pidValue = [int]$item.ProcessId
        $parentValue = [int]$item.ParentProcessId
        if ($known.Contains($parentValue) -and -not $known.Contains($pidValue)) {
          [void]$known.Add($pidValue)
          $descendants[$pidValue] = $item
          $changed = $true
        }
      }
    }
    return @($descendants.Values | Where-Object { $_.Name -match '^(FORGE|electron)\.exe$' })
  } catch { return @() }
}

function Stop-ForgeWorkspace {
  foreach ($item in (Get-ForgeProcess)) {
    Stop-Process -Id ([int]$item.ProcessId) -Force -ErrorAction SilentlyContinue
  }
  if ($script:ForgeProcess -and $script:ForgeProcess.Id) {
    Stop-Process -Id ([int]$script:ForgeProcess.Id) -Force -ErrorAction SilentlyContinue
  }
}

function Invoke-PatchRunner([string]$Mode) {
  $node = Get-Command 'node.exe' -ErrorAction Stop
  $versionText = (& $node.Source --version 2>&1 | Out-String).Trim()
  if ($versionText -notmatch '^v(\d+)\.(\d+)\.(\d+)') { throw "Could not identify Node.js version: $versionText" }
  $major = [int]$Matches[1]
  if ($major -lt 22) { throw 'FORGE Toolkit requires Node.js 22 or newer.' }
  $runner = Join-Path $script:Workspace 'scripts\forge-patch-runner.mjs'
  if (-not (Test-Path -LiteralPath $runner -PathType Leaf)) { throw 'The shared Patch System transaction runner is missing from this source workspace.' }
  $output = & $node.Source $runner $Mode $TransactionDir $UserData 2>&1
  $exitCode = $LASTEXITCODE
  $text = ($output | ForEach-Object { [string]$_ }) -join "`r`n"
  if ($exitCode -ne 0) { throw "Patch runner $Mode failed: $text" }
  try { return ($text | ConvertFrom-Json -ErrorAction Stop) }
  catch { throw "Patch runner returned an invalid result for $Mode. Output: $text" }
}

function Start-ForgeWorkspace {
  $launcher = Join-Path $script:Workspace 'START_FORGE.bat'
  if (-not (Test-Path -LiteralPath $launcher -PathType Leaf)) {
    throw 'START_FORGE.bat is missing. The patched source cannot be launched for verification.'
  }
  $cmdArguments = '/d /c ""' + $launcher + '""'
  $script:ForgeProcess = Start-Process -FilePath $env:ComSpec -ArgumentList $cmdArguments -WorkingDirectory $script:Workspace -PassThru
  $deadline = (Get-Date).AddMinutes(15)
  while ((Get-Date) -lt $deadline) {
    if ((Get-ForgeProcess).Count -gt 0) { return 'The FORGE source application is running.' }
    if ($script:ForgeProcess.HasExited) {
      throw 'START_FORGE.bat exited before the patched FORGE source application was detected. Check its dependency-install and build output; the patch will be rolled back.'
    }
    Start-Sleep -Milliseconds 700
  }
  throw 'The patched FORGE source application did not start within 15 minutes. The patch will be rolled back.'
}
function Show-PatchDecision([string]$Message) {
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  [System.Windows.Forms.Application]::EnableVisualStyles()
  $form = New-Object System.Windows.Forms.Form
  $form.Text = 'FORGE Toolkit'
  $form.StartPosition = 'CenterScreen'
  $form.Size = New-Object System.Drawing.Size(590, 280)
  $form.MinimumSize = $form.Size
  $form.MaximizeBox = $false
  $form.MinimizeBox = $false
  $form.TopMost = $false
  $form.BackColor = [System.Drawing.Color]::FromArgb(16, 23, 37)
  $form.ForeColor = [System.Drawing.Color]::White

  $heading = New-Object System.Windows.Forms.Label
  $heading.Text = 'FORGE TOOLKIT — UPDATE APPLIED'
  $heading.Font = New-Object System.Drawing.Font('Segoe UI', 14, [System.Drawing.FontStyle]::Bold)
  $heading.ForeColor = [System.Drawing.Color]::FromArgb(100, 205, 255)
  $heading.Location = New-Object System.Drawing.Point(22, 18)
  $heading.Size = New-Object System.Drawing.Size(530, 32)
  $form.Controls.Add($heading)

  $body = New-Object System.Windows.Forms.Label
  $body.Text = $Message
  $body.Font = New-Object System.Drawing.Font('Segoe UI', 9)
  $body.Location = New-Object System.Drawing.Point(24, 60)
  $body.Size = New-Object System.Drawing.Size(530, 58)
  $form.Controls.Add($body)

  $countdown = New-Object System.Windows.Forms.Label
  $countdown.Text = '90 seconds remaining'
  $countdown.Font = New-Object System.Drawing.Font('Segoe UI', 12, [System.Drawing.FontStyle]::Bold)
  $countdown.ForeColor = [System.Drawing.Color]::FromArgb(255, 196, 90)
  $countdown.Location = New-Object System.Drawing.Point(24, 130)
  $countdown.Size = New-Object System.Drawing.Size(530, 28)
  $form.Controls.Add($countdown)

  $keep = New-Object System.Windows.Forms.Button
  $keep.Text = 'KEEP UPDATE'
  $keep.Location = New-Object System.Drawing.Point(295, 184)
  $keep.Size = New-Object System.Drawing.Size(120, 38)
  $keep.FlatStyle = 'Flat'
  $keep.BackColor = [System.Drawing.Color]::FromArgb(35, 145, 105)
  $keep.ForeColor = [System.Drawing.Color]::White
  $keep.Add_Click({ $script:Decision = 'keep'; $form.Close() })
  $form.Controls.Add($keep)

  $rollback = New-Object System.Windows.Forms.Button
  $rollback.Text = 'ROLL BACK TO BACKUP'
  $rollback.Location = New-Object System.Drawing.Point(425, 184)
  $rollback.Size = New-Object System.Drawing.Size(120, 38)
  $rollback.FlatStyle = 'Flat'
  $rollback.BackColor = [System.Drawing.Color]::FromArgb(150, 55, 62)
  $rollback.ForeColor = [System.Drawing.Color]::White
  $rollback.Add_Click({ $script:Decision = 'rollback'; $form.Close() })
  $form.Controls.Add($rollback)

  $timer = New-Object System.Windows.Forms.Timer
  $timer.Interval = 1000
  $timer.Add_Tick({
    $script:Remaining--
    $countdown.Text = "$script:Remaining seconds remaining — timeout rolls back automatically"
    if ($script:Remaining -le 0) { $script:Decision = 'rollback'; $timer.Stop(); $form.Close() }
  }.GetNewClosure())
  $script:Remaining = 90
  $form.Add_FormClosing({ if ($script:Decision -ne 'keep') { $script:Decision = 'rollback' } })
  $timer.Start()
  [void]$form.ShowDialog()
  $timer.Stop(); $timer.Dispose(); $form.Dispose()
}

function Show-Message([string]$Message, [string]$Title = 'FORGE Toolkit', [string]$Icon = 'Information') {
  Add-Type -AssemblyName System.Windows.Forms
  [System.Windows.Forms.MessageBox]::Show($Message, $Title, 'OK', $Icon) | Out-Null
}

try {
  $resolvedTransaction = (Resolve-Path -LiteralPath $TransactionDir).Path
  $manifestPath = Join-Path $resolvedTransaction 'transaction.json'
  $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  if ($manifest.format -ne 'forge-patch-transaction-v2' -or $manifest.version -ne 2 -or $manifest.state -ne 'prepared') {
    throw 'This is not a prepared FORGE Toolkit transaction.'
  }
  $script:Workspace = [IO.Path]::GetFullPath([string]$manifest.workspace)
  if (-not (Test-Path -LiteralPath (Join-Path $script:Workspace 'package.json') -PathType Leaf)) { throw 'The selected workspace is not a FORGE source project.' }
  $runnerPath = Join-Path $script:Workspace 'scripts\forge-patch-runner.mjs'
  if (-not (Test-Path -LiteralPath $runnerPath -PathType Leaf)) { throw 'The Patch System 2.0 runner is missing.' }

  # Do not touch the workspace while the main Electron process is still running.
  try { Wait-Process -Id $WaitPid -Timeout 60 -ErrorAction Stop } catch {
    if (Get-Process -Id $WaitPid -ErrorAction SilentlyContinue) { throw 'FORGE did not close. No source files have been changed.' }
  }

  $applyResult = Invoke-PatchRunner 'apply'
  if (-not $applyResult.ok) { throw 'The patch runner did not confirm successful application.' }
  $script:Applied = $true
  $launchMessage = Start-ForgeWorkspace
  Show-PatchDecision ("Verified $($applyResult.files) changed file(s). $launchMessage Test the application now. Choose Keep Changes to finish; closing this window or waiting 90 seconds rolls back automatically.")

  if ($script:Decision -eq 'keep') {
    $keepResult = Invoke-PatchRunner 'keep'
    if (-not $keepResult.kept) { throw 'Patch runner did not confirm that the patch was kept.' }
    $script:Applied = $false
    Show-Message 'Patch verified and kept. A rollback backup remains available in FORGE application data.'
    exit 0
  }

  Stop-ForgeWorkspace
  $rollbackResult = Invoke-PatchRunner 'rollback'
  if (-not $rollbackResult.ok) { throw 'Patch runner did not confirm successful rollback.' }
  $script:Applied = $false
  $reopenMessage = Start-ForgeWorkspace
  Show-Message ("Patch rolled back and original files verified. $reopenMessage")
  exit 0
}
catch {
  $failure = $_.Exception.Message
  if ($script:Applied) {
    try {
      Stop-ForgeWorkspace
      $rollbackResult = Invoke-PatchRunner 'rollback'
      if (-not $rollbackResult.ok) { throw 'Rollback runner did not confirm success.' }
      $script:Applied = $false
      $failure += "`r`nThe patch was rolled back and original hashes were verified."
    } catch {
      $failure += "`r`nAUTOMATIC ROLLBACK FAILED: $($_.Exception.Message)`r`nDo not edit the selected source folder. Preserve the transaction and backup folders for recovery."
    }
  }
  if ($script:Workspace) {
    try { $reopen = Start-ForgeWorkspace; $failure += "`r`n$reopen" } catch { $failure += "`r`nFORGE could not be reopened: $($_.Exception.Message)" }
  }
  try { Show-Message $failure 'FORGE Toolkit — Error' 'Error' } catch { Write-Error $failure }
  exit 1
}
