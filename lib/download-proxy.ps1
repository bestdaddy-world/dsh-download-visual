# Download visual - transparent PowerShell download interceptor.
#
# This file is dot-sourced at the top of a pwsh command only when that command
# mentions a download primitive. The wrappers replace the actual transfer only
# for a narrowly recognised GET-to-file shape; everything else is delegated to
# the original cmdlet/executable unchanged.

if ($env:DSH_DV_HELPER_PATH -and $env:DSH_DV_HELPER_PATH.Length -gt 0) {
    $global:DshDvHelperPath = $env:DSH_DV_HELPER_PATH
}
elseif ($PSScriptRoot) {
    $global:DshDvHelperPath = Join-Path $PSScriptRoot 'download-helper.mjs'
}
else {
    $global:DshDvHelperPath = $null
}
$global:DshDvLegacyWebAliases = ($PSVersionTable.PSVersion.Major -lt 6)

$DshDvNodeCommand = Get-Command -Name 'node.exe' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if ($null -eq $DshDvNodeCommand) {
    $DshDvNodeCommand = Get-Command -Name 'node' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
}
$DshDvNodePath = $null
$DshDvUseElectron = $false
if ($null -ne $DshDvNodeCommand -and $DshDvNodeCommand.Source -and ($DshDvNodeCommand.Source -notmatch '\\WindowsApps\\')) {
    $DshDvNodePath = $DshDvNodeCommand.Source
}
elseif ($env:DSH_NODE_EXECUTABLE -and (Test-Path -LiteralPath $env:DSH_NODE_EXECUTABLE)) {
    $DshDvNodePath = $env:DSH_NODE_EXECUTABLE
    $DshDvUseElectron = $true
}
$global:DshDvNodePath = $DshDvNodePath
$global:DshDvUseElectron = $DshDvUseElectron

$global:DshDvRealIwr = Get-Command -Name 'Invoke-WebRequest' -CommandType Cmdlet -ErrorAction SilentlyContinue | Select-Object -First 1
$global:DshDvRealIrm = Get-Command -Name 'Invoke-RestMethod' -CommandType Cmdlet -ErrorAction SilentlyContinue | Select-Object -First 1
$DshDvIrmParameters = $global:DshDvRealIrm.Parameters
$global:DshDvIrmHasOutFile = ($null -ne $DshDvIrmParameters -and $DshDvIrmParameters.ContainsKey('OutFile'))
$DshDvCurlCommand = Get-Command -Name 'curl.exe' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
$global:DshDvRealCurlPath = if ($null -ne $DshDvCurlCommand) { $DshDvCurlCommand.Source } else { $null }
$global:DshDvRealBits = Get-Command -Name 'Start-BitsTransfer' -CommandType Cmdlet -ErrorAction SilentlyContinue | Select-Object -First 1

function global:DshDv-GetFullPath {
    param($Value)
    if ($null -eq $Value) { return $null }
    try {
        if ($Value -is [System.IO.FileInfo] -or $Value -is [System.IO.DirectoryInfo]) { return $Value.FullName }
        $text = [string]$Value
        if ([string]::IsNullOrWhiteSpace($text)) { return $null }
        return $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($text)
    }
    catch { return $null }
}

function global:DshDv-AddHeader {
    param([hashtable]$Headers, [string]$Name, [string]$Value)
    if ([string]::IsNullOrWhiteSpace($Name)) { return }
    $cleanName = $Name.Trim()
    if ($cleanName -match '^(?i)(content-length|transfer-encoding|accept-encoding|range|if-range|connection)$') { return }
    $Headers[$cleanName] = ([string]$Value).Trim()
}

function global:DshDv-OptionsToB64 {
    param([hashtable]$Options)
    $json = $Options | ConvertTo-Json -Depth 6 -Compress
    return [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($json))
}

