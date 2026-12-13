$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$rootDir = Split-Path -Parent $scriptDir
$srcFile = Join-Path $scriptDir 'ServerPanel.cs'
$outExe = Join-Path $rootDir 'MusicPlayerServerPanel.exe'

$csc = Get-ChildItem "$env:WINDIR\Microsoft.NET\Framework64\v4.*\csc.exe" -ErrorAction SilentlyContinue |
  Sort-Object FullName -Descending |
  Select-Object -First 1 -ExpandProperty FullName

if (-not $csc) {
  throw 'Could not find .NET Framework 4.x csc.exe compiler.'
}

Write-Host "Compiling $srcFile -> $outExe"
& $csc `
  /nologo `
  /target:winexe `
  /optimize+ `
  /platform:anycpu `
  /out:$outExe `
  /reference:System.dll `
  /reference:System.Drawing.dll `
  /reference:System.Windows.Forms.dll `
  /reference:System.Web.Extensions.dll `
  $srcFile

if ($LASTEXITCODE -ne 0) {
  throw "csc.exe failed with exit code $LASTEXITCODE"
}

Write-Host "Built successfully: $outExe"
