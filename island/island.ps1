# WordVault Island - a Dynamic Island-style capture bar pinned to the top-center of the screen.
# Word mode: copy a word / phrase / sentence -> hotkey -> meaning -> save.
# Note mode: quick notes & reminders ("Make a cup of coffee tomorrow").
# Runs on Windows' own signed PowerShell + WPF, so Smart App Control allows it.
# NOTE: keep this file ASCII-only (Windows PowerShell 5.1 reads BOM-less files as ANSI). Use [char] codes / XML entities.
# Design: ui-ux-pro-max -> Dark Mode (OLED) + AI-Native UI; Notes palette amber accent; Fluent vector icons, no emoji.

param([int]$Port = 47821)
$ErrorActionPreference = 'Continue'

Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Windows.Forms, System.Drawing, System.Net.Http, System.Speech

$mutex = New-Object System.Threading.Mutex($false, 'Local\WordVaultIsland')
if (-not $mutex.WaitOne(0)) { exit }

$Root    = Split-Path $PSScriptRoot -Parent
$Api     = "http://127.0.0.1:$Port"
$DataDir = Join-Path $env:APPDATA 'WordVault'
New-Item -ItemType Directory -Force $DataDir | Out-Null
$LogFile = Join-Path $DataDir 'island.log'
function Log($m) { try { "[$(Get-Date -Format o)] $m" | Out-File $LogFile -Append -Encoding utf8 } catch {} }

$BULLET = [string][char]0x2022; $MIDDOT = [string][char]0x00B7; $CHECK = [string][char]0x2713; $ELL = [string][char]0x2026; $TIMES = [string][char]0x00D7

# ---------------------------------------------------------------- native helpers
Add-Type -ReferencedAssemblies System.Net.Http, System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes, WindowsBase -TypeDefinition @'
using System;
using System.Text;
using System.Net.Http;
using System.Threading.Tasks;
using System.Runtime.InteropServices;
namespace WV {
  public static class Native {
    [DllImport("user32.dll")] public static extern bool RegisterHotKey(IntPtr h, int id, uint mods, uint vk);
    [DllImport("user32.dll")] public static extern bool UnregisterHotKey(IntPtr h, int id);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
    [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr h, int i, int v);
    public struct RECT { public int L, T, R, B; }
    public static string Title(IntPtr h) { var s = new StringBuilder(512); GetWindowText(h, s, 512); return s.ToString(); }
    public static string ClassOf(IntPtr h) { var s = new StringBuilder(256); GetClassName(h, s, 256); return s.ToString(); }
    public static uint Pid(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); return p; }
    public static bool IsFullscreen(IntPtr h) {
      if (h == IntPtr.Zero) return false;
      string c = ClassOf(h);
      if (c == "Progman" || c == "WorkerW" || c == "Shell_TrayWnd") return false;
      RECT r; if (!GetWindowRect(h, out r)) return false;
      var b = System.Windows.Forms.Screen.FromHandle(h).Bounds;
      return r.L <= b.Left && r.T <= b.Top && r.R >= b.Right && r.B >= b.Bottom;
    }
    public static void MakeToolWindow(IntPtr h) { int ex = GetWindowLong(h, -20); SetWindowLong(h, -20, (ex | 0x80) & ~0x40000); }
    [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
  }
  // Microphone recording through winmm MCI (built into Windows). 16 kHz mono 16-bit WAV.
  public static class Rec {
    [DllImport("winmm.dll", CharSet = CharSet.Unicode)] static extern int mciSendString(string cmd, StringBuilder ret, int len, IntPtr cb);
    [DllImport("winmm.dll", CharSet = CharSet.Unicode)] static extern bool mciGetErrorString(int err, StringBuilder buf, int len);
    static string Run(string c) {
      var sb = new StringBuilder(256); int e = mciSendString(c, sb, 256, IntPtr.Zero);
      if (e != 0) { var eb = new StringBuilder(256); mciGetErrorString(e, eb, 256); return "ERR:" + eb.ToString(); }
      return sb.ToString();
    }
    public static string Start() {
      Run("close wvrec");
      string r = Run("open new type waveaudio alias wvrec"); if (r.StartsWith("ERR:")) return r;
      Run("set wvrec bitspersample 16 samplespersec 16000 channels 1 bytespersec 32000 alignment 2");
      return Run("record wvrec");
    }
    public static string Stop(string path) { Run("stop wvrec"); string r = Run("save wvrec \"" + path + "\""); Run("close wvrec"); return r; }
    public static void Cancel() { Run("stop wvrec"); Run("close wvrec"); }
  }
  // "Grab without copying": read the selected text from the app in front.
  // 1) UI Automation (no clipboard involved)  2) optional simulated Ctrl+C (caller decides when that is safe).
  public static class Grab {
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    static bool Down(int vk) { return (GetAsyncKeyState(vk) & 0x8000) != 0; }
    static string Uia() {
      string result = null;
      var t = new System.Threading.Thread(() => {
        try {
          var el = System.Windows.Automation.AutomationElement.FocusedElement;
          object p;
          if (el != null && el.TryGetCurrentPattern(System.Windows.Automation.TextPattern.Pattern, out p)) {
            var sel = ((System.Windows.Automation.TextPattern)p).GetSelection();
            if (sel != null && sel.Length > 0) {
              string s = sel[0].GetText(4000);
              if (!string.IsNullOrWhiteSpace(s)) result = s + "\u001F" + Around(sel[0], s);
            }
          }
        } catch { }
      });
      t.IsBackground = true; t.SetApartmentState(System.Threading.ApartmentState.MTA); t.Start();
      return t.Join(900) ? result : null;
    }
    // The text around the selection (its paragraph, or ~400 characters either side), so we can find its sentence.
    static string Around(System.Windows.Automation.Text.TextPatternRange sel, string s) {
      string ctx = null;
      try { var r = sel.Clone(); r.ExpandToEnclosingUnit(System.Windows.Automation.Text.TextUnit.Paragraph); ctx = r.GetText(3000); } catch { }
      if (ctx == null || ctx.Trim().Length < s.Trim().Length + 30) {
        try {
          var r = sel.Clone();
          r.MoveEndpointByUnit(System.Windows.Automation.Text.TextPatternRangeEndpoint.Start, System.Windows.Automation.Text.TextUnit.Character, -400);
          r.MoveEndpointByUnit(System.Windows.Automation.Text.TextPatternRangeEndpoint.End, System.Windows.Automation.Text.TextUnit.Character, 400);
          string w = r.GetText(3000);
          if (!string.IsNullOrEmpty(w) && (ctx == null || w.Length > ctx.Length)) ctx = w;
        } catch { }
      }
      return ctx ?? "";
    }
    static bool Copy(int timeoutMs) {
      var sw = System.Diagnostics.Stopwatch.StartNew();
      // wait for the hotkey's Shift/Alt/Win to be released, so we send Ctrl+C and not Ctrl+Shift+C (DevTools!)
      while ((Down(0x10) || Down(0x12) || Down(0x5B) || Down(0x5C)) && sw.ElapsedMilliseconds < 700) System.Threading.Thread.Sleep(10);
      if (Down(0x10) || Down(0x12) || Down(0x5B) || Down(0x5C)) return false;
      uint seq = Native.GetClipboardSequenceNumber();
      bool ctrl = Down(0x11);
      if (!ctrl) keybd_event(0x11, 0, 0, UIntPtr.Zero);
      keybd_event(0x43, 0, 0, UIntPtr.Zero); keybd_event(0x43, 0, 2, UIntPtr.Zero);
      if (!ctrl) keybd_event(0x11, 0, 2, UIntPtr.Zero);
      while (sw.ElapsedMilliseconds < timeoutMs) { if (Native.GetClipboardSequenceNumber() != seq) return true; System.Threading.Thread.Sleep(10); }
      return false;
    }
    /// Returns "U<text>" (from UI Automation), "C" (clipboard now holds the copied selection) or "" (nothing).
    public static Task<string> Run(bool allowCopy) {
      return Task.Run(() => {
        string u = Uia();
        if (!string.IsNullOrWhiteSpace(u)) return "U" + u;
        if (allowCopy && Copy(1300)) { System.Threading.Thread.Sleep(40); return "C"; }
        return "";
      });
    }
  }
  // Problem mode: screenshot of the window you were solving in, exactly as it is on screen.
  // The island excludes itself from screen capture for the moment of the shot, so it never appears in it.
  public static class Shot {
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Native.RECT r);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool SetWindowDisplayAffinity(IntPtr h, uint affinity);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out Native.RECT r, int size);
    public static byte[] Png(IntPtr h, IntPtr self) {
      if (h == IntPtr.Zero || IsIconic(h)) return null;
      Native.RECT fr;
      if (DwmGetWindowAttribute(h, 9, out fr, Marshal.SizeOf(typeof(Native.RECT))) != 0 && !GetWindowRect(h, out fr)) return null;
      var scr = System.Windows.Forms.Screen.FromHandle(h).Bounds;
      int L = Math.Max(fr.L, scr.Left), T = Math.Max(fr.T, scr.Top), R = Math.Min(fr.R, scr.Right), B = Math.Min(fr.B, scr.Bottom);
      int w = R - L, ht = B - T;
      if (w < 80 || ht < 80) return null;
      bool hidden = self != IntPtr.Zero && SetWindowDisplayAffinity(self, 0x11);   // WDA_EXCLUDEFROMCAPTURE (Windows 10 2004+)
      try {
        if (hidden) System.Threading.Thread.Sleep(60);   // let DWM compose one frame without the island
        using (var bmp = new System.Drawing.Bitmap(w, ht, System.Drawing.Imaging.PixelFormat.Format24bppRgb)) {
          using (var g = System.Drawing.Graphics.FromImage(bmp)) g.CopyFromScreen(L, T, 0, 0, new System.Drawing.Size(w, ht));
          using (var ms = new System.IO.MemoryStream()) { bmp.Save(ms, System.Drawing.Imaging.ImageFormat.Png); return ms.ToArray(); }
        }
      } finally { if (hidden) SetWindowDisplayAffinity(self, 0); }
    }
  }
  public class HotkeyHook {
    public Action<int> OnHotkey;
    public IntPtr Hook(IntPtr hwnd, int msg, IntPtr w, IntPtr l, ref bool handled) {
      if (msg == 0x0312 && OnHotkey != null) { handled = true; OnHotkey(w.ToInt32()); }
      return IntPtr.Zero;
    }
  }
  public static class Http {
    static readonly HttpClient C = new HttpClient() { Timeout = TimeSpan.FromSeconds(45) };
    public static async Task<string> Send(string method, string url, string body) {
      var req = new HttpRequestMessage(new HttpMethod(method), url);
      if (!string.IsNullOrEmpty(body)) req.Content = new StringContent(body, Encoding.UTF8, "application/json");
      var res = await C.SendAsync(req).ConfigureAwait(false);
      var text = await res.Content.ReadAsStringAsync().ConfigureAwait(false);
      if (!res.IsSuccessStatusCode) throw new Exception("HTTP " + (int)res.StatusCode + ": " + text);
      return text;
    }
    public static async Task<string> PostBytes(string url, byte[] data, string contentType) {
      var content = new ByteArrayContent(data);
      content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue(contentType);
      var res = await C.PostAsync(url, content).ConfigureAwait(false);
      var text = await res.Content.ReadAsStringAsync().ConfigureAwait(false);
      if (!res.IsSuccessStatusCode) throw new Exception("HTTP " + (int)res.StatusCode + ": " + text);
      return text;
    }
    public static bool Alive(string url) {
      try { var t = Send("GET", url, null); return t.Wait(1500) && t.Result.Contains("wordvault"); } catch { return false; }
    }
  }
}
'@

# ---------------------------------------------------------------- service
function Start-Service-IfNeeded {
  if ([WV.Http]::Alive("$Api/api/health")) { return $true }
  # Installed copies bring their own Node.js next to the app folder (..\node\node.exe); dev copies use the one on PATH.
  $node = Join-Path (Split-Path $Root -Parent) 'node\node.exe'
  if (-not (Test-Path $node)) { $node = (Get-Command node -ErrorAction SilentlyContinue).Source }
  if (-not $node) { Log 'node not found'; return $false }
  Start-Process -FilePath $node -ArgumentList '--no-warnings', "`"$Root\server\index.mjs`"" -WindowStyle Hidden -WorkingDirectory $Root
  for ($i = 0; $i -lt 20; $i++) { Start-Sleep -Milliseconds 250; if ([WV.Http]::Alive("$Api/api/health")) { return $true } }
  return $false
}
$null = Start-Service-IfNeeded

# Async HTTP: tasks are polled on the UI thread so callbacks never run off-thread.
$script:jobs = New-Object System.Collections.ArrayList
function Invoke-Api([string]$Method, [string]$Path, $Body, [scriptblock]$OnDone, $State) {
  $json = $null
  if ($null -ne $Body) { $json = ConvertTo-Json $Body -Depth 6 -Compress }
  $t = [WV.Http]::Send($Method, "$Api$Path", $json)
  [void]$script:jobs.Add(@{ Task = $t; OnDone = $OnDone; State = $State })
}
# DSA Forge (problem/attempt tracker) lives in its own service; Ctrl+Alt+P talks to it.
$ForgeApi = 'http://127.0.0.1:47831'
$ForgeDir = Join-Path (Split-Path $PSScriptRoot -Parent | Split-Path -Parent) 'dsa-forge'
# Optional extras: problem mode needs DSA Forge next to WordVault; Google Calendar needs Claude Code.
$HasForge  = Test-Path (Join-Path $ForgeDir 'service.cmd')
$HasClaude = [bool](Get-Command claude -ErrorAction SilentlyContinue) -or (Test-Path (Join-Path $env:USERPROFILE '.local\bin\claude.exe'))
function Invoke-Forge([string]$Method, [string]$Path, $Body, [scriptblock]$OnDone, $State) {
  $json = $null
  if ($null -ne $Body) { $json = ConvertTo-Json $Body -Depth 6 -Compress }
  $t = [WV.Http]::Send($Method, "$ForgeApi$Path", $json)
  [void]$script:jobs.Add(@{ Task = $t; OnDone = $OnDone; State = $State })
}
function Start-Forge-IfNeeded {
  try { $c = New-Object System.Net.Sockets.TcpClient; $c.Connect('127.0.0.1', 47831); $c.Close(); return $true } catch {}
  $svc = Join-Path $ForgeDir 'service.cmd'
  if (Test-Path $svc) { Start-Process conhost.exe -ArgumentList '--headless', 'cmd', '/c', "`"$svc`"" -WindowStyle Hidden; Log 'started DSA Forge service' }
  return $false
}

