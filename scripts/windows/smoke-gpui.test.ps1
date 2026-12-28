$ErrorActionPreference = "Stop"
$failures = @()

function Check([string]$Name, $Expected, $Actual) {
  if ("$Expected" -eq "$Actual") { Write-Host "pass: $Name" } else { $script:failures += "$Name`: expected '$Expected', got '$Actual'" }
}

$scratch = Join-Path ([System.IO.Path]::GetTempPath()) ("ardia-smoke-test-" + [guid]::NewGuid().ToString("N"))
$app = Join-Path $scratch "app"
$out = Join-Path $scratch "out"
New-Item -ItemType Directory -Force -Path $app | Out-Null
try {
  foreach ($case in @(
    @{ File = "readme.txt"; Refusal = "has no Ardia.exe"; TestBuild = "" },
    @{ File = "Ardia.exe"; Refusal = "has no ArdiaApp.dll"; TestBuild = "" },
    @{ File = "ArdiaApp.dll", "Ardia.test-build"; Refusal = "carries an Ardia.test-build marker"; TestBuild = "True" }
  )) {
    foreach ($file in $case.File) { [System.IO.File]::WriteAllText((Join-Path $app $file), "") }
    $message = ""
    try { & (Join-Path $PSScriptRoot "smoke-gpui.ps1") -NoFeatures -App $app -Out $out } catch { $message = $_.Exception.Message }
    $report = Get-Content -LiteralPath (Join-Path $out "content-blocker.json") -Raw | ConvertFrom-Json
    Check "refuses a folder that $($case.Refusal)" $true $message.Contains($case.Refusal)
    Check "reports why: $($case.Refusal)" $message $report.failure
    Check "reports the marker: $($case.Refusal)" $case.TestBuild $report.testBuild
  }

  $open = Join-Path $scratch "open"
  $plain = Join-Path $scratch "plain"
  New-Item -ItemType Directory -Force -Path $open, $plain | Out-Null
  foreach ($file in "Ardia.exe", "ArdiaApp.dll") { [System.IO.File]::WriteAllText((Join-Path $plain $file), "") }
  & icacls.exe $open /grant "*S-1-1-0:(OI)(CI)M" "*S-1-5-32-545:(OI)(CI)M" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "icacls couldn't open '$open' to everyone" }
  $me = [System.Security.Principal.WindowsIdentity]::GetCurrent()
  function Get-OtherWriters([string]$folder) {
    $trusted = $me.User.Value, $me.Owner.Value, "S-1-5-18", "S-1-5-32-544"
    $rules = (Get-Acl -LiteralPath $folder).GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])
    return @($rules | Where-Object {
      "$($_.AccessControlType)" -eq "Allow" -and -not ($_.PropagationFlags -band 2) -and
      $_.IdentityReference.Value -notin $trusted -and ([int]$_.FileSystemRights -band 0x500D0156)
    } | ForEach-Object { $_.IdentityReference.Value } | Sort-Object -Unique) -join " "
  }
  Check "the parent folder lets others write" "S-1-1-0 S-1-5-32-545" (Get-OtherWriters $open)
  $message = ""
  try { & (Join-Path $PSScriptRoot "smoke-gpui.ps1") -NoFeatures -App $plain -Out $open } catch { $message = $_.Exception.Message }
  Check "an empty Ardia.exe doesn't start" $true ($message.Length -gt 0)
  $data = Join-Path $open "scratch-data"
  Check "the data folder is seeded" $true (Test-Path -LiteralPath (Join-Path $data "session.json"))
  $engine = New-Item -ItemType Directory -Path (Join-Path $data "Chromium")
  foreach ($folder in $data, $engine.FullName) {
    Check "nobody else can write in $(Split-Path -Leaf $folder)" "" (Get-OtherWriters $folder)
    Check "$(Split-Path -Leaf $folder) belongs to this user" $true ((Get-Acl -LiteralPath $folder).GetOwner([System.Security.Principal.SecurityIdentifier]).Value -in $me.User.Value, $me.Owner.Value)
  }
} finally {
  Remove-Item -LiteralPath $scratch -Recurse -Force -ErrorAction SilentlyContinue
}

if ($failures.Count) {
  $failures | ForEach-Object { Write-Host "::error::$_" }
  exit 1
}
Write-Host "Windows smoke setup checks passed."
