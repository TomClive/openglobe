# Deploy OpenGlobe to a DigitalOcean droplet over SSH.
#
#   .\deploy\deploy.ps1 -DropletHost 203.0.113.10            # deploy
#   .\deploy\deploy.ps1 -DropletHost 203.0.113.10 -Setup     # first time: also installs nginx
#
# Requires: the SSH key (~/.ssh/id_ed25519) added to the droplet's authorized_keys.
param(
    [Parameter(Mandatory = $true)] [string]$DropletHost,
    [string]$User = 'root',
    [string]$Dest = '/var/www/openglobe',
    [switch]$Setup
)

$ErrorActionPreference = 'Stop'
$project = Split-Path $PSScriptRoot -Parent
$tarball = Join-Path $env:TEMP 'openglobe-deploy.tar.gz'

Write-Host "Packing site..." -ForegroundColor Cyan
if (Test-Path $tarball) { Remove-Item $tarball -Force }
tar.exe -czf $tarball -C $project `
    --exclude './.git' --exclude './.claude' --exclude './node_modules' .
if ($LASTEXITCODE -ne 0) { throw "tar failed" }
$sizeMb = [Math]::Round((Get-Item $tarball).Length / 1MB, 1)
Write-Host "Uploading $sizeMb MB to $User@${DropletHost}..." -ForegroundColor Cyan

scp $tarball "$User@${DropletHost}:/tmp/openglobe-deploy.tar.gz"
if ($LASTEXITCODE -ne 0) { throw "scp failed" }

if ($Setup) {
    Write-Host "Running one-time server setup..." -ForegroundColor Cyan
    ssh "$User@$DropletHost" "mkdir -p $Dest && tar -xzf /tmp/openglobe-deploy.tar.gz -C $Dest && bash $Dest/deploy/setup-droplet.sh"
} else {
    ssh "$User@$DropletHost" "mkdir -p $Dest && tar -xzf /tmp/openglobe-deploy.tar.gz -C $Dest && rm /tmp/openglobe-deploy.tar.gz && if systemctl is-enabled openglobe-api >/dev/null 2>&1; then find $Dest/server $Dest/deploy -type f -exec sed -i 's/\r$//' {} + && systemctl restart openglobe-api; fi"
}
if ($LASTEXITCODE -ne 0) { throw "remote install failed" }

Remove-Item $tarball -Force
Write-Host "Deployed. Visit http://$DropletHost/" -ForegroundColor Green
