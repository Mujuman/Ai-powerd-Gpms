param(
  [int]$Port = 0,
  [switch]$NoReload
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$envFile = Join-Path $root 'backend\.env'
$aiServicePath = Join-Path $root 'ai-service'

if (-not (Test-Path $envFile)) {
  throw 'backend\.env is missing. Configure AI_SERVICE_TOKEN before starting the AI service.'
}

function Read-EnvValue {
  param(
    [Parameter(Mandatory = $true)][string]$FilePath,
    [Parameter(Mandatory = $true)][string]$Key
  )

  $line = Get-Content $FilePath |
    Where-Object { $_ -match "^\s*$([regex]::Escape($Key))\s*=" } |
    Select-Object -Last 1
  if ($line -match "^\s*$([regex]::Escape($Key))\s*=\s*(.*)$") {
    $value = $Matches[1].Trim()
    if (($value.StartsWith('"') -and $value.EndsWith('"')) -or
        ($value.StartsWith("'") -and $value.EndsWith("'"))) {
      $value = $value.Substring(1, $value.Length - 2)
    }
    return $value
  }
  return $null
}

$token = $env:AI_SERVICE_TOKEN
if ([string]::IsNullOrWhiteSpace($token)) {
  $token = Read-EnvValue -FilePath $envFile -Key 'AI_SERVICE_TOKEN'
}

if ([string]::IsNullOrWhiteSpace($token) -or
    $token -eq 'replace-with-a-separate-random-internal-token') {
  throw 'AI_SERVICE_TOKEN is missing or still has its placeholder value in backend\.env.'
}

foreach ($optionalKey in @('OLLAMA_URL', 'OLLAMA_MODEL', 'REDIS_URL', 'AI_EMBEDDING_MODEL')) {
  $currentVal = [Environment]::GetEnvironmentVariable($optionalKey)
  if ([string]::IsNullOrWhiteSpace($currentVal)) {
    $fromFile = Read-EnvValue -FilePath $envFile -Key $optionalKey
    if (-not [string]::IsNullOrWhiteSpace($fromFile)) {
      [Environment]::SetEnvironmentVariable($optionalKey, $fromFile, 'Process')
    }
  }
}

if ($Port -le 0) {
  $envPort = $env:AI_SERVICE_PORT
  if ([string]::IsNullOrWhiteSpace($envPort)) {
    $aiUrl = $env:AI_SERVICE_URL
    if ([string]::IsNullOrWhiteSpace($aiUrl)) {
      $aiUrl = Read-EnvValue -FilePath $envFile -Key 'AI_SERVICE_URL'
    }
    if ($aiUrl -match ':(\d+)(?:/|$)') {
      $Port = [int]$Matches[1]
    } else {
      $Port = 8000
    }
  } else {
    $Port = [int]$envPort
  }
}

$python = Join-Path $aiServicePath '.venv\Scripts\python.exe'
if (-not (Test-Path $python)) {
  throw 'AI service virtual environment is missing. Run scripts\setup-windows.ps1 first.'
}

$env:AI_SERVICE_TOKEN = $token
Set-Location $aiServicePath
Write-Host "Starting AI service on http://127.0.0.1:$Port"
$uvicornArgs = @('-m', 'uvicorn', 'app.main:app')
if (-not $NoReload) {
  $uvicornArgs += '--reload'
}
$uvicornArgs += @('--host', '127.0.0.1', '--port', "$Port")
& $python @uvicornArgs
exit $LASTEXITCODE
