[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][string]$GatewayUrl,
  [Parameter(Mandatory=$true)][string]$CaCertificate,
  [Parameter(Mandatory=$true)][string]$CaSha256,
  [Parameter(Mandatory=$true)][string]$DataDirectory,
  [Parameter(Mandatory=$true)][string]$ReportPath,
  [string]$InstallDirectory=$PSScriptRoot,
  [System.Security.SecureString]$Password,
  [ValidateSet(0,232,570)][int]$ExpectedApiVersion=0,
  [string]$Search='',
  [string]$ReadPartId='',
  [string]$ReadLocationId='',
  [switch]$SkipAI,
  [string]$SyntheticLabelPath='',
  [switch]$EnableDisposableWrite,
  [string]$DisposableInventoryUrl='',
  [string]$WritePartId='',
  [string]$WriteLocationId='',
  [ValidateRange(1,100)][int]$Quantity=1
)
$ErrorActionPreference='Stop'
# Explicit paths only; no scanning, installation, trust-store changes or bypass.
$reportFile=[IO.Path]::GetFullPath($ReportPath)
$stream=[IO.File]::Open($reportFile,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::Read)
$report=$null;$process=$null;$secret=[IntPtr]::Zero;$payload=$null;$json=$null;$bytes=$null
$templatePath=Join-Path $PSScriptRoot 'acceptance-report-template.json'
try {
  $report=Get-Content -LiteralPath $templatePath -Raw | ConvertFrom-Json
  $report.evidenceScope='local-execution'
  $report.startedAt=[DateTime]::UtcNow.ToString('o')
  $node=Join-Path ([IO.Path]::GetFullPath($InstallDirectory)) 'runtime\node.exe'
  $helper=Join-Path $PSScriptRoot 'windows-acceptance.mjs'
  if(-not(Test-Path -LiteralPath $node -PathType Leaf) -or -not(Test-Path -LiteralPath $helper -PathType Leaf)){
    throw 'ACCEPTANCE_RUNTIME_MISSING'
  }
  if(-not $Password){$Password=Read-Host 'Gateway administrator password' -AsSecureString}
  $secret=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($Password)
  $payload=@{
    gatewayUrl=$GatewayUrl;caCertificate=[IO.Path]::GetFullPath($CaCertificate);caSha256=$CaSha256
    dataDirectory=[IO.Path]::GetFullPath($DataDirectory);installDirectory=[IO.Path]::GetFullPath($InstallDirectory)
    password=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($secret);expectedApiVersion=$ExpectedApiVersion
    search=$Search;readPartId=$ReadPartId;readLocationId=$ReadLocationId;skipAI=$SkipAI.IsPresent
    syntheticLabelPath=$(if($SyntheticLabelPath){[IO.Path]::GetFullPath($SyntheticLabelPath)}else{''})
    write=$EnableDisposableWrite.IsPresent;disposableInventoryUrl=$DisposableInventoryUrl
    writePartId=$WritePartId;writeLocationId=$WriteLocationId;quantity=$Quantity
  }
  $json=$payload | ConvertTo-Json -Compress -Depth 4
  $psi=[Diagnostics.ProcessStartInfo]::new()
  $psi.FileName=$node
  $psi.Arguments='"'+$helper+'"'
  $psi.WorkingDirectory=$PSScriptRoot
  $psi.UseShellExecute=$false;$psi.CreateNoWindow=$true
  $psi.RedirectStandardInput=$true;$psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true
  $psi.StandardOutputEncoding=[Text.Encoding]::UTF8
  $process=[Diagnostics.Process]::Start($psi)
  $stderr=$process.StandardError.ReadToEndAsync()
  $bytes=[Text.Encoding]::UTF8.GetBytes($json+[char]10)
  $process.StandardInput.BaseStream.Write($bytes,0,$bytes.Length)
  $process.StandardInput.BaseStream.Flush()
  [Array]::Clear($bytes,0,$bytes.Length);$bytes=$null
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($secret);$secret=[IntPtr]::Zero
  $payload=$null;$json=$null
  while($null -ne ($line=$process.StandardOutput.ReadLine())){
    $event=$line|ConvertFrom-Json
    if($event.type -eq 'progress'){
      Write-Host ('{0,-36} {1,-8} {2}' -f $event.caseId,$event.status,$event.code)
    } elseif($event.type -eq 'review'){
      # Display local test identity only; never put the review payload in the report.
      Write-Host 'DISPOSABLE RECEIPT ONLY. Verify this is a separate, disposable loopback instance.'
      Write-Host ('Target: {0}; API: {1}' -f $event.inventoryOrigin,$event.apiVersion)
      Write-Host ('Part: {0} / {1} / {2}; Location ID: {3}; Quantity: {4}' -f $event.partId,$event.partName,$event.partIpn,$event.locationId,$event.quantity)
      Write-Host ('Location path: {0}' -f $event.locationPath)
      Write-Host 'Confirm complete visibility, exclusive access, physical identity/location, source and mapping, and permission to add the stated quantity. No automatic cleanup or rollback.'
      Write-Host 'If any statement is false, press Enter to cancel. Never repeat an unknown operation.'
      $answer=Read-Host ('Type exactly '+$event.challenge)
      $reply=@{confirmation=$answer}|ConvertTo-Json -Compress
      $b=[Text.Encoding]::UTF8.GetBytes($reply+[char]10)
      $process.StandardInput.BaseStream.Write($b,0,$b.Length);$process.StandardInput.BaseStream.Flush()
    } elseif($event.type -eq 'report'){$report=$event.report}
  }
  $process.StandardInput.Close()
  $process.WaitForExit()
  if($process.ExitCode -ne 0 -or -not $report.finishedAt){throw 'ACCEPTANCE_HELPER_FAILED'}
} catch {
  # Do not expose exception messages, paths, command arguments, response bodies or credentials.
  if($report -and -not $report.finishedAt){
    $report.finishedAt=[DateTime]::UtcNow.ToString('o')
    foreach($c in $report.cases){if($c.required){$c.status='BLOCKED';$c.code='LOCAL_TOOL_PREREQUISITE_OR_INTERRUPTION'}elseif($c.caseId -eq 'REAL-02-disposable-write' -and -not $EnableDisposableWrite){$c.status='BLOCKED';$c.code='EXPLICIT_DISPOSABLE_AUTHORIZATION_REQUIRED'}}
    $report.summary.PASS=0;$report.summary.FAIL=0;$report.summary.BLOCKED=@($report.cases|Where-Object {$_.status -eq 'BLOCKED'}).Count
    $report.summary.'NOT RUN'=@($report.cases|Where-Object {$_.status -eq 'NOT RUN'}).Count
    $report|Add-Member -NotePropertyName exitCode -NotePropertyValue 2 -Force
    # Interrupted helper may have attempted a mutation. Do not retry; inspect Gateway journal.
    $report|Add-Member -NotePropertyName inventoryMutationAttempted -NotePropertyValue $null -Force
  }
  Write-Warning 'Acceptance helper could not complete. Inspect the local report. If write mode was requested, inspect Gateway journal before any further operation.'
} finally {
  if($secret -ne [IntPtr]::Zero){[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($secret)}
  if($process){if(-not $process.HasExited){$process.Kill();$process.WaitForExit()};$process.Dispose()}
  if($report){
    $data=[Text.Encoding]::UTF8.GetBytes(($report|ConvertTo-Json -Depth 30)+[char]10)
    $stream.Write($data,0,$data.Length)
  }
  $stream.Dispose();$payload=$null;$json=$null;$bytes=$null
}
if(-not $report -or -not $report.finishedAt){exit 2}
Write-Host ('Report saved. PASS={0} FAIL={1} BLOCKED={2} NOT RUN={3}' -f $report.summary.PASS,$report.summary.FAIL,$report.summary.BLOCKED,$report.summary.'NOT RUN')
exit ([int]$report.exitCode)
