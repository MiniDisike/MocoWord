param(
  [string]$SourceDir = "F:\linyu\Pictures\下载图片\图标",
  [string]$OutDir = (Join-Path $PSScriptRoot "..\assets\file-icons")
)

Add-Type -AssemblyName System.Drawing

$map = @(
  @{ Name = 'md';   Source = 'minimalist-flat-MDicon.png' },
  @{ Name = 'txt';  Source = 'minimalist-flat-txticon.png' },
  @{ Name = 'code'; Source = 'minimalist-flat-HTMLicon.png' },
  @{ Name = 'doc';  Source = 'wendangicon.png' }
)
$sizes = @(256, 128, 64, 48, 32, 24, 16)

function New-IconBitmap([System.Drawing.Image]$src, [int]$size) {
  $bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.Clear([System.Drawing.Color]::Transparent)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $scale = [Math]::Min($size / $src.Width, $size / $src.Height)
  $w = [int][Math]::Round($src.Width * $scale)
  $h = [int][Math]::Round($src.Height * $scale)
  $x = [int](($size - $w) / 2)
  $y = [int](($size - $h) / 2)
  $g.DrawImage($src, $x, $y, $w, $h)
  $g.Dispose()
  return $bmp
}

function Get-Pixels([System.Drawing.Bitmap]$bmp) {
  $rect = New-Object System.Drawing.Rectangle(0, 0, $bmp.Width, $bmp.Height)
  $data = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $stride = $data.Stride
  $bytes = New-Object byte[] ($stride * $bmp.Height)
  [System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $bytes, 0, $bytes.Length)
  $bmp.UnlockBits($data)
  return @{ Bytes = $bytes; Stride = $stride }
}

function Get-BmpEntryBytes([System.Drawing.Bitmap]$bmp) {
  $size = $bmp.Width
  $pixels = Get-Pixels $bmp
  $ms = New-Object System.IO.MemoryStream
  $bw = New-Object System.IO.BinaryWriter($ms)
  $bw.Write([int]40); $bw.Write([int]$size); $bw.Write([int]($size * 2))
  $bw.Write([int16]1); $bw.Write([int16]32); $bw.Write([int]0)
  $bw.Write([int]($size * $size * 4)); $bw.Write([int]0); $bw.Write([int]0); $bw.Write([int]0); $bw.Write([int]0)
  for ($y = $size - 1; $y -ge 0; $y--) {
    $row = $y * $pixels.Stride
    for ($x = 0; $x -lt $size; $x++) {
      $i = $row + $x * 4
      $bw.Write($pixels.Bytes[$i]); $bw.Write($pixels.Bytes[$i + 1])
      $bw.Write($pixels.Bytes[$i + 2]); $bw.Write($pixels.Bytes[$i + 3])
    }
  }
  $maskStride = [int]([Math]::Ceiling($size / 32) * 4)
  for ($y = $size - 1; $y -ge 0; $y--) {
    $row = $y * $pixels.Stride
    $mask = New-Object byte[] $maskStride
    for ($x = 0; $x -lt $size; $x++) {
      if ($pixels.Bytes[$row + $x * 4 + 3] -eq 0) {
        $mask[[int][Math]::Floor($x / 8)] = $mask[[int][Math]::Floor($x / 8)] -bor (0x80 -shr ($x % 8))
      }
    }
    $bw.Write($mask)
  }
  $bw.Flush()
  return ,$ms.ToArray()
}

function Write-Ico([string]$outFile, [System.Drawing.Image]$src) {
  $entries = @()
  foreach ($size in $sizes) {
    $bmp = New-IconBitmap $src $size
    if ($size -ge 256) {
      $ms = New-Object System.IO.MemoryStream
      $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
      $entries += [pscustomobject]@{ Size = $size; Bytes = [byte[]]$ms.ToArray() }
    } else {
      $entries += [pscustomobject]@{ Size = $size; Bytes = [byte[]](Get-BmpEntryBytes $bmp) }
    }
    $bmp.Dispose()
  }
  $stream = [System.IO.File]::Create($outFile)
  $bw = New-Object System.IO.BinaryWriter($stream)
  $bw.Write([int16]0); $bw.Write([int16]1); $bw.Write([int16]$entries.Count)
  $offset = 6 + 16 * $entries.Count
  foreach ($e in $entries) {
    $dim = if ($e.Size -ge 256) { 0 } else { $e.Size }
    $bw.Write([byte]$dim); $bw.Write([byte]$dim); $bw.Write([byte]0); $bw.Write([byte]0)
    $bw.Write([int16]1); $bw.Write([int16]32)
    $bw.Write([int]$e.Bytes.Length); $bw.Write([int]$offset)
    $offset += $e.Bytes.Length
  }
  foreach ($e in $entries) { $bw.Write([byte[]]$e.Bytes) }
  $bw.Flush()
  $bw.Close()
}

foreach ($item in $map) {
  $source = Join-Path $SourceDir $item.Source
  if (-not (Test-Path $source)) {
    Write-Warning "缺少设计稿：$source"
    continue
  }
  $img = [System.Drawing.Image]::FromFile($source)
  try {
    $png = New-IconBitmap $img 256
    $png.Save((Join-Path $OutDir "$($item.Name).png"), [System.Drawing.Imaging.ImageFormat]::Png)
    $png.Dispose()
    Write-Ico (Join-Path $OutDir "$($item.Name).ico") $img
    Write-Host "built $($item.Name) from $($item.Source)"
  } finally {
    $img.Dispose()
  }
}
