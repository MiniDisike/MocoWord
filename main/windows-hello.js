'use strict';



const path = require('path');
const { spawn } = require('child_process');

function powershellPath() {
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  return path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

const PS_SCRIPT = `
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
  function Await-WinRt($op, $type) {
    $asTask = $asTaskGeneric.MakeGenericMethod($type)
    $task = $asTask.Invoke($null, @($op))
    $task.Wait(90000) | Out-Null
    return $task.Result
  }
  $null = [Windows.Security.Credentials.UI.UserConsentVerifier,Windows.Security.Credentials.UI,ContentType=WindowsRuntime]
  if ($env:COMO_HELLO_MODE -eq 'check') {
    $avail = Await-WinRt ([Windows.Security.Credentials.UI.UserConsentVerifier]::CheckAvailabilityAsync()) ([Windows.Security.Credentials.UI.UserConsentVerifierAvailability])
    Write-Output ("RESULT:" + $avail)
  } else {
    $msg = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([string]$env:COMO_HELLO_MSG_B64))
    $res = Await-WinRt ([Windows.Security.Credentials.UI.UserConsentVerifier]::RequestVerificationAsync($msg)) ([Windows.Security.Credentials.UI.UserConsentVerificationResult])
    Write-Output ("RESULT:" + $res)
  }
} catch {
  Write-Output ("ERROR:" + $_.Exception.Message)
  exit 1
}
`;

function encodeCommand(script) {
  return Buffer.from(String(script), 'utf16le').toString('base64');
}

function runPowerShell({ mode, message = '', timeoutMs = 15000, spawnImpl = spawn, platform = process.platform }) {
  return new Promise((resolve) => {
    if (platform !== 'win32') {
      resolve({ ok: false, status: 'unsupported', detail: 'not-windows' });
      return;
    }
    let child;
    try {
      child = spawnImpl(
        powershellPath(),
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodeCommand(PS_SCRIPT)],
        {
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            ...process.env,
            COMO_HELLO_MODE: mode === 'check' ? 'check' : 'verify',
            COMO_HELLO_MSG_B64: Buffer.from(String(message || ''), 'utf8').toString('base64'),
          },
        }
      );
    } catch (err) {
      resolve({ ok: false, status: 'spawn-failed', detail: err && err.message ? err.message : String(err) });
      return;
    }
    let out = '';
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch (_) {
        
      }
      finish({ ok: false, status: 'timeout', detail: 'powershell timeout' });
    }, Math.max(3000, Number(timeoutMs) || 15000));
    if (typeof timer.unref === 'function') timer.unref();
    child.stdout?.on('data', (chunk) => {
      out += String(chunk);
      if (out.length > 8192) out = out.slice(-8192);
    });
    child.stderr?.on('data', () => {
      
    });
    child.on('error', (err) => finish({ ok: false, status: 'spawn-failed', detail: err.message }));
    child.on('close', (code) => {
      const match = out.match(/^RESULT:([A-Za-z]+)\s*$/m);
      if (match) {
        finish({ ok: true, status: match[1], detail: '' });
        return;
      }
      const err = out.match(/^ERROR:(.*)$/m);
      finish({ ok: false, status: code === 0 ? 'no-result' : 'error', detail: err ? err[1].trim() : '' });
    });
  });
}

function createWindowsHelloVerifier({ spawnImpl = spawn, platform = process.platform } = {}) {
  return {
    kind: 'windows-hello',
    async available() {
      if (platform !== 'win32') return { available: false, reason: 'unsupported' };
      const res = await runPowerShell({ mode: 'check', timeoutMs: 12000, spawnImpl, platform });
      if (res.ok && res.status === 'Available') return { available: true, reason: 'available' };
      return { available: false, reason: res.status || 'unavailable' };
    },
    async verify(message) {
      if (platform !== 'win32') return { ok: false, code: 'unsupported' };
      const res = await runPowerShell({
        mode: 'verify',
        message: String(message || 'Verify your identity to continue vault recovery'),
        timeoutMs: 95000,
        spawnImpl,
        platform,
      });
      if (res.ok && res.status === 'Verified') return { ok: true };
      return { ok: false, code: res.status === 'Canceled' ? 'canceled' : 'failed', detail: res.status };
    },
  };
}

module.exports = {
  createWindowsHelloVerifier,
  runPowerShell,
  PS_SCRIPT,
};
