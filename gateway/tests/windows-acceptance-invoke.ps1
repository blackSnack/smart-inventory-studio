# Windows CI only. No real credentials or production targets.
param(
  [string]$InstallDirectory,[string]$DataDirectory,[string]$GatewayUrl,
  [string]$CaCertificate,[string]$CaSha256,[string]$ReportPath,
  [int]$ApiVersion,[string]$Mode,[string]$Target,[string]$LabelPath=''
)
$ErrorActionPreference='Stop'
# Emulate the typed interactive review response, not Gateway/API behavior.
function Read-Host {
  param([string]$Prompt,[switch]$AsSecureString)
  if($Prompt -notmatch '^Type exactly (WRITE qa203-[a-f0-9-]+)$'){throw 'Unexpected acceptance prompt'}
  if($Mode -in @('write','lost-ack')){return $Matches[1]}
  return ''
}
$pw='Synthetic-Gateway-Password-2026!'
if($Mode -eq 'wrong-password'){$pw='Synthetic-Wrong-Password-2026!'}
$p=@{InstallDirectory=$InstallDirectory;DataDirectory=$DataDirectory;GatewayUrl=$GatewayUrl;CaCertificate=$CaCertificate;CaSha256=$CaSha256;ReportPath=$ReportPath;ExpectedApiVersion=$ApiVersion;Password=(ConvertTo-SecureString $pw -AsPlainText -Force);Search='QA203';ReadPartId='42';ReadLocationId='2'}
if($LabelPath){$p.SyntheticLabelPath=$LabelPath}
if($Mode -in @('write','decline','lost-ack','wrong-target','nonloopback')){
  $p.EnableDisposableWrite=$true;$p.DisposableInventoryUrl=$Target;$p.WritePartId='42';$p.WriteLocationId='2';$p.Quantity=3
}
if($Mode -eq 'skip-ai'){$p.SkipAI=$true}
& (Join-Path $InstallDirectory 'Test-GatewayAcceptance.ps1') @p
exit $LASTEXITCODE
