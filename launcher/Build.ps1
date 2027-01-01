param([string]$OutputPath)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$iconPath = Join-Path $root 'art\moss.ico'
$compiler = Join-Path ([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()) 'csc.exe'
$sizes = @(16, 24, 32, 48, 64, 128, 256)
$frames = [System.Collections.Generic.List[byte[]]]::new()

function Fill-Circle($graphics, [string]$color, [int]$x, [int]$y, [int]$diameter) {
    $brush = [Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml($color))
    try { $graphics.FillEllipse($brush, $x, $y, $diameter, $diameter) }
    finally { $brush.Dispose() }
}

foreach ($size in $sizes) {
    $bitmap = [Drawing.Bitmap]::new($size, $size, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    $outline = [Drawing.Drawing2D.GraphicsPath]::new()
    $panel = [Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml('#101218'))
    $rim = [Drawing.Pen]::new([Drawing.ColorTranslator]::FromHtml('#535963'), 2)
    $frame = [IO.MemoryStream]::new()
    try {
        $graphics.SmoothingMode = 'AntiAlias'
        $graphics.ScaleTransform($size / 64.0, $size / 64.0)
        $outline.AddArc(2, 2, 22, 22, 180, 90)
        $outline.AddArc(40, 2, 22, 22, 270, 90)
        $outline.AddArc(40, 40, 22, 22, 0, 90)
        $outline.AddArc(2, 40, 22, 22, 90, 90)
        $outline.CloseFigure()
        $graphics.FillPath($panel, $outline)
        $graphics.DrawPath($rim, $outline)
        Fill-Circle $graphics '#B4BAC4' 10 10 44
        Fill-Circle $graphics '#30343E' 13 13 38
        Fill-Circle $graphics '#08090D' 17 17 30
        Fill-Circle $graphics '#881628' 21 21 22
        Fill-Circle $graphics '#FF263D' 25 25 14
        Fill-Circle $graphics '#FFE8EA' 28 27 5
        $bitmap.Save($frame, [Drawing.Imaging.ImageFormat]::Png)
        $frames.Add($frame.ToArray())
    }
    finally {
        $frame.Dispose()
        $rim.Dispose()
        $panel.Dispose()
        $outline.Dispose()
        $graphics.Dispose()
        $bitmap.Dispose()
    }
}

$writer = [IO.BinaryWriter]::new([IO.File]::Create($iconPath))
try {
    $writer.Write([uint16]0)
    $writer.Write([uint16]1)
    $writer.Write([uint16]$frames.Count)
    $offset = 6 + 16 * $frames.Count
    for ($i = 0; $i -lt $sizes.Count; $i++) {
        $dimension = [byte]($sizes[$i] % 256)
        $writer.Write($dimension)
        $writer.Write($dimension)
        $writer.Write([uint16]0)
        $writer.Write([uint16]1)
        $writer.Write([uint16]32)
        $writer.Write([uint32]$frames[$i].Length)
        $writer.Write([uint32]$offset)
        $offset += $frames[$i].Length
    }
    foreach ($frame in $frames) { $writer.Write($frame) }
}
finally { $writer.Dispose() }

$exe = if ($OutputPath) { [IO.Path]::GetFullPath($OutputPath) } else { Join-Path $root 'MOSS.exe' }
$core = Join-Path $root 'Microsoft.Web.WebView2.Core.dll'
& $compiler /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Web.Extensions.dll "/reference:$core" "/win32icon:$iconPath" "/out:$exe" (Join-Path $PSScriptRoot 'Launcher.cs') (Join-Path $PSScriptRoot 'OutputMeter.cs')
if ($LASTEXITCODE -ne 0) { throw "Launcher compilation failed ($LASTEXITCODE)." }
Write-Output $exe
