# Build a portable Windows Agent

The application artifact is `emucat-agent.exe` for x64 Windows. This recipe was exercised
on a Windows 11 x64 development workstation, not a clean Windows installation. It does
not qualify x86 or ARM64, or an earlier Windows release. Emulator binaries, ROMs,
repository credentials, configuration, DPAPI pairing state and working copies stay
outside the executable.

## Build and inspect

The copied executable passed `info`, `check-config` and a disposable pairing and
execution scenario on the development workstation. The Release Agent reconnected,
and two independently managed 86Box 5.3.0 guests launched through Chromium and
wrote fresh DOS receipts; one was restored first through OpenSSH.
The later C1e local Release was verified separately for 86Box and VirtualBox
deletion and QEMU volatile execution. Use the exact file hash in the matching
receipt, not a hash from a different checkpoint.

Install Git, Rust via rustup, and Visual Studio 2022 Build Tools with the x64 MSVC
C++ toolset and Windows SDK. The observed toolchain was Rust/Cargo 1.99.0.
From an ordinary developer shell, check out a reviewed EmuCat revision:

```powershell
git clone https://github.com/davidfriscia/emucat.git
Set-Location emucat
git switch --detach $ApprovedCommit
git rev-parse HEAD
rustup toolchain install 1.99.0
rustup target add --toolchain 1.99.0 x86_64-pc-windows-msvc
$env:RUSTFLAGS = '-C target-feature=+crt-static'
cargo +1.99.0 build --locked --release --target x86_64-pc-windows-msvc --manifest-path agent\Cargo.toml
if ($LASTEXITCODE -ne 0) { throw 'Agent build failed' }
$exe = (Resolve-Path agent\target\x86_64-pc-windows-msvc\release\emucat-agent.exe).Path
Get-FileHash -Algorithm SHA256 -LiteralPath $exe
```

Run `dumpbin /DEPENDENTS $exe` and `dumpbin /IMPORTS $exe` from the Visual Studio developer
shell, or use GNU `objdump -p` against the same file. Verify the PE header is x64, and
inspect both ordinary and delay-load imports. The static CRT build tested here imported
only Windows system libraries and the Windows synchronization API set (including
`kernel32.dll`, `ntdll.dll`, `crypt32.dll`, `secur32.dll`, `bcryptprimitives.dll`,
`ws2_32.dll`, `user32.dll`, `oleaut32.dll`, `combase.dll`, `version.dll`, and
`shell32.dll`). The delay-import directory was empty. It had no `vcruntime*.dll`,
OpenSSL DLLs, or other application DLLs to ship. TLS uses the system's Schannel
and trust store. Do not assume a build without `+crt-static` has the same imports.

If the linker is missing, use the x64 Native Tools developer shell and verify the
MSVC and SDK components, rather than copying DLLs from the build workstation.
Compare the file's SHA-256 with the candidate receipt before and after transferring it;
the hash identifies that build, not every build produced by the recipe.

## Copy, configure and pair

Copy the executable to any writable directory in your **user** PATH. The following
adds it to the current shell only; for future shells add the same directory to
your user PATH in Windows settings:

```powershell
$bin = Join-Path $env:LOCALAPPDATA 'EmuCat\bin'
New-Item -ItemType Directory -Path $bin -Force | Out-Null
Copy-Item -LiteralPath $exe -Destination (Join-Path $bin 'emucat-agent.exe')
$env:Path = "$bin;$env:Path"
Get-Command emucat-agent.exe
emucat-agent.exe info
```

Use an existing TOML or create one from
[`agent.example.toml`](../../../agent/agent.example.toml). The default Windows configuration
is `%APPDATA%\EmuCat\agent.toml`; the default state is `%LOCALAPPDATA%\EmuCat\agent`.
`info` reports the effective platform defaults. Set `[server].api_url` to the
EmuCat API's HTTPS origin and configure only the emulators and repositories needed.
Use paths writable by the intended user, keep staging and state outside the VM base
directories, and supply real repository host fingerprints for direct SFTP. See
[Agent configuration](../../agent.md#configuration) for relay, pairing, cache and DPAPI.

```powershell
$config = Join-Path $env:APPDATA 'EmuCat\agent.toml'
emucat-agent.exe --config $config check-config
emucat-agent.exe --config $config pair
emucat-agent.exe --config $config run
```

Pair only for a new installation: an administrator approves the code in EmuCat.
Start `run` in the same Windows account; existing state stays where it is. On
update, stop this Agent, keep a checked copy of the previous executable and TOML,
replace only the executable, run `check-config`, then `run`. Do not delete the
state directory or re-pair for a normal upgrade. If its DPAPI credential fails
under another account, return to the original account or use the documented
revocation and fresh pairing procedure. Do not share another user's credentials.

For a clean-host qualification, copy only `emucat-agent.exe` to a writable directory
on a supported Windows x64 VM with no developer tooling, verify imports and hash,
then run `info`, `check-config`, pair to a disposable server and exercise `run`.
Using a CLI on the development workstation proves execution of that file, not
coverage on an unprovisioned host or a true standard-user account.