function global:DshDv-InvokeHelper {
    param([string]$OptionsB64)
    if (-not $global:DshDvNodePath) {
        [Console]::Error.WriteLine('download-visual: no Node-compatible runtime was found for the download helper.')
        return 127
    }
    $helperArgs = @('--options-b64', $OptionsB64)
    if (-not $global:DshDvUseElectron) {
        & $global:DshDvNodePath $global:DshDvHelperPath @helperArgs
        return $LASTEXITCODE
    }
    $previous = $env:ELECTRON_RUN_AS_NODE
    try {
        $env:ELECTRON_RUN_AS_NODE = '1'
        # A GUI-subsystem Electron executable is only awaited when its output
        # is piped. Piping also lets us replay stderr after the helper exits.
        $lines = @(& $global:DshDvNodePath $global:DshDvHelperPath @helperArgs 2>&1 | ForEach-Object { $_.ToString() })
        $code = $LASTEXITCODE
        if ($code -ne 0 -and $lines.Count -gt 0) {
            foreach ($line in $lines) { [Console]::Error.WriteLine($line) }
        }
        return $code
    }
    finally {
        if ($null -eq $previous) { Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue }
        else { $env:ELECTRON_RUN_AS_NODE = $previous }
    }
}

function global:DshDv-ParseWebArgs {
    param([object[]]$ArgList)
    $r = @{
        Fallback = $false
        Uri = $null
        OutFile = $null
        Headers = @{}
        MaxRedirects = 5
        Insecure = $false
        SkipHttpError = $false
        TimeoutMs = 60000
    }
    $a = @($ArgList)
    $i = 0
    while ($i -lt $a.Count) {
        $token = $a[$i]
        if ($token -is [string] -and $token.StartsWith('-') -and $token.Length -gt 1) {
            $name = $token.TrimStart('-').ToLowerInvariant()
            if ($name.Contains(':')) { $r.Fallback = $true; return $r }
            if ($name -eq 'usebasicparsing' -or $name -eq 'disablekeepalive' -or $name -eq 'resume') {
                $i += 1
                continue
            }
            if ($name -eq 'skipcertificatecheck') { $r.Insecure = $true; $i += 1; continue }
            if ($name -eq 'skiphttperrorcheck') { $r.SkipHttpError = $true; $i += 1; continue }
            $isValue = ($name -eq 'uri' -or $name -eq 'outfile' -or $name -eq 'method' -or $name -eq 'headers' -or $name -eq 'timeoutsec' -or $name -eq 'useragent' -or $name -eq 'maximumredirection' -or $name -eq 'connectiontimeoutseconds' -or $name -eq 'operationtimeoutseconds')
            if (-not $isValue) { $r.Fallback = $true; return $r }
            if ($i + 1 -ge $a.Count) { $r.Fallback = $true; return $r }
            $value = $a[$i + 1]
            if ($name -eq 'uri') {
                $r.Uri = $value
            }
            elseif ($name -eq 'outfile') {
                $r.OutFile = $value
            }
            elseif ($name -eq 'method') {
                if ([string]$value -ne 'Get') { $r.Fallback = $true; return $r }
            }
            elseif ($name -eq 'headers') {
                if ($value -is [System.Collections.IDictionary]) {
                    $headers = @{}
                    foreach ($key in $value.Keys) {
                        DshDv-AddHeader -Headers $headers -Name ([string]$key) -Value ([string]$value[$key])
                    }
                    $r.Headers = $headers
                }
                else {
                    $r.Fallback = $true
                    return $r
                }
            }
            elseif ($name -eq 'useragent') {
                if ($null -ne $value) { DshDv-AddHeader -Headers $r.Headers -Name 'User-Agent' -Value ([string]$value) }
            }
            elseif ($name -eq 'maximumredirection') {
                if (([string]$value) -match '^\d+$') { $r.MaxRedirects = [int]$value } else { $r.Fallback = $true; return $r }
            }
            elseif ($name -eq 'timeoutsec' -or $name -eq 'connectiontimeoutseconds' -or $name -eq 'operationtimeoutseconds') {
                if (([string]$value) -match '^\d+([.]\d+)?$') {
                    $seconds = [double]$value
                    if ($seconds -le 0) { $r.TimeoutMs = 0 } else { $r.TimeoutMs = [int]($seconds * 1000) }
                }
                else { $r.Fallback = $true; return $r }
            }
            $i += 2
            continue
        }
        if ($null -eq $r.Uri) { $r.Uri = $token }
        else { $r.Fallback = $true; return $r }
        $i += 1
    }
    return $r
}

