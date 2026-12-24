<#
.SYNOPSIS
Send a test event to the local KOVA AGENT Rust webhook server.

.DESCRIPTION
POSTs a JSON payload to http://127.0.0.1:47821/hooks/<HookId> with the
x-md-webhook-secret header. The secret is read from KOVA_WEBHOOK_SECRET unless
-Secret is supplied. The secret is never printed.

.EXAMPLE
$env:KOVA_WEBHOOK_SECRET = "<secret>"
.\send-webhook.ps1 -HookId build-failed -PayloadFile .\payloads\build-failed.json
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$HookId,

    [string]$PayloadFile,

    [string]$Body,

    [string]$BaseUrl = "http://127.0.0.1:47821",

    [string]$Secret = $env:KOVA_WEBHOOK_SECRET
)

$ErrorActionPreference = "Stop"

if ($HookId -notmatch '^[A-Za-z0-9_-]{1,128}$') {
    [Console]::Error.WriteLine("Invalid HookId: use 1-128 characters from A-Z a-z 0-9 - _")
    exit 2
}
if ([string]::IsNullOrWhiteSpace($Secret)) {
    [Console]::Error.WriteLine("Missing secret: set KOVA_WEBHOOK_SECRET or pass -Secret")
    exit 2
}
if ($PayloadFile -and $Body) {
    [Console]::Error.WriteLine("Use either -PayloadFile or -Body, not both")
    exit 2
}
if ($PayloadFile) {
    if (-not (Test-Path -LiteralPath $PayloadFile -PathType Leaf)) {
        [Console]::Error.WriteLine("Payload file not found: $PayloadFile")
        exit 2
    }
    $Body = Get-Content -LiteralPath $PayloadFile -Raw -Encoding UTF8
}
if ([string]::IsNullOrWhiteSpace($Body)) {
    $Body = "{}"
}

$uri = "$($BaseUrl.TrimEnd('/'))/hooks/$HookId"
$headers = @{ "x-md-webhook-secret" = $Secret }

try {
    $response = Invoke-WebRequest -Method Post -Uri $uri -Headers $headers `
        -ContentType "application/json; charset=utf-8" -Body $Body -UseBasicParsing
    Write-Output ("HTTP {0} {1}" -f [int]$response.StatusCode, $response.Content)
    exit 0
}
catch {
    $status = "no-response"
    if ($_.Exception.Response) {
        try { $status = [int]$_.Exception.Response.StatusCode } catch { $status = "http-error" }
    }
    Write-Output ("HTTP {0} {1}" -f $status, $_.Exception.Message)
    exit 1
}