# ---------------------------------------------------------------- XAML
[xml]$xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="WordVault" Width="580" Height="780" WindowStyle="None" AllowsTransparency="True"
        Background="Transparent" Topmost="True" ShowInTaskbar="False" ShowActivated="False" ResizeMode="NoResize" AllowDrop="True"
        FontFamily="Segoe UI Variable Text, Segoe UI" UseLayoutRounding="True" TextOptions.TextFormattingMode="Ideal">
  <Window.Resources>
    <SolidColorBrush x:Key="TextPri" Color="#FFF5F5F7"/>
    <SolidColorBrush x:Key="TextSec" Color="#FFA1A1AA"/>
    <SolidColorBrush x:Key="TextTer" Color="#FF8E8E98"/>
    <SolidColorBrush x:Key="Hair" Color="#24FFFFFF"/>
    <SolidColorBrush x:Key="HoverBg" Color="#1AFFFFFF"/>
    <SolidColorBrush x:Key="Indigo" Color="#FF8B93FF"/>
    <SolidColorBrush x:Key="Amber" Color="#FFFBBF24"/>
    <FontFamily x:Key="Icons">Segoe Fluent Icons, Segoe MDL2 Assets</FontFamily>
    <FontFamily x:Key="Serif">Sitka Display, Georgia</FontFamily>

    <Style x:Key="Field" TargetType="TextBox">
      <Setter Property="Background" Value="Transparent"/>
      <Setter Property="Foreground" Value="{StaticResource TextPri}"/>
      <Setter Property="CaretBrush" Value="#FFF5F5F7"/>
      <Setter Property="BorderThickness" Value="0"/>
      <Setter Property="Padding" Value="0"/>
      <Setter Property="SelectionBrush" Value="#FF6366F1"/>
      <Setter Property="TextWrapping" Value="Wrap"/>
      <Setter Property="FocusVisualStyle" Value="{x:Null}"/>
    </Style>

    <Style x:Key="IconBtn" TargetType="Button">
      <Setter Property="Width" Value="32"/>
      <Setter Property="Height" Value="32"/>
      <Setter Property="Foreground" Value="{StaticResource TextSec}"/>
      <Setter Property="FontFamily" Value="{StaticResource Icons}"/>
      <Setter Property="FontSize" Value="13"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="FocusVisualStyle" Value="{x:Null}"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="b" CornerRadius="16" Background="Transparent" BorderThickness="1" BorderBrush="Transparent">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="b" Property="Background" Value="#1FFFFFFF"/><Setter Property="Foreground" Value="#FFF5F5F7"/></Trigger>
              <Trigger Property="IsPressed" Value="True"><Setter TargetName="b" Property="Background" Value="#2EFFFFFF"/></Trigger>
              <Trigger Property="IsKeyboardFocused" Value="True"><Setter TargetName="b" Property="BorderBrush" Value="#FF8B93FF"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>

    <Style x:Key="Pill" TargetType="Button">
      <Setter Property="Foreground" Value="{StaticResource TextSec}"/>
      <Setter Property="Background" Value="Transparent"/>
      <Setter Property="BorderBrush" Value="{StaticResource Hair}"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="Padding" Value="14,7"/>
      <Setter Property="FontSize" Value="13"/>
      <Setter Property="MinHeight" Value="34"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="FocusVisualStyle" Value="{x:Null}"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Grid>
              <Border x:Name="b" CornerRadius="17" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" Padding="{TemplateBinding Padding}">
                <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
              </Border>
              <Border x:Name="hl" CornerRadius="17" Background="#FFFFFFFF" Opacity="0" IsHitTestVisible="False"/>
              <Border x:Name="ring" CornerRadius="19" Margin="-3" BorderBrush="#FF8B93FF" BorderThickness="2" Opacity="0" IsHitTestVisible="False"/>
            </Grid>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="hl" Property="Opacity" Value="0.07"/></Trigger>
              <Trigger Property="IsPressed" Value="True"><Setter TargetName="hl" Property="Opacity" Value="0.14"/></Trigger>
              <Trigger Property="IsKeyboardFocused" Value="True"><Setter TargetName="ring" Property="Opacity" Value="1"/></Trigger>
              <Trigger Property="IsEnabled" Value="False"><Setter TargetName="b" Property="Opacity" Value="0.45"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
  </Window.Resources>

  <Grid>
    <Border x:Name="Island" HorizontalAlignment="Center" VerticalAlignment="Top" Margin="0,8,0,0"
            Width="236" Height="36" CornerRadius="18" Background="#FF000000" BorderThickness="1"
            AutomationProperties.Name="WordVault island">
      <Border.BorderBrush>
        <LinearGradientBrush StartPoint="0,0" EndPoint="0,1">
          <GradientStop Color="#40FFFFFF" Offset="0"/>
          <GradientStop Color="#14FFFFFF" Offset="0.35"/>
          <GradientStop Color="#0DFFFFFF" Offset="1"/>
        </LinearGradientBrush>
      </Border.BorderBrush>
      <Border.Effect><DropShadowEffect x:Name="Glow" Color="#FF000000" BlurRadius="26" ShadowDepth="2" Direction="270" Opacity="0.6"/></Border.Effect>
      <Border.RenderTransform><TranslateTransform x:Name="Slide" Y="0"/></Border.RenderTransform>
      <Grid ClipToBounds="True">

        <!-- ===== resting pill ===== -->
        <Grid x:Name="Pill" Height="34" VerticalAlignment="Top" Cursor="Hand" Background="Transparent">
          <Grid.ColumnDefinitions>
            <ColumnDefinition Width="*"/>
            <ColumnDefinition Width="Auto"/>
            <ColumnDefinition Width="Auto"/>
            <ColumnDefinition Width="Auto"/>
          </Grid.ColumnDefinitions>
          <StackPanel Orientation="Horizontal" HorizontalAlignment="Center" VerticalAlignment="Center" Margin="14,0,0,0" IsHitTestVisible="False">
            <Ellipse x:Name="PillDot" Width="7" Height="7" Fill="#FF8B93FF" Margin="0,1,9,0" VerticalAlignment="Center"/>
            <TextBlock x:Name="PillText" Foreground="#FFF5F5F7" FontSize="12.5" FontWeight="Medium" Text="WordVault" VerticalAlignment="Center"/>
          </StackPanel>
          <Button x:Name="PillMic" Grid.Column="1" Style="{StaticResource IconBtn}" Width="28" Height="28" Margin="4,0,0,0"
                  Content="&#xE720;" FontSize="12" Foreground="#FFF87171" ToolTip="Voice capture" AutomationProperties.Name="Voice capture"/>
          <Button x:Name="PillProb" Grid.Column="2" Style="{StaticResource IconBtn}" Width="28" Height="28" Margin="2,0,0,0"
                  Content="&#xE943;" FontSize="12" Foreground="#FF2DD4BF" ToolTip="Log a solved problem" AutomationProperties.Name="Log a solved problem"/>
          <Button x:Name="PillNote" Grid.Column="3" Style="{StaticResource IconBtn}" Width="28" Height="28" Margin="2,0,3,0"
                  Content="&#xE70B;" FontSize="12" Foreground="#FFFBBF24" ToolTip="Quick note" AutomationProperties.Name="New quick note"/>
        </Grid>

        <!-- ===== expanded card ===== -->
        <Grid x:Name="Card" Visibility="Collapsed" Opacity="0" Margin="18,14,18,16" VerticalAlignment="Top">
          <StackPanel>

            <!-- header: mode switch + actions -->
            <Grid x:Name="Header" Margin="0,0,0,12">
              <Border HorizontalAlignment="Left" CornerRadius="17" Background="#14FFFFFF" Padding="3">
                <StackPanel Orientation="Horizontal">
                  <Button x:Name="SegWord" Style="{StaticResource Pill}" BorderThickness="0" Padding="12,5" MinHeight="28" FontSize="12.5" AutomationProperties.Name="Word mode">
                    <StackPanel Orientation="Horizontal"><TextBlock Text="&#xE82D;" FontFamily="{StaticResource Icons}" FontSize="12" Margin="0,1,7,0"/><TextBlock Text="Word"/></StackPanel>
                  </Button>
                  <Button x:Name="SegNote" Style="{StaticResource Pill}" BorderThickness="0" Padding="12,5" MinHeight="28" FontSize="12.5" AutomationProperties.Name="Note mode">
                    <StackPanel Orientation="Horizontal"><TextBlock Text="&#xE70B;" FontFamily="{StaticResource Icons}" FontSize="12" Margin="0,1,7,0"/><TextBlock Text="Note"/></StackPanel>
                  </Button>
                  <Button x:Name="SegProb" Style="{StaticResource Pill}" BorderThickness="0" Padding="12,5" MinHeight="28" FontSize="12.5" AutomationProperties.Name="Problem mode">
                    <StackPanel Orientation="Horizontal"><TextBlock Text="&#xE943;" FontFamily="{StaticResource Icons}" FontSize="12" Margin="0,1,7,0"/><TextBlock Text="Problem"/></StackPanel>
                  </Button>
                </StackPanel>
              </Border>
              <StackPanel Orientation="Horizontal" HorizontalAlignment="Right">
                <Button x:Name="BtnVault" Style="{StaticResource IconBtn}" Content="&#xE8F1;" ToolTip="Open Vault" AutomationProperties.Name="Open Vault"/>
                <Button x:Name="BtnClose" Style="{StaticResource IconBtn}" Content="&#xE711;" FontSize="11" ToolTip="Close (Esc)" AutomationProperties.Name="Close"/>
              </StackPanel>
            </Grid>

            <!-- ===== WORD mode ===== -->
            <StackPanel x:Name="WordPanel">
              <Grid>
                <TextBlock x:Name="TermHint" Text="Type or paste a word, phrase or sentence" Foreground="{StaticResource TextTer}"
                           FontFamily="{StaticResource Serif}" FontSize="22" TextWrapping="Wrap" IsHitTestVisible="False"/>
                <TextBox x:Name="TermBox" Style="{StaticResource Field}" FontFamily="{StaticResource Serif}" FontSize="28" FontWeight="SemiBold"
                         MaxHeight="150" VerticalScrollBarVisibility="Auto" AutomationProperties.Name="Word, phrase or sentence"/>
              </Grid>
              <WrapPanel x:Name="WordImgs" Margin="0,10,0,0"/>
              <StackPanel x:Name="MetaRow" Orientation="Horizontal" Margin="0,8,0,0">
                <Border x:Name="PosChip" CornerRadius="8" Background="#268B93FF" Padding="8,2" VerticalAlignment="Center">
                  <TextBlock x:Name="PosText" Foreground="#FFB4BAFF" FontSize="12" FontWeight="SemiBold"/>
                </Border>
                <TextBlock x:Name="IpaText" Foreground="{StaticResource TextSec}" FontSize="13.5" Margin="10,0,0,0" VerticalAlignment="Center"/>
                <Button x:Name="BtnSpeak" Style="{StaticResource IconBtn}" Content="&#xE767;" Width="30" Height="30" Margin="4,0,0,0" ToolTip="Pronounce" AutomationProperties.Name="Pronounce"/>
              </StackPanel>
              <StackPanel x:Name="Thinking" Orientation="Horizontal" Margin="0,14,0,2">
                <Ellipse x:Name="Dot1" Width="6" Height="6" Fill="#FF8B93FF" Margin="0,0,5,0"/>
                <Ellipse x:Name="Dot2" Width="6" Height="6" Fill="#FF8B93FF" Margin="0,0,5,0"/>
                <Ellipse x:Name="Dot3" Width="6" Height="6" Fill="#FF8B93FF" Margin="0,0,10,0"/>
                <TextBlock Text="Looking it up" Foreground="{StaticResource TextSec}" FontSize="12.5" VerticalAlignment="Center"/>
              </StackPanel>
              <TextBlock x:Name="MeaningText" Foreground="{StaticResource TextPri}" FontSize="15" LineHeight="22" TextWrapping="Wrap" Margin="0,12,0,0"/>
              <TextBlock x:Name="ContextText" Foreground="{StaticResource TextSec}" FontSize="13" LineHeight="19" TextWrapping="Wrap" Margin="0,8,0,0"/>
              <TextBlock x:Name="SimpleText" Foreground="{StaticResource TextSec}" FontSize="13" LineHeight="19" TextWrapping="Wrap" Margin="0,8,0,0"/>
              <StackPanel x:Name="WebImgs" Orientation="Horizontal" Margin="0,12,0,0"/>
              <Border x:Name="ImgBig" Visibility="Collapsed" CornerRadius="12" Margin="0,10,0,0" Cursor="Hand" Background="#10FFFFFF"
                      ToolTip="Click to close  ·  Ctrl+click to open where it came from" AutomationProperties.Name="Enlarged picture">
                <Image x:Name="ImgBigImg" Height="260" Stretch="Uniform"/>
              </Border>
              <TextBlock x:Name="ExText" Foreground="{StaticResource TextPri}" FontFamily="{StaticResource Serif}" FontSize="13.5" LineHeight="21" TextWrapping="Wrap" Margin="0,12,0,0" Opacity="0.9"/>
              <TextBlock x:Name="SynText" Foreground="{StaticResource TextTer}" FontSize="12.5" TextWrapping="Wrap" Margin="0,8,0,0"/>
              <Border x:Name="NoticeRow" CornerRadius="10" Background="#14FBBF24" Padding="10,7" Margin="0,12,0,0">
                <StackPanel Orientation="Horizontal">
                  <TextBlock Text="&#xE946;" FontFamily="{StaticResource Icons}" Foreground="#FFFBBF24" FontSize="13" Margin="0,2,8,0" VerticalAlignment="Top"/>
                  <TextBlock x:Name="NoticeText" Foreground="#FFFDE68A" FontSize="12.5" TextWrapping="Wrap" MaxWidth="400"/>
                </StackPanel>
              </Border>
              <!-- conversation with the AI (typed or spoken follow-ups) -->
              <ScrollViewer x:Name="ConvoScroll" MaxHeight="230" VerticalScrollBarVisibility="Hidden" Margin="0,4,0,0">
                <StackPanel x:Name="Convo"/>
              </ScrollViewer>
              <Border x:Name="AskBar" CornerRadius="20" Background="#10FFFFFF" BorderBrush="{StaticResource Hair}" BorderThickness="1" Margin="0,14,0,0" Padding="4,2,4,2">
                <Grid>
                  <Grid.ColumnDefinitions>
                    <ColumnDefinition Width="Auto"/>
                    <ColumnDefinition Width="*"/>
                    <ColumnDefinition Width="Auto"/>
                  </Grid.ColumnDefinitions>
                  <Button x:Name="BtnMic" Style="{StaticResource IconBtn}" Content="&#xE720;" Width="34" Height="34" FontSize="14" ToolTip="Speak (Ctrl+M)" AutomationProperties.Name="Ask by voice"/>
                  <Grid Grid.Column="1" Margin="6,0,6,0" VerticalAlignment="Center">
                    <TextBlock x:Name="AskHint" Text="Ask anything, e.g. Tell me in Tamil" Foreground="{StaticResource TextTer}" FontSize="13.5" IsHitTestVisible="False" TextTrimming="CharacterEllipsis"/>
                    <TextBox x:Name="AskBox" Style="{StaticResource Field}" FontSize="13.5" TextWrapping="NoWrap" AutomationProperties.Name="Ask the AI"/>
                  </Grid>
                  <Button x:Name="BtnAsk" Grid.Column="2" Style="{StaticResource IconBtn}" Content="&#xE724;" Width="34" Height="34" ToolTip="Ask (Enter)" AutomationProperties.Name="Send question"/>
                </Grid>
              </Border>
              <StackPanel x:Name="CtxPanel" Margin="0,14,0,0">
                <TextBlock Text="WHERE YOU FOUND IT" Foreground="{StaticResource TextTer}" FontSize="10.5" FontWeight="SemiBold" Margin="0,0,0,6"/>
                <Border BorderBrush="{StaticResource Hair}" BorderThickness="0,0,0,1" Padding="0,0,0,6">
                  <Grid>
                    <TextBlock x:Name="CtxHint" Text="Paste the sentence it came from" Foreground="{StaticResource TextTer}" FontSize="13.5" IsHitTestVisible="False"/>
                    <TextBox x:Name="CtxBox" Style="{StaticResource Field}" FontSize="13.5" MaxHeight="80" AutomationProperties.Name="Sentence it came from"/>
                  </Grid>
                </Border>
              </StackPanel>
              <Grid Margin="0,18,0,0">
                <Button x:Name="BtnAddCtx" Style="{StaticResource Pill}" HorizontalAlignment="Left" AutomationProperties.Name="Add the sentence it came from">
                  <StackPanel Orientation="Horizontal"><TextBlock Text="&#xE710;" FontFamily="{StaticResource Icons}" FontSize="11" Margin="0,2,7,0"/><TextBlock Text="Sentence"/></StackPanel>
                </Button>
                <Button x:Name="BtnSave" Style="{StaticResource Pill}" HorizontalAlignment="Right" Background="#FF4F46E5" BorderBrush="Transparent" Foreground="White" Padding="18,7" AutomationProperties.Name="Save">
                  <StackPanel Orientation="Horizontal"><TextBlock Text="Save" FontWeight="SemiBold"/><TextBlock Text="&#xE751;" FontFamily="{StaticResource Icons}" FontSize="12" Margin="9,2,0,0" Opacity="0.75"/></StackPanel>
                </Button>
              </Grid>
            </StackPanel>

            <!-- ===== NOTE mode ===== -->
            <StackPanel x:Name="NotePanel" Visibility="Collapsed">
              <Grid>
                <TextBlock x:Name="NoteHint" Text="What do you want to remember?" Foreground="{StaticResource TextTer}" FontSize="20" FontFamily="Segoe UI Variable Display" IsHitTestVisible="False"/>
                <TextBox x:Name="NoteBox" Style="{StaticResource Field}" FontSize="20" FontFamily="Segoe UI Variable Display" MaxHeight="130"
                         VerticalScrollBarVisibility="Auto" AutomationProperties.Name="Note text"/>
              </Grid>
              <WrapPanel x:Name="NoteImgs" Margin="0,10,0,0"/>
              <WrapPanel x:Name="WhenRow" Margin="-2,14,0,0">
                <Button x:Name="ChipAuto" Style="{StaticResource Pill}" Padding="11,5" MinHeight="30" FontSize="12.5" Margin="2,0,6,6" AutomationProperties.Name="Detected reminder time">
                  <StackPanel Orientation="Horizontal"><TextBlock Text="&#xEA8F;" FontFamily="{StaticResource Icons}" FontSize="11" Margin="0,2,6,0"/><TextBlock x:Name="ChipAutoText"/></StackPanel>
                </Button>
                <Button x:Name="ChipNone" Style="{StaticResource Pill}" Padding="11,5" MinHeight="30" FontSize="12.5" Margin="2,0,6,6" Content="No reminder"/>
                <Button x:Name="Chip1h" Style="{StaticResource Pill}" Padding="11,5" MinHeight="30" FontSize="12.5" Margin="2,0,6,6" Content="In 1 hour"/>
                <Button x:Name="ChipTonight" Style="{StaticResource Pill}" Padding="11,5" MinHeight="30" FontSize="12.5" Margin="2,0,6,6" Content="Tonight"/>
                <Button x:Name="ChipTomorrow" Style="{StaticResource Pill}" Padding="11,5" MinHeight="30" FontSize="12.5" Margin="2,0,6,6" Content="Tomorrow 9 AM"/>
              </WrapPanel>
              <Button x:Name="ChipCal" Style="{StaticResource Pill}" Padding="11,5" MinHeight="30" FontSize="12.5" Margin="0,2,0,0" HorizontalAlignment="Left"
                      AutomationProperties.Name="Add to Google Calendar">
                <StackPanel Orientation="Horizontal"><TextBlock x:Name="ChipCalIcon" Text="&#xE787;" FontFamily="{StaticResource Icons}" FontSize="12" Margin="0,1,7,0"/><TextBlock x:Name="ChipCalText" Text="Add to Google Calendar"/></StackPanel>
              </Button>
              <StackPanel x:Name="UpNextBox" Margin="0,12,0,0">
                <TextBlock Text="UP NEXT" Foreground="{StaticResource TextTer}" FontSize="10.5" FontWeight="SemiBold" Margin="0,0,0,4"/>
                <StackPanel x:Name="UpNext"/>
              </StackPanel>
              <Grid Margin="0,16,0,0">
                <Button x:Name="BtnAllNotes" Style="{StaticResource Pill}" HorizontalAlignment="Left" AutomationProperties.Name="All notes">
                  <StackPanel Orientation="Horizontal"><TextBlock Text="&#xE8FD;" FontFamily="{StaticResource Icons}" FontSize="12" Margin="0,1,7,0"/><TextBlock Text="All notes"/></StackPanel>
                </Button>
                <Button x:Name="BtnSaveNote" Style="{StaticResource Pill}" HorizontalAlignment="Right" Background="#FFF59E0B" BorderBrush="Transparent" Foreground="#FF1C1206" Padding="18,7" AutomationProperties.Name="Save note">
                  <StackPanel Orientation="Horizontal"><TextBlock Text="Save note" FontWeight="SemiBold"/><TextBlock Text="&#xE751;" FontFamily="{StaticResource Icons}" FontSize="12" Margin="9,2,0,0" Opacity="0.7"/></StackPanel>
                </Button>
              </Grid>
            </StackPanel>

            <!-- ===== PROBLEM mode (solve tracker) ===== -->
            <StackPanel x:Name="ProbPanel" Visibility="Collapsed">
              <Grid>
                <TextBlock x:Name="ProbHint" Text="Which problem did you solve?" Foreground="{StaticResource TextTer}" FontSize="22" FontFamily="Segoe UI Variable Display" TextWrapping="Wrap" IsHitTestVisible="False"/>
                <TextBox x:Name="ProbBox" Style="{StaticResource Field}" FontSize="22" FontWeight="SemiBold" FontFamily="Segoe UI Variable Display" MaxHeight="90"
                         AutomationProperties.Name="Problem name"/>
              </Grid>
              <WrapPanel Margin="-2,10,0,0">
                <Button x:Name="ProbPlat" Style="{StaticResource Pill}" Padding="10,3" MinHeight="26" FontSize="12" Margin="2,0,8,4" ToolTip="Where you solved it (click to change)" AutomationProperties.Name="Platform"/>
                <Button x:Name="ProbMatch" Style="{StaticResource Pill}" Padding="10,3" MinHeight="26" FontSize="12" Margin="0,0,0,4" BorderBrush="Transparent" Background="#1A2DD4BF" Foreground="#FF5EEAD4"
                        AutomationProperties.Name="Previous attempts of this problem"/>
              </WrapPanel>
              <WrapPanel x:Name="ProbImgs" Margin="0,8,0,0"/>
              <TextBlock Text="HOW DID IT GO" Foreground="{StaticResource TextTer}" FontSize="10.5" FontWeight="SemiBold" Margin="0,12,0,6"/>
              <WrapPanel Margin="-2,0,0,0">
                <Button x:Name="ResSolved" Style="{StaticResource Pill}" Padding="11,5" MinHeight="30" FontSize="12.5" Margin="2,0,6,6" Content="Solved"/>
                <Button x:Name="ResPartial" Style="{StaticResource Pill}" Padding="11,5" MinHeight="30" FontSize="12.5" Margin="2,0,6,6" Content="Partly"/>
                <Button x:Name="ResStuck" Style="{StaticResource Pill}" Padding="11,5" MinHeight="30" FontSize="12.5" Margin="2,0,6,6" Content="Stuck"/>
                <Button x:Name="ResWatched" Style="{StaticResource Pill}" Padding="11,5" MinHeight="30" FontSize="12.5" Margin="2,0,16,6" Content="Watched"/>
                <Button x:Name="RateHard" Style="{StaticResource Pill}" Padding="11,5" MinHeight="30" FontSize="12.5" Margin="2,0,6,6" Content="Hard"/>
                <Button x:Name="RateOkay" Style="{StaticResource Pill}" Padding="11,5" MinHeight="30" FontSize="12.5" Margin="2,0,6,6" Content="Okay"/>
                <Button x:Name="RateEasy" Style="{StaticResource Pill}" Padding="11,5" MinHeight="30" FontSize="12.5" Margin="2,0,6,6" Content="Easy"/>
              </WrapPanel>
              <StackPanel Margin="0,10,0,0">
                <TextBlock Text="WHAT I DIDN'T UNDERSTAND" Foreground="{StaticResource TextTer}" FontSize="10.5" FontWeight="SemiBold" Margin="0,0,0,6"/>
                <Border BorderBrush="{StaticResource Hair}" BorderThickness="0,0,0,1" Padding="0,0,0,6">
                  <Grid>
                    <TextBlock x:Name="DoubtHint" Text="Optional. Separate several with ;" Foreground="{StaticResource TextTer}" FontSize="13.5" IsHitTestVisible="False"/>
                    <TextBox x:Name="DoubtBox" Style="{StaticResource Field}" FontSize="13.5" MaxHeight="80" AutomationProperties.Name="What you did not understand"/>
                  </Grid>
                </Border>
              </StackPanel>
              <Grid Margin="0,16,0,0">
                <Button x:Name="BtnAllProbs" Style="{StaticResource Pill}" HorizontalAlignment="Left" AutomationProperties.Name="All problems">
                  <StackPanel Orientation="Horizontal"><TextBlock Text="&#xE8FD;" FontFamily="{StaticResource Icons}" FontSize="12" Margin="0,1,7,0"/><TextBlock Text="All problems"/></StackPanel>
                </Button>
                <Button x:Name="BtnSaveProb" Style="{StaticResource Pill}" HorizontalAlignment="Right" Background="#FF14B8A6" BorderBrush="Transparent" Foreground="#FF042F2E" Padding="18,7" AutomationProperties.Name="Log this solve">
                  <StackPanel Orientation="Horizontal"><TextBlock x:Name="BtnSaveProbText" Text="Log solve" FontWeight="SemiBold"/><TextBlock Text="&#xE751;" FontFamily="{StaticResource Icons}" FontSize="12" Margin="9,2,0,0" Opacity="0.7"/></StackPanel>
                </Button>
              </Grid>
            </StackPanel>

            <!-- ===== REMINDER alert ===== -->
            <StackPanel x:Name="AlertPanel" Visibility="Collapsed">
              <Grid>
                <StackPanel Orientation="Horizontal">
                  <TextBlock Text="&#xEA8F;" FontFamily="{StaticResource Icons}" Foreground="#FFFBBF24" FontSize="13" Margin="0,2,8,0"/>
                  <TextBlock Text="Reminder" Foreground="#FFFBBF24" FontSize="12.5" FontWeight="SemiBold"/>
                </StackPanel>
                <TextBlock x:Name="AlertWhen" HorizontalAlignment="Right" Foreground="{StaticResource TextSec}" FontSize="12"/>
              </Grid>
              <TextBlock x:Name="AlertText" Foreground="{StaticResource TextPri}" FontSize="19" FontFamily="Segoe UI Variable Display" TextWrapping="Wrap" Margin="0,10,0,0"/>
              <StackPanel Orientation="Horizontal" HorizontalAlignment="Right" Margin="0,16,0,0">
                <Button x:Name="BtnSnooze10" Style="{StaticResource Pill}" Content="10 min" Margin="0,0,8,0" AutomationProperties.Name="Snooze 10 minutes"/>
                <Button x:Name="BtnSnooze60" Style="{StaticResource Pill}" Content="1 hour" Margin="0,0,8,0" AutomationProperties.Name="Snooze 1 hour"/>
                <Button x:Name="BtnDone" Style="{StaticResource Pill}" Background="#FFF59E0B" BorderBrush="Transparent" Foreground="#FF1C1206" Padding="18,7" AutomationProperties.Name="Mark done">
                  <StackPanel Orientation="Horizontal"><TextBlock Text="&#xE8FB;" FontFamily="{StaticResource Icons}" FontSize="12" Margin="0,2,8,0"/><TextBlock Text="Done" FontWeight="SemiBold"/></StackPanel>
                </Button>
              </StackPanel>
            </StackPanel>

            <!-- ===== VOICE capture (separate from the normal word / note flow) ===== -->
            <StackPanel x:Name="VoicePanel" Visibility="Collapsed">
              <Grid>
                <StackPanel Orientation="Horizontal">
                  <Ellipse x:Name="VoiceDot" Width="10" Height="10" Fill="#FFF87171" VerticalAlignment="Center"/>
                  <TextBlock x:Name="VoiceTitle" Text="Listening" Foreground="{StaticResource TextPri}" FontSize="15" FontWeight="SemiBold" Margin="10,0,0,0" VerticalAlignment="Center"/>
                </StackPanel>
                <TextBlock x:Name="VoiceTime" HorizontalAlignment="Right" VerticalAlignment="Center" Foreground="{StaticResource TextSec}" FontSize="12.5"/>
              </Grid>
              <TextBlock x:Name="VoiceText" Foreground="{StaticResource TextPri}" FontSize="17" FontFamily="Segoe UI Variable Display, Nirmala UI" TextWrapping="Wrap" Margin="0,10,0,0"/>
              <TextBlock x:Name="VoiceSub" Foreground="{StaticResource TextSec}" FontSize="13" LineHeight="19" FontFamily="Segoe UI Variable Text, Nirmala UI" TextWrapping="Wrap" Margin="0,6,0,0"/>
              <StackPanel Orientation="Horizontal" HorizontalAlignment="Right" Margin="0,14,0,0">
                <Button x:Name="BtnVoiceCancel" Style="{StaticResource Pill}" Content="Cancel" Margin="0,0,8,0" AutomationProperties.Name="Cancel voice capture"/>
                <Button x:Name="BtnVoiceUndo" Style="{StaticResource Pill}" Content="Undo" Margin="0,0,8,0" AutomationProperties.Name="Undo"/>
                <Button x:Name="BtnVoiceOpen" Style="{StaticResource Pill}" Content="Open" Margin="0,0,8,0" AutomationProperties.Name="Open in Vault"/>
                <Button x:Name="BtnVoiceStop" Style="{StaticResource Pill}" Background="#FFDC2626" BorderBrush="Transparent" Foreground="White" Padding="18,7" AutomationProperties.Name="Stop and send">
                  <StackPanel Orientation="Horizontal"><TextBlock Text="&#xE71A;" FontFamily="{StaticResource Icons}" FontSize="11" Margin="0,2,8,0"/><TextBlock Text="Done" FontWeight="SemiBold"/></StackPanel>
                </Button>
              </StackPanel>
            </StackPanel>

          </StackPanel>
        </Grid>
      </Grid>
    </Border>
  </Grid>