function global:DshDv-RunWebCmdlet {
    param([string]$CmdletName, [object[]]$ArgList)
    $real = $global:DshDvRealIwr
    if ($CmdletName -eq 'Invoke-RestMethod') { $real = $global:DshDvRealIrm }
    if ($null -eq $real) { return }
    $parsed = DshDv-ParseWebArgs -ArgList $ArgList
    if ($null -eq $parsed -or $parsed.Fallback -or $null -eq $parsed.Uri -or $null -eq $parsed.OutFile) {
        & $real @ArgList
        return
    }
    if ($CmdletName -eq 'Invoke-RestMethod' -and -not $global:DshDvIrmHasOutFile) {
        & $real @ArgList
        return
    }
    $outPath = DshDv-GetFullPath $parsed.OutFile
    if (-not $outPath) { & $real @ArgList; return }
    $options = @{
        url = [string]$parsed.Uri
        out = $outPath
        headers = $parsed.Headers
        maxRedirects = [int]$parsed.MaxRedirects
        insecure = [bool]$parsed.Insecure
        failHttpError = -not [bool]$parsed.SkipHttpError
        timeoutMs = [int]$parsed.TimeoutMs
        maxRetries = 4
        sourceTool = 'pwsh'
    }
    try { $encoded = DshDv-OptionsToB64 -Options $options }
    catch { & $real @ArgList; return }
    $previousExit = $global:LASTEXITCODE
    $code = DshDv-InvokeHelper -OptionsB64 $encoded
    if ($null -eq $previousExit) { Remove-Variable -Name LASTEXITCODE -Scope Global -ErrorAction SilentlyContinue }
    else { $global:LASTEXITCODE = $previousExit }
    if ($code -ne 0) {
        throw ("download failed (exit code {0})" -f $code)
    }
}

function global:Invoke-WebRequest {
    DshDv-RunWebCmdlet -CmdletName 'Invoke-WebRequest' -ArgList @($args)
}

function global:Invoke-RestMethod {
    DshDv-RunWebCmdlet -CmdletName 'Invoke-RestMethod' -ArgList @($args)
}

