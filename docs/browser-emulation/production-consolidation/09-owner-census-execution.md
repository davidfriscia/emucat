# Owner Census Execution

This procedure collects the live MOON and doubu1 census without changing either host. It transfers one
read-only script, runs it once per verified host, and returns both outputs in one private archive for
review in this Copilot session. No server credentials or private keys are requested or included.

## Preconditions

- Windows OpenSSH `ssh.exe` and `scp.exe` are available.
- Key-based SSH access and the required `sudo` rights already work in an interactive session.
- The MOON target is `david@192.168.1.203` (or its owner-approved WireGuard address
  `david@10.0.0.3`). Set `$MoonTarget` below to the owner-approved reachable address.
- Set `$ProxyTarget` to the owner's existing OpenSSH destination for doubu1 (`user@host` or a
  configured alias). Do not guess its username or address. SSH host-key checking is strict.
- Run this from the EmuCat checkout. Keep the output archive private; it contains operational
  inventory and host configuration metadata.

The script itself rejects any host other than short hostname `moon` with one expected MOON IPv4
address, or `doubu1`. It never contacts other machines. It runs `emucatctl export-browser-construction`
when available on the installed MOON baseline and refuses a partial fallback if that exporter fails.
its schema-detected database queries use a consistent, read-only transaction and emit only counts,
digests, stable IDs or pseudonymized binding keys—not credentials, names, notes, firmware bytes, or
disk contents. Nginx output is restricted to the three historical EmuCat production domains, relevant
HTTP-scope directives inherited by those vhosts, and the upstreams they reference.

## One PowerShell execution

Run the following from the repository root in an interactive PowerShell window. Replace only
`$MoonTarget` if using the WireGuard address and set `$ProxyTarget` to the known SSH destination.
`$Stamp` makes each run's output unique; the remote preflight prevents overwriting an earlier result.

```powershell
$ErrorActionPreference = 'Stop'
$Census = (Resolve-Path '.\docs\browser-emulation\production-consolidation\production-census.sh').Path
$MoonTarget = 'david@192.168.1.203'
$ProxyTarget = 'doubu1' # Replace with the owner-approved user@host or existing SSH alias.
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$RemoteDir = '$HOME/.emucat-census'
$LocalDir = Join-Path $env:USERPROFILE '.emucat-census'
$MoonFile = "moon-$Stamp.txt"
$ProxyFile = "doubu1-$Stamp.txt"
$Zip = Join-Path $LocalDir "moon-and-doubu1-census-$Stamp.zip"

foreach ($Target in @($MoonTarget, $ProxyTarget)) {
    & ssh.exe -o BatchMode=yes -o StrictHostKeyChecking=yes $Target `
        "umask 077; install -d -m 700 $RemoteDir"
    if ($LASTEXITCODE -ne 0) { throw "SSH preflight failed for $Target" }
}

& scp.exe -o BatchMode=yes -o StrictHostKeyChecking=yes -- $Census `
    "${MoonTarget}:.emucat-census/production-census.sh"
if ($LASTEXITCODE -ne 0) { throw 'Census transfer to MOON failed' }
& scp.exe -o BatchMode=yes -o StrictHostKeyChecking=yes -- $Census `
    "${ProxyTarget}:.emucat-census/production-census.sh"
if ($LASTEXITCODE -ne 0) { throw 'Census transfer to doubu1 failed' }

$MoonCommand = "umask 077; test ! -e $RemoteDir/$MoonFile; sudo bash $RemoteDir/production-census.sh moon > $RemoteDir/$MoonFile; chmod 600 $RemoteDir/$MoonFile; sha256sum $RemoteDir/$MoonFile"
& ssh.exe -t -o BatchMode=yes -o StrictHostKeyChecking=yes $MoonTarget $MoonCommand
if ($LASTEXITCODE -ne 0) { throw 'MOON census failed; do not retry until its error is reviewed' }

$ProxyCommand = "umask 077; test ! -e $RemoteDir/$ProxyFile; sudo bash $RemoteDir/production-census.sh doubu1 > $RemoteDir/$ProxyFile; chmod 600 $RemoteDir/$ProxyFile; sha256sum $RemoteDir/$ProxyFile"
& ssh.exe -t -o BatchMode=yes -o StrictHostKeyChecking=yes $ProxyTarget $ProxyCommand
if ($LASTEXITCODE -ne 0) { throw 'doubu1 census failed; do not retry until its error is reviewed' }

New-Item -ItemType Directory -Force -Path $LocalDir | Out-Null
& icacls.exe $LocalDir /inheritance:r /grant:r "$($env:USERDOMAIN)\$($env:USERNAME):(OI)(CI)F" | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Could not restrict the local census directory ACL' }
& scp.exe -o BatchMode=yes -o StrictHostKeyChecking=yes -- `
    "${MoonTarget}:.emucat-census/$MoonFile" (Join-Path $LocalDir $MoonFile)
if ($LASTEXITCODE -ne 0) { throw 'Could not retrieve the MOON census output' }
& scp.exe -o BatchMode=yes -o StrictHostKeyChecking=yes -- `
    "${ProxyTarget}:.emucat-census/$ProxyFile" (Join-Path $LocalDir $ProxyFile)
if ($LASTEXITCODE -ne 0) { throw 'Could not retrieve the doubu1 census output' }

Compress-Archive -LiteralPath (Join-Path $LocalDir $MoonFile), (Join-Path $LocalDir $ProxyFile) `
    -DestinationPath $Zip -CompressionLevel Optimal
& icacls.exe $Zip /inheritance:r /grant:r "$($env:USERDOMAIN)\$($env:USERNAME):F" | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Could not restrict the census archive ACL' }
Get-FileHash -LiteralPath $Zip -Algorithm SHA256
Write-Output "Attach this single file to the current Copilot conversation: $Zip"
```

Each census output is saved under a mode-0700 directory and mode-0600 file on its host. The owner
should attach the one resulting ZIP to this session; do not paste dozens of individual command
outputs. Retain the local archive only as long as needed for this assessment. The remote copies may
be removed later by the owner after confirming successful retrieval.

## Review gate

The returned census is evidence, not approval to deploy. Reconcile its installed commit and schema
checksums with the declared baseline; stop on any mismatch. Review the old Software Library counts
and bytes before deciding whether its records require owner-approved retention. Keep MOON and MARS
inventories separate. Do not send database dumps, file contents, firmware bytes, passwords, private
keys, or unrelated Nginx configuration.