</Window>
'@
$win = [Windows.Markup.XamlReader]::Load((New-Object System.Xml.XmlNodeReader $xaml))
$names = 'Island','Slide','Pill','PillDot','PillText','PillNote','Card','Header','SegWord','SegNote','BtnVault','BtnClose',
         'WordPanel','TermHint','TermBox','MetaRow','PosChip','PosText','IpaText','BtnSpeak','Thinking','Dot1','Dot2','Dot3',
         'MeaningText','ContextText','SimpleText','WebImgs','ImgBig','ImgBigImg','ExText','SynText','NoticeRow','NoticeText','CtxPanel','CtxHint','CtxBox','BtnAddCtx','BtnSave',
         'ConvoScroll','Convo','AskBar','BtnMic','AskHint','AskBox','BtnAsk','PillMic','WordImgs','NoteImgs','ChipCal','ChipCalIcon','ChipCalText',
         'VoicePanel','VoiceDot','VoiceTitle','VoiceTime','VoiceText','VoiceSub','BtnVoiceCancel','BtnVoiceUndo','BtnVoiceOpen','BtnVoiceStop',
         'NotePanel','NoteHint','NoteBox','WhenRow','ChipAuto','ChipAutoText','ChipNone','Chip1h','ChipTonight','ChipTomorrow',
         'UpNextBox','UpNext','BtnAllNotes','BtnSaveNote','AlertPanel','AlertWhen','AlertText','BtnSnooze10','BtnSnooze60','BtnDone',
         'PillProb','SegProb','ProbPanel','ProbHint','ProbBox','ProbPlat','ProbMatch','ProbImgs','ResSolved','ResPartial','ResStuck','ResWatched',
         'RateHard','RateOkay','RateEasy','DoubtHint','DoubtBox','BtnAllProbs','BtnSaveProb','BtnSaveProbText'
foreach ($n in $names) { Set-Variable -Name $n -Value $win.FindName($n) -Scope Script }
$Glow = $Island.Effect

function Brush([string]$hex) { $b = [System.Windows.Media.BrushConverter]::new().ConvertFrom($hex); $b.Freeze(); return $b }
function Color([string]$hex) { return [System.Windows.Media.ColorConverter]::ConvertFromString($hex) }
$C = @{
  TextPri = Brush '#FFF5F5F7'; TextSec = Brush '#FFA1A1AA'; Hair = Brush '#24FFFFFF'; None = [System.Windows.Media.Brushes]::Transparent
  Indigo = Brush '#FF8B93FF'; IndigoText = Brush '#FFB4BAFF'; Amber = Brush '#FFFBBF24'; Green = Brush '#FF34D399'; Red = Brush '#FFF87171'
  SegOn = Brush '#2EFFFFFF'; ChipOnBg = Brush '#1FFBBF24'
  Teal = Brush '#FF2DD4BF'; TealOnBg = Brush '#1F2DD4BF'
}

# ---------------------------------------------------------------- state
$script:state      = 'rest'     # rest | expanded | confirm | alert
$script:cardMode   = 'word'     # word | note
$script:islandMode = 'always'   # always | autohide
$script:hotkeyText = 'Ctrl+Shift+Space'
$script:noteHotkey = 'Ctrl+Alt+N'
$script:probHotkey = 'Ctrl+Alt+P'
$script:probId     = $null      # existing problem this solve belongs to (exact title match)
$script:probSuggest = $null     # closest earlier problem when the title isn't an exact match
$script:probPlatform = 'other'
$script:probResult = 'solved'
$script:probRating = 'okay'
$script:probPrefill = ''        # title we guessed from the window (replaced by Gemini if still untouched)
$script:probWinTitle   = ''         # raw window title, sent to Gemini as a hint
$script:probExtra  = @{}        # difficulty / tags read from the screenshot
$script:matchSeq   = 0
$script:brief      = $null
$script:prevHwnd   = [IntPtr]::Zero
$script:source     = ''
$script:enrichment = $null
$script:previewSeq = 0
$script:parseSeq   = 0
$script:saving     = $false
$script:paused     = $false
$script:hiddenForFullscreen = $false
$script:afterGen   = 0
$script:openSeq    = 0   # bumps every time the card opens (stale async results check it)
$script:hwnd       = [IntPtr]::Zero
$script:remind     = 'auto'     # auto | none | +60 | ISO
$script:remindAuto = $null
$script:alertNote  = $null
$script:motion     = 1.0
try { if (-not [System.Windows.SystemParameters]::ClientAreaAnimation) { $script:motion = 0.05 } } catch {}
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$Browsers = 'msedge','chrome','firefox','brave','opera','vivaldi','arc','iexplore','zen','floorp','librewolf','thorium'

# ---------------------------------------------------------------- animation helpers
function New-Ease([string]$Kind = 'out') {
  switch ($Kind) {
    'spring' { $e = New-Object System.Windows.Media.Animation.BackEase; $e.Amplitude = 0.28; $e.EasingMode = 'EaseOut' }
    'in'     { $e = New-Object System.Windows.Media.Animation.CubicEase; $e.EasingMode = 'EaseIn' }
    default  { $e = New-Object System.Windows.Media.Animation.QuinticEase; $e.EasingMode = 'EaseOut' }
  }
  return $e
}
function Animate($target, $prop, [double]$to, [int]$ms, $ease, [int]$delay = 0) {
  $a = New-Object System.Windows.Media.Animation.DoubleAnimation
  $a.To = $to
  $a.Duration = New-Object System.Windows.Duration ([TimeSpan]::FromMilliseconds([Math]::Max(1, $ms * $script:motion)))
  if ($delay) { $a.BeginTime = [TimeSpan]::FromMilliseconds($delay * $script:motion) }
  if ($ease) { $a.EasingFunction = $ease }
  $target.BeginAnimation($prop, $a)
}
# Enter = spring (slower), exit = ease-in (faster) per motion guidelines.
function Morph([double]$w, [double]$h, [double]$r, [int]$ms = 380, [string]$Kind = 'out') {
  $e = New-Ease $Kind
  $Island.CornerRadius = New-Object System.Windows.CornerRadius $r
  # Grow the (transparent) window before opening; shrink it once back to the pill.
  # A full-size transparent window records as a black box in screen recorders (Screenpipe).
  if ($h -gt 40) { if ($win.Height -ne 780) { $win.Height = 780 } }
  Animate $Island ([System.Windows.FrameworkElement]::WidthProperty)  $w $ms $e
  Animate $Island ([System.Windows.FrameworkElement]::HeightProperty) $h $ms $e
  if ($h -le 40) {
    After ([int]($ms * $script:motion) + 80) { if ($Island.ActualHeight -le 40 -and $win.Height -ne 84) { $win.Height = 84 } }
  }
}
function Fade($el, [double]$to, [int]$ms = 160, [int]$delay = 0) { Animate $el ([System.Windows.UIElement]::OpacityProperty) $to $ms $null $delay }
function SlideTo([double]$y, [int]$ms = 280) { Animate $Slide ([System.Windows.Media.TranslateTransform]::YProperty) $y $ms (New-Ease) }
function Set-Glow([string]$hex, [double]$opacity, [double]$blur) {
  $ca = New-Object System.Windows.Media.Animation.ColorAnimation
  $ca.To = (Color $hex); $ca.Duration = New-Object System.Windows.Duration ([TimeSpan]::FromMilliseconds([Math]::Max(1, 420 * $script:motion)))
  $Glow.BeginAnimation([System.Windows.Media.Effects.DropShadowEffect]::ColorProperty, $ca)
  Animate $Glow ([System.Windows.Media.Effects.DropShadowEffect]::OpacityProperty) $opacity 420 $null
  Animate $Glow ([System.Windows.Media.Effects.DropShadowEffect]::BlurRadiusProperty) $blur 420 $null
}
function Start-Thinking {
  $Thinking.Visibility = 'Visible'
  $i = 0
  foreach ($d in @($Dot1, $Dot2, $Dot3)) {
    $a = New-Object System.Windows.Media.Animation.DoubleAnimation
    $a.From = 0.25; $a.To = 1; $a.AutoReverse = $true
    $a.Duration = New-Object System.Windows.Duration ([TimeSpan]::FromMilliseconds(420))
    $a.BeginTime = [TimeSpan]::FromMilliseconds(140 * $i)
    $a.RepeatBehavior = [System.Windows.Media.Animation.RepeatBehavior]::Forever
    $d.BeginAnimation([System.Windows.UIElement]::OpacityProperty, $a); $i++
  }
}
function Stop-Thinking {
  foreach ($d in @($Dot1, $Dot2, $Dot3)) { $d.BeginAnimation([System.Windows.UIElement]::OpacityProperty, $null) }
  $Thinking.Visibility = 'Collapsed'
}

# Run a scriptblock after a delay; -Supersede cancels earlier superseding timers.
function After([int]$ms, [scriptblock]$sb, [switch]$Supersede) {
  if ($Supersede) { $script:afterGen++ }
  $t = New-Object System.Windows.Threading.DispatcherTimer
  $t.Interval = [TimeSpan]::FromMilliseconds([Math]::Max(1, $ms))
  $t.Tag = @{ Sb = $sb; Gen = $script:afterGen; Guard = [bool]$Supersede }
  $t.add_Tick({ param($s, $e) $s.Stop(); $tag = $s.Tag; if (-not $tag.Guard -or $tag.Gen -eq $script:afterGen) { & $tag.Sb } })
  $t.Start()
}

# ---------------------------------------------------------------- placement
function Place-Window([switch]$Primary) {
  if ($Primary) { $scr = [System.Windows.Forms.Screen]::PrimaryScreen }
  else { $scr = [System.Windows.Forms.Screen]::FromPoint([System.Windows.Forms.Cursor]::Position) }
  $wa = $scr.WorkingArea
  $m = 1.0
  $src = [System.Windows.PresentationSource]::FromVisual($win)
  if ($src) { $m = $src.CompositionTarget.TransformFromDevice.M11 }
  $win.Left = $wa.X * $m + ($wa.Width * $m - $win.Width) / 2
  $win.Top  = $wa.Y * $m
}

# ---------------------------------------------------------------- pill
function Pill-Text {
  if ($script:paused) { return 'Paused' }
  if ($script:forgeActive) { return "Solving $(Short (Forge-Title $script:forgeActive) 24)  $MIDDOT  $(Elapsed $script:forgeActive)" }
  $b = $script:brief
  if (-not $b) { return 'WordVault' }
  $parts = @()
  if ($b.total -gt 0) { $w = 'words'; if ($b.total -eq 1) { $w = 'word' }; $parts += "$($b.total) $w" }
  if ($b.notes_open -gt 0) { $n = 'notes'; if ($b.notes_open -eq 1) { $n = 'note' }; $parts += "$($b.notes_open) $n" }
  if ($b.problems_due -gt 0) { $parts += "$($b.problems_due) to revisit" }
  if (-not $parts) { return 'WordVault' }
  return ($parts -join "  $MIDDOT  ")
}
function Pill-Width {
  $PillText.Measure((New-Object System.Windows.Size([double]::PositiveInfinity, 40)))
  return [Math]::Max(230, [Math]::Min(440, $PillText.DesiredSize.Width + 146))
}
function Show-Rest {
  $script:state = 'rest'
  $Pill.Visibility = 'Visible'; $PillNote.Visibility = 'Visible'; $PillMic.Visibility = 'Visible'
  if ($HasForge) { $PillProb.Visibility = 'Visible' } else { $PillProb.Visibility = 'Collapsed' }
  $PillText.Text = Pill-Text
  if ($script:paused) { $PillDot.Fill = $C.TextSec }
  elseif ($script:forgeActive) { $PillDot.Fill = $C.Teal }
  elseif ($script:brief -and -not $script:brief.has_key) { $PillDot.Fill = $C.Amber }
  else { $PillDot.Fill = $C.Indigo }
  Fade $Pill 1 200 110
  Morph (Pill-Width) 36 18 260 'in'
  Set-Glow '#FF000000' 0.6 26
  if ($script:islandMode -eq 'autohide') { SlideTo -64 300 } else { SlideTo 0 }
}
function Refresh-Brief([scriptblock]$Then) {
  Invoke-Api 'GET' '/api/brief' $null {
    param($ok, $text, $st)
    if (-not $ok) { return }
    $script:brief = $text | ConvertFrom-Json
    $script:islandMode = $script:brief.island_mode
    if ($script:brief.calendar_default) { $script:calendarDefault = $script:brief.calendar_default }
    if ($null -ne $script:brief.grab_selection) { $script:grabEnabled = ($script:brief.grab_selection -ne '0') }
    if ($script:state -eq 'rest' -and -not $Island.IsMouseOver) {
      $PillText.Text = Pill-Text
      Morph (Pill-Width) 36 18 260
      if ($script:islandMode -eq 'autohide') { SlideTo -64 } else { SlideTo 0 }
    }
    if ($st) { & $st }
  } $Then
}