function global:DshDv-ParseCurlArgs {
    param([object[]]$ArgList)
    $r = @{
        Fallback = $false
        Url = $null
        Out = $null
        Headers = @{}
        Follow = $false
        MaxRedirects = 50
        Insecure = $false
        Fail = $false
        CreateDirs = $false
        MaxRetries = 4
        TimeoutMs = 60000
        OutputDir = $null
        RemoteName = $false
    }
    $urls = New-Object System.Collections.ArrayList
    $a = @($ArgList)
    $i = 0
    $endOfOptions = $false
    while ($i -lt $a.Count) {
        $token = [string]$a[$i]
        if (-not $endOfOptions -and $token -eq '--') { $endOfOptions = $true; $i += 1; continue }
        if (-not $endOfOptions -and $token.StartsWith('--')) {
            $nameText = $token
            $value = $null
            $attached = $false
            $eq = $token.IndexOf('=')
            if ($eq -gt 0) {
                $nameText = $token.Substring(0, $eq)
                $value = $token.Substring($eq + 1)
                $attached = $true
            }
            $name = $nameText.ToLowerInvariant()
            $switchNames = @('--location','--silent','--show-error','--fail','--insecure','--create-dirs','--remote-name','--no-progress-meter','--progress-bar','--globoff','--http1.0','--http1.1','--http2','--http2-prior-knowledge','--retry-all-errors','--retry-connrefused','--ipv4','--ipv6','--no-buffer','--disable','--verbose')
            if ($switchNames -contains $name) {
                if ($attached) { $r.Fallback = $true; return $r }
                if ($name -eq '--location') { $r.Follow = $true }
                elseif ($name -eq '--fail') { $r.Fail = $true }
                elseif ($name -eq '--insecure') { $r.Insecure = $true }
                elseif ($name -eq '--create-dirs') { $r.CreateDirs = $true }
                elseif ($name -eq '--remote-name') { $r.RemoteName = $true }
                $i += 1
                continue
            }
            $valueNames = @('--output','--output-dir','--url','--header','--user-agent','--referer','--cookie','--user','--continue-at','--connect-timeout','--retry','--max-redirs')
            if ($valueNames -notcontains $name) { $r.Fallback = $true; return $r }
            if (-not $attached) {
                if ($i + 1 -ge $a.Count) { $r.Fallback = $true; return $r }
                $value = [string]$a[$i + 1]
                $i += 1
            }
            if ($name -eq '--output') { $r.Out = $value }
            elseif ($name -eq '--output-dir') { $r.OutputDir = $value }
            elseif ($name -eq '--url') { [void]$urls.Add($value) }
            elseif ($name -eq '--header') {
                if ($value.StartsWith('@')) { $r.Fallback = $true; return $r }
                $colon = $value.IndexOf(':')
                if ($colon -le 0) { $r.Fallback = $true; return $r }
                DshDv-AddHeader -Headers $r.Headers -Name $value.Substring(0, $colon) -Value $value.Substring($colon + 1)
            }
            elseif ($name -eq '--user-agent') { DshDv-AddHeader -Headers $r.Headers -Name 'User-Agent' -Value $value }
            elseif ($name -eq '--referer') { DshDv-AddHeader -Headers $r.Headers -Name 'Referer' -Value $value }
            elseif ($name -eq '--cookie') {
                if (-not $value.Contains('=')) { $r.Fallback = $true; return $r }
                DshDv-AddHeader -Headers $r.Headers -Name 'Cookie' -Value $value
            }
            elseif ($name -eq '--user') {
                if (-not $value.Contains(':')) { $r.Fallback = $true; return $r }
                $basic = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($value))
                DshDv-AddHeader -Headers $r.Headers -Name 'Authorization' -Value ('Basic ' + $basic)
            }
            elseif ($name -eq '--retry') {
                if ($value -match '^\d+$') { $r.MaxRetries = [int]$value } else { $r.Fallback = $true; return $r }
            }
            elseif ($name -eq '--max-redirs') {
                if ($value -match '^\d+$') { $r.MaxRedirects = [int]$value } else { $r.Fallback = $true; return $r }
            }
            elseif ($name -eq '--connect-timeout') {
                if ($value -match '^\d+([.]\d+)?$') {
                    $seconds = [double]$value
                    if ($seconds -gt 0) { $r.TimeoutMs = [int]($seconds * 1000) }
                }
                else { $r.Fallback = $true; return $r }
            }
            elseif ($name -eq '--continue-at') {
                # The helper always resumes its own .part file; accepting the
                # flag preserves the caller's intent for this task.
            }
            $i += 1
            continue
        }
        if (-not $endOfOptions -and $token.StartsWith('-') -and $token.Length -gt 1) {
            $k = 1
            while ($k -lt $token.Length) {
                $c = [string]$token[$k]
                if ($c -ceq 'L') { $r.Follow = $true; $k += 1; continue }
                if ($c -ceq 's' -or $c -ceq 'S' -or $c -ceq 'g' -or $c -ceq 'N' -or $c -ceq '4' -or $c -ceq '6' -or $c -ceq '#' -or $c -ceq 'v' -or $c -ceq 'q') { $k += 1; continue }
                if ($c -ceq 'f') { $r.Fail = $true; $k += 1; continue }
                if ($c -ceq 'k') { $r.Insecure = $true; $k += 1; continue }
                if ($c -ceq 'O') { $r.RemoteName = $true; $k += 1; continue }
                $takesValue = ($c -ceq 'o' -or $c -ceq 'H' -or $c -ceq 'A' -or $c -ceq 'e' -or $c -ceq 'b' -or $c -ceq 'u' -or $c -ceq 'C')
                if (-not $takesValue) { $r.Fallback = $true; return $r }
                $rest = $token.Substring($k + 1)
                if ($rest.Length -eq 0) {
                    if ($i + 1 -ge $a.Count) { $r.Fallback = $true; return $r }
                    $i += 1
                    $rest = [string]$a[$i]
                }
                if ($c -ceq 'o') { $r.Out = $rest }
                elseif ($c -ceq 'H') {
                    if ($rest.StartsWith('@')) { $r.Fallback = $true; return $r }
                    $colon = $rest.IndexOf(':')
                    if ($colon -le 0) { $r.Fallback = $true; return $r }
                    DshDv-AddHeader -Headers $r.Headers -Name $rest.Substring(0, $colon) -Value $rest.Substring($colon + 1)
                }
                elseif ($c -ceq 'A') { DshDv-AddHeader -Headers $r.Headers -Name 'User-Agent' -Value $rest }
                elseif ($c -ceq 'e') { DshDv-AddHeader -Headers $r.Headers -Name 'Referer' -Value $rest }
                elseif ($c -ceq 'b') {
                    if (-not $rest.Contains('=')) { $r.Fallback = $true; return $r }
                    DshDv-AddHeader -Headers $r.Headers -Name 'Cookie' -Value $rest
                }
                elseif ($c -ceq 'u') {
                    if (-not $rest.Contains(':')) { $r.Fallback = $true; return $r }
                    $basic = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($rest))
                    DshDv-AddHeader -Headers $r.Headers -Name 'Authorization' -Value ('Basic ' + $basic)
                }
                $k = $token.Length
                break
            }
            $i += 1
            continue
        }
        [void]$urls.Add($token)
        $i += 1
    }
    if ($urls.Count -ne 1) { $r.Fallback = $true; return $r }
    $r.Url = [string]$urls[0]
    if ($r.RemoteName) {
        if ($null -ne $r.Out) { $r.Fallback = $true; return $r }
        try {
            $uri = New-Object -TypeName System.Uri -ArgumentList $r.Url
            $leaf = [System.IO.Path]::GetFileName($uri.AbsolutePath)
        }
        catch { $r.Fallback = $true; return $r }
        if ([string]::IsNullOrWhiteSpace($leaf)) { $r.Fallback = $true; return $r }
        $r.Out = $leaf
    }
    if ($null -eq $r.Out -or [string]::IsNullOrWhiteSpace($r.Out) -or $r.Out -eq '-') { $r.Fallback = $true; return $r }
    if ($null -ne $r.OutputDir -and $r.OutputDir.Length -gt 0) {
        if (-not [System.IO.Path]::IsPathRooted($r.Out)) { $r.Out = Join-Path $r.OutputDir $r.Out }
    }
    return $r
}

