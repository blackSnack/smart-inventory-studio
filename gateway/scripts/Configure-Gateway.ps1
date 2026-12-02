[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][string]$DataDirectory,
  [ValidateSet('status','set','remove','test')][string]$Action='status',
  [ValidateSet('inventree','ai','lcsc')][string]$Provider
)
$ErrorActionPreference='Stop'
$root=$PSScriptRoot
$node=Join-Path $root 'runtime\node.exe'
$cli=Join-Path $root 'app\gateway\src\cli.mjs'
$config=Join-Path ([System.IO.Path]::GetFullPath($DataDirectory)) 'gateway.config.json'
foreach($path in @($node,$cli,$config)){if(-not(Test-Path -LiteralPath $path)){throw 'Gateway runtime or configuration is missing.'}}
if($Action -ne 'status' -and -not $Provider){$Provider=Read-Host 'Provider (inventree, ai or lcsc)';if($Provider -notin @('inventree','ai','lcsc')){throw 'Invalid provider.'}}
if($Action -eq 'status' -and $Provider){throw 'Status does not require a provider.'}
function Read-Secret([string]$Prompt){
  $secure=Read-Host $Prompt -AsSecureString
  $p=[IntPtr]::Zero
  try{$p=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure);return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($p)}
  finally{if($p -ne [IntPtr]::Zero){[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p)};$secure.Dispose()}
}
$payload=$null;$process=$null;$json=$null;$bytes=$null
try{
  $payload=@{password=(Read-Secret 'Gateway administrator password')}
  if($Action -eq 'set'){
    if($Provider -eq 'lcsc'){
      $connection=@{apiKey=(Read-Secret 'LCSC official API Key');apiSecret=(Read-Secret 'LCSC official API Secret')}
    }else{
      $url=Read-Host 'Upstream API base URL'
      $parsed=$null
      if(-not [Uri]::TryCreate($url,[UriKind]::Absolute,[ref]$parsed) -or $parsed.Scheme -notin @('http','https')){throw 'Invalid upstream URL.'}
      $http=$false
      if($parsed.Scheme -eq 'http'){
        Write-Warning 'HTTP exposes Gateway-to-upstream credentials and data in cleartext. Only explicitly trusted private network endpoints are allowed.'
        if((Read-Host 'Type YES to explicitly allow this HTTP connection') -cne 'YES'){throw 'HTTP risk was not accepted.'}
        $http=$true
      }
      $connection=@{baseUrl=$url;allowInsecureHttpOnPrivateNetwork=$http}
      if($Provider -eq 'inventree'){$connection.token=Read-Secret 'InvenTree API Token'}
      else{$connection.model=Read-Host 'AI model or Agent ID';$connection.apiKey=Read-Secret 'AI API Key'}
    }
    $payload.connection=$connection
  }
  if($Action -eq 'remove' -and (Read-Host "Type YES to remove $Provider configuration") -cne 'YES'){return}
  $json=$payload|ConvertTo-Json -Depth 4 -Compress
  $psi=[Diagnostics.ProcessStartInfo]::new()
  $psi.FileName=$node
  $psi.Arguments='"'+$cli+'" connections '+$Action+' --config "'+$config+'"'+$(if($Provider){' --provider '+$Provider}else{''})
  $psi.WorkingDirectory=$root;$psi.UseShellExecute=$false;$psi.CreateNoWindow=$true
  $psi.RedirectStandardInput=$true;$psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true
  $process=[Diagnostics.Process]::Start($psi)
  $bytes=[Text.Encoding]::UTF8.GetBytes($json)
  $process.StandardInput.BaseStream.Write($bytes,0,$bytes.Length)
  $process.StandardInput.Close()
  $stdout=$process.StandardOutput.ReadToEnd();$stderr=$process.StandardError.ReadToEnd();$process.WaitForExit()
  if($process.ExitCode -ne 0){throw 'Gateway configuration failed. Check administrator password, HTTPS endpoint, CA and upstream policy.'}
  Write-Output $stdout.Trim()
}finally{if($process){$process.Dispose()};$payload=$null;$connection=$null;$json=$null;$bytes=$null}