# ---------------------------------------------------------------- card helpers
function Set-Hints {
  if ($TermBox.Text) { $TermHint.Visibility = 'Hidden' } else { $TermHint.Visibility = 'Visible' }
  if ($CtxBox.Text)  { $CtxHint.Visibility  = 'Hidden' } else { $CtxHint.Visibility  = 'Visible' }
  if ($NoteBox.Text) { $NoteHint.Visibility = 'Hidden' } else { $NoteHint.Visibility = 'Visible' }
  if ($ProbBox.Text) { $ProbHint.Visibility = 'Hidden' } else { $ProbHint.Visibility = 'Visible' }
  if ($DoubtBox.Text) { $DoubtHint.Visibility = 'Hidden' } else { $DoubtHint.Visibility = 'Visible' }
  if ($AskBox.Text -and -not $script:recording) { $AskHint.Visibility = 'Hidden' } else { $AskHint.Visibility = 'Visible' }
}
function Set-TermSize {
  $n = ($TermBox.Text.Trim() -split '\s+' | Where-Object { $_ }).Count
  if ($n -le 3) { $TermBox.FontSize = 28 } elseif ($n -le 8) { $TermBox.FontSize = 22 } else { $TermBox.FontSize = 17 }
}
function Clear-Meaning {
  Stop-Thinking
  $PosText.Text = ''; $IpaText.Text = ''; $MeaningText.Text = ''; $ContextText.Text = ''; $SimpleText.Text = ''; $SynText.Text = ''; $NoticeText.Text = ''
  $ExText.Text = ''; $WebImgs.Children.Clear(); Hide-BigImage
  $script:enrichment = $null
}
function Sync-Visibility {
  if ($WordImgs.Children.Count) { $WordImgs.Visibility = 'Visible' } else { $WordImgs.Visibility = 'Collapsed' }
  if ($NoteImgs.Children.Count) { $NoteImgs.Visibility = 'Visible' } else { $NoteImgs.Visibility = 'Collapsed' }
  if ($ProbImgs.Children.Count) { $ProbImgs.Visibility = 'Visible' } else { $ProbImgs.Visibility = 'Collapsed' }
  if ($ProbMatch.Content) { $ProbMatch.Visibility = 'Visible' } else { $ProbMatch.Visibility = 'Collapsed' }
  if ($VoiceText.Text) { $VoiceText.Visibility = 'Visible' } else { $VoiceText.Visibility = 'Collapsed' }
  $MetaRow.Visibility = 'Collapsed'
  if ($PosText.Text -or $IpaText.Text) { $MetaRow.Visibility = 'Visible' }
  if ($PosText.Text) { $PosChip.Visibility = 'Visible' } else { $PosChip.Visibility = 'Collapsed' }
  if ($WebImgs.Children.Count) { $WebImgs.Visibility = 'Visible' } else { $WebImgs.Visibility = 'Collapsed' }
  foreach ($tb in @($IpaText, $MeaningText, $ContextText, $SimpleText, $ExText, $SynText)) { if ($tb.Text) { $tb.Visibility = 'Visible' } else { $tb.Visibility = 'Collapsed' } }
  if ($NoticeText.Text) { $NoticeRow.Visibility = 'Visible' } else { $NoticeRow.Visibility = 'Collapsed' }
  if ($UpNext.Children.Count) { $UpNextBox.Visibility = 'Visible' } else { $UpNextBox.Visibility = 'Collapsed' }
  if ($ChipAutoText.Text) { $ChipAuto.Visibility = 'Visible' } else { $ChipAuto.Visibility = 'Collapsed' }
  # hide presets that duplicate the detected time
  if ($ChipAutoText.Text -eq 'Tomorrow 9:00 AM') { $ChipTomorrow.Visibility = 'Collapsed' } else { $ChipTomorrow.Visibility = 'Visible' }
  if ($ChipAutoText.Text -eq 'Today 8:00 PM') { $ChipTonight.Visibility = 'Collapsed' } else { $ChipTonight.Visibility = 'Visible' }
}
function Card-Width { if ($script:state -eq 'alert') { return 420 } if ($script:state -eq 'voice') { return 400 } return 480 }
function Measure-CardHeight {
  Sync-Visibility
  $win.UpdateLayout()
  $mw = [double](Card-Width) - 2
  $Card.Measure((New-Object System.Windows.Size($mw, [double]::PositiveInfinity)))
  return [Math]::Min(756, $Card.DesiredSize.Height + 2)
}
function Fit-Card { if ($script:state -eq 'expanded' -or $script:state -eq 'alert' -or $script:state -eq 'voice') { Morph (Card-Width) (Measure-CardHeight) 28 240 } }

function Set-Seg($btn, [bool]$on, $accent) {
  if ($on) { $btn.Background = $C.SegOn; $btn.Foreground = $accent } else { $btn.Background = $C.None; $btn.Foreground = $C.TextSec }
}
function Set-CardMode([string]$mode) {
  $script:cardMode = $mode
  $AlertPanel.Visibility = 'Collapsed'; $VoicePanel.Visibility = 'Collapsed'; $Header.Visibility = 'Visible'
  $WordPanel.Visibility = 'Collapsed'; $NotePanel.Visibility = 'Collapsed'; $ProbPanel.Visibility = 'Collapsed'
  Set-Seg $SegWord $false $null; Set-Seg $SegNote $false $null; Set-Seg $SegProb $false $null
  if ($mode -eq 'note') {
    $NotePanel.Visibility = 'Visible'
    Set-Seg $SegNote $true $C.Amber
    Set-Glow '#FFF59E0B' 0.38 46
    Render-UpNext
  } elseif ($mode -eq 'problem') {
    $ProbPanel.Visibility = 'Visible'
    Set-Seg $SegProb $true $C.Teal
    Set-Glow '#FF14B8A6' 0.42 46
    Paint-ProbChips
  } else {
    $WordPanel.Visibility = 'Visible'
    Set-Seg $SegWord $true $C.Indigo
    Set-Glow '#FF6366F1' 0.42 46
  }
  Fit-Card
}

# ---------------------------------------------------------------- word mode
$previewTimer = New-Object System.Windows.Threading.DispatcherTimer
$previewTimer.Interval = [TimeSpan]::FromMilliseconds(450)
$previewTimer.add_Tick({ $previewTimer.Stop(); Start-Preview })
function Queue-Preview { $previewTimer.Stop(); $previewTimer.Start() }

function Start-Preview {
  $w = $TermBox.Text.Trim()
  Clear-Meaning
  if ($w.Length -lt 2) { Fit-Card; return }
  $script:previewSeq++
  Start-Thinking
  Fit-Card
  Invoke-Api 'POST' '/api/preview' @{ word = $w; sentence = $CtxBox.Text.Trim(); media = @($script:wordMedia) } {
    param($ok, $text, $st)
    if ($st.Seq -ne $script:previewSeq -or $script:state -ne 'expanded') { return }
    Stop-Thinking
    if (-not $ok) { $NoticeText.Text = "WordVault service isn't responding. You can still save; the meaning will be added later."; Fit-Card; return }
    $r = $text | ConvertFrom-Json
    if ($r.enrichment) {
      $e = $r.enrichment; $script:enrichment = $e
      $PosText.Text = $e.pos; $IpaText.Text = $e.ipa; $MeaningText.Text = $e.meaning
      if ($e.meaning_in_context -and $CtxBox.Text.Trim()) { $ContextText.Text = "In your sentence: " + $e.meaning_in_context }
      if ($e.simple) { $SimpleText.Text = "Think of it like this: " + $e.simple }
      $exs = @($e.examples | Where-Object { $_ }) | Select-Object -First 3
      if ($exs) { $ExText.Text = (@($exs | ForEach-Object { "$BULLET  $_" }) -join "`n") }
      $syn = @($e.synonyms | Where-Object { $_ }) | Select-Object -First 4
      if ($syn) { $SynText.Text = "Similar  " + ($syn -join "  $MIDDOT  ") }
      $iq = $e.image_query; if (-not $iq) { $iq = $e.lemma }
      Load-WebImages $iq $script:previewSeq $e.lemma $e.meaning
    } elseif ($r.error -match 'No Gemini API key') {
      $NoticeText.Text = 'Add your free Gemini key in Vault > Settings to see meanings. Saving still works.'
    } else {
      $NoticeText.Text = "Couldn't get the meaning right now. Save anyway; it'll be filled in automatically."
    }
    if ($r.existing) {
      $msg = "Already in your vault ($($r.existing.count)$TIMES). Saving adds this capture to it."
      if ($NoticeText.Text) { $NoticeText.Text += "`n" + $msg } else { $NoticeText.Text = $msg }
    }
    Fit-Card
  } @{ Seq = $script:previewSeq }
}

# Pictures from the web (found + checked by the local service). Click one to see it large inside the card.
function Hide-BigImage { $ImgBig.Visibility = 'Collapsed'; $ImgBigImg.Source = $null; $ImgBig.Tag = $null }
function Show-BigImage($info) {
  if ($ImgBig.Visibility -eq 'Visible' -and $ImgBig.Tag -and $ImgBig.Tag.url -eq $info.url) { Hide-BigImage; Fit-Card; return }
  try {
    $bi = New-Object System.Windows.Media.Imaging.BitmapImage
    $bi.BeginInit(); $bi.UriSource = New-Object Uri("$Api$($info.url)"); $bi.EndInit()
    $ImgBigImg.Source = $bi; $ImgBig.Tag = $info; $ImgBig.Visibility = 'Visible'
    [System.Windows.Automation.AutomationProperties]::SetName($ImgBig, "Enlarged picture: $($info.title)")
  } catch { Log "big image: $_"; Hide-BigImage }
  Fit-Card
}
$ImgBig.add_MouseLeftButtonUp({
  param($s, $e)
  $info = $ImgBig.Tag
  if (([System.Windows.Input.Keyboard]::Modifiers -band [System.Windows.Input.ModifierKeys]::Control) -and $info -and $info.page) { try { Start-Process $info.page } catch {}; return }
  Hide-BigImage; Fit-Card
})
function Load-WebImages([string]$query, [int]$seq, [string]$word = '', [string]$meaning = '') {
  if (-not $query) { return }
  $qs = '/api/images?n=4&q=' + [Uri]::EscapeDataString($query)
  if ($word) { $qs += '&word=' + [Uri]::EscapeDataString($word) + '&meaning=' + [Uri]::EscapeDataString($meaning) }
  Invoke-Api 'GET' $qs $null {
    param($ok, $text, $st)
    if (-not $ok -or $st.Seq -ne $script:previewSeq -or $script:state -ne 'expanded') { return }
    $imgs = @(($text | ConvertFrom-Json).images)
    $WebImgs.Children.Clear()
    foreach ($im in ($imgs | Select-Object -First 4)) {
      try {
        $bi = New-Object System.Windows.Media.Imaging.BitmapImage
        $bi.BeginInit(); $bi.UriSource = New-Object Uri("$Api$($im.url)"); $bi.DecodePixelWidth = 220; $bi.EndInit()
        $b = New-Object System.Windows.Controls.Border
        $b.Width = 100; $b.Height = 74; $b.CornerRadius = 10; $b.Margin = '0,0,8,0'; $b.BorderBrush = $C.Hair; $b.BorderThickness = 1
        $ib = New-Object System.Windows.Media.ImageBrush($bi); $ib.Stretch = 'UniformToFill'; $b.Background = $ib
        $b.Cursor = [System.Windows.Input.Cursors]::Hand
        $b.ToolTip = $im.title; $b.Tag = @{ url = [string]$im.url; page = [string]$im.page; title = [string]$im.title }
        [System.Windows.Automation.AutomationProperties]::SetName($b, "Picture: $($im.title)")
        $b.add_MouseLeftButtonUp({ param($s, $e) Show-BigImage $s.Tag })
        [void]$WebImgs.Children.Add($b)
      } catch { Log "web image: $_" }
    }
    Fit-Card
  } @{ Seq = $seq }
}

function Read-Clipboard {
  # Only use text copied recently (last 3 min) that hasn't been captured yet -- never an old clipboard (e.g. an API key you pasted earlier).
  $seq = [WV.Native]::GetClipboardSequenceNumber()
  $fresh = ($seq -ne $script:clipUsedSeq) -and ($seq -ne $script:clipSeqStart) -and
           (($seq -ne $script:clipLastSeq) -or (((Get-Date) - $script:clipChangedAt).TotalMinutes -lt 3))
  Track-Clipboard
  if (-not $fresh) { return '' }
  $script:clipUsedSeq = $seq
  $clip = ''
  try { if ([System.Windows.Clipboard]::ContainsText()) { $clip = [System.Windows.Clipboard]::GetText() } } catch {}
  $clip = ($clip -replace '\s+', ' ').Trim()
  if ($clip -match '^(https?://|www\.|[a-zA-Z]:\\|\\\\)' ) { return '' }   # ignore links & file paths
  if (Test-Secret $clip) { return '' }                                      # ignore keys / tokens / IDs
  if ($clip.Length -gt 600) { return '' }                                    # a whole article isn't a "word"
  if ($clip.Length -gt 400) { $clip = $clip.Substring(0, 400); $sp = $clip.LastIndexOf(' '); if ($sp -gt 300) { $clip = $clip.Substring(0, $sp) }; $clip += $ELL }
  return $clip
}

function Save-Word([switch]$OpenVault) {
  $w = $TermBox.Text.Trim()
  if (-not $w) { $TermBox.Focus() | Out-Null; return }
  if ($script:saving) { return }
  $script:saving = $true; $BtnSave.IsEnabled = $false
  $qa = @($script:turns | ForEach-Object { @{ q = $_.q; a = $_.a } })
  $body = @{ word = $w; sentence = $CtxBox.Text.Trim(); source = $script:source; tags = @(); enrichment = $script:enrichment; qa = $qa; media = @($script:wordMedia) }
  Invoke-Api 'POST' '/api/words' $body {
    param($ok, $text, $st)
    $script:saving = $false; $BtnSave.IsEnabled = $true
    if (-not $ok) { $NoticeText.Text = "Couldn't save: the WordVault service isn't running. Starting it$ELL try again in a moment."; Fit-Card; $null = Start-Service-IfNeeded; return }
    $r = $text | ConvertFrom-Json
    if ($script:prevHwnd -ne [IntPtr]::Zero -and -not $st.Open) { [void][WV.Native]::SetForegroundWindow($script:prevHwnd) }
    $label = $r.word; if ($label.Length -gt 34) { $label = $label.Substring(0, 32) + $ELL }
    Show-Confirm "$label saved" '#FF34D399'
    Refresh-Brief
    if ($st.Open) { Open-Vault "#word/$($r.id)" }
  } @{ Open = [bool]$OpenVault }
}

# ---------------------------------------------------------------- ask the AI (typed or spoken)
$script:turns = New-Object System.Collections.ArrayList   # @{ q; a; lang; speak; ui }
$script:asking = $false
$script:recording = $false
$script:recStart = $null
$RecFile = Join-Path $DataDir 'ask.wav'

function New-TurnUi([string]$q, [bool]$spoken) {
  $sp = New-Object System.Windows.Controls.StackPanel
  $sp.Margin = '0,12,0,0'
  $qRow = New-Object System.Windows.Controls.StackPanel
  $qRow.Orientation = 'Horizontal'
  $qi = New-Object System.Windows.Controls.TextBlock
  $qi.FontFamily = $win.FindResource('Icons'); $qi.FontSize = 11; $qi.Foreground = $C.TextSec; $qi.Margin = '0,3,8,0'
  if ($spoken) { $qi.Text = [string][char]0xE720 } else { $qi.Text = [string][char]0xE8BD }
  $qt = New-Object System.Windows.Controls.TextBlock
  $qt.Text = $q; $qt.Foreground = $C.TextSec; $qt.FontSize = 13; $qt.TextWrapping = 'Wrap'; $qt.MaxWidth = 400
  [void]$qRow.Children.Add($qi); [void]$qRow.Children.Add($qt)
  $aRow = New-Object System.Windows.Controls.Grid
  $aRow.Margin = '0,6,0,0'
  $c1 = New-Object System.Windows.Controls.ColumnDefinition; $c1.Width = New-Object System.Windows.GridLength(1, [System.Windows.GridUnitType]::Star)
  $c2 = New-Object System.Windows.Controls.ColumnDefinition; $c2.Width = [System.Windows.GridLength]::Auto
  [void]$aRow.ColumnDefinitions.Add($c1); [void]$aRow.ColumnDefinitions.Add($c2)
  $at = New-Object System.Windows.Controls.TextBlock
  $at.Text = "Thinking$ELL"; $at.Foreground = $C.TextSec; $at.FontSize = 14.5; $at.LineHeight = 22; $at.TextWrapping = 'Wrap'
  $at.FontFamily = New-Object System.Windows.Media.FontFamily('Segoe UI Variable Text, Nirmala UI, Segoe UI')
  $sb = New-Object System.Windows.Controls.Button
  $sb.Style = $win.FindResource('IconBtn'); $sb.Content = [string][char]0xE767; $sb.Width = 30; $sb.Height = 30; $sb.VerticalAlignment = 'Top'
  $sb.Visibility = 'Collapsed'; $sb.ToolTip = 'Read aloud'; [System.Windows.Automation.AutomationProperties]::SetName($sb, 'Read answer aloud')
  $sb.add_Click({ param($s, $e) Speak-Answer $s.Tag })
  [System.Windows.Controls.Grid]::SetColumn($sb, 1)
  [void]$aRow.Children.Add($at); [void]$aRow.Children.Add($sb)
  [void]$sp.Children.Add($qRow); [void]$sp.Children.Add($aRow)
  [void]$Convo.Children.Add($sp)
  return @{ Q = $qt; A = $at; Speak = $sb }
}

function Send-Ask([string]$audioB64 = '') {
  $q = $AskBox.Text.Trim()
  if (-not $audioB64 -and -not $q) { $AskBox.Focus() | Out-Null; return }
  if ($script:asking) { return }
  $script:asking = $true
  $spoken = [bool]$audioB64
  $label = $q; if ($spoken) { $label = "Listening back$ELL" }
  $ui = New-TurnUi $label $spoken
  $AskBox.Text = ''
  Fit-Card; $ConvoScroll.ScrollToEnd()
  $hist = @($script:turns | ForEach-Object { @{ q = $_.q; a = $_.a } })
  $body = @{ question = $q; audio = $audioB64; word = $TermBox.Text.Trim(); sentence = $CtxBox.Text.Trim(); enrichment = $script:enrichment; history = $hist; media = @($script:wordMedia) }
  Invoke-Api 'POST' '/api/ask' $body {
    param($ok, $text, $st)
    $script:asking = $false
    $u = $st.Ui
    if (-not $ok) {
      $u.A.Text = "Couldn't reach Gemini just now. Try again in a moment."; $u.A.Foreground = $C.Amber; Fit-Card; return
    }
    $r = $text | ConvertFrom-Json
    if ($st.Spoken) {
      if ($r.heard) { $u.Q.Text = $r.heard } else { $u.Q.Text = '(nothing heard)' }
    }
    if (-not $r.answer) {
      $u.A.Text = "I couldn't hear that. Check that desktop apps can use the microphone (Windows Settings > Privacy > Microphone)."
      $u.A.Foreground = $C.Amber; Fit-Card; return
    }
    $u.A.Text = $r.answer; $u.A.Foreground = $C.TextPri
    $turn = @{ q = $u.Q.Text; a = $r.answer; lang = $r.lang; speak = $r.speak }
    [void]$script:turns.Add($turn)
    $u.Speak.Tag = $turn; $u.Speak.Visibility = 'Visible'
    Fit-Card; $ConvoScroll.ScrollToEnd()
    if ($st.Spoken) { Speak-Answer $turn }   # you spoke, so it speaks back
  } @{ Ui = $ui; Spoken = $spoken }
}

# English answers: instant offline Windows voice. Other languages (Tamil, Hindi...): Gemini's voice.
$script:player = New-Object System.Media.SoundPlayer
function Speak-Answer($turn) {
  if (-not $turn) { return }
  try { $synth.SpeakAsyncCancelAll(); $script:player.Stop() } catch {}
  $text = $turn.speak; if (-not $text) { $text = $turn.a }
  if (-not $turn.lang -or $turn.lang -like 'en*') { try { [void]$synth.SpeakAsync($text) } catch {}; return }
  Invoke-Api 'POST' '/api/speak' @{ text = $text } {
    param($ok, $resp)
    if (-not $ok) { try { [void]$synth.SpeakAsync('Sorry, I could not create the voice for that language right now.') } catch {}; return }
    $f = ($resp | ConvertFrom-Json).file
    try { $script:player.SoundLocation = $f; $script:player.Load(); $script:player.Play() } catch { Log "play failed: $_" }
  }
}