function global:DshDv-RunCurl {
    param([object[]]$ArgList)
    $real = $global:DshDvRealCurlPath
    $parsed = DshDv-ParseCurlArgs -ArgList $ArgList
    if ($parsed.Fallback) {
        if (-not $real) { throw 'curl.exe was not found.' }
        & $real @ArgList
        return
    }
    $outPath = DshDv-GetFullPath $parsed.Out
    if (-not $outPath) {
        if (-not $real) { throw 'curl.exe was not found.' }
        & $real @ArgList
        return
    }
    $options = @{
        url = [string]$parsed.Url
        out = $outPath
        headers = $parsed.Headers
        maxRedirects = $(if ($parsed.Follow) { [int]$parsed.MaxRedirects } else { 0 })
        insecure = [bool]$parsed.Insecure
        failHttpError = [bool]$parsed.Fail
        timeoutMs = [int]$parsed.TimeoutMs
        maxRetries = [int]$parsed.MaxRetries
        createDirs = [bool]$parsed.CreateDirs
        sourceTool = 'pwsh'
    }
    try { $encoded = DshDv-OptionsToB64 -Options $options }
    catch {
        if (-not $real) { throw 'curl.exe was not found.' }
        & $real @ArgList
        return
    }
    $code = DshDv-InvokeHelper -OptionsB64 $encoded
    $global:LASTEXITCODE = $code
}

