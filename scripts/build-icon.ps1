param(
  [string]$Source = (Join-Path $PSScriptRoot '..\assets\icon-source.png'),
  [string]$IcoOut = (Join-Path $PSScriptRoot '..\assets\icon.ico'),
  [string]$PngOut = (Join-Path $PSScriptRoot '..\assets\icon.png')
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$sourcePath = [System.IO.Path]::GetFullPath($Source)
$icoPath = [System.IO.Path]::GetFullPath($IcoOut)
$pngPath = [System.IO.Path]::GetFullPath($PngOut)

if (-not (Test-Path -LiteralPath $sourcePath)) {
  throw "找不到图标源文件：$sourcePath"
}

Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;

public static class ComoIconBuilder
{
    private static readonly int[] DefaultSizes = new int[] {
        16, 20, 24, 28, 32, 36, 40, 48, 56, 64, 72, 80, 96, 128, 256
    };

    public static Bitmap RenderSquare(Bitmap source, int size)
    {
        var bmp = new Bitmap(size, size, PixelFormat.Format32bppArgb);
        using (var g = Graphics.FromImage(bmp))
        using (var attrs = new ImageAttributes())
        {
            g.Clear(Color.Transparent);
            g.CompositingMode = CompositingMode.SourceOver;
            g.CompositingQuality = CompositingQuality.HighQuality;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.SmoothingMode = SmoothingMode.HighQuality;
            g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;

            double scale = Math.Min((double)size / source.Width, (double)size / source.Height);
            int drawW = Math.Max(1, (int)Math.Round(source.Width * scale));
            int drawH = Math.Max(1, (int)Math.Round(source.Height * scale));
            int dx = (size - drawW) / 2;
            int dy = (size - drawH) / 2;
            g.DrawImage(source, new Rectangle(dx, dy, drawW, drawH), 0, 0, source.Width, source.Height, GraphicsUnit.Pixel, attrs);
        }
        return bmp;
    }

    private static byte[] RenderPngBytes(Bitmap source, int size)
    {
        using (var bmp = RenderSquare(source, size))
        using (var ms = new MemoryStream())
        {
            bmp.Save(ms, ImageFormat.Png);
            return ms.ToArray();
        }
    }

    private static byte[] RenderDib32(Bitmap source, int size)
    {
        using (var bmp = RenderSquare(source, size))
        {
            int xorBytes = size * size * 4;
            int maskRow = ((size + 31) / 32) * 4;
            int andBytes = maskRow * size;
            int total = 40 + xorBytes + andBytes;
            byte[] result = new byte[total];
            using (var bw = new BinaryWriter(new MemoryStream(result)))
            {
                bw.Write(40);              // biSize
                bw.Write(size);            // biWidth
                bw.Write(size * 2);        // biHeight (XOR + AND)
                bw.Write((short)1);        // biPlanes
                bw.Write((short)32);       // biBitCount
                bw.Write(0);               // biCompression = BI_RGB
                bw.Write(xorBytes + andBytes); // biSizeImage
                bw.Write(0);               // biXPelsPerMeter
                bw.Write(0);               // biYPelsPerMeter
                bw.Write(0);               // biClrUsed
                bw.Write(0);               // biClrImportant
            }
            var data = bmp.LockBits(new Rectangle(0, 0, size, size), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
            try
            {
                byte[] row = new byte[size * 4];
                int offset = 40;
                for (int y = size - 1; y >= 0; y--)
                {
                    IntPtr src = new IntPtr(data.Scan0.ToInt64() + (long)y * data.Stride);
                    Marshal.Copy(src, row, 0, row.Length);
                    Buffer.BlockCopy(row, 0, result, offset, row.Length);
                    offset += row.Length;
                }
            }
            finally
            {
                bmp.UnlockBits(data);
            }
            // AND mask 全零：32 位图标由 alpha 通道决定透明度与边缘混合
            return result;
        }
    }

    public static void Build(string sourcePath, string icoPath, string pngPath, string logPath)
    {
        byte[] srcBytes = File.ReadAllBytes(sourcePath);
        using (var srcStream = new MemoryStream(srcBytes))
        using (var source = new Bitmap(srcStream))
        {
            // 512×512 透明方形 PNG：宽高比保持不变（原图 898×859，上下各留少量透明边）
            var pngBytes = RenderPngBytes(source, 512);
            File.WriteAllBytes(pngPath, pngBytes);

            var frames = new List<byte[]>();
            foreach (int size in DefaultSizes)
            {
                frames.Add(size >= 256 ? RenderPngBytes(source, size) : RenderDib32(source, size));
            }

            using (var fs = new FileStream(icoPath, FileMode.Create, FileAccess.Write))
            using (var bw = new BinaryWriter(fs))
            {
                bw.Write((short)0); // reserved
                bw.Write((short)1); // type = icon
                bw.Write((short)DefaultSizes.Length);
                int offset = 6 + DefaultSizes.Length * 16;
                for (int i = 0; i < DefaultSizes.Length; i++)
                {
                    int size = DefaultSizes[i];
                    byte[] frame = frames[i];
                    bw.Write((byte)(size >= 256 ? 0 : size));
                    bw.Write((byte)(size >= 256 ? 0 : size));
                    bw.Write((byte)0);
                    bw.Write((byte)0);
                    bw.Write((short)1);
                    bw.Write((short)32);
                    bw.Write((uint)frame.Length);
                    bw.Write((uint)offset);
                    offset += frame.Length;
                }
                foreach (byte[] frame in frames)
                {
                    bw.Write(frame);
                }
            }

            var lines = new List<string>();
            lines.Add("source=" + source.Width + "x" + source.Height + " " + source.PixelFormat);
            lines.Add("icon.png=512x512");
            lines.Add("icon.ico=" + DefaultSizes.Length + " sizes: " + string.Join(",", DefaultSizes));
            if (!string.IsNullOrEmpty(logPath)) File.WriteAllLines(logPath, lines);
        }
    }
}
'@

$log = Join-Path ([System.IO.Path]::GetTempPath()) ("como-icon-build-" + [Guid]::NewGuid().ToString('N') + ".txt")
try {
  [ComoIconBuilder]::Build($sourcePath, $icoPath, $pngPath, $log)
  Get-Content -LiteralPath $log | ForEach-Object { Write-Output $_ }
} finally {
  if (Test-Path -LiteralPath $log) { Remove-Item -LiteralPath $log -Force }
}
Write-Output "wrote $icoPath"
Write-Output "wrote $pngPath"
