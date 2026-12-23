'use strict';



const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const WATCH_FILE = '.access-watch';


const ACCESS_CANARIES = [
  '.inkwell/.access-watch',
  '.inkwell/access.json',
  '.inkwell/~$index.docx',
  '资料/~$资料缓存.docx',
  '便签/~$便签缓存.tmp',
  '~$MoCoWord缓存.tmp',
];

const PS_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;

public static class MokeOplock {
  const uint GENERIC_READ = 0x80000000;
  const uint OPEN_EXISTING = 3;
  const uint FILE_FLAG_OVERLAPPED = 0x40000000;
  const uint FSCTL_REQUEST_OPLOCK_LEVEL_1 = 0x00090000;
  const int ERROR_IO_PENDING = 997;
  [StructLayout(LayoutKind.Sequential)]
  struct OVERLAPPED { public IntPtr Internal; public IntPtr InternalHigh; public int Offset; public int OffsetHigh; public IntPtr hEvent; }

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr sec, uint creation, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool DeviceIoControl(IntPtr h, uint code, IntPtr inBuf, uint inSize, IntPtr outBuf, uint outSize, out uint bytes, ref OVERLAPPED ov);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern IntPtr CreateEventW(IntPtr attrs, bool manual, bool initial, IntPtr name);
  [DllImport("kernel32.dll")]
  static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool CancelIoEx(IntPtr h, IntPtr ov);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool GetOverlappedResult(IntPtr h, ref OVERLAPPED ov, out uint transferred, bool wait);
  [DllImport("kernel32.dll")]
  static extern bool CloseHandle(IntPtr h);

  static bool readySignalled = false;
  static void SignalReady() {
    if (readySignalled) return;
    lock (typeof(MokeOplock)) {
      if (readySignalled) return;
      readySignalled = true;
      Console.Out.WriteLine("READY");
      Console.Out.Flush();
    }
  }

  public static string Once(string path, uint timeoutMs) {
    IntPtr h = CreateFileW(path, GENERIC_READ, 7, IntPtr.Zero, OPEN_EXISTING, FILE_FLAG_OVERLAPPED, IntPtr.Zero);
    if (h == new IntPtr(-1)) return "ERROR " + Marshal.GetLastWin32Error();
    IntPtr ev = CreateEventW(IntPtr.Zero, true, false, IntPtr.Zero);
    var ov = new OVERLAPPED { hEvent = ev };
    uint bytes;
    bool ok = DeviceIoControl(h, FSCTL_REQUEST_OPLOCK_LEVEL_1, IntPtr.Zero, 0, IntPtr.Zero, 0, out bytes, ref ov);
    int err = Marshal.GetLastWin32Error();
    if (!ok && err != ERROR_IO_PENDING) { CloseHandle(ev); CloseHandle(h); return "ERROR " + err; }
    SignalReady();
    uint w = WaitForSingleObject(ev, timeoutMs);
    if (w != 0) {
      // 超时时异步 I/O 可能仍未完成：先取消并等待完成，再关闭句柄。
      CancelIoEx(h, IntPtr.Zero);
      uint transferred;
      GetOverlappedResult(h, ref ov, out transferred, true);
    }
    CloseHandle(ev);
    CloseHandle(h);
    if (w == 0) return "BROKEN";
    return "TIMEOUT";
  }

  public static void WatchAll(string[] paths) {
    foreach (string raw in paths) {
      string path = raw;
      Thread thread = new Thread(() => {
        while (true) {
          string r = Once(path, 86400000);
          if (r == "BROKEN") {
            Console.Out.WriteLine("ACCESS " + path + " " + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            Console.Out.Flush();
            Thread.Sleep(120);
          } else if (r == "TIMEOUT") {
            // 重新请求
          } else {
            Thread.Sleep(2000);
          }
        }
      });
      thread.IsBackground = true;
      thread.Start();
    }
  }
}
'@
$files = [string]$env:MOKE_WATCH_FILES
if (-not $files) { exit 1 }
[MokeOplock]::WatchAll($files.Split('|'))
while ($true) { Start-Sleep -Seconds 3600 }
`;

function powershellPath() {
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  return path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

class AccessWatcher {
  constructor({ onAccess, spawnImpl = spawn, platform = process.platform } = {}) {
    this.onAccess = onAccess;
    this.spawnImpl = spawnImpl;
    this.platform = platform;
    this.child = null;
    this.root = '';
    this.canary = '';
    this.buffer = '';
    this.ready = false;
    this.restartDelayMs = 0;
    this.restartAt = 0;
  }

  get watching() {
    return Boolean(this.child && this.ready);
  }

  start(root, canaries = ACCESS_CANARIES) {
    if (this.platform !== 'win32') return;
    if (Date.now() < this.restartAt) return;
    const target = root ? path.resolve(root) : '';
    if (!target) return;
    if (this.root === target && this.child) return;
    this.stop();
    this.root = target;
    this.ready = false;
    this.buffer = '';
    const files = [];
    for (const rel of canaries) {
      const file = path.join(target, ...String(rel).split('/'));
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(64));
        files.push(file);
      } catch (_) {
        
      }
    }
    if (!files.length) {
      this.root = '';
      return;
    }
    this.canary = files[0];
    let child;
    try {
      child = this.spawnImpl(
        powershellPath(),
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-EncodedCommand',
          Buffer.from(PS_SCRIPT, 'utf16le').toString('base64'),
        ],
        {
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env, MOKE_WATCH_FILES: files.join('|') },
        }
      );
    } catch (_) {
      this.root = '';
      return;
    }
    this.child = child;
    child.stdout?.on('data', (chunk) => this.onData(chunk));
    child.stderr?.on('data', () => {
      
    });
    child.on('error', () => {
      if (this.child === child) {
        this.child = null;
        this.ready = false;
      }
    });
    child.on('exit', () => {
      if (this.child !== child) return;
      this.child = null;
      this.ready = false;
      
      this.restartDelayMs = Math.min(60000, this.restartDelayMs ? this.restartDelayMs * 2 : 5000);
      this.restartAt = Date.now() + this.restartDelayMs;
    });
  }

  onData(chunk) {
    this.buffer += String(chunk);
    if (this.buffer.length > 8192) this.buffer = this.buffer.slice(-4096);
    let index;
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (line === 'READY') {
        this.ready = true;
        continue;
      }
      if (!line.startsWith('ACCESS ')) continue;
      const rest = line.slice(7);
      const split = rest.lastIndexOf(' ');
      const at = Number(split >= 0 ? rest.slice(split + 1) : '') || Date.now();
      try {
        this.onAccess?.({ root: this.root, at });
      } catch (_) {
        
      }
    }
  }

  stop() {
    const child = this.child;
    this.child = null;
    this.root = '';
    this.ready = false;
    this.buffer = '';
    if (!child) return;
    try {
      child.kill();
    } catch (_) {
      
    }
  }
}

module.exports = { AccessWatcher, WATCH_FILE, ACCESS_CANARIES, PS_SCRIPT };