# curl.exe is always an explicit native executable, so overriding that name is
# safe on every PowerShell version. On PowerShell 7 plain `curl` also resolves
# to curl.exe and is proxied; on Windows PowerShell 5.1 `curl` is still the
# built-in alias to Invoke-WebRequest and therefore goes through the cmdlet
# wrapper above without changing its meaning.
function global:curl.exe {
    DshDv-RunCurl -ArgList @($args)
}

if (-not $global:DshDvLegacyWebAliases) {
    function global:curl {
        DshDv-RunCurl -ArgList @($args)
    }
}

function global:DshDv-RunBits {
    param([object[]]$ArgList)
    $real = $global:DshDvRealBits
    if ($null -eq $real) { return }
    $a = @($ArgList)
    $sources = New-Object System.Collections.ArrayList
    $destination = $null
    $fallback = $false
    $maxRetries = 4
    $i = 0
    while ($i -lt $a.Count) {
        $token = $a[$i]
        if ($token -is [string] -and $token.StartsWith('-') -and $token.Length -gt 1) {
            $name = $token.TrimStart('-').ToLowerInvariant()
            if ($name.Contains(':')) { $fallback = $true; break }
            if ($name -eq 'asynchronous' -or $name -eq 'passthru' -or $name -eq 'usestoredcredential' -or $name -eq 'authentication' -or $name -eq 'credential' -or $name -eq 'proxyusage' -or $name -eq 'proxyauthentication' -or $name -eq 'proxycredential' -or $name -eq 'proxybypasslist') {
                $fallback = $true
                break
            }
            $isValue = ($name -eq 'source' -or $name -eq 'destination' -or $name -eq 'transfertype' -or $name -eq 'displayname' -or $name -eq 'description' -or $name -eq 'priority' -or $name -eq 'retryinterval' -or $name -eq 'maxretries')
            if (-not $isValue) { $fallback = $true; break }
            if ($i + 1 -ge $a.Count) { $fallback = $true; break }
            $value = $a[$i + 1]
            if ($name -eq 'source') {
                if ($value -is [System.Array]) { foreach ($item in $value) { [void]$sources.Add([string]$item) } }
                else { [void]$sources.Add([string]$value) }
            }
            elseif ($name -eq 'destination') { $destination = [string]$value }
            elseif ($name -eq 'transfertype') {
                if ([string]$value -ne 'Download') { $fallback = $true; break }
            }
            elseif ($name -eq 'maxretries') {
                if ([string]$value -match '^\d+$') { $maxRetries = [int]$value } else { $fallback = $true; break }
            }
            elseif ($name -eq 'retryinterval') {
                if ([string]$value -notmatch '^\d+$') { $fallback = $true; break }
            }
            $i += 2
            continue
        }
        if ($sources.Count -eq 0) { [void]$sources.Add([string]$token) }
        else { $fallback = $true; break }
        $i += 1
    }
    if ($fallback -or $sources.Count -ne 1 -or [string]::IsNullOrWhiteSpace($destination)) {
        & $real @ArgList
        return
    }
    $outPath = DshDv-GetFullPath $destination
    if (-not $outPath -or (Test-Path -LiteralPath $outPath -PathType Container)) {
        & $real @ArgList
        return
    }
    $options = @{
        url = [string]$sources[0]
        out = $outPath
        headers = @{}
        maxRedirects = 10
        insecure = $false
        failHttpError = $true
        timeoutMs = 60000
        maxRetries = [int]$maxRetries
        sourceTool = 'pwsh'
    }
    try { $encoded = DshDv-OptionsToB64 -Options $options }
    catch { & $real @ArgList; return }
    $previousExit = $global:LASTEXITCODE
    $code = DshDv-InvokeHelper -OptionsB64 $encoded
    if ($null -eq $previousExit) { Remove-Variable -Name LASTEXITCODE -Scope Global -ErrorAction SilentlyContinue }
    else { $global:LASTEXITCODE = $previousExit }
    if ($code -ne 0) { throw ("download failed (exit code {0})" -f $code) }
}

if ($null -ne $global:DshDvRealBits) {
    function global:Start-BitsTransfer {
        DshDv-RunBits -ArgList @($args)
    }
}