# Microphone: click (or Ctrl+M) to start, click again (or Enter) to send. Auto-stops after 30 s.
function Toggle-Mic {
  if ($script:recording) { Stop-Mic -Send; return }
  if ($script:asking) { return }
  try { $synth.SpeakAsyncCancelAll(); $script:player.Stop() } catch {}
  $r = [WV.Rec]::Start()
  if ($r -like 'ERR:*') {
    $NoticeText.Text = "Microphone unavailable: $($r.Substring(4)). Check Windows Settings > Privacy > Microphone."
    Fit-Card; return
  }
  $script:recording = $true; $script:recStart = Get-Date
  $BtnMic.Foreground = $C.Red; $BtnMic.Content = [string][char]0xE71A   # stop glyph
  $AskBar.BorderBrush = $C.Red
  $AskBox.IsEnabled = $false
  $AskHint.Visibility = 'Visible'; $AskHint.Text = 'Listening...  click the mic or press Enter to send'
  $recTimer.Start()
}
function Stop-Mic([switch]$Send) {
  if (-not $script:recording) { return }
  $recTimer.Stop()
  $script:recording = $false
  $BtnMic.ClearValue([System.Windows.Controls.Control]::ForegroundProperty); $BtnMic.Content = [string][char]0xE720
  $AskBar.BorderBrush = $C.Hair; $AskBox.IsEnabled = $true
  $AskHint.Text = 'Ask anything, e.g. Tell me in Tamil'; Set-Hints
  if (-not $Send) { [WV.Rec]::Cancel(); return }
  Remove-Item $RecFile -ErrorAction SilentlyContinue
  $r = [WV.Rec]::Stop($RecFile)
  if ($r -like 'ERR:*' -or -not (Test-Path $RecFile)) { $NoticeText.Text = "Recording failed: $r"; Fit-Card; return }
  $bytes = [IO.File]::ReadAllBytes($RecFile)
  if ($bytes.Length -lt 8000) { $NoticeText.Text = 'That was too short. Hold on a little longer while speaking.'; Fit-Card; return }
  Send-Ask ([Convert]::ToBase64String($bytes))
}
$recTimer = New-Object System.Windows.Threading.DispatcherTimer
$recTimer.Interval = [TimeSpan]::FromMilliseconds(250)
$recTimer.add_Tick({
  if (-not $script:recording) { $recTimer.Stop(); return }
  $sec = [int]((Get-Date) - $script:recStart).TotalSeconds
  $AskHint.Text = "Listening  0:$('{0:D2}' -f $sec)   click the mic or press Enter to send"
  $BtnMic.Opacity = 0.55 + 0.45 * [Math]::Abs([Math]::Sin(((Get-Date) - $script:recStart).TotalMilliseconds / 300))
  if ($sec -ge 30) { Stop-Mic -Send }
})

# ---------------------------------------------------------------- clipboard (only fresh, unused, non-secret text)
$script:clipSeqStart = [WV.Native]::GetClipboardSequenceNumber()
$script:clipLastSeq  = $script:clipSeqStart
$script:clipChangedAt = [datetime]::MinValue
$script:clipUsedSeq  = 0
function Track-Clipboard {
  $seq = [WV.Native]::GetClipboardSequenceNumber()
  if ($seq -ne $script:clipLastSeq) { $script:clipLastSeq = $seq; $script:clipChangedAt = Get-Date }
}
function Test-Secret([string]$s) {
  if ($s -match '\s') { return $false }
  if ($s -match '^(AIza|sk-|ghp_|gho_|xox[bp]-|eyJ)') { return $true }
  # long single token with digits or symbols: API keys, tokens, hashes, IDs
  return ($s.Length -ge 20 -and ($s -match '\d') -and ($s -match '[A-Za-z]')) -or ($s.Length -ge 24 -and $s -match '[_\-]' -and $s -cmatch '[A-Z]' -and $s -cmatch '[a-z]')
}

# ---------------------------------------------------------------- pasted / dropped images
$script:wordMedia = New-Object System.Collections.ArrayList
$script:noteMedia = New-Object System.Collections.ArrayList
$script:probMedia = New-Object System.Collections.ArrayList
function Clear-Images { $WordImgs.Children.Clear(); $NoteImgs.Children.Clear(); $ProbImgs.Children.Clear(); $script:wordMedia.Clear(); $script:noteMedia.Clear(); $script:probMedia.Clear() }
function Load-ImageFile([string]$f) {
  $bi = New-Object System.Windows.Media.Imaging.BitmapImage
  $bi.BeginInit(); $bi.CacheOption = 'OnLoad'; $bi.UriSource = New-Object Uri($f); $bi.EndInit(); $bi.Freeze()
  return $bi
}
function Get-ClipImage {
  try {
    if ([System.Windows.Clipboard]::ContainsImage()) { return [System.Windows.Clipboard]::GetImage() }
    if ([System.Windows.Clipboard]::ContainsFileDropList()) {
      foreach ($f in [System.Windows.Clipboard]::GetFileDropList()) { if ($f -match '\.(png|jpe?g|gif|bmp|webp)$') { return (Load-ImageFile $f) } }
    }
  } catch { Log "clipboard image: $_" }
  return $null
}
function Encode-Png($src) {
  # drop alpha (clipboard bitmaps often carry a broken alpha channel) and shrink very large screenshots
  $bmp = New-Object System.Windows.Media.Imaging.FormatConvertedBitmap($src, [System.Windows.Media.PixelFormats]::Bgr24, $null, 0)
  $max = [Math]::Max($bmp.PixelWidth, $bmp.PixelHeight)
  if ($max -gt 1800) { $sc = 1800 / $max; $bmp = New-Object System.Windows.Media.Imaging.TransformedBitmap($bmp, (New-Object System.Windows.Media.ScaleTransform($sc, $sc))) }
  $enc = New-Object System.Windows.Media.Imaging.PngBitmapEncoder
  $enc.Frames.Add([System.Windows.Media.Imaging.BitmapFrame]::Create($bmp))
  $ms = New-Object System.IO.MemoryStream; $enc.Save($ms)
  return , $ms.ToArray()
}
function Add-Image($src) {
  if (-not $src) { return }
  $mode = $script:cardMode
  $panel = $WordImgs; if ($mode -eq 'note') { $panel = $NoteImgs } elseif ($mode -eq 'problem') { $panel = $ProbImgs }
  if ($panel.Children.Count -ge 4) { return }
  try { $bytes = Encode-Png $src } catch { Log "image encode failed: $_"; return }
  $g = New-Object System.Windows.Controls.Grid
  $g.Margin = '0,0,8,8'
  $b = New-Object System.Windows.Controls.Border
  $b.Width = 76; $b.Height = 76; $b.CornerRadius = 12; $b.BorderBrush = $C.Hair; $b.BorderThickness = 1; $b.Opacity = 0.45
  $ib = New-Object System.Windows.Media.ImageBrush($src); $ib.Stretch = 'UniformToFill'; $b.Background = $ib
  $xb = New-Object System.Windows.Controls.Border
  $xb.Width = 24; $xb.Height = 24; $xb.CornerRadius = 12; $xb.Background = (Brush '#C0000000'); $xb.HorizontalAlignment = 'Right'; $xb.VerticalAlignment = 'Top'; $xb.Margin = '0,4,4,0'
  $x = New-Object System.Windows.Controls.Button
  $x.Style = $win.FindResource('IconBtn'); $x.Width = 24; $x.Height = 24; $x.FontSize = 9; $x.Content = [string][char]0xE711; $x.Foreground = $C.TextPri
  [System.Windows.Automation.AutomationProperties]::SetName($x, 'Remove image')
  $xb.Child = $x
  $item = @{ Id = 0; Ui = $g; Mode = $mode; Panel = $panel }
  $x.Tag = $item
  $x.add_Click({ param($s, $e) Remove-Image $s.Tag })
  [void]$g.Children.Add($b); [void]$g.Children.Add($xb)
  [void]$panel.Children.Add($g)
  Fit-Card
  $t = [WV.Http]::PostBytes("$Api/api/media", $bytes, 'image/png')
  [void]$script:jobs.Add(@{ Task = $t; State = @{ Item = $item; Border = $b }; OnDone = {
    param($ok, $text, $st)
    if (-not $ok) { $st.Border.BorderBrush = $C.Red; $st.Item.Ui.ToolTip = 'Upload failed'; return }
    $m = $text | ConvertFrom-Json
    $st.Item.Id = [int]$m.id; $st.Border.Opacity = 1
    if (-not $st.Item.Panel.Children.Contains($st.Item.Ui)) { Invoke-Api 'DELETE' "/api/media/$($m.id)" $null { param($ok) }; return }   # removed meanwhile
    if ($st.Item.Mode -eq 'note') { [void]$script:noteMedia.Add([int]$m.id) }
    elseif ($st.Item.Mode -eq 'problem') { [void]$script:probMedia.Add([int]$m.id); Image-Added-Prob }
    else { [void]$script:wordMedia.Add([int]$m.id); Image-Added-Word }
  } })
}
function Remove-Image($item) {
  $item.Panel.Children.Remove($item.Ui)
  if ($item.Id) {
    $script:wordMedia.Remove($item.Id); $script:noteMedia.Remove($item.Id); $script:probMedia.Remove($item.Id)
    Invoke-Api 'DELETE' "/api/media/$($item.Id)" $null { param($ok) }
  }
  Fit-Card
  if ($item.Mode -eq 'word' -and $TermBox.Text) { Queue-Preview }
}
# In Word mode an image either explains the word (context) or, if the box is empty, tells us the word.
function Image-Added-Word {
  if ($TermBox.Text.Trim()) { Queue-Preview; return }
  $TermHint.Text = "Reading the image$ELL"; Start-Thinking; Fit-Card
  Invoke-Api 'POST' '/api/vision' @{ media = @($script:wordMedia) } {
    param($ok, $text)
    Stop-Thinking; $TermHint.Text = 'Type or paste a word, phrase or sentence'
    if (-not $ok) { $NoticeText.Text = "Couldn't read the image right now. Type the word and the image will still be saved with it."; Fit-Card; return }
    $r = $text | ConvertFrom-Json
    if ($r.sentence -and -not $CtxBox.Text) { $CtxBox.Text = $r.sentence; $CtxPanel.Visibility = 'Visible'; $BtnAddCtx.Visibility = 'Hidden' }
    if ($r.term -and -not $TermBox.Text.Trim()) { $TermBox.Text = $r.term } else { Queue-Preview }
    Fit-Card
  }
}

# ---------------------------------------------------------------- problem mode (solve tracker)
$PlatNames = [ordered]@{ leetcode = 'LeetCode'; gfg = 'GeeksforGeeks'; codeforces = 'Codeforces'; hackerrank = 'HackerRank'; codechef = 'CodeChef';
                         neetcode = 'NeetCode'; youtube = 'YouTube'; college = 'College'; other = 'Other' }
function Detect-Platform([string]$s) {
  $s = $s.ToLower()
  if ($s -match 'leetcode') { return 'leetcode' }
  if ($s -match 'geeksforgeeks|\bgfg\b') { return 'gfg' }
  if ($s -match 'codeforces') { return 'codeforces' }
  if ($s -match 'hackerrank') { return 'hackerrank' }
  if ($s -match 'codechef') { return 'codechef' }
  if ($s -match 'neetcode') { return 'neetcode' }
  if ($s -match 'youtube') { return 'youtube' }
  return ''
}
# "(3) 1. Two Sum - LeetCode - Personal - Microsoft Edge" -> "1. Two Sum"
function Clean-ProblemTitle([string]$t) {
  $t = $t -replace '\s+[-|]\s+(Personal|Work|Profile \d+)?\s*[-|]?\s*(Microsoft.?\s*Edge|Google Chrome|Mozilla Firefox|Brave|Opera|Vivaldi)\s*$', ''
  $t = $t -replace '\s+[-|]\s+(LeetCode|YouTube|GeeksforGeeks|Codeforces|HackerRank|CodeChef|NeetCode)\b.*$', ''
  $t = $t -replace '^\(\d+\)\s*', ''
  $t = $t -replace '^\s*(Problem|Practice)\s*[-:|]\s*', ''
  return $t.Trim()
}
function Paint-ProbChips {
  $rmap = @{ solved = $ResSolved; partial = $ResPartial; stuck = $ResStuck; watched = $ResWatched }
  $qmap = @{ hard = $RateHard; okay = $RateOkay; easy = $RateEasy }
  foreach ($k in $rmap.Keys) { $b = $rmap[$k]; if ($k -eq $script:probResult) { $b.BorderBrush = $C.Teal; $b.Foreground = $C.Teal; $b.Background = $C.TealOnBg } else { $b.BorderBrush = $C.Hair; $b.Foreground = $C.TextSec; $b.Background = $C.None } }
  # rating only matters for a real solve
  $rateOn = ($script:probResult -eq 'solved')
  foreach ($k in $qmap.Keys) {
    $b = $qmap[$k]
    if ($rateOn) { $b.Visibility = 'Visible' } else { $b.Visibility = 'Collapsed' }
    if ($k -eq $script:probRating) { $b.BorderBrush = $C.Teal; $b.Foreground = $C.Teal; $b.Background = $C.TealOnBg } else { $b.BorderBrush = $C.Hair; $b.Foreground = $C.TextSec; $b.Background = $C.None }
  }
  $ProbPlat.Content = $PlatNames[$script:probPlatform]
  if ($script:state -eq 'expanded') { Fit-Card }
}
# closed without logging: drop the automatic screenshot(s) instead of leaving orphan files
function Drop-ProbMedia {
  foreach ($id in @($script:probMedia)) { Invoke-Api 'DELETE' "/api/media/$id" $null { param($ok) } }
  $script:probMedia.Clear(); $ProbImgs.Children.Clear()
}
function Grab-ProblemShot {
  # screenshot of the window you were in (taken before the card opens, so it's the problem, not WordVault)
  if ($script:prevHwnd -eq [IntPtr]::Zero) { return }
  try {
    $bytes = [WV.Shot]::Png($script:prevHwnd, $script:hwnd)
    if (-not $bytes) { return }
    $bi = New-Object System.Windows.Media.Imaging.BitmapImage
    $bi.BeginInit(); $bi.CacheOption = 'OnLoad'; $bi.StreamSource = New-Object System.IO.MemoryStream(, $bytes); $bi.EndInit(); $bi.Freeze()
    Add-Image $bi
  } catch { Log "problem screenshot: $_" }
}
$matchTimer = New-Object System.Windows.Threading.DispatcherTimer
$matchTimer.Interval = [TimeSpan]::FromMilliseconds(300)
$matchTimer.add_Tick({ $matchTimer.Stop(); Start-Match })
function Start-Match {
  $t = $ProbBox.Text.Trim()
  $script:matchSeq++
  $script:probId = $null; $script:probSuggest = $null
  if ($script:forgeActive -and $t -eq $script:probPrefill) { $ProbMatch.Content = Finish-Info; Fit-Card; return }
  if ($t.Length -lt 2) { $ProbMatch.Content = Finish-Info; Fit-Card; return }
  Invoke-Forge 'GET' ('/api/track/search?q=' + [Uri]::EscapeDataString($t)) $null {
    param($ok, $text, $st)
    if (-not $ok -or $st.Seq -ne $script:matchSeq -or $script:cardMode -ne 'problem') { return }
    $ms = @($text | ConvertFrom-Json | Where-Object { $_ })
    $ex = $ms | Where-Object { $_.score -ge 2 } | Select-Object -First 1
    if ($ex) {
      $script:probId = $ex.id
      if ($script:probPlatform -eq 'other' -and $ex.platform) { $script:probPlatform = $ex.platform; Paint-ProbChips }
      $n = [int]$ex.attempts + 1
      $ProbMatch.Content = "Seen before $MIDDOT done $($ex.attempts)$TIMES $MIDDOT this is #$n"
      $ProbMatch.ToolTip = $null
    } elseif ($ms.Count) {
      $script:probSuggest = $ms[0]
      $ProbMatch.Content = "Same as $($ms[0].title)? ($($ms[0].attempts)$TIMES) $MIDDOT click to use"
      $ProbMatch.ToolTip = 'Use the earlier problem so this counts as another attempt'
    } else { $ProbMatch.Content = 'New problem' }
    Fit-Card
  } @{ Seq = $script:matchSeq }
}
function Days-Ago($n) { if ($null -eq $n) { return '' }; $n = [int]$n; if ($n -eq 0) { return 'today' }; if ($n -eq 1) { return 'yesterday' }; return "$n days ago" }
function Image-Added-Prob {
  # only the first screenshot is read, and only if Gemini is set up
  if ($script:probMedia.Count -ne 1 -or -not ($script:brief -and $script:brief.has_key)) { return }
  $untouched = (-not $ProbBox.Text.Trim()) -or ($ProbBox.Text -eq $script:probPrefill)
  if (-not $untouched -and $script:probPlatform -ne 'other') { return }
  if (-not $ProbBox.Text.Trim()) { $ProbHint.Text = "Reading the screenshot$ELL" }
  Invoke-Api 'POST' '/api/problems/extract' @{ media = @($script:probMedia); hint = $script:probWinTitle } {
    param($ok, $text)
    $ProbHint.Text = 'Which problem did you solve?'
    if (-not $ok -or $script:cardMode -ne 'problem' -or $script:state -ne 'expanded') { Set-Hints; return }
    $r = $text | ConvertFrom-Json
    if ($r.title -and ((-not $ProbBox.Text.Trim()) -or ($ProbBox.Text -eq $script:probPrefill))) {
      $script:probPrefill = $r.title; $ProbBox.Text = $r.title; $ProbBox.CaretIndex = $ProbBox.Text.Length
    }
    if ($r.platform -and $script:probPlatform -eq 'other') { $script:probPlatform = $r.platform }
    $script:probExtra = @{ difficulty = $r.difficulty; tags = @($r.tags) }
    Set-Hints; Paint-ProbChips
  }
}
# ---------------------------------------------------------------- DSA Forge attempt tracking (Ctrl+Alt+P = start / finish)
$script:forgeActive = $null      # active attempt from DSA Forge (polled), or $null
$script:probShot = $null         # base64 PNG of the coding window, taken when the card opens
$script:forgeWatchId = 0; $script:forgeWatchN = 0
$Playgrounds = 'onecompiler|programiz|onlinegdb|ideone|replit|jdoodle|online (python |c\+\+ |java )?(compiler|ide|editor)'
$Editors = @('code', 'code - insiders', 'cursor', 'windsurf', 'pycharm64', 'idea64', 'devenv', 'notepad++', 'sublime_text')

