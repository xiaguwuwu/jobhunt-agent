param([string]$OutputDirectory = (Join-Path $PSScriptRoot 'dist'))

$ErrorActionPreference = 'Stop'
$node = (Get-Command node.exe -ErrorAction Stop).Source
if ((& $node -p 'process.platform + "-" + process.arch + "-" + process.versions.node.split(".")[0]') -notmatch '^win32-x64-(?:2[4-9]|[3-9]\d)$') {
    throw 'Use Windows x64 with Node.js 24 or later.'
}
if ((Get-AuthenticodeSignature -LiteralPath $node).Status -ne 'Valid') { throw 'Node.js signature could not be verified.' }

$output = [IO.Path]::GetFullPath($OutputDirectory)
New-Item -ItemType Directory -Force -Path $output | Out-Null
$temp = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).Path
$staging = Join-Path $temp ('jobhunt-public-windows-' + [guid]::NewGuid().ToString('N'))
$package = Join-Path $staging 'JobHuntBot-Agent'
$files = @(
    'README.md', 'LICENSE', 'Start-Agent.cmd', 'Start-Sample.cmd', 'demo/cover.png',
    'workspace/automation/boss-cdp.mjs', 'workspace/dashboard/csv-store.js',
    'workspace/console/index.html', 'workspace/console/package.json', 'workspace/console/package-lock.json',
    'workspace/console/server.js', 'workspace/console/agent-ui.js', 'workspace/console/agent-routes.js',
    'workspace/console/agent-mailbox.js', 'workspace/console/agent-notifications.js', 'workspace/console/agent-profile.js',
    'workspace/console/boss.js', 'workspace/console/boss-greeting.json', 'workspace/console/apply.js',
    'workspace/console/interview-agent.js', 'workspace/console/email-apply.js', 'workspace/console/local-workspace.js',
    'workspace/console/lib.js', 'workspace/console/llm.js', 'workspace/console/model-provider.js',
    'workspace/console/calendar-time.js', 'workspace/console/calendar-conflicts.js', 'workspace/console/meeting-link.js',
    'workspace/console/position.js', 'workspace/console/write-lock.js', 'workspace/console/llm-prompts/pick-job.md',
    'workspace/console/fonts/jetbrains-mono.woff2', 'workspace/console/fonts/JetBrainsMono-OFL.txt',
    'workspace/console/fonts/noto-sans-sc-600.woff2', 'workspace/console/fonts/NotoSansSC-OFL.txt',
    'workspace/console/tests/standalone.test.js'
)
try {
    foreach ($file in $files) {
        $target = Join-Path $package $file
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target) | Out-Null
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $target
    }
    $runtime = Join-Path $package 'runtime'
    New-Item -ItemType Directory -Force -Path $runtime | Out-Null
    Copy-Item -LiteralPath $node -Destination (Join-Path $runtime 'node.exe')
    Copy-Item -LiteralPath (Join-Path (Split-Path -Parent $node) 'LICENSE') -Destination $runtime
    Push-Location (Join-Path $package 'workspace/console')
    try {
        npm ci --ignore-scripts --omit=dev --no-audit
        if ($LASTEXITCODE -ne 0) { throw 'Could not install the console dependencies.' }
    } finally { Pop-Location }
    $zip = Join-Path $output 'JobHuntBot-Agent-Windows-x64.zip'
    Compress-Archive -LiteralPath $package -DestinationPath $zip -Force
    Get-Item -LiteralPath $zip | Select-Object FullName,Length
} finally {
    if (Test-Path -LiteralPath $staging) {
        $resolved = (Resolve-Path -LiteralPath $staging).Path
        if ((Split-Path -Parent $resolved) -eq $temp -and (Split-Path -Leaf $resolved) -like 'jobhunt-public-windows-*') {
            Remove-Item -LiteralPath $resolved -Recurse -Force
        }
    }
}
