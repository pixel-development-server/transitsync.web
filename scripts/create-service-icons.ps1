# ===========================================================================
#  TransitSync - create distinct desktop icons for the START / STOP controls.
#
#  Uses only Windows PowerShell + System.Drawing. The generated .ico files wrap
#  a small PNG in an ICO container, which modern Windows shortcuts accept.
#  Safe to re-run; existing icons are overwritten with the same artwork.
# ===========================================================================
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$assets = Join-Path (Split-Path -Parent $PSScriptRoot) 'assets'
if (-not (Test-Path $assets)) { New-Item -ItemType Directory -Path $assets -Force | Out-Null }

function New-ServiceIcon {
  param(
    [string] $Path,
    [string] $Shape,
    [System.Drawing.Color] $Color
  )

  $bitmap = New-Object System.Drawing.Bitmap 32, 32
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $graphics.Clear([System.Drawing.Color]::Transparent)

  $fill = New-Object System.Drawing.SolidBrush($Color)
  $border = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 10, 18, 30), 2)
  $graphics.FillEllipse($fill, 1, 1, 30, 30)
  $graphics.DrawEllipse($border, 1, 1, 30, 30)

  $white = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
  if ($Shape -eq 'play') {
    [System.Drawing.Point[]] $triangle = @(
      (New-Object System.Drawing.Point 12, 9),
      (New-Object System.Drawing.Point 12, 23),
      (New-Object System.Drawing.Point 24, 16)
    )
    $graphics.FillPolygon($white, $triangle)
  } else {
    $graphics.FillRectangle($white, 10, 10, 12, 12)
  }

  $pngStream = New-Object System.IO.MemoryStream
  $bitmap.Save($pngStream, [System.Drawing.Imaging.ImageFormat]::Png)
  $png = $pngStream.ToArray()

  # ICONDIR + one ICONDIRENTRY pointing at the embedded PNG.
  $icoStream = New-Object System.IO.MemoryStream
  $writer = New-Object System.IO.BinaryWriter($icoStream)
  $writer.Write([uint16] 0)
  $writer.Write([uint16] 1)
  $writer.Write([uint16] 1)
  $writer.Write([byte] 32)
  $writer.Write([byte] 32)
  $writer.Write([byte] 0)
  $writer.Write([byte] 0)
  $writer.Write([uint16] 1)
  $writer.Write([uint16] 32)
  $writer.Write([uint32] $png.Length)
  $writer.Write([uint32] 22)
  $writer.Write($png)
  $writer.Flush()
  [System.IO.File]::WriteAllBytes($Path, $icoStream.ToArray())

  $graphics.Dispose()
  $fill.Dispose()
  $border.Dispose()
  $white.Dispose()
  $bitmap.Dispose()
  $pngStream.Dispose()
  $icoStream.Dispose()
  $writer.Dispose()
}

New-ServiceIcon -Path (Join-Path $assets 'transitsync-start.ico') -Shape 'play'  -Color ([System.Drawing.Color]::FromArgb(255, 22, 163, 74))
New-ServiceIcon -Path (Join-Path $assets 'transitsync-stop.ico')  -Shape 'stop'  -Color ([System.Drawing.Color]::FromArgb(255, 220, 38, 38))

Write-Output 'Created TransitSync START and STOP icons.'