# What the foreground window says about the problem: @{ title; platform; where }
function Forge-WindowInfo {
  $raw = $script:probWinTitle; $out = @{ title = ''; platform = $script:probPlatform; where = 'other' }
  if (-not $raw) { return $out }
  if ($Browsers -contains $script:prevProc) {
    $out.where = 'browser'
    $clean = Clean-ProblemTitle $raw
    if ($raw -match $Playgrounds) { $out.where = 'playground'; $out.platform = 'other'; return $out }
    # Only a judge's tab title is a problem name; a video/article title is not (AI guesses from the code later).
    $p = Detect-Platform $raw
    if ($p -and $p -ne 'youtube') { $out.title = $clean }
    elseif ($raw -match 'takeuforward|codestudio|naukri|interviewbit|atcoder|spoj|cses') { $out.title = $clean }
    else { $out.platform = 'other' }
  } elseif ($Editors -contains $script:prevProc) {
    $out.where = 'editor'; $out.platform = 'other'
    # "two_sum.py - dsa - Visual Studio Code" -> "two sum"
    $f = ($raw -split '\s+[-|—]\s+')[0] -replace '^[●\*]\s*', ''
    $f = [IO.Path]::GetFileNameWithoutExtension($f) -replace '[_\-]+', ' ' -replace '^\s*(lc|leetcode|cf|gfg)?\s*\d+\s*', ''
    if ($f -notmatch '^(untitled|main|solution|test|temp|a|sol)\s*\d*$') { $out.title = $f.Trim() }
  }
  return $out
}
function Shot-Base64 {
  if ($script:prevHwnd -eq [IntPtr]::Zero) { return $null }
  try { $b = [WV.Shot]::Png($script:prevHwnd, $script:hwnd); if ($b) { return [Convert]::ToBase64String($b) } } catch { Log "forge shot: $_" }
  return $null
}
function Short([string]$s, [int]$n = 26) { if ($s.Length -gt $n) { return $s.Substring(0, $n - 1) + $ELL } return $s }
function Forge-Title($a) {
  if ($a.problem -and $a.problem.title) { return $a.problem.title }
  if ($a.title_hint) { return $a.title_hint }
  return 'Practice'
}
function Elapsed($a) {
  $s = [int](([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - [double]$a.started_at) / 1000)
  if ($s -lt 0) { $s = 0 }
  if ($s -ge 3600) { return '{0}:{1:00}:{2:00}' -f [int][Math]::Floor($s / 3600), [int][Math]::Floor(($s % 3600) / 60), ($s % 60) }
  return '{0}:{1:00}' -f [int][Math]::Floor($s / 60), ($s % 60)
}
function Last-Text($a) {
  if (-not $a.last) { return 'first time' }
  $d = [int]$a.last.days_ago; $when = Days-Ago $d
  $how = @($a.last.techniques) -join ', '; if ($a.last.time_cx) { $how = ($how + ' ' + $a.last.time_cx).Trim() }
  if ($how) { return "#$($a.attempt_n) $MIDDOT last $when $MIDDOT $how" }
  return "#$($a.attempt_n) $MIDDOT last $when"
}
function Finish-Info {
  $a = $script:forgeActive; if (-not $a) { return '' }
  $src = ''; if ($a.code_len -gt 0) { $src = " $MIDDOT code captured" }
  return "$(Last-Text $a) $MIDDOT $(Elapsed $a)$src"
}

# Ctrl+Alt+P / pill button
function Toggle-Track {
  if ($script:state -eq 'voice') { return }
  if ($script:state -eq 'expanded' -and $script:cardMode -eq 'problem') { Save-Problem; return }
  if ($script:state -eq 'expanded' -and $script:forgeActive) { Set-CardMode 'problem'; Prep-Finish; Focus-Later $ProbBox; return }
  if ($script:forgeActive) { Expand-Island 'problem'; return }
  Start-Track
}
function Start-Track {
  Capture-Foreground
  $script:probWinTitle = ''; $script:probPlatform = 'other'
  if ($script:prevHwnd -ne [IntPtr]::Zero) {
    $script:probWinTitle = [WV.Native]::Title($script:prevHwnd)
    $p = Detect-Platform $script:probWinTitle; if ($p) { $script:probPlatform = $p }
  }
  $info = Forge-WindowInfo
  $shot = Shot-Base64
  $body = @{ source = 'island'; title = $info.title; platform = $info.platform; window = $script:probWinTitle; shots = @(@($shot) | Where-Object { $_ }) }
  $null = Start-Forge-IfNeeded
  Invoke-Forge 'POST' '/api/track/start' $body {
    param($ok, $text)
    if (-not $ok) { Show-Confirm "DSA Forge isn't running - try again in a moment" '#FFF87171'; return }
    $r = $text | ConvertFrom-Json
    $script:forgeActive = $r.attempt
    $a = $r.attempt
    $label = Short (Forge-Title $a)
    if ($r.already) { Show-Confirm "Already tracking $label $MIDDOT $(Elapsed $a)" '#FF2DD4BF' }
    elseif (-not $a.problem -and -not $a.title_hint) { Show-Confirm "Tracking practice $MIDDOT name it when you finish" '#FF2DD4BF' }
    else { Show-Confirm "Tracking $label $MIDDOT $(Last-Text $a)" '#FF2DD4BF' 2600 }
  }
}

# Called from Expand-Island when the problem card opens: finish mode if an attempt is running.
function Prep-Finish {
  $script:probShot = Shot-Base64
  $a = $script:forgeActive
  if ($a) {
    $t = ''; if ($a.problem) { $t = $a.problem.title } elseif ($a.title_hint) { $t = $a.title_hint }
    $script:probPrefill = $t; $ProbBox.Text = $t
    if ($a.problem -and $a.problem.platform -and $PlatNames.Contains([string]$a.problem.platform)) { $script:probPlatform = [string]$a.problem.platform }
    $ProbHint.Text = 'Done? Name the problem (or leave blank: AI will guess)'
    $ProbMatch.Content = Finish-Info
    $BtnSaveProbText.Text = 'Finish'
  } else {
    $ProbHint.Text = 'Which problem did you solve?'
    $BtnSaveProbText.Text = 'Log solve'
  }
}

$ResMap = @{ solved = 'solved'; partial = 'partial'; stuck = 'gave_up'; watched = 'watched' }
function Save-Problem([switch]$OpenVault) {
  $t = $ProbBox.Text.Trim()
  if ($script:saving) { return }
  if (-not $script:forgeActive -and -not $t) { $ProbBox.Focus() | Out-Null; return }
  $script:saving = $true; $BtnSaveProb.IsEnabled = $false
  $doubts = @($DoubtBox.Text -split ';' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
  $note = ''; if ($script:probResult -eq 'solved' -and $script:probRating -ne 'okay') { $note = "felt $($script:probRating)" }
  $fin = @{ result = $ResMap[$script:probResult]; doubts = $doubts; note = $note; shots = @(@($script:probShot) | Where-Object { $_ }) }
  if ($t -and $t -ne $script:probPrefill) { $fin.title = $t; $fin.platform = $script:probPlatform }
  $done = {
    param($ok, $text, $st)
    $script:saving = $false; $BtnSaveProb.IsEnabled = $true
    if (-not $ok) { $null = Start-Forge-IfNeeded; Show-Confirm "Couldn't save it - is DSA Forge running?" '#FFF87171'; return }
    $script:probShot = $null
    $a = ($text | ConvertFrom-Json).attempt
    $script:forgeActive = $null
    if ($script:prevHwnd -ne [IntPtr]::Zero -and -not $st.Open) { [void][WV.Native]::SetForegroundWindow($script:prevHwnd) }
    $mins = [int][Math]::Round([double]$a.active_ms / 60000)
    Show-Confirm "$(Short (Forge-Title $a)) $MIDDOT #$($a.attempt_n) $MIDDOT $mins min $MIDDOT reading your code$ELL" '#FF2DD4BF' 2400
    $script:forgeWatchId = [int]$a.id; $script:forgeWatchN = 0; $forgeWatch.Start()
    if ($st.Open) { Open-Forge "#history" }
  }
  if ($script:forgeActive) {
    Invoke-Forge 'POST' '/api/track/finish' $fin $done @{ Open = [bool]$OpenVault }
  } else {
    # Logging after the fact: start + finish in one go.
    $st0 = @{ source = 'island'; title = $t; platform = $script:probPlatform; window = $script:probWinTitle }
    Invoke-Forge 'POST' '/api/track/start' $st0 {
      param($ok, $text, $st)
      if (-not $ok) { $script:saving = $false; $BtnSaveProb.IsEnabled = $true; $null = Start-Forge-IfNeeded; Show-Confirm "Couldn't save it - is DSA Forge running?" '#FFF87171'; return }
      Invoke-Forge 'POST' '/api/track/finish' $st.Fin $st.Done @{ Open = $st.Open }
    } @{ Fin = $fin; Done = $done; Open = [bool]$OpenVault }
  }
}

# After finishing: wait for the AI analysis, then show what it found.
$forgeWatch = New-Object System.Windows.Threading.DispatcherTimer
$forgeWatch.Interval = [TimeSpan]::FromSeconds(3)
$forgeWatch.add_Tick({
  $script:forgeWatchN++
  if ($script:forgeWatchN -gt 30) { $forgeWatch.Stop(); return }
  Invoke-Forge 'GET' '/api/track/recent?days=1' $null {
    param($ok, $text)
    if (-not $ok) { return }
    $a = @($text | ConvertFrom-Json) | Where-Object { $_.id -eq $script:forgeWatchId } | Select-Object -First 1
    if (-not $a -or $a.analysis_status -eq 'pending') { return }
    $forgeWatch.Stop()
    if ($a.analysis_status -ne 'done') { return }
    if ($script:state -ne 'rest' -and $script:state -ne 'confirm') { return }
    $how = (@($a.techniques) -join ', '); if ($a.time_cx) { $how += " $($a.time_cx)" }
    $msg = "$(Short (Forge-Title $a) 22) #$($a.attempt_n) $MIDDOT $how"
    if ($a.last -and @($a.last.techniques).Count) { $msg += " $MIDDOT last: $(@($a.last.techniques) -join ', ')" }
    elseif ($a.optimal -eq $false) { $msg += " $MIDDOT can be faster" }
    Show-Confirm $msg '#FF2DD4BF' 4500
  }
})

# Keep the pill in sync with attempts started elsewhere (browser extension, VS Code).
$forgePoll = New-Object System.Windows.Threading.DispatcherTimer
$forgePoll.Interval = [TimeSpan]::FromSeconds(1)
$script:forgePollN = 0
$forgePoll.add_Tick({
  $script:forgePollN++
  if ($script:forgePollN % 6 -eq 1) {
    Invoke-Forge 'GET' '/api/track/active' $null {
      param($ok, $text)
      if (-not $ok) { if ($script:forgeActive) { $script:forgeActive = $null; if ($script:state -eq 'rest') { Show-Rest } }; return }
      $was = $script:forgeActive
      $script:forgeActive = ($text | ConvertFrom-Json).attempt
      if (([bool]$was) -ne ([bool]$script:forgeActive) -and $script:state -eq 'rest') { Show-Rest }
    }
  }
  if ($script:forgeActive -and $script:state -eq 'rest' -and -not $script:paused) { $PillText.Text = Pill-Text }
})
if ($HasForge) { $forgePoll.Start() } else { $SegProb.Visibility = 'Collapsed' }

function Open-Forge([string]$hash = '') {
  $null = Start-Forge-IfNeeded
  $url = "$ForgeApi/$hash"
  $edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($edge) { Start-Process $edge -ArgumentList "--app=$url", '--window-size=1240,860' } else { Start-Process $url }
}

# ---------------------------------------------------------------- Google Calendar chip (note mode)
$script:calOn = $true
$script:calendarDefault = '1'
$script:grabEnabled = $true
function Paint-Cal {
  $hasTime = ($script:remind -ne 'none') -and -not ($script:remind -eq 'auto' -and -not $script:remindAuto)
  if (-not $hasTime -or -not $HasClaude) { $ChipCal.Visibility = 'Collapsed'; return }
  $ChipCal.Visibility = 'Visible'
  if ($script:calOn) {
    $ChipCal.BorderBrush = $C.Amber; $ChipCal.Foreground = $C.Amber; $ChipCal.Background = $C.ChipOnBg
    $ChipCalIcon.Text = [string][char]0xE787; $ChipCalText.Text = 'Add to Google Calendar'
  } else {
    $ChipCal.BorderBrush = $C.Hair; $ChipCal.Foreground = $C.TextSec; $ChipCal.Background = $C.None
    $ChipCalIcon.Text = [string][char]0xE787; $ChipCalText.Text = 'Not adding to Calendar'
  }
}

# ---------------------------------------------------------------- voice capture (own hotkey, own card; separate from Word/Note)
$script:voiceRec = $false
$script:voiceStart = $null
$script:voiceResult = $null
$script:voiceHotkey = 'Ctrl+Shift+Alt+Space'
function Set-VoiceButtons([bool]$cancel, [bool]$stop, [bool]$undo, [bool]$open) {
  $map = @{ $BtnVoiceCancel = $cancel; $BtnVoiceStop = $stop; $BtnVoiceUndo = $undo; $BtnVoiceOpen = $open }
  foreach ($k in $map.Keys) { if ($map[$k]) { $k.Visibility = 'Visible' } else { $k.Visibility = 'Collapsed' } }
}
function Start-Voice {
  if ($script:state -eq 'voice') { if ($script:voiceRec) { Stop-Voice -Send } else { Collapse-Island }; return }
  if ($script:state -eq 'expanded' -or $script:state -eq 'alert') { return }
  Capture-Foreground
  if ($script:recording) { Stop-Mic }
  try { $synth.SpeakAsyncCancelAll(); $script:player.Stop() } catch {}
  $r = [WV.Rec]::Start()
  if ($r -like 'ERR:*') { Show-Confirm 'Microphone unavailable - check Windows privacy settings' '#FFF87171'; return }
  $script:voiceRec = $true; $script:voiceStart = Get-Date; $script:voiceResult = $null
  if ($script:hiddenForFullscreen -or -not $win.IsVisible) { $win.Show(); $script:hiddenForFullscreen = $false }
  Place-Window
  $script:state = 'voice'; $script:afterGen++
  $Header.Visibility = 'Collapsed'; $WordPanel.Visibility = 'Collapsed'; $NotePanel.Visibility = 'Collapsed'; $ProbPanel.Visibility = 'Collapsed'; $AlertPanel.Visibility = 'Collapsed'
  $VoicePanel.Visibility = 'Visible'
  $VoiceDot.Fill = $C.Red; $VoiceTitle.Text = 'Listening'; $VoiceTime.Text = '0:00'; $VoiceText.Text = ''
  $VoiceSub.Text = 'Say a word to save, a reminder, or a question. Press the shortcut again (or Done) when finished.'
  Set-VoiceButtons $true $true $false $false
  SlideTo 0 200; Fade $Pill 0 90
  After 100 { if ($script:state -eq 'voice') { $Pill.Visibility = 'Collapsed' } }
  $Card.Visibility = 'Visible'; $Card.Opacity = 0
  Set-Glow '#FFDC2626' 0.45 46
  Morph 400 (Measure-CardHeight) 28 460 'spring'
  Fade $Card 1 220 100
  $voiceTimer.Start()
}
function Stop-Voice([switch]$Send) {
  if (-not $script:voiceRec) { return }
  $voiceTimer.Stop(); $script:voiceRec = $false; $VoiceDot.Opacity = 1
  if (-not $Send) { [WV.Rec]::Cancel(); Collapse-Island; return }
  Remove-Item $RecFile -ErrorAction SilentlyContinue
  $r = [WV.Rec]::Stop($RecFile)
  if ($r -like 'ERR:*' -or -not (Test-Path $RecFile)) { Voice-Result 'Recording failed' '' "$r" '#FFF87171' 5000; return }
  $bytes = [IO.File]::ReadAllBytes($RecFile)
  if ($bytes.Length -lt 8000) { Voice-Result "Didn't catch that" '' 'That was very short - try again and speak a little longer.' '#FFFBBF24' 5000; return }
  $VoiceDot.Fill = $C.Indigo; $VoiceTitle.Text = 'Thinking'; $VoiceTime.Text = ''; $VoiceSub.Text = ''
  Set-VoiceButtons $false $false $false $false
  Set-Glow '#FF6366F1' 0.42 46; Fit-Card
  Invoke-Api 'POST' '/api/voice' @{ audio = [Convert]::ToBase64String($bytes) } {
    param($ok, $text)
    if ($script:state -ne 'voice') { return }
    if (-not $ok) { Voice-Result "Couldn't reach Gemini" '' 'Try again in a moment.' '#FFF87171' 6000; return }
    $r = $text | ConvertFrom-Json
    switch ($r.kind) {
      'word' {
        $script:voiceResult = @{ Kind = 'word'; Id = $r.id; Merged = [bool]$r.merged }
        $title = 'Saved word'; if ($r.merged) { $title = 'Already in your vault - added again' }
        $sub = $r.meaning; if (-not $sub) { $sub = 'Meaning on its way.' }
        Voice-Result $title $r.word $sub '#FF34D399' 8000 -Undo:(-not $r.merged) -Open
      }
      'note' {
        $script:voiceResult = @{ Kind = 'note'; Id = $r.id }
        $title = 'Note saved'; $sub = 'No reminder time'
        if ($r.when) { $title = 'Reminder set'; $sub = $r.when; if ($r.calendar -eq 'pending') { $sub += "  $MIDDOT  adding to Google Calendar" } }
        Voice-Result $title $r.text $sub '#FFFBBF24' 8000 -Undo -Open
      }
      'question' {
        Voice-Result 'Answer' $r.answer ("You asked: " + $r.heard) '#FF8B93FF' 25000
        Speak-Answer @{ a = $r.answer; speak = $r.speak; lang = $r.lang }
      }
      default {
        $sub = 'Try again - say a word, a reminder, or a question.'
        if ($r.heard) { $sub = "Heard: $($r.heard)" }
        Voice-Result "Didn't catch that" '' $sub '#FFFBBF24' 6000
      }
    }
    Refresh-Brief
  }
}
function Voice-Result([string]$title, [string]$main, [string]$sub, [string]$dotHex, [int]$autoMs, [switch]$Undo, [switch]$Open) {
  $VoiceDot.Fill = (Brush $dotHex); $VoiceTitle.Text = $title; $VoiceTime.Text = ''
  $VoiceText.Text = $main; $VoiceSub.Text = $sub
  if ($main) { $VoiceText.Visibility = 'Visible' } else { $VoiceText.Visibility = 'Collapsed' }
  Set-VoiceButtons $false $false ([bool]$Undo) ([bool]$Open)
  Set-Glow $dotHex 0.38 40; Fit-Card
  After $autoMs { if ($script:state -eq 'voice' -and -not $script:voiceRec -and -not $Island.IsMouseOver) { Collapse-Island } } -Supersede
}
$voiceTimer = New-Object System.Windows.Threading.DispatcherTimer
$voiceTimer.Interval = [TimeSpan]::FromMilliseconds(200)
$voiceTimer.add_Tick({
  if (-not $script:voiceRec) { $voiceTimer.Stop(); return }
  $el = (Get-Date) - $script:voiceStart
  $VoiceTime.Text = '0:{0:D2}' -f [int][Math]::Floor($el.TotalSeconds)
  $VoiceDot.Opacity = 0.35 + 0.65 * [Math]::Abs([Math]::Sin($el.TotalMilliseconds / 320))
  if ($el.TotalSeconds -ge 20) { Stop-Voice -Send }
})

# ---------------------------------------------------------------- note mode
$parseTimer = New-Object System.Windows.Threading.DispatcherTimer
$parseTimer.Interval = [TimeSpan]::FromMilliseconds(300)
$parseTimer.add_Tick({ $parseTimer.Stop(); Start-Parse })

function Start-Parse {
  $t = $NoteBox.Text.Trim()
  $script:parseSeq++
  if (-not $t) { $ChipAutoText.Text = ''; $script:remindAuto = $null; Paint-Chips; Fit-Card; return }
  Invoke-Api 'POST' '/api/notes/parse' @{ text = $t } {
    param($ok, $text, $st)
    if (-not $ok -or $st.Seq -ne $script:parseSeq) { return }
    $r = $text | ConvertFrom-Json
    $had = [bool]$ChipAutoText.Text
    if ($r.remind_at) { $ChipAutoText.Text = $r.label; $script:remindAuto = $r.remind_at } else { $ChipAutoText.Text = ''; $script:remindAuto = $null }
    if ($script:remind -eq 'auto' -or (-not $had -and $r.remind_at -and $script:remind -eq 'none')) { $script:remind = 'auto' }
    Paint-Chips; Fit-Card
  } @{ Seq = $script:parseSeq }
}

function Paint-Chips {
  $sel = $script:remind
  if ($sel -eq 'auto' -and -not $script:remindAuto) { $sel = 'none' }
  $map = @{ auto = $ChipAuto; none = $ChipNone; '+60' = $Chip1h; tonight = $ChipTonight; tomorrow = $ChipTomorrow }
  foreach ($k in $map.Keys) {
    $b = $map[$k]
    if ($k -eq $sel) { $b.BorderBrush = $C.Amber; $b.Foreground = $C.Amber; $b.Background = $C.ChipOnBg }
    else { $b.BorderBrush = $C.Hair; $b.Foreground = $C.TextSec; $b.Background = $C.None }
  }
  Paint-Cal
  if ($script:state -eq 'expanded') { Fit-Card }
}
function Remind-Value {
  switch ($script:remind) {
    'auto'     { if ($script:remindAuto) { return 'auto' } return 'none' }
    'tonight'  { $d = (Get-Date).Date.AddHours(20); if ($d -le (Get-Date)) { $d = (Get-Date).AddMinutes(30) }; return $d.ToUniversalTime().ToString('o') }
    'tomorrow' { return (Get-Date).Date.AddDays(1).AddHours(9).ToUniversalTime().ToString('o') }
    default    { return $script:remind }
  }
}

function Render-UpNext {
  $UpNext.Children.Clear()
  $items = @()
  if ($script:brief -and $script:brief.next_notes) { $items = @($script:brief.next_notes) }
  foreach ($n in $items) {
    $g = New-Object System.Windows.Controls.Grid
    $g.Margin = '0,2,0,2'
    foreach ($w in @([System.Windows.GridLength]::Auto, (New-Object System.Windows.GridLength(1, [System.Windows.GridUnitType]::Star)), [System.Windows.GridLength]::Auto)) {
      $cd = New-Object System.Windows.Controls.ColumnDefinition; $cd.Width = $w; [void]$g.ColumnDefinitions.Add($cd)
    }
    $chk = New-Object System.Windows.Controls.Button
    $chk.Style = $win.FindResource('IconBtn'); $chk.Width = 30; $chk.Height = 30; $chk.Content = [string][char]0xEA3A; $chk.FontSize = 15
    $chk.ToolTip = 'Mark done'; [System.Windows.Automation.AutomationProperties]::SetName($chk, "Mark done: $($n.text)")
    $chk.Tag = $n.id
    $chk.add_Click({ param($s, $e) Complete-Note $s.Tag; $s.Content = [string][char]0xE930; $s.Foreground = $C.Green })
    $tx = New-Object System.Windows.Controls.TextBlock
    $tx.Text = $n.text; $tx.Foreground = $C.TextPri; $tx.FontSize = 13.5; $tx.TextTrimming = 'CharacterEllipsis'; $tx.VerticalAlignment = 'Center'; $tx.Margin = '6,0,10,0'
    [System.Windows.Controls.Grid]::SetColumn($tx, 1)
    $wh = New-Object System.Windows.Controls.TextBlock
    $wh.Text = $n.when; $wh.Foreground = $C.TextSec; $wh.FontSize = 12; $wh.VerticalAlignment = 'Center'
    [System.Windows.Controls.Grid]::SetColumn($wh, 2)
    [void]$g.Children.Add($chk); [void]$g.Children.Add($tx); [void]$g.Children.Add($wh)
    [void]$UpNext.Children.Add($g)
  }
}
function Complete-Note($id) {
  Invoke-Api 'PUT' "/api/notes/$id" @{ done = $true } { param($ok) if ($ok) { Refresh-Brief { if ($script:state -eq 'expanded' -and $script:cardMode -eq 'note') { After 500 { Render-UpNext; Fit-Card } } } } }
}

function Save-Note {
  $t = $NoteBox.Text.Trim()
  if (-not $t -and $script:noteMedia.Count -eq 0) { $NoteBox.Focus() | Out-Null; return }
  if ($script:saving) { return }
  $script:saving = $true; $BtnSaveNote.IsEnabled = $false
  Invoke-Api 'POST' '/api/notes' @{ text = $t; remind = (Remind-Value); media = @($script:noteMedia); calendar = [bool]$script:calOn } {
    param($ok, $text)
    $script:saving = $false; $BtnSaveNote.IsEnabled = $true
    if (-not $ok) { $null = Start-Service-IfNeeded; Show-Confirm "Couldn't save note - try again" '#FFF87171'; return }
    $n = $text | ConvertFrom-Json
    if ($script:prevHwnd -ne [IntPtr]::Zero) { [void][WV.Native]::SetForegroundWindow($script:prevHwnd) }
    $msg = 'Note saved'; if ($n.when) { $msg = "Reminder set $MIDDOT $($n.when)" }
    if ($n.calendar_status -eq 'pending') { $msg += "  $MIDDOT  adding to Calendar" }
    Show-Confirm $msg '#FFFBBF24'
    Refresh-Brief
  }
}

# ---------------------------------------------------------------- expand / collapse
function Capture-Foreground {
  $fg = [WV.Native]::GetForegroundWindow()
  if ($fg -eq $script:hwnd) { return }
  $script:prevHwnd = $fg
  $script:source = ''
  $script:prevProc = ''
  $script:prevClass = [WV.Native]::ClassOf($fg)
  try {
    $proc = (Get-Process -Id ([WV.Native]::Pid($fg)) -ErrorAction Stop).ProcessName.ToLower()
    $script:prevProc = $proc
    if ($Browsers -contains $proc) {   # only web pages are useful sources; skip IDEs, desktop, etc.
      $t = [WV.Native]::Title($fg) -replace '\s+[-|]\s+(Personal|Work|Profile \d+)?\s*[-|]?\s*(Microsoft.?\s*Edge|Google Chrome|Mozilla Firefox|Brave|Opera|Vivaldi)\s*$', ''
      $script:source = $t.Trim()
    }
  } catch {}
}

function Expand-Island([string]$Mode = 'word') {
  if ($script:state -eq 'expanded') {
    if ($Mode -ne $script:cardMode) { Set-CardMode $Mode }
    if ($Mode -eq 'note') { Focus-Later $NoteBox } elseif ($Mode -eq 'problem') { Focus-Later $ProbBox } else { Focus-Later $TermBox }
    return
  }
  Capture-Foreground
  if ($script:hiddenForFullscreen -or -not $win.IsVisible) { $win.Show(); $script:hiddenForFullscreen = $false }
  Place-Window
  # reset fields
  Clear-Meaning
  if ($script:recording) { Stop-Mic }
  $Convo.Children.Clear(); $script:turns.Clear(); $AskBox.Text = ''; $script:asking = $false
  $CtxBox.Text = ''; $CtxPanel.Visibility = 'Collapsed'; $BtnAddCtx.Visibility = 'Visible'
  $NoteBox.Text = ''; $ChipAutoText.Text = ''; $script:remind = 'auto'; $script:remindAuto = $null; Paint-Chips
  Drop-ProbMedia
  Clear-Images
  $script:calOn = ($script:calendarDefault -eq '1' -and $HasClaude); Paint-Cal
  $grabbing = $false
  $TermBox.Text = ''
  $script:probId = $null; $script:probSuggest = $null; $script:probResult = 'solved'; $script:probRating = 'okay'; $script:probExtra = @{}
  $script:matchSeq++; $ProbMatch.Content = ''; $DoubtBox.Text = ''; $ProbHint.Text = 'Which problem did you solve?'
  $script:probWinTitle = ''; $script:probPrefill = ''; $script:probPlatform = 'other'
  if ($script:prevHwnd -ne [IntPtr]::Zero) {
    $raw = [WV.Native]::Title($script:prevHwnd)
    $script:probWinTitle = $raw
    $p = Detect-Platform $raw; if ($p) { $script:probPlatform = $p }
    if ($Browsers -contains $script:prevProc) { $script:probPrefill = Clean-ProblemTitle $raw }
  }
  $script:cardMode = $Mode
  $ProbBox.Text = $script:probPrefill
  if ($Mode -eq 'problem') { Prep-Finish }
  if ($Mode -eq 'word') {
    if ($script:grabEnabled -and $script:prevHwnd -ne [IntPtr]::Zero) { $grabbing = $true }
    else { $TermBox.Text = Read-Clipboard }
  }
  Set-TermSize; Set-Hints
  if ($grabbing) { $TermHint.Text = "Reading your selection$ELL" } else { $TermHint.Text = 'Type or paste a word, phrase or sentence' }
  $script:state = 'expanded'
  $script:afterGen++; $script:openSeq++
  SlideTo 0 200
  Fade $Pill 0 90
  After 100 { if ($script:state -eq 'expanded' -or $script:state -eq 'alert') { $Pill.Visibility = 'Collapsed' } }
  $Card.Visibility = 'Visible'; $Card.Opacity = 0
  Set-CardMode $Mode
  Morph (Card-Width) (Measure-CardHeight) 28 460 'spring'
  Fade $Card 1 240 120
  if ($grabbing) { Start-Grab; return }   # don't take focus yet: Ctrl+C must reach the app you selected text in
  Activate-Card
}

function Activate-Card {
  $win.Activate() | Out-Null
  [void][WV.Native]::SetForegroundWindow($script:hwnd)
  if ($script:cardMode -eq 'note') { Focus-Later $NoteBox; Refresh-Brief { if ($script:cardMode -eq 'note' -and $script:state -eq 'expanded') { Render-UpNext; Fit-Card } } }
  elseif ($script:cardMode -eq 'problem') { Focus-Later $ProbBox -SelectAll; if ($ProbBox.Text) { Start-Match } }
  else { Focus-Later $TermBox -SelectAll; if ($TermBox.Text) { Queue-Preview } }
}

# ---------------------------------------------------------------- grab without copying
# Never simulate Ctrl+C in terminals / code editors: there Ctrl+C with no selection stops the running program.
$NoCopyProcs = 'code','code - insiders','antigravity','cursor','windsurf','windowsterminal','wt','cmd','powershell','pwsh','conhost','openconsole',
               'alacritty','wezterm-gui','mintty','putty','kitty','hyper','tabby','warp','idea64','pycharm64','webstorm64','devenv','sublime_text','notepad++'
function Clean-Capture([string]$t) {
  $t = ($t -replace '\s+', ' ').Trim()
  if (-not $t) { return '' }
  if ($t -match '^(https?://|www\.|[a-zA-Z]:\\|\\\\)') { return '' }
  if (Test-Secret $t) { return '' }
  if ($t.Length -gt 600) { return '' }
  if ($t.Length -gt 400) { $t = $t.Substring(0, 400); $sp = $t.LastIndexOf(' '); if ($sp -gt 300) { $t = $t.Substring(0, $sp) }; $t += $ELL }
  return $t
}
function Start-Grab {
  $allowCopy = -not ($NoCopyProcs -contains $script:prevProc) -and ($script:prevClass -notmatch 'ConsoleWindowClass|CASCADIA_HOSTING')
  # snapshot what's on the clipboard (text, image or copied files) so we can put it back after our Ctrl+C
  $script:grabPrevClip = $null
  if ($allowCopy) {
    try {
      if ([System.Windows.Clipboard]::ContainsImage()) { $im = [System.Windows.Clipboard]::GetImage(); if ($im) { $im.Freeze() }; $script:grabPrevClip = @{ Image = $im } }
      elseif ([System.Windows.Clipboard]::ContainsFileDropList()) { $script:grabPrevClip = @{ Files = [System.Windows.Clipboard]::GetFileDropList() } }
      elseif ([System.Windows.Clipboard]::ContainsText()) { $script:grabPrevClip = @{ Text = [System.Windows.Clipboard]::GetText() } }
    } catch {}
  }
  $t = [WV.Grab]::Run($allowCopy)
  [void]$script:jobs.Add(@{ Task = $t; State = @{ Shot = $allowCopy }; OnDone = {
    param($ok, $res, $st)
    $text = ''; $sentence = ''; $fromSel = $false
    if ($ok -and $res -like 'U*') {
      $parts = $res.Substring(1).Split([char]0x1F, 2)
      $text = Clean-Capture $parts[0]
      if ($text -and $parts.Count -gt 1) { $sentence = Extract-Sentence $parts[1] $text }
      $fromSel = [bool]$text
    }
    elseif ($ok -and $res -eq 'C') {
      try { if ([System.Windows.Clipboard]::ContainsText()) { $text = Clean-Capture ([System.Windows.Clipboard]::GetText()) } } catch {}
      # put back what you had copied before
      $pc = $script:grabPrevClip
      if ($pc) {
        try {
          if ($pc.Image) { [System.Windows.Clipboard]::SetImage($pc.Image) }
          elseif ($pc.Files) { [System.Windows.Clipboard]::SetFileDropList($pc.Files) }
          elseif ($null -ne $pc.Text) { [System.Windows.Clipboard]::SetText($pc.Text) }
        } catch { Log "clipboard restore: $_" }
      }
      $script:clipUsedSeq = [WV.Native]::GetClipboardSequenceNumber(); Track-Clipboard
      $fromSel = [bool]$text
    }
    if (-not $text) { $text = Read-Clipboard }    # nothing selected: fall back to a freshly copied text
    $TermHint.Text = 'Type or paste a word, phrase or sentence'
    if ($script:state -ne 'expanded') { return }
    if ($sentence) { Set-Sentence $sentence }
    $TermBox.Text = $text
    Set-TermSize; Set-Hints; Fit-Card
    # couldn't read the text around it: look at the window (selection still highlighted, card not focused yet)
    if (-not $sentence -and $fromSel -and $st.Shot -and -not (Is-Sentence $text)) { Find-SentenceOnScreen $text }
    Activate-Card
  } })
}

# ---------------------------------------------------------------- the sentence a word came from
function Set-Sentence([string]$s) {
  $CtxBox.Text = $s; $CtxPanel.Visibility = 'Visible'; $BtnAddCtx.Visibility = 'Hidden'
}
# the selection is already a sentence (or more): no surrounding sentence needed
function Is-Sentence([string]$w) { return ($w -match '[.!?]\s+\S') -or (($w -split '\s+').Count -ge 8) }
# Pick the sentence that contains $word out of the paragraph / text around the selection.
function Extract-Sentence([string]$ctx, [string]$word) {
  $w = (($word -replace '\s+', ' ').Trim()).TrimEnd($ELL).Trim()
  if (-not $ctx -or -not $w -or (Is-Sentence $w)) { return '' }
  $ctx = ($ctx -replace '\s+', ' ').Trim()
  # split after . ! ? or an ellipsis (plus a closing quote/bracket) when the next sentence starts with a capital or digit.
  # ASCII only: PowerShell treats curly quotes as string delimiters.
  $close = '["' + [char]0x201D + [char]0x2019 + ')\]]?'; $open = '["' + [char]0x201C + [char]0x2018 + '(\[]?'
  $parts = [regex]::Split($ctx, '(?<=[.!?' + [char]0x2026 + ']' + $close + ')\s+(?=' + $open + '[A-Z0-9])')
  $pat = '(?i)(?<![\p{L}\p{N}])' + [regex]::Escape($w) + '(?![\p{L}\p{N}])'
  $hit = $parts | Where-Object { $_ -match $pat } | Select-Object -First 1
  if (-not $hit) { $hit = $parts | Where-Object { $_.IndexOf($w, [StringComparison]::OrdinalIgnoreCase) -ge 0 } | Select-Object -First 1 }
  if (-not $hit) { return '' }
  $hit = $hit.Trim()
  if ($hit.Length -le $w.Length + 3) { return '' }   # the "sentence" is just the word itself
  if ($hit.Length -gt 400) {
    # very long run-on text: keep a window around the word
    $i = [Math]::Max(0, $hit.IndexOf($w, [StringComparison]::OrdinalIgnoreCase))
    $a = [Math]::Max(0, $i - 180); $len = [Math]::Min(400, $hit.Length - $a)
    $cut = $hit.Substring($a, $len)
    if ($a -gt 0) { $sp = $cut.IndexOf(' '); if ($sp -ge 0 -and $sp -lt 40) { $cut = $cut.Substring($sp + 1) }; $cut = $ELL + $cut }
    if ($a + $len -lt $hit.Length) { $sp = $cut.LastIndexOf(' '); if ($sp -gt $cut.Length - 40) { $cut = $cut.Substring(0, $sp) }; $cut += $ELL }
    $hit = $cut
  }
  if (Test-Secret $hit) { return '' }
  return $hit
}
# Fallback: screenshot of the window you were reading (never saved) -> Gemini finds the sentence with the word.
function Find-SentenceOnScreen([string]$word) {
  if ($script:prevHwnd -eq [IntPtr]::Zero -or $word.Length -gt 80) { return }
  $bytes = $null
  try { $bytes = [WV.Shot]::Png($script:prevHwnd, $script:hwnd) } catch { Log "sentence screenshot: $_" }
  if (-not $bytes) { return }
  Set-Sentence ''; $CtxHint.Text = "Finding the sentence$ELL"; Fit-Card
  $t = [WV.Http]::PostBytes("$Api/api/find-sentence?word=" + [Uri]::EscapeDataString($word), $bytes, 'image/png')
  [void]$script:jobs.Add(@{ Task = $t; State = @{ Word = $word; Gen = $script:openSeq }; OnDone = {
    param($ok, $text, $st)
    $CtxHint.Text = 'Paste the sentence it came from'
    if ($st.Gen -ne $script:openSeq -or $script:state -ne 'expanded' -or $script:cardMode -ne 'word') { return }
    if ($CtxBox.Text.Trim() -or $TermBox.Text.Trim() -ne $st.Word) { return }   # you typed one, or changed the word
    $s = ''
    if ($ok) { try { $s = [string]($text | ConvertFrom-Json).sentence } catch {} }
    $s = ($s -replace '\s+', ' ').Trim()
    if ($s -and $s.Length -le 600 -and -not (Test-Secret $s)) { Set-Sentence $s }
    elseif (-not $CtxBox.IsKeyboardFocused) { $CtxPanel.Visibility = 'Collapsed'; $BtnAddCtx.Visibility = 'Visible' }
    Fit-Card
  } })
}

# Focus after layout settles (an immediate Focus() on a just-shown panel, or an Alt key-up from the hotkey, can drop it).
function Focus-Later($el, [switch]$SelectAll) {
  $script:focusTarget = $el; $script:focusSelect = [bool]$SelectAll
  foreach ($ms in 30, 160, 400) {
    After $ms {
      $t = $script:focusTarget
      if (-not $t -or $script:state -ne 'expanded' -or $t.IsKeyboardFocused) { return }
      $win.Activate() | Out-Null
      [void][System.Windows.Input.Keyboard]::Focus($t)
      if ($script:focusSelect) { $t.SelectAll() }
    }
  }
}

function Collapse-Island([switch]$RestoreFocus) {
  if ($script:state -ne 'expanded' -and $script:state -ne 'alert' -and $script:state -ne 'voice') { return }
  if ($script:voiceRec) { $voiceTimer.Stop(); $script:voiceRec = $false; [WV.Rec]::Cancel() }
  Drop-ProbMedia
  $script:state = 'collapsing'
  Stop-Thinking
  Fade $Card 0 110
  After 120 { if ($script:state -ne 'expanded' -and $script:state -ne 'alert') { $Card.Visibility = 'Collapsed' } }
  Show-Rest
  if ($RestoreFocus -and $script:prevHwnd -ne [IntPtr]::Zero) { [void][WV.Native]::SetForegroundWindow($script:prevHwnd) }
}

function Show-Confirm([string]$msg, [string]$dotHex, [int]$ms = 1900) {
  $script:state = 'confirm'
  Stop-Thinking
  Fade $Card 0 100
  After 110 { if ($script:state -ne 'expanded' -and $script:state -ne 'alert') { $Card.Visibility = 'Collapsed' } }
  $Pill.Visibility = 'Visible'; Fade $Pill 1 160 80
  $PillNote.Visibility = 'Collapsed'; $PillMic.Visibility = 'Collapsed'; $PillProb.Visibility = 'Collapsed'
  $PillDot.Fill = (Brush $dotHex); $PillText.Text = "$CHECK  $msg"
  Morph (Pill-Width) 36 18 360 'spring'
  Set-Glow $dotHex 0.35 30
  After $ms { if ($script:state -eq 'confirm') { Show-Rest } } -Supersede
}

# ---------------------------------------------------------------- reminders
function Show-Alert($note) {
  $script:alertNote = $note
  $script:state = 'alert'
  $script:afterGen++
  if (-not $win.IsVisible) { $win.Show(); $script:hiddenForFullscreen = $false }
  $AlertText.Text = $note.text
  $AlertWhen.Text = (Get-Date ([datetime]$note.remind_at)).ToString('h:mm tt')
  $Header.Visibility = 'Collapsed'; $WordPanel.Visibility = 'Collapsed'; $NotePanel.Visibility = 'Collapsed'; $ProbPanel.Visibility = 'Collapsed'; $VoicePanel.Visibility = 'Collapsed'; $AlertPanel.Visibility = 'Visible'
  SlideTo 0 200
  Fade $Pill 0 90
  After 100 { if ($script:state -eq 'alert') { $Pill.Visibility = 'Collapsed' } }
  $Card.Visibility = 'Visible'; $Card.Opacity = 0
  Set-Glow '#FFF59E0B' 0.5 50
  Morph 420 (Measure-CardHeight) 28 520 'spring'
  Fade $Card 1 240 140
  try { [System.Media.SystemSounds]::Asterisk.Play() } catch {}
  Invoke-Api 'PUT' "/api/notes/$($note.id)" @{ notified = $true } { param($ok) }
}
function Close-Alert([string]$action) {
  $n = $script:alertNote; if (-not $n) { return }
  switch ($action) {
    'done'   { Invoke-Api 'PUT' "/api/notes/$($n.id)" @{ done = $true } { param($ok) Refresh-Brief } }
    'snooze' { Invoke-Api 'POST' "/api/notes/$($n.id)/snooze" @{ minutes = $script:snoozeMin } { param($ok) Refresh-Brief } }
  }
  $script:alertNote = $null
  $msg = 'Done'; $hex = '#FF34D399'
  if ($action -eq 'snooze') { $msg = "Snoozed $($script:snoozeMin) min"; $hex = '#FFFBBF24' }
  Show-Confirm $msg $hex
}
function Check-Reminders {
  if ($script:state -ne 'rest' -or $script:paused) { return }
  Invoke-Api 'GET' '/api/notes/due' $null {
    param($ok, $text)
    if (-not $ok -or $script:state -ne 'rest') { return }
    $due = @($text | ConvertFrom-Json)
    if ($due.Count -gt 0 -and $due[0]) { Show-Alert $due[0] }
  }
}

# ---------------------------------------------------------------- vault
function Open-Vault([string]$hash = '') {
  $url = "$Api/$hash"
  $edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
  $null = Start-Service-IfNeeded
  if ($edge) { Start-Process $edge -ArgumentList "--app=$url", '--window-size=1240,840' } else { Start-Process $url }
}

# ---------------------------------------------------------------- events
$TermBox.add_TextChanged({ Set-Hints; Set-TermSize; if ($script:state -eq 'expanded') { Queue-Preview } })
$CtxBox.add_TextChanged({ Set-Hints; if ($script:state -eq 'expanded' -and $TermBox.Text) { Queue-Preview } })
$NoteBox.add_TextChanged({ Set-Hints; if ($script:state -eq 'expanded') { $parseTimer.Stop(); $parseTimer.Start() } })
$BtnSave.add_Click({ Save-Word })
$BtnAsk.add_Click({ if ($script:recording) { Stop-Mic -Send } else { Send-Ask } })
$BtnMic.add_Click({ Toggle-Mic })
$AskBox.add_TextChanged({ Set-Hints })
$BtnSaveNote.add_Click({ Save-Note })
$ProbBox.add_TextChanged({ Set-Hints; if ($script:state -eq 'expanded' -and $script:cardMode -eq 'problem') { $matchTimer.Stop(); $matchTimer.Start() } })
$DoubtBox.add_TextChanged({ Set-Hints })
$BtnSaveProb.add_Click({ Save-Problem })
$BtnAllProbs.add_Click({ Collapse-Island; Open-Forge '#history' })
$SegProb.add_Click({ Set-CardMode 'problem'; Focus-Later $ProbBox; if ($ProbBox.Text) { Start-Match } })
$PillProb.add_Click({ Toggle-Track })
$ProbMatch.add_Click({ $s = $script:probSuggest; if ($s) { $ProbBox.Text = $s.title; $ProbBox.CaretIndex = $ProbBox.Text.Length; $matchTimer.Stop(); Start-Match } })
$ProbPlat.add_Click({
  $keys = @($PlatNames.Keys); $i = [Array]::IndexOf($keys, $script:probPlatform)
  $script:probPlatform = $keys[($i + 1) % $keys.Count]; Paint-ProbChips
})
foreach ($pair in @(@($ResSolved, 'solved'), @($ResPartial, 'partial'), @($ResStuck, 'stuck'), @($ResWatched, 'watched'))) {
  $pair[0].Tag = $pair[1]; $pair[0].add_Click({ param($s, $e) $script:probResult = $s.Tag; Paint-ProbChips })
}
foreach ($pair in @(@($RateHard, 'hard'), @($RateOkay, 'okay'), @($RateEasy, 'easy'))) {
  $pair[0].Tag = $pair[1]; $pair[0].add_Click({ param($s, $e) $script:probRating = $s.Tag; Paint-ProbChips })
}
$BtnAddCtx.add_Click({ $CtxPanel.Visibility = 'Visible'; $BtnAddCtx.Visibility = 'Hidden'; Fit-Card; $CtxBox.Focus() | Out-Null })
$BtnVault.add_Click({
  $h = ''
  if ($script:cardMode -eq 'problem') { Collapse-Island; Open-Forge '#history'; return }
  if ($script:cardMode -eq 'note') { $h = '#notes' } elseif ($TermBox.Text.Trim()) { $h = '#search/' + [Uri]::EscapeDataString($TermBox.Text.Trim()) }
  Collapse-Island; Open-Vault $h
})
$BtnAllNotes.add_Click({ Collapse-Island; Open-Vault '#notes' })
$BtnClose.add_Click({ Collapse-Island -RestoreFocus })
$BtnSpeak.add_Click({ try { $synth.SpeakAsyncCancelAll(); [void]$synth.SpeakAsync($TermBox.Text) } catch {} })
$SegWord.add_Click({ Set-CardMode 'word'; Focus-Later $TermBox })
$SegNote.add_Click({ Set-CardMode 'note'; Focus-Later $NoteBox; Refresh-Brief { if ($script:cardMode -eq 'note') { Render-UpNext; Fit-Card } } })
$ChipAuto.add_Click({ $script:remind = 'auto'; Paint-Chips })
$ChipNone.add_Click({ $script:remind = 'none'; Paint-Chips })
$Chip1h.add_Click({ $script:remind = '+60'; Paint-Chips })
$ChipTonight.add_Click({ $script:remind = 'tonight'; Paint-Chips })
$ChipTomorrow.add_Click({ $script:remind = 'tomorrow'; Paint-Chips })
$BtnDone.add_Click({ Close-Alert 'done' })
$BtnSnooze10.add_Click({ $script:snoozeMin = 10; Close-Alert 'snooze' })
$BtnSnooze60.add_Click({ $script:snoozeMin = 60; Close-Alert 'snooze' })
$PillNote.add_Click({ Expand-Island 'note' })
$PillMic.add_Click({ Start-Voice })
$ChipCal.add_Click({ $script:calOn = -not $script:calOn; Paint-Cal })
$BtnVoiceStop.add_Click({ Stop-Voice -Send })
$BtnVoiceCancel.add_Click({ Stop-Voice })
$BtnVoiceUndo.add_Click({
  $r = $script:voiceResult; if (-not $r) { return }
  $path = "/api/notes/$($r.Id)"; if ($r.Kind -eq 'word') { $path = "/api/words/$($r.Id)" }
  Invoke-Api 'DELETE' $path $null { param($ok) Refresh-Brief }
  $script:voiceResult = $null
  Show-Confirm 'Undone' '#FFA1A1AA'
})
$BtnVoiceOpen.add_Click({
  $r = $script:voiceResult; $h = '#notes'; if ($r -and $r.Kind -eq 'word') { $h = "#word/$($r.Id)" }
  Collapse-Island; Open-Vault $h
})
# drop image files onto the open card
$win.add_Drop({
  param($s, $e)
  if ($script:state -ne 'expanded') { return }
  try {
    if ($e.Data.GetDataPresent([System.Windows.DataFormats]::FileDrop)) {
      foreach ($f in $e.Data.GetData([System.Windows.DataFormats]::FileDrop)) { if ($f -match '\.(png|jpe?g|gif|bmp|webp)$') { Add-Image (Load-ImageFile $f) } }
    }
  } catch { Log "drop: $_" }
})

$win.add_PreviewKeyDown({
  param($s, $e)
  if ($script:state -eq 'alert') {
    if ($e.Key -eq 'Escape') { $e.Handled = $true; $script:snoozeMin = 10; Close-Alert 'snooze' }
    return
  }
  if ($script:state -eq 'voice') {
    if ($e.Key -eq 'Escape') { $e.Handled = $true; if ($script:voiceRec) { Stop-Voice } else { Collapse-Island -RestoreFocus } }
    elseif ($e.Key -eq 'Return' -and $script:voiceRec) { $e.Handled = $true; Stop-Voice -Send }
    return
  }
  if ($script:state -ne 'expanded') { return }
  $mods = [System.Windows.Input.Keyboard]::Modifiers
  $ctrl = ($mods -band [System.Windows.Input.ModifierKeys]::Control) -ne 0
  # Ctrl+V with an image on the clipboard -> attach it (text paste works as usual)
  if ($e.Key -eq 'V' -and $ctrl -and [System.Windows.Input.Keyboard]::FocusedElement -ne $AskBox) {
    $img = Get-ClipImage
    if ($img) { $e.Handled = $true; Add-Image $img; return }
  }
  if ($script:recording) {
    if ($e.Key -eq 'Escape') { $e.Handled = $true; Stop-Mic }
    elseif ($e.Key -eq 'Return' -or ($e.Key -eq 'M' -and $ctrl)) { $e.Handled = $true; Stop-Mic -Send }
    return
  }
  if ($e.Key -eq 'M' -and $ctrl -and $script:cardMode -eq 'word') { $e.Handled = $true; Toggle-Mic; return }
  if ($e.Key -eq 'Return' -and [System.Windows.Input.Keyboard]::FocusedElement -eq $AskBox) { $e.Handled = $true; Send-Ask; return }
  if ($e.Key -eq 'Escape') { $e.Handled = $true; Collapse-Island -RestoreFocus }
  elseif ($e.Key -eq 'Tab' -and $ctrl) {
    $e.Handled = $true
    $afterNote = $SegWord; if ($HasForge) { $afterNote = $SegProb }
    $next = @{ word = $SegNote; note = $afterNote; problem = $SegWord }[$script:cardMode]
    $next.RaiseEvent((New-Object System.Windows.RoutedEventArgs([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent)))
  }
  elseif ($e.Key -eq 'Return') {
    $focusedBtn = [System.Windows.Input.Keyboard]::FocusedElement -is [System.Windows.Controls.Button]
    if ($focusedBtn -and -not $ctrl) { return }   # let Enter activate the focused button
    $e.Handled = $true
    if ($script:cardMode -eq 'note') { Save-Note } elseif ($script:cardMode -eq 'problem') { Save-Problem -OpenVault:$ctrl } else { Save-Word -OpenVault:$ctrl }
  }
})
$win.add_Deactivated({
  if ($script:recording) { Stop-Mic }
  if ($script:state -eq 'expanded' -and -not $script:saving -and -not $script:asking) { Collapse-Island }
})

$Pill.add_MouseEnter({ if ($script:state -eq 'rest') { Morph ((Pill-Width) + 16) 38 19 300 'spring' } })
$Pill.add_MouseLeave({ if ($script:state -eq 'rest') { Morph (Pill-Width) 36 18 220 } })
$Pill.add_MouseLeftButtonUp({ if ($script:state -eq 'rest' -or $script:state -eq 'confirm') { Open-Vault } })

# ---------------------------------------------------------------- hotkeys
function Parse-Hotkey([string]$spec) {
  $mods = 0x4000; $vk = 0   # MOD_NOREPEAT
  foreach ($p in ($spec -split '\+')) {
    switch -Regex ($p.Trim()) {
      '^(ctrl|control)$' { $mods = $mods -bor 0x2; continue }
      '^shift$'          { $mods = $mods -bor 0x4; continue }
      '^alt$'            { $mods = $mods -bor 0x1; continue }
      '^win$'            { $mods = $mods -bor 0x8; continue }
      default { try { $vk = [int][System.Windows.Forms.Keys]([Enum]::Parse([System.Windows.Forms.Keys], $p.Trim(), $true)) } catch {} }
    }
  }
  return @($mods, $vk)
}
$hook = New-Object WV.HotkeyHook
$hook.OnHotkey = [Action[int]]{
  param($id)
  if ($script:paused) { return }
  switch ($id) { 2 { Expand-Island 'note' } 3 { Start-Voice } 4 { Toggle-Track } default { if ($script:state -ne 'voice') { Expand-Island 'word' } } }
}
function Register-Hotkeys {
  $bad = @()
  $probKey = ''; if ($HasForge) { $probKey = $script:probHotkey }
  foreach ($pair in @(@(1, $script:hotkeyText), @(2, $script:noteHotkey), @(3, $script:voiceHotkey), @(4, $probKey))) {
    [void][WV.Native]::UnregisterHotKey($script:hwnd, $pair[0])
    if (-not $pair[1]) { continue }
    $mv = Parse-Hotkey $pair[1]
    if (-not [WV.Native]::RegisterHotKey($script:hwnd, $pair[0], [uint32]$mv[0], [uint32]$mv[1])) { $bad += $pair[1] }
  }
  if ($bad) { Log "hotkey in use: $($bad -join ', ')"; Show-Confirm "$($bad -join ' / ') is taken - change it in Settings" '#FFF87171' }
}

# ---------------------------------------------------------------- tray
function New-TrayIcon {
  $bmp = New-Object System.Drawing.Bitmap 32, 32
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $path.AddArc(1, 9, 14, 14, 90, 180); $path.AddArc(17, 9, 14, 14, 270, 180); $path.CloseFigure()
  $g.FillPath((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 0, 0, 0))), $path)
  $g.DrawPath((New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(140, 255, 255, 255)), 1.2), $path)
  $g.FillEllipse((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 139, 147, 255))), 6, 13, 6, 6)
  $g.FillEllipse((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 251, 191, 36))), 21, 13, 6, 6)
  $g.Dispose()
  return [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
}
$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = New-TrayIcon
$tray.Text = 'WordVault'
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$miCapture = $menu.Items.Add('Capture word'); $miCapture.add_Click({ Expand-Island 'word' })
$miNote    = $menu.Items.Add('Quick note');   $miNote.add_Click({ Expand-Island 'note' })
$miProb    = $menu.Items.Add('Log a solved problem'); $miProb.add_Click({ Expand-Island 'problem' })
$miProbs   = $menu.Items.Add('Problems to revisit'); $miProbs.add_Click({ Open-Vault '#problems' })
if (-not $HasForge) { $miProb.Visible = $false; $miProbs.Visible = $false }
$miVault   = $menu.Items.Add('Open Vault');   $miVault.add_Click({ Open-Vault })
$miReview  = $menu.Items.Add('Review due words'); $miReview.add_Click({ Open-Vault '#review' })
[void]$menu.Items.Add('-')
$miPause   = $menu.Items.Add('Pause hotkeys')
$miPause.add_Click({
  $script:paused = -not $script:paused
  if ($script:paused) { $miPause.Text = 'Resume hotkeys' } else { $miPause.Text = 'Pause hotkeys' }
  if ($script:state -eq 'rest') { Show-Rest }
})
$miHide = $menu.Items.Add('Hide island until restart'); $miHide.add_Click({ $win.Hide() })
[void]$menu.Items.Add('-')
$miQuit = $menu.Items.Add('Quit WordVault'); $miQuit.add_Click({ Quit-App })
$tray.ContextMenuStrip = $menu
$tray.add_MouseClick({ param($s, $e) if ($e.Button -eq 'Left') { Open-Vault } })
$tray.Visible = $true

function Quit-App {
  try { foreach ($i in 1, 2, 3, 4) { [void][WV.Native]::UnregisterHotKey($script:hwnd, $i) } } catch {}
  $tray.Visible = $false; $tray.Dispose()
  $app.Shutdown()
}

# ---------------------------------------------------------------- timers
$pump = New-Object System.Windows.Threading.DispatcherTimer
$pump.Interval = [TimeSpan]::FromMilliseconds(40)
$pump.add_Tick({
  if ($script:jobs.Count -eq 0) { return }
  foreach ($j in @($script:jobs)) {
    if (-not $j.Task.IsCompleted) { continue }
    $script:jobs.Remove($j)
    $ok = -not $j.Task.IsFaulted -and -not $j.Task.IsCanceled
    $text = $null; if ($ok) { $text = $j.Task.Result }
    try { & $j.OnDone $ok $text $j.State } catch { Log "callback error: $_" }
  }
})
$pump.Start()

$slow = New-Object System.Windows.Threading.DispatcherTimer
$slow.Interval = [TimeSpan]::FromSeconds(1.5)
$script:slowTicks = 0
$slow.add_Tick({
  $script:slowTicks++
  Track-Clipboard
  if ($script:state -eq 'rest') {
    $fg = [WV.Native]::GetForegroundWindow()
    $fs = ($fg -ne $script:hwnd) -and [WV.Native]::IsFullscreen($fg)
    if ($fs -and $win.IsVisible) { $win.Hide(); $script:hiddenForFullscreen = $true }
    elseif (-not $fs -and $script:hiddenForFullscreen) { $win.Show(); $script:hiddenForFullscreen = $false }
    Place-Window -Primary
  }
  if ($script:slowTicks % 10 -eq 0) { Check-Reminders }          # ~15s
  if ($script:slowTicks % 14 -eq 0) {                              # ~20s
    Refresh-Brief
    if (-not [WV.Http]::Alive("$Api/api/health")) { $null = Start-Service-IfNeeded }
  }
})
$slow.Start()

# ---------------------------------------------------------------- start
$app = New-Object System.Windows.Application
$app.ShutdownMode = 'OnExplicitShutdown'
$app.add_DispatcherUnhandledException({ param($s, $e) Log "unhandled: $($e.Exception)"; $e.Handled = $true })

$win.add_SourceInitialized({
  $script:hwnd = (New-Object System.Windows.Interop.WindowInteropHelper $win).Handle
  [WV.Native]::MakeToolWindow($script:hwnd)
  $src = [System.Windows.Interop.HwndSource]::FromHwnd($script:hwnd)
  $src.AddHook([System.Windows.Interop.HwndSourceHook][Delegate]::CreateDelegate([System.Windows.Interop.HwndSourceHook], $hook, 'Hook'))
  try {
    $s = [WV.Http]::Send('GET', "$Api/api/settings", $null)
    if ($s.Wait(2000)) {
      $cfg = $s.Result | ConvertFrom-Json
      if ($cfg.hotkey) { $script:hotkeyText = $cfg.hotkey }
      if ($cfg.note_hotkey) { $script:noteHotkey = $cfg.note_hotkey }
      if ($cfg.voice_hotkey) { $script:voiceHotkey = $cfg.voice_hotkey }
      if ($cfg.problem_hotkey) { $script:probHotkey = $cfg.problem_hotkey }
      $script:grabEnabled = ($cfg.grab_selection -ne '0')
      if ($cfg.calendar_default) { $script:calendarDefault = $cfg.calendar_default }
      $script:islandMode = $cfg.island_mode
    }
  } catch {}
  Register-Hotkeys
})
$win.Show()
Place-Window -Primary
Show-Rest
Refresh-Brief
After 4000 { Check-Reminders }
Log 'island started'
[void]$app.Run()
$mutex.ReleaseMutex()
