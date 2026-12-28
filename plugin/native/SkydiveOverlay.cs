// Skydive Flow — 原生悬浮窗 sidecar（Windows，C# 5 / .NET Framework 4.x，系统自带 csc 可编译）
// 职责：置顶胶囊浮窗（点击=切换聆听，拖动=移动窗口）、全局热键、
//       后台麦克风采集（winmm waveIn，16kHz mono PCM16）+ 能量 VAD 句段切分 + WAV 输出、
//       抓屏（GDI，返回 JPEG base64）、键鼠执行（SendInput）。
// 协议：stdin/stdout 一行一个 UTF-8 JSON（见 docs/ARCHITECTURE.md §6）。
using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Speech.Synthesis;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using System.Windows.Automation;
using System.Web.Script.Serialization;

namespace SkydiveFlow
{
    static class Bridge
    {
        static readonly object Gate = new object();
        static StreamWriter Out;
        static readonly JavaScriptSerializer Ser = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };

        public static void Init()
        {
            var utf8 = new UTF8Encoding(false);
            Out = new StreamWriter(Console.OpenStandardOutput(), utf8);
            Out.AutoFlush = true;
        }

        public static void EmitRaw(string json)
        {
            lock (Gate)
            {
                try { Out.WriteLine(json); Out.Flush(); } catch { }
            }
        }

        public static string Esc(string s)
        {
            if (s == null) s = "";
            var sb = new StringBuilder(s.Length + 8);
            foreach (char c in s)
            {
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < ' ') sb.Append("\\u").Append(((int)c).ToString("x4"));
                        else sb.Append(c);
                        break;
                }
            }
            return sb.ToString();
        }

        public static void EmitEvent(string type, string message)
        {
            EmitRaw("{\"type\":\"" + Esc(type) + "\",\"message\":\"" + Esc(message) + "\"}");
        }

        public static void EmitLog(string message) { EmitEvent("log", message); }
        public static void EmitError(string message) { EmitEvent("error", message); }

        public static Dictionary<string, object> Parse(string line)
        {
            return Ser.Deserialize<Dictionary<string, object>>(line);
        }

        public static string Str(Dictionary<string, object> d, string key, string def = "")
        {
            if (d == null) return def;
            object v;
            if (!d.TryGetValue(key, out v) || v == null) return def;
            return v as string ?? v.ToString();
        }

        public static double Num(Dictionary<string, object> d, string key, double def = 0)
        {
            if (d == null) return def;
            object v;
            if (!d.TryGetValue(key, out v) || v == null) return def;
            try
            {
                if (v is double) return (double)v;
                if (v is decimal) return (double)(decimal)v;
                if (v is int) return (double)(int)v;
                if (v is long) return (double)(long)v;
                return double.Parse(v.ToString(), System.Globalization.CultureInfo.InvariantCulture);
            }
            catch { return def; }
        }

        public static bool Bool(Dictionary<string, object> d, string key, bool def = false)
        {
            if (d == null) return def;
            object v;
            if (!d.TryGetValue(key, out v) || v == null) return def;
            if (v is bool) return (bool)v;
            return string.Equals(v.ToString(), "true", StringComparison.OrdinalIgnoreCase);
        }

        public static Dictionary<string, object> Obj(Dictionary<string, object> d, string key)
        {
            if (d == null) return null;
            object v;
            if (!d.TryGetValue(key, out v)) return null;
            return v as Dictionary<string, object>;
        }
    }

    static class Win32
    {
        [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
        [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
        [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vKey);
        [DllImport("user32.dll", SetLastError = true)] public static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);
        [DllImport("user32.dll")] public static extern bool UnregisterHotKey(IntPtr hWnd, int id);
        [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
        [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, UIntPtr dwExtraInfo);
        [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
        [DllImport("user32.dll")] public static extern short VkKeyScan(char ch);

        public const uint MOUSEEVENTF_LEFTDOWN = 0x0002, MOUSEEVENTF_LEFTUP = 0x0004;
        public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008, MOUSEEVENTF_RIGHTUP = 0x0010;
        public const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020, MOUSEEVENTF_MIDDLEUP = 0x0040;
        public const uint MOUSEEVENTF_WHEEL = 0x0800, MOUSEEVENTF_HWHEEL = 0x01000;

        [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
        [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
        [DllImport("user32.dll")] public static extern bool GetLastInputInfo(out LASTINPUTINFO plii);
        [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
        [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION U; }

        public const uint INPUT_KEYBOARD = 1;
        public const uint KEYEVENTF_KEYUP = 0x0002;
        public const uint KEYEVENTF_UNICODE = 0x0004;

        public static int ScreenW() { return SystemInformation.VirtualScreen.Width; }
        public static int ScreenH() { return SystemInformation.VirtualScreen.Height; }
        public static int ScreenL() { return SystemInformation.VirtualScreen.Left; }
        public static int ScreenT() { return SystemInformation.VirtualScreen.Top; }

        public static int NormX(double v) { return ScreenL() + (int)Math.Round(v / 1000.0 * ScreenW()); }
        public static int NormY(double v) { return ScreenT() + (int)Math.Round(v / 1000.0 * ScreenH()); }
        public static string CursorPos() { POINT p; GetCursorPos(out p); return p.X + "," + p.Y; }

        public static void KeyEvent(ushort vk, bool up)
        {
            var arr = new INPUT[1];
            arr[0].type = INPUT_KEYBOARD;
            arr[0].U.ki = new KEYBDINPUT { wVk = vk, wScan = 0, dwFlags = up ? KEYEVENTF_KEYUP : 0, time = 0, dwExtraInfo = IntPtr.Zero };
            SendInput(1, arr, Marshal.SizeOf(typeof(INPUT)));
        }

        public static void UnicodeChar(char ch, bool up)
        {
            var arr = new INPUT[1];
            arr[0].type = INPUT_KEYBOARD;
            arr[0].U.ki = new KEYBDINPUT { wVk = 0, wScan = ch, dwFlags = KEYEVENTF_UNICODE | (up ? KEYEVENTF_KEYUP : 0), time = 0, dwExtraInfo = IntPtr.Zero };
            SendInput(1, arr, Marshal.SizeOf(typeof(INPUT)));
        }
    }

    static class Actions
    {
        static readonly Dictionary<string, ushort> VkMap = BuildVkMap();

        static Dictionary<string, ushort> BuildVkMap()
        {
            var m = new Dictionary<string, ushort>(StringComparer.OrdinalIgnoreCase);
            m["ctrl"] = 0x11; m["control"] = 0x11; m["alt"] = 0x12; m["shift"] = 0x10; m["win"] = 0x5B;
            m["enter"] = 0x0D; m["return"] = 0x0D; m["esc"] = 0x1B; m["escape"] = 0x1B; m["tab"] = 0x09;
            m["space"] = 0x20; m["backspace"] = 0x08; m["delete"] = 0x2E; m["del"] = 0x2E; m["insert"] = 0x2D;
            m["up"] = 0x26; m["down"] = 0x28; m["left"] = 0x25; m["right"] = 0x27;
            m["home"] = 0x24; m["end"] = 0x23; m["pageup"] = 0x21; m["pagedown"] = 0x22;
            m["capslock"] = 0x14; m["printscreen"] = 0x2C; m["pause"] = 0x13;
            for (int i = 1; i <= 12; i++) m["f" + i] = (ushort)(0x6F + i);
            return m;
        }

        static ushort ResolveVk(string token)
        {
            token = token.Trim().ToLowerInvariant();
            if (token == "control") token = "ctrl";
            if (VkMap.ContainsKey(token)) return VkMap[token];
            if (token.Length == 1)
            {
                char up = char.ToUpperInvariant(token[0]);
                if ((up >= 'A' && up <= 'Z') || (up >= '0' && up <= '9')) return (ushort)up;
                short vk = Win32.VkKeyScan(token[0]);
                if (vk != -1) return (ushort)(vk & 0xFF);
            }
            throw new Exception("无法识别的按键: " + token);
        }

        public static void TypeText(string text)
        {
            foreach (char ch in text)
            {
                if (ch == '\r') continue;
                if (ch == '\n') { TapKey(0x0D); continue; }
                Win32.UnicodeChar(ch, false);
                Thread.Sleep(2);
                Win32.UnicodeChar(ch, true);
                Thread.Sleep(2);
            }
        }

        static void TapKey(ushort vk)
        {
            Win32.KeyEvent(vk, false);
            Thread.Sleep(15);
            Win32.KeyEvent(vk, true);
            Thread.Sleep(10);
        }

        public static void KeyCombo(IEnumerable<string> tokens)
        {
            var vks = new List<ushort>();
            foreach (var t in tokens) vks.Add(ResolveVk(t));
            if (vks.Count == 0) throw new Exception("空的按键组合");
            for (int i = 0; i < vks.Count; i++) { Win32.KeyEvent(vks[i], false); Thread.Sleep(8); }
            Thread.Sleep(20);
            for (int i = vks.Count - 1; i >= 0; i--) { Win32.KeyEvent(vks[i], true); Thread.Sleep(8); }
        }

        /// <summary>用 SendInput 的绝对坐标移动鼠标（归一化到 0..65535，覆盖整个虚拟屏幕）。
        /// 不依赖 SetCursorPos：个别环境（例如从 DSH 工作区直接运行 exe）下 SetCursorPos 会返回 ERROR_INVALID_HANDLE。</summary>
        public static void MoveAbsolute(int px, int py)
        {
            int sw = Win32.ScreenW(), sh = Win32.ScreenH();
            int nx = (int)Math.Round((px - Win32.ScreenL()) * 65535.0 / Math.Max(1, sw - 1));
            int ny = (int)Math.Round((py - Win32.ScreenT()) * 65535.0 / Math.Max(1, sh - 1));
            if (nx < 0) nx = 0; if (nx > 65535) nx = 65535;
            if (ny < 0) ny = 0; if (ny > 65535) ny = 65535;
            var arr = new Win32.INPUT[1];
            arr[0].type = 0; // INPUT_MOUSE
            arr[0].U.mi = new Win32.MOUSEINPUT
            {
                dx = nx, dy = ny, mouseData = 0,
                dwFlags = 0x0001 | 0x8000 | 0x4000, // MOVE | ABSOLUTE | VIRTUALDESK
                time = 0, dwExtraInfo = IntPtr.Zero
            };
            uint sent = Win32.SendInput(1, arr, Marshal.SizeOf(typeof(Win32.INPUT)));
            if (sent != 1) throw new Exception("SendInput(move) 失败 err=" + Marshal.GetLastWin32Error());
        }

        static void ClickAt(double nx, double ny, string button, int count)
        {
            MoveAbsolute(Win32.NormX(nx), Win32.NormY(ny));
            Thread.Sleep(25);
            uint down, up;
            if (button == "right") { down = Win32.MOUSEEVENTF_RIGHTDOWN; up = Win32.MOUSEEVENTF_RIGHTUP; }
            else if (button == "middle") { down = Win32.MOUSEEVENTF_MIDDLEDOWN; up = Win32.MOUSEEVENTF_MIDDLEUP; }
            else { down = Win32.MOUSEEVENTF_LEFTDOWN; up = Win32.MOUSEEVENTF_LEFTUP; }
            for (int i = 0; i < count; i++)
            {
                Win32.mouse_event(down, 0, 0, 0, UIntPtr.Zero);
                Thread.Sleep(25);
                Win32.mouse_event(up, 0, 0, 0, UIntPtr.Zero);
                if (i < count - 1) Thread.Sleep(70);
            }
        }

        public static void Execute(Dictionary<string, object> a)
        {
            string kind = Bridge.Str(a, "kind");
            if (kind == "type" || kind == "key")
            {
                if (IsPasswordFocused()) throw new Exception("检测到焦点在密码/敏感输入框，已阻止键盘输入");
            }
            if (kind == "click")
            {
                string button = Bridge.Str(a, "button", "left");
                int count = (int)Math.Round(Bridge.Num(a, "count", 1));
                if (count < 1) count = 1;
                if (count > 2) count = 2;
                ClickAt(Bridge.Num(a, "x"), Bridge.Num(a, "y"), button, count);
                return;
            }
            if (kind == "move")
            {
                int mx = Win32.NormX(Bridge.Num(a, "x"));
                int my = Win32.NormY(Bridge.Num(a, "y"));
                MoveAbsolute(mx, my);
                Thread.Sleep(40);
                Bridge.EmitLog("move " + mx + "," + my + " -> cursor " + Win32.CursorPos());
                return;
            }
            if (kind == "type")
            {
                TypeText(Bridge.Str(a, "text"));
                return;
            }
            if (kind == "key")
            {
                var list = new List<string>();
                object v;
                if (a.TryGetValue("combo", out v) && v is IEnumerable && !(v is string))
                {
                    foreach (object o in (IEnumerable)v) list.Add(Convert.ToString(o));
                }
                else if (a.TryGetValue("combo", out v) && v != null)
                {
                    list.AddRange(v.ToString().Split('+'));
                }
                KeyCombo(list);
                return;
            }
            if (kind == "scroll")
            {
                int dx = (int)Math.Round(Bridge.Num(a, "dx"));
                int dy = (int)Math.Round(Bridge.Num(a, "dy"));
                if (dy != 0) Win32.mouse_event(Win32.MOUSEEVENTF_WHEEL, 0, 0, -dy * 120, UIntPtr.Zero);
                if (dx != 0) Win32.mouse_event(Win32.MOUSEEVENTF_HWHEEL, 0, 0, dx * 120, UIntPtr.Zero);
                return;
            }
            if (kind == "window")
            {
                // 本地即时指令（Host 的 buildInstantPlan）：不需要模型/截图，直接操作当前前台窗口。
                // 浮窗自身是 WS_EX_NOACTIVATE，不会成为前台；前台始终是用户正在用的那个应用。
                string op = Bridge.Str(a, "op", "").ToLowerInvariant();
                IntPtr fg = Win32.GetForegroundWindow();
                if (fg == IntPtr.Zero) throw new Exception("没有找到当前前台窗口");
                int cmd;
                if (op == "minimize") cmd = 6;       // SW_MINIMIZE
                else if (op == "maximize") cmd = 3;  // SW_MAXIMIZE
                else if (op == "restore") cmd = 9;   // SW_RESTORE
                else throw new Exception("不支持的窗口操作: " + op);
                Win32.ShowWindow(fg, cmd);
                Thread.Sleep(30);
                Bridge.EmitLog("window " + op + " -> hwnd " + fg);
                return;
            }
            if (kind == "launch")
            {
                // 本地即时指令：启动开始菜单/桌面索引到的 .lnk 快捷方式。只接受 .lnk，避免任意 exe 被模型通过 DSL 启动。
                string target = Bridge.Str(a, "path", "");
                if (target.Length == 0) throw new Exception("launch 缺少目标路径");
                // 只接受 .lnk 快捷方式，或 System32 下白名单内的系统工具 exe（防止模型用 DSL 启动任意程序）。
                bool okLnk = target.EndsWith(".lnk", StringComparison.OrdinalIgnoreCase);
                bool okSys = false;
                if (!okLnk)
                {
                    try
                    {
                        string full = System.IO.Path.GetFullPath(target);
                        string sys = System.IO.Path.GetFullPath(Environment.GetFolderPath(Environment.SpecialFolder.System)).TrimEnd('\\') + "\\";
                        string name = System.IO.Path.GetFileName(full).ToLowerInvariant();
                        string[] allow = { "notepad.exe", "calc.exe", "mspaint.exe", "explorer.exe", "taskmgr.exe", "cmd.exe" };
                        okSys = full.StartsWith(sys, StringComparison.OrdinalIgnoreCase) && Array.IndexOf(allow, name) >= 0;
                    }
                    catch { okSys = false; }
                }
                if (!okLnk && !okSys) throw new Exception("launch 只接受开始菜单/桌面快捷方式或白名单系统工具");
                if (!System.IO.File.Exists(target)) throw new Exception("找不到启动目标: " + target);
                System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(target) { UseShellExecute = true });
                Bridge.EmitLog("launch " + target);
                return;
            }
            throw new Exception("不支持的动作: " + kind);
        }

        /// <summary>尽力而为的本地安全门禁：UIA 查询当前焦点控件是否为密码框；查询失败不拦截。</summary>
        static bool IsPasswordFocused()
        {
            try
            {
                var el = AutomationElement.FocusedElement;
                if (el == null) return false;
                return el.Current.IsPassword;
            }
            catch { return false; }
        }

        /// <summary>尽力而为的 UIA 探测：返回鼠标所指元素（或当前焦点元素）的名称/控件类型，供宿主的高危操作门禁判断。
        /// 只读，不移动鼠标、不激活窗口；失败时返回 error 字段（宿主会放行）。</summary>
        public static string Probe(double nx, double ny, bool focus)
        {
            try
            {
                AutomationElement el = focus
                    ? AutomationElement.FocusedElement
                    : AutomationElement.FromPoint(new System.Windows.Point(Win32.NormX(nx), Win32.NormY(ny)));
                if (el == null) return "{\"name\":\"\"}";
                string name = "";
                string type = "";
                string cls = "";
                try { name = el.Current.Name ?? ""; } catch { }
                try { type = el.Current.ControlType == null ? "" : el.Current.ControlType.ProgrammaticName ?? ""; } catch { }
                try { cls = el.Current.ClassName ?? ""; } catch { }
                // 图标按钮自身没有名字时，向上找最多 3 层父元素的可访问名称（往往来自 aria-label / 提示文字）。
                if (name.Length == 0)
                {
                    try
                    {
                        var walker = TreeWalker.ControlViewWalker;
                        var p = walker.GetParent(el);
                        for (int i = 0; i < 3 && p != null && name.Length == 0; i++)
                        {
                            try { name = p.Current.Name ?? ""; } catch { }
                            p = walker.GetParent(p);
                        }
                    }
                    catch { }
                }
                if (name.Length > 160) name = name.Substring(0, 160);
                return "{\"name\":\"" + Bridge.Esc(name) + "\",\"controlType\":\"" + Bridge.Esc(type) + "\",\"className\":\"" + Bridge.Esc(cls) + "\"}";
            }
            catch (Exception ex)
            {
                return "{\"error\":\"" + Bridge.Esc(ex.Message) + "\"}";
            }
        }
    }

    static class ScreenCapture
    {
        public static string CaptureJpegBase64(out int w, out int h, out long ts)
        {
            Rectangle vs = SystemInformation.VirtualScreen;
            w = vs.Width; h = vs.Height;
            using (var bmp = new Bitmap(vs.Width, vs.Height, PixelFormat.Format24bppRgb))
            {
                using (var g = Graphics.FromImage(bmp))
                {
                    g.CopyFromScreen(vs.Left, vs.Top, 0, 0, vs.Size, CopyPixelOperation.SourceCopy);
                }
                using (var ms = new MemoryStream())
                {
                    var codec = GetJpegCodec();
                    var eps = new EncoderParameters(1);
                    eps.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 72L);
                    if (codec != null) bmp.Save(ms, codec, eps);
                    else bmp.Save(ms, ImageFormat.Jpeg);
                    ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                    return Convert.ToBase64String(ms.ToArray());
                }
            }
        }

        static ImageCodecInfo GetJpegCodec()
        {
            foreach (var c in ImageCodecInfo.GetImageEncoders())
                if (c.FormatID == ImageFormat.Jpeg.Guid) return c;
            return null;
        }
    }

    sealed class MicCapture
    {
        [StructLayout(LayoutKind.Sequential)]
        struct WAVEFORMATEX { public ushort wFormatTag; public ushort nChannels; public uint nSamplesPerSec; public uint nAvgBytesPerSec; public ushort nBlockAlign; public ushort wBitsPerSample; public ushort cbSize; }
        [StructLayout(LayoutKind.Sequential)]
        struct WAVEHDR { public IntPtr lpData; public uint dwBufferLength; public uint dwBytesRecorded; public IntPtr dwUser; public uint dwFlags; public uint dwLoops; public IntPtr lpNext; public IntPtr reserved; }
        delegate void WaveInProc(IntPtr hwi, uint uMsg, IntPtr dwInstance, IntPtr dwParam1, IntPtr dwParam2);
        [DllImport("winmm.dll")] static extern uint waveInOpen(out IntPtr phwi, uint uDeviceID, ref WAVEFORMATEX pwfx, WaveInProc dwCallback, IntPtr dwInstance, uint fdwOpen);
        [DllImport("winmm.dll")] static extern uint waveInPrepareHeader(IntPtr hwi, IntPtr pwh, uint cbwh);
        [DllImport("winmm.dll")] static extern uint waveInUnprepareHeader(IntPtr hwi, IntPtr pwh, uint cbwh);
        [DllImport("winmm.dll")] static extern uint waveInAddBuffer(IntPtr hwi, IntPtr pwh, uint cbwh);
        [DllImport("winmm.dll")] static extern uint waveInStart(IntPtr hwi);
        [DllImport("winmm.dll")] static extern uint waveInStop(IntPtr hwi);
        [DllImport("winmm.dll")] static extern uint waveInReset(IntPtr hwi);
        [DllImport("winmm.dll")] static extern uint waveInClose(IntPtr hwi);

        const int Rate = 16000, FrameMs = 100, FrameBytes = 3200, NumBuffers = 8;
        const double Threshold = 0.022;
        // 2026-12-29：partial 间隔 600→400ms、首个 partial 450→300ms（更快出字）；
        // 静音判定回到 600ms、最短语音 250ms（450/200 太激进：实测会把“帮我把…（停顿）”切成半句并产生空识别）。
        const int SilenceMs = 600, MinSpeechMs = 250;
        const int PartialEveryMs = 400, PartialMinMs = 300;
        IntPtr hwi = IntPtr.Zero;
        IntPtr[] hdrs;
        IntPtr[] datas;
        WaveInProc proc;
        int hdrSize;
        volatile bool opened;
        volatile bool continuous;
        volatile bool hold;
        volatile bool injecting;
        public volatile bool TtsMuted;
        readonly object gate = new object();
        MemoryStream seg = new MemoryStream();
        int speechMs, silenceMs;
        bool inSpeech;
        int utt, lastPartialMs = -1;
        public long Frames;
        public double RmsPeak, RmsLast;
        public int VoicedFrames, Segments, Partials;
        sealed class WavJob { public byte[] pcm; public int ms; public int utt; public string type; }
        readonly object jobGate = new object();
        readonly Queue<WavJob> jobs = new Queue<WavJob>();
        readonly AutoResetEvent jobEvent = new AutoResetEvent(false);
        Thread emitter;

        void EnqueueWav(byte[] pcm, int ms, string type, int uttId)
        {
            lock (jobGate)
            {
                if (emitter == null)
                {
                    emitter = new Thread(EmitLoop);
                    emitter.IsBackground = true;
                    emitter.Start();
                }
                jobs.Enqueue(new WavJob { pcm = pcm, ms = ms, utt = uttId, type = type });
            }
            jobEvent.Set();
        }

        void EmitLoop()
        {
            while (true)
            {
                jobEvent.WaitOne();
                while (true)
                {
                    WavJob job = null;
                    lock (jobGate)
                    {
                        if (jobs.Count == 0) break;
                        job = jobs.Dequeue();
                    }
                    EmitWav(job.pcm, job.ms, job.type, job.utt);
                }
            }
        }

        public bool Continuous { get { return continuous; } }
        public bool Opened { get { return opened; } }
        public bool InSpeech { get { lock (gate) return inSpeech; } }
        public int CurrentSpeechMs { get { lock (gate) return speechMs; } }

        public void StartContinuous()
        {
            lock (gate) { continuous = true; OpenLocked(); }
        }

        public void StopContinuous()
        {
            lock (gate)
            {
                continuous = false;
                if (!hold)
                {
                    if (inSpeech) FinishLocked(); // 关闭持续聆听时先把正在进行的一句提交，不要丢掉
                    CloseLocked();
                }
            }
        }

        /// <summary>轻点 F9：把正在进行的“按住说话”切换为持续聆听（后续由 VAD 自动断句）。</summary>
        public void PromoteHoldToContinuous()
        {
            lock (gate)
            {
                if (!opened) return;
                hold = false;
                continuous = true;
            }
        }

        public void BeginHold()
        {
            lock (gate)
            {
                hold = true;
                OpenLocked();
                seg.SetLength(0);
                speechMs = 0; silenceMs = 0; inSpeech = true;
                utt++; lastPartialMs = -1;
            }
        }

        public void EndHold()
        {
            lock (gate)
            {
                hold = false;
                if (inSpeech) FinishLocked();
                if (!continuous) CloseLocked();
            }
        }

        public void Shutdown()
        {
            lock (gate) { continuous = false; hold = false; inSpeech = false; CloseLocked(); }
        }

        void OpenLocked()
        {
            if (opened) return;
            try
            {
                var fmt = new WAVEFORMATEX();
                fmt.wFormatTag = 1; fmt.nChannels = 1; fmt.nSamplesPerSec = Rate; fmt.wBitsPerSample = 16;
                fmt.nBlockAlign = (ushort)(fmt.nChannels * fmt.wBitsPerSample / 8);
                fmt.nAvgBytesPerSec = fmt.nSamplesPerSec * fmt.nBlockAlign;
                fmt.cbSize = 0;
                proc = OnWave;
                uint r = waveInOpen(out hwi, 0xFFFFFFFF, ref fmt, proc, IntPtr.Zero, 0x00030000);
                if (r != 0) throw new Exception("waveInOpen 失败 code=" + r);
                hdrSize = Marshal.SizeOf(typeof(WAVEHDR));
                hdrs = new IntPtr[NumBuffers];
                datas = new IntPtr[NumBuffers];
                for (int i = 0; i < NumBuffers; i++)
                {
                    datas[i] = Marshal.AllocHGlobal(FrameBytes);
                    hdrs[i] = Marshal.AllocHGlobal(hdrSize);
                    var hd = new WAVEHDR();
                    hd.lpData = datas[i]; hd.dwBufferLength = (uint)FrameBytes; hd.dwBytesRecorded = 0;
                    hd.dwFlags = 0; hd.dwLoops = 0; hd.dwUser = IntPtr.Zero; hd.lpNext = IntPtr.Zero; hd.reserved = IntPtr.Zero;
                    Marshal.StructureToPtr(hd, hdrs[i], false);
                    waveInPrepareHeader(hwi, hdrs[i], (uint)hdrSize);
                    waveInAddBuffer(hwi, hdrs[i], (uint)hdrSize);
                }
                opened = true;
                uint startRes = waveInStart(hwi);
                Bridge.EmitRaw("{\"type\":\"log\",\"message\":\"mic started (waveInStart=" + startRes + ")\"}");
            }
            catch (Exception ex)
            {
                opened = false;
                Bridge.EmitError("麦克风打开失败: " + ex.Message);
                CloseLocked();
            }
        }

        void CloseLocked()
        {
            if (!opened) return;
            opened = false;
            try { waveInStop(hwi); } catch { }
            try { waveInReset(hwi); } catch { }
            if (hdrs != null)
            {
                for (int i = 0; i < hdrs.Length; i++)
                {
                    if (hdrs[i] != IntPtr.Zero) { try { waveInUnprepareHeader(hwi, hdrs[i], (uint)hdrSize); } catch { } Marshal.FreeHGlobal(hdrs[i]); hdrs[i] = IntPtr.Zero; }
                    if (datas[i] != IntPtr.Zero) { Marshal.FreeHGlobal(datas[i]); datas[i] = IntPtr.Zero; }
                }
            }
            try { waveInClose(hwi); } catch { }
            hwi = IntPtr.Zero;
            inSpeech = false; seg.SetLength(0); speechMs = 0; silenceMs = 0;
        }

        void OnWave(IntPtr h, uint msg, IntPtr inst, IntPtr p1, IntPtr p2)
        {
            if (msg != 0x3C0 || !opened) return; // MM_WIM_DATA = 0x3C0（不是 0x3C2）
            try
            {
                int idx = -1;
                for (int i = 0; i < hdrs.Length; i++) if (hdrs[i] == p1) { idx = i; break; }
                if (idx < 0) return;
                var hd = (WAVEHDR)Marshal.PtrToStructure(p1, typeof(WAVEHDR));
                int bytes = (int)hd.dwBytesRecorded;
                if (bytes > FrameBytes) bytes = FrameBytes;
                if (bytes > 0)
                {
                    var buf = new byte[bytes];
                    Marshal.Copy(hd.lpData, buf, 0, bytes);
                    ProcessFrame(buf, bytes);
                }
                // 重新挂缓冲：保留 WHDR_PREPARED 等标志，不能把 dwFlags 清 0，否则 waveInAddBuffer 会失败。
                uint addRes = waveInAddBuffer(h, p1, (uint)hdrSize);
                if (addRes != 0) Bridge.EmitError("waveInAddBuffer 失败 code=" + addRes);
            }
            catch (Exception ex) { Bridge.EmitError("音频回调异常: " + ex.Message); }
        }

        void ProcessFrame(byte[] buf, int bytes)
        {
            int n = bytes / 2;
            if (n <= 0) return;
            double sum = 0;
            for (int i = 0; i < n; i++)
            {
                short s = (short)(buf[i * 2] | (buf[i * 2 + 1] << 8));
                double v = s / 32768.0;
                sum += v * v;
            }
            double rms = Math.Sqrt(sum / n);
            lock (gate)
            {
                Frames++;
                RmsLast = rms;
                if (rms > RmsPeak) RmsPeak = rms;
                if (rms >= Threshold) VoicedFrames++;
                if (TtsMuted && !hold && !injecting) return;
                if (!opened && !injecting) return;
                if (hold && !injecting) { seg.Write(buf, 0, bytes); speechMs += FrameMs; MaybeEmitPartialLocked(); return; }
                if (!continuous && !injecting) return;
                if (!inSpeech)
                {
                    if (rms < Threshold) return;
                    inSpeech = true; seg.SetLength(0); speechMs = 0; silenceMs = 0;
                    utt++; lastPartialMs = -1;
                }
                seg.Write(buf, 0, bytes);
                speechMs += FrameMs;
                if (rms < Threshold) silenceMs += FrameMs; else silenceMs = 0;
                bool endpoint = (silenceMs >= SilenceMs && speechMs >= MinSpeechMs) || speechMs >= 30000;
                if (endpoint) FinishLocked(); else MaybeEmitPartialLocked();
            }
        }

        /// <summary>说话过程中每约 400ms 发出一次当前句段的 partial 快照（audio_partial），让 Host 可以
        /// “话没说完就前置决策”；最终句段仍以 audio 发出。</summary>
        void MaybeEmitPartialLocked()
        {
            if (speechMs < PartialMinMs) return;
            if (lastPartialMs >= 0 && speechMs - lastPartialMs < PartialEveryMs) return;
            lastPartialMs = speechMs;
            Partials++;
            byte[] pcm = seg.ToArray();
            int ms = speechMs, u = utt;
            EnqueueWav(pcm, ms, "audio_partial", u);
        }

        /// <summary>把一段 16kHz 单声道 PCM16 音频按 100ms 帧送入与实时麦克风相同的能量 VAD 状态机，
        /// 触发的句段通过正常的 audio 消息发给 Host（用于自动化测试/回放，不占用麦克风）。</summary>
        public void InjectPcm(byte[] pcm)
        {
            if (pcm == null || pcm.Length == 0) return;
            lock (gate)
            {
                bool savedContinuous = continuous;
                bool savedHold = hold;
                injecting = true;
                continuous = true;
                hold = false;
                inSpeech = false; seg.SetLength(0); speechMs = 0; silenceMs = 0;
                try
                {
                    byte[] frame = new byte[FrameBytes];
                    for (int off = 0; off < pcm.Length; off += FrameBytes)
                    {
                        int n = Math.Min(FrameBytes, pcm.Length - off);
                        if (n <= 0) break;
                        Array.Clear(frame, 0, FrameBytes);
                        Buffer.BlockCopy(pcm, off, frame, 0, n);
                        ProcessFrame(frame, n);
                    }
                    if (inSpeech) FinishLocked();
                }
                finally
                {
                    injecting = false;
                    continuous = savedContinuous;
                    hold = savedHold;
                }
            }
        }

        /// <summary>按真实时间节奏（每帧一个 FrameMs 间隔）回放 PCM，用于端到端验证“边说边做”的时序。</summary>
        public void InjectPcmPaced(byte[] pcm, int paceMs)
        {
            if (pcm == null || pcm.Length == 0) return;
            bool savedContinuous, savedHold;
            lock (gate)
            {
                savedContinuous = continuous;
                savedHold = hold;
                injecting = true;
                continuous = true;
                hold = false;
                inSpeech = false; seg.SetLength(0); speechMs = 0; silenceMs = 0;
            }
            try
            {
                byte[] frame = new byte[FrameBytes];
                for (int off = 0; off < pcm.Length; off += FrameBytes)
                {
                    int n = Math.Min(FrameBytes, pcm.Length - off);
                    if (n <= 0) break;
                    Array.Clear(frame, 0, FrameBytes);
                    Buffer.BlockCopy(pcm, off, frame, 0, n);
                    ProcessFrame(frame, n);
                    if (paceMs > 0) Thread.Sleep(paceMs);
                }
                lock (gate) { if (inSpeech) FinishLocked(); }
            }
            finally
            {
                lock (gate)
                {
                    injecting = false;
                    continuous = savedContinuous;
                    hold = savedHold;
                }
            }
        }

        /// <summary>从标准 RIFF/WAVE 字节中提取 PCM data 块（只支持 PCM16 单声道 16k，与麦克风输入一致）。</summary>
        public static byte[] WavToPcm(byte[] wav)
        {
            if (wav == null || wav.Length < 12) throw new Exception("无效 WAV");
            int pos = 12;
            while (pos + 8 <= wav.Length)
            {
                string id = Encoding.ASCII.GetString(wav, pos, 4);
                int size = BitConverter.ToInt32(wav, pos + 4);
                if (size < 0) throw new Exception("WAV 块大小非法");
                if (id == "data")
                {
                    if (pos + 8 + size > wav.Length) size = wav.Length - (pos + 8);
                    byte[] pcm = new byte[size];
                    Buffer.BlockCopy(wav, pos + 8, pcm, 0, size);
                    return pcm;
                }
                pos += 8 + size + (size & 1);
            }
            throw new Exception("WAV 缺少 data 块");
        }

        void FinishLocked()
        {
            bool was = inSpeech;
            inSpeech = false;
            int ms = speechMs;
            speechMs = 0; silenceMs = 0;
            if (!was || ms < MinSpeechMs) { seg.SetLength(0); return; }
            byte[] pcm = seg.ToArray();
            seg.SetLength(0);
            Segments++;
            int u = utt;
            EnqueueWav(pcm, ms, "audio", u);
        }

        void EmitWav(byte[] pcm, int ms, string type, int uttId)
        {
            try
            {
                using (var w = new MemoryStream())
                using (var bw = new BinaryWriter(w))
                {
                    int dataLen = pcm.Length;
                    bw.Write(Encoding.ASCII.GetBytes("RIFF"));
                    bw.Write(36 + dataLen);
                    bw.Write(Encoding.ASCII.GetBytes("WAVE"));
                    bw.Write(Encoding.ASCII.GetBytes("fmt "));
                    bw.Write(16);
                    bw.Write((short)1);
                    bw.Write((short)1);
                    bw.Write(Rate);
                    bw.Write(Rate * 2);
                    bw.Write((short)2);
                    bw.Write((short)16);
                    bw.Write(Encoding.ASCII.GetBytes("data"));
                    bw.Write(dataLen);
                    bw.Write(pcm);
                    bw.Flush();
                    string b64 = Convert.ToBase64String(w.ToArray());
                    Bridge.EmitRaw("{\"type\":\"" + type + "\",\"wav\":\"" + b64 + "\",\"ms\":" + ms + ",\"utt\":" + uttId + "}");
                }
            }
            catch (Exception ex) { Bridge.EmitError("音频发送失败: " + ex.Message); }
        }
    }

    sealed class TtsSpeaker : IDisposable
    {
        readonly SpeechSynthesizer synth;
        public volatile bool Speaking;
        public string VoiceName = "";

        public TtsSpeaker()
        {
            synth = new SpeechSynthesizer();
            try
            {
                string wanted = Environment.GetEnvironmentVariable("SKYDIVE_TTS_VOICE");
                bool selected = false;
                foreach (var v in synth.GetInstalledVoices())
                {
                    if (!v.Enabled) continue;
                    if (!string.IsNullOrEmpty(wanted) && string.Equals(v.VoiceInfo.Name, wanted, StringComparison.OrdinalIgnoreCase))
                    { try { synth.SelectVoice(v.VoiceInfo.Name); selected = true; VoiceName = v.VoiceInfo.Name; break; } catch { } }
                }
                if (!selected)
                {
                    foreach (var v in synth.GetInstalledVoices())
                    {
                        if (!v.Enabled) continue;
                        if (v.VoiceInfo.Culture != null && v.VoiceInfo.Culture.Name.StartsWith("zh", StringComparison.OrdinalIgnoreCase))
                        { try { synth.SelectVoice(v.VoiceInfo.Name); VoiceName = v.VoiceInfo.Name; break; } catch { } }
                    }
                }
                if (VoiceName.Length == 0) VoiceName = synth.Voice.Name;
            }
            catch { }
            try { synth.Rate = 1; } catch { }
            try { synth.SetOutputToDefaultAudioDevice(); }
            catch (Exception ex) { Bridge.EmitError("TTS 输出设备不可用: " + ex.Message); }
            synth.SpeakStarted += delegate { Speaking = true; Bridge.EmitRaw("{\"type\":\"tts\",\"state\":\"started\"}"); };
            synth.SpeakCompleted += delegate { Speaking = false; Bridge.EmitRaw("{\"type\":\"tts\",\"state\":\"done\"}"); };
        }

        public void Speak(string text)
        {
            text = (text ?? "").Trim();
            if (text.Length == 0) return;
            if (text.Length > 240) text = text.Substring(0, 240);
            try
            {
                synth.SpeakAsyncCancelAll();
                synth.SpeakAsync(text);
            }
            catch (Exception ex) { Speaking = false; Bridge.EmitError("TTS 失败: " + ex.Message); }
        }

        public void Stop()
        {
            try { synth.SpeakAsyncCancelAll(); } catch { }
            Speaking = false;
        }

        public void Dispose()
        {
            Stop();
            try { synth.Dispose(); } catch { }
        }
    }

    sealed class OverlayForm : Form
    {
        const int WM_HOTKEY = 0x0312;
        const uint MOD_ALT = 0x0001, MOD_CONTROL = 0x0002, MOD_NOREPEAT = 0x4000;
        const int TALK_VK = 0x78; // F9
        const int STOP_VK = 0x79; // F10
        readonly MicCapture mic = new MicCapture();
        readonly System.Windows.Forms.Timer holdTimer = new System.Windows.Forms.Timer();
        readonly System.Windows.Forms.Timer dragTimer = new System.Windows.Forms.Timer();
        readonly System.Windows.Forms.Timer frameTimer = new System.Windows.Forms.Timer();
        readonly System.Windows.Forms.Timer ttsTimer = new System.Windows.Forms.Timer();
        readonly System.Windows.Forms.Timer takeoverTimer = new System.Windows.Forms.Timer();
        readonly TtsSpeaker tts = new TtsSpeaker();
        bool takeoverSent = false;
        int lastSyntheticTick = 0;
        int lastCursorX = 0, lastCursorY = 0;
        volatile bool streamingFrames;
        volatile bool frameBusy;
        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams
        {
            get
            {
                var cp = base.CreateParams;
                cp.ExStyle |= 0x08000000 | 0x00000080 | 0x00000008; // NOACTIVATE | TOOLWINDOW | TOPMOST
                return cp;
            }
        }

        string uiState = "idle";
        string uiText = "";
        string uiReply = "";
        Point dragStartCursor;
        Point dragStartLoc;
        bool dragging;
        int dragMoved;
        bool hotkeyOk, hotkeyTalkOk, hotkeyStopOk;
        int talkDownAt;
        float uiScale = 1f;
        int S(float v) { return (int)Math.Round(v * uiScale); }
        Rectangle allowRect, denyRect;

        public OverlayForm()
        {
            Text = "Skydive Flow";
            FormBorderStyle = FormBorderStyle.None;
            TopMost = true;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            Size = new Size(470, 66);
            Location = new Point(100, 80);
            BackColor = Color.FromArgb(22, 24, 30);
            Opacity = 0.95;
            Font = new Font("Microsoft YaHei UI", 12.5f, FontStyle.Regular, GraphicsUnit.Pixel);
            SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
            UpdateRegion();

            holdTimer.Interval = 40;
            holdTimer.Tick += delegate
            {
                bool down = (Win32.GetAsyncKeyState(TALK_VK) & 0x8000) != 0;
                if (down) return;
                holdTimer.Enabled = false;
                int held = unchecked(Environment.TickCount - talkDownAt);
                if (held < 350 && !mic.Continuous)
                {
                    // 轻点 F9：切换为持续聆听（不用一直按住），VAD 自动断句
                    mic.PromoteHoldToContinuous();
                    Bridge.EmitRaw("{\"type\":\"hotkey\",\"name\":\"click_toggle\",\"on\":true}");
                }
                else mic.EndHold();
                Bridge.EmitRaw("{\"type\":\"hotkey\",\"name\":\"talk_up\"}");
                UpdateStatusText();
            };
            dragTimer.Interval = 40;
            dragTimer.Tick += delegate
            {
                if ((Control.MouseButtons & MouseButtons.Left) == MouseButtons.Left)
                {
                    Point cur = Cursor.Position;
                    Location = new Point(dragStartLoc.X + (cur.X - dragStartCursor.X), dragStartLoc.Y + (cur.Y - dragStartCursor.Y));
                    dragMoved += Math.Abs(cur.X - dragStartCursor.X) + Math.Abs(cur.Y - dragStartCursor.Y);
                }
                else { dragTimer.Enabled = false; }
            };
            frameTimer.Interval = 1000;
            frameTimer.Tick += delegate
            {
                if (!streamingFrames || frameBusy) return;
                frameBusy = true;
                ThreadPool.QueueUserWorkItem(delegate
                {
                    try
                    {
                        if (!streamingFrames) return;
                        int w, h; long ts;
                        string b64 = ScreenCapture.CaptureJpegBase64(out w, out h, out ts);
                        if (streamingFrames) Bridge.EmitRaw("{\"type\":\"frame\",\"stream\":true,\"jpeg\":\"" + b64 + "\",\"w\":" + w + ",\"h\":" + h + ",\"ts\":" + ts + "}");
                    }
                    catch (Exception ex) { Bridge.EmitLog("frame stream error: " + ex.Message); }
                    finally { frameBusy = false; }
                });
            };
            ttsTimer.Interval = 150;
            ttsTimer.Tick += delegate { mic.TtsMuted = tts.Speaking; };
            ttsTimer.Start();
            takeoverTimer.Interval = 150;
            takeoverTimer.Tick += delegate
            {
                if (uiState != "acting") { takeoverSent = false; lastSyntheticTick = 0; return; }
                if (takeoverSent) return;
                if (lastSyntheticTick == 0)
                {
                    lastSyntheticTick = Environment.TickCount;
                    Point c0 = Cursor.Position; lastCursorX = c0.X; lastCursorY = c0.Y;
                    return;
                }
                if (unchecked(Environment.TickCount - lastSyntheticTick) < 500)
                {
                    Point c1 = Cursor.Position; lastCursorX = c1.X; lastCursorY = c1.Y;
                    return;
                }
                Point cur = Cursor.Position;
                int moved = Math.Abs(cur.X - lastCursorX) + Math.Abs(cur.Y - lastCursorY);
                lastCursorX = cur.X; lastCursorY = cur.Y;
                bool userMoved = moved > 18;
                bool userInput = false;
                try
                {
                    Win32.LASTINPUTINFO lii = new Win32.LASTINPUTINFO();
                    lii.cbSize = (uint)Marshal.SizeOf(typeof(Win32.LASTINPUTINFO));
                    if (Win32.GetLastInputInfo(out lii))
                    {
                        int idle = unchecked(Environment.TickCount - (int)lii.dwTime);
                        int sinceSyn = unchecked((int)lii.dwTime - lastSyntheticTick);
                        if (idle >= 0 && idle < 400 && sinceSyn > 120) userInput = true;
                    }
                }
                catch { }
                if (userMoved || userInput)
                {
                    takeoverSent = true;
                    Bridge.EmitRaw("{\"type\":\"hotkey\",\"name\":\"takeover\"}");
                }
            };
            takeoverTimer.Start();
        }

        /// <summary>执行期间持续抓屏：按 fps（1~2）定时把整屏 JPEG 作为无 id 的 frame 消息发给 Host。</summary>
        public void SetFrameStreaming(bool on, int fps)
        {
            if (fps < 1) fps = 1;
            if (fps > 2) fps = 2;
            streamingFrames = on;
            frameTimer.Interval = Math.Max(500, 1000 / fps);
            frameTimer.Enabled = on;
            if (!on) frameBusy = false;
        }

        void UpdateRegion()
        {
            using (var p = RoundedRect(new Rectangle(0, 0, Width, Height), S(20)))
                Region = new Region(p);
        }

        static GraphicsPath RoundedRect(Rectangle r, int radius)
        {
            int d = radius * 2;
            var p = new GraphicsPath();
            if (d > r.Width) d = r.Width;
            if (d > r.Height) d = r.Height;
            p.AddArc(r.X, r.Y, d, d, 180, 90);
            p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            p.CloseFigure();
            return p;
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            using (var g = CreateGraphics()) uiScale = g.DpiX / 96f;
            Font = new Font("Microsoft YaHei UI", 12.5f * uiScale, FontStyle.Regular, GraphicsUnit.Pixel);
            Width = S(470);
            Height = S(66);
            Location = new Point(S(100), S(80));
            UpdateRegion();
            bool a = Win32.RegisterHotKey(Handle, 1, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, TALK_VK);
            int errA = Marshal.GetLastWin32Error();
            bool b = Win32.RegisterHotKey(Handle, 2, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, STOP_VK);
            int errB = Marshal.GetLastWin32Error();
            hotkeyOk = a && b;
            hotkeyTalkOk = a;
            hotkeyStopOk = b;
            Bridge.EmitRaw("{\"type\":\"log\",\"message\":\"hotkeys talk=" + (a ? "ok" : "fail" + errA) + " stop=" + (b ? "ok" : "fail" + errB) + " screen=" + Win32.ScreenW() + "x" + Win32.ScreenH() + "\"}");
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            try { Win32.UnregisterHotKey(Handle, 1); Win32.UnregisterHotKey(Handle, 2); } catch { }
            try { frameTimer.Enabled = false; streamingFrames = false; } catch { }
            try { takeoverTimer.Stop(); } catch { }
            try { ttsTimer.Stop(); tts.Dispose(); } catch { }
            mic.Shutdown();
            base.OnFormClosed(e);
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            Program.EmitHello();
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_HOTKEY)
            {
                int id = m.WParam.ToInt32();
                if (id == 1)
                {
                    if (tts.Speaking)
                    {
                        // 播报中按 F9：打断播报并确保处于聆听（若已持续聆听则保持），避免误关麦克风
                        tts.Stop();
                        if (!mic.Continuous)
                        {
                            mic.StartContinuous();
                            Bridge.EmitRaw("{\"type\":\"hotkey\",\"name\":\"click_toggle\",\"on\":true}");
                        }
                        UpdateStatusText();
                    }
                    else if (mic.Continuous)
                    {
                        // 持续聆听中再按 F9：停止并提交正在进行的一句
                        mic.StopContinuous();
                        Bridge.EmitRaw("{\"type\":\"hotkey\",\"name\":\"click_toggle\",\"on\":false}");
                        UpdateStatusText();
                    }
                    else
                    {
                        tts.Stop();
                        mic.BeginHold();
                        talkDownAt = Environment.TickCount;
                        holdTimer.Enabled = true;
                        Bridge.EmitRaw("{\"type\":\"hotkey\",\"name\":\"talk_down\"}");
                        UpdateStatusText();
                    }
                }
                else if (id == 2)
                {
                    tts.Stop();
                    mic.EndHold();
                    mic.StopContinuous();
                    Bridge.EmitRaw("{\"type\":\"hotkey\",\"name\":\"stop\"}");
                    UpdateStatusText();
                }
                return;
            }
            base.WndProc(ref m);
        }

        public void ApplyUi(Dictionary<string, object> d)
        {
            string st = Bridge.Str(d, "state", uiState);
            if (st.Length > 0) uiState = st;
            if (d.ContainsKey("text")) uiText = Bridge.Str(d, "text");
            if (d.ContainsKey("reply")) uiReply = Bridge.Str(d, "reply");
            UpdateStatusText();
            OnUiPaint();
        }

        string StatusLine()
        {
            switch (uiState)
            {
                case "deciding": return "思考中…";
                case "acting": return "操作中…";
                case "confirming": return "需要确认";
                case "reflecting": return "自审中…";
                case "paused": return "已暂停 · 用户接管";
                case "listening": return "聆听中…";
                default:
                    if (mic.Continuous) return "持续聆听中 · 再按 F9 或点此停止";
                    if (mic.Opened) return "聆听中 · 松开结束";
                    return "待命 · 按 Ctrl+Alt+F9 说话";
            }
        }

        public void StartListening()
        {
            mic.StartContinuous();
            Bridge.EmitRaw("{\"type\":\"hotkey\",\"name\":\"click_toggle\",\"on\":true}");
            UpdateStatusText();
        }

        public void StopListening()
        {
            mic.StopContinuous();
            Bridge.EmitRaw("{\"type\":\"hotkey\",\"name\":\"click_toggle\",\"on\":false}");
            UpdateStatusText();
        }

        public void InjectAudio(byte[] pcm)
        {
            mic.InjectPcm(pcm);
        }

        public void InjectAudioPaced(byte[] pcm, int paceMs)
        {
            mic.InjectPcmPaced(pcm, paceMs);
        }

        public void SpeakText(string text) { tts.Speak(text); }
        public void StopSpeaking() { tts.Stop(); }

        /// <summary>每执行完一个合成动作调用：记录合成输入时间与光标位置，作为“用户接管”检测的基线。</summary>
        public void NoteSyntheticAction()
        {
            lastSyntheticTick = Environment.TickCount;
            Point c = Cursor.Position;
            lastCursorX = c.X; lastCursorY = c.Y;
        }

        public string DiagJson()
        {
            var inv = System.Globalization.CultureInfo.InvariantCulture;
            return "{\"hotkeyTalkOk\":" + (hotkeyTalkOk ? "true" : "false")
                + ",\"hotkeyStopOk\":" + (hotkeyStopOk ? "true" : "false")
                + ",\"uiState\":\"" + Bridge.Esc(uiState) + "\""
                + ",\"micOpened\":" + (mic.Opened ? "true" : "false")
                + ",\"continuous\":" + (mic.Continuous ? "true" : "false")
                + ",\"inSpeech\":" + (mic.InSpeech ? "true" : "false")
                + ",\"speechMs\":" + mic.CurrentSpeechMs
                + ",\"frames\":" + mic.Frames
                + ",\"voicedFrames\":" + mic.VoicedFrames
                + ",\"rmsPeak\":" + mic.RmsPeak.ToString("0.0000", inv)
                + ",\"rmsLast\":" + mic.RmsLast.ToString("0.0000", inv)
                + ",\"segments\":" + mic.Segments
                + ",\"partials\":" + mic.Partials
                + ",\"ttsSpeaking\":" + (tts.Speaking ? "true" : "false")
                + ",\"ttsVoice\":\"" + Bridge.Esc(tts.VoiceName) + "\"}";
        }

        void UpdateStatusText()
        {
            if (InvokeRequired) { try { BeginInvoke(new Action(UpdateStatusText)); } catch { } return; }
            string sec = "";
            if (uiState == "confirming") sec = "⚠ " + uiText;
            else if (uiReply != "") sec = uiReply;
            else if (uiState == "deciding" || uiState == "acting") sec = uiText;
            int h = string.IsNullOrEmpty(sec) ? 66 : (uiState == "confirming" ? 128 : 94);
            int ph = S(h);
            if (Height != ph) { Height = ph; UpdateRegion(); }
            Invalidate();
        }

        void OnUiPaint() { UpdateStatusText(); }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(Color.FromArgb(22, 24, 30));
            Color dot;
            switch (uiState)
            {
                case "deciding": dot = Color.FromArgb(76, 141, 255); break;
                case "acting": dot = Color.FromArgb(36, 163, 116); break;
                case "confirming": dot = Color.FromArgb(230, 151, 35); break;
                default: dot = mic.Opened ? Color.FromArgb(76, 141, 255) : Color.FromArgb(138, 143, 152); break;
            }
            using (var b = new SolidBrush(dot)) g.FillEllipse(b, S(18), S(15), S(10), S(10));
            using (var titleFont = new Font("Microsoft YaHei UI", 15f * uiScale, FontStyle.Bold, GraphicsUnit.Pixel))
            using (var white = new SolidBrush(Color.FromArgb(240, 244, 250)))
            using (var dim = new SolidBrush(Color.FromArgb(170, 180, 194)))
            {
                g.DrawString("Skydive Flow", titleFont, white, S(34), S(8));
                g.DrawString(StatusLine(), Font, dim, S(160), S(11));
                if (uiState == "confirming")
                {
                    g.DrawString(Trunc("⚠ " + uiText, 46), Font, new SolidBrush(Color.FromArgb(255, 205, 120)), S(18), S(46));
                    int bw = S(86), bh = S(32), by = S(86), gap = S(10);
                    allowRect = new Rectangle(S(18), by, bw, bh);
                    denyRect = new Rectangle(S(18) + bw + gap, by, bw, bh);
                    DrawButton(g, allowRect, "允许", Color.FromArgb(36, 163, 116));
                    DrawButton(g, denyRect, "拒绝", Color.FromArgb(92, 98, 112));
                }
                else if (uiReply != "" || ((uiState == "deciding" || uiState == "acting") && uiText != ""))
                {
                    string s = uiReply != "" ? uiReply : uiText;
                    g.DrawString(Trunc(s, 52), Font, new SolidBrush(Color.FromArgb(225, 232, 242)), S(18), S(46));
                }
            }
            using (var pen = new Pen(Color.FromArgb(70, 130, 145, 170), 1f))
            using (var path = RoundedRect(new Rectangle(0, 0, Width - 1, Height - 1), S(20)))
                g.DrawPath(pen, path);
        }

        void DrawButton(Graphics g, Rectangle r, string label, Color fill)
        {
            using (var path = RoundedRect(r, S(10)))
            using (var brush = new SolidBrush(fill))
                g.FillPath(brush, path);
            using (var fmt = new StringFormat())
            using (var white = new SolidBrush(Color.FromArgb(245, 248, 252)))
            {
                fmt.Alignment = StringAlignment.Center;
                fmt.LineAlignment = StringAlignment.Center;
                g.DrawString(label, Font, white, r, fmt);
            }
        }

        static string Trunc(string s, int max)
        {
            if (s == null) return "";
            s = s.Replace("\r", " ").Replace("\n", " ");
            return s.Length <= max ? s : s.Substring(0, max - 1) + "…";
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
            if (e.Button == MouseButtons.Left)
            {
                dragging = true; dragMoved = 0;
                dragStartCursor = Cursor.Position; dragStartLoc = Location;
                dragTimer.Enabled = true;
            }
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            base.OnMouseUp(e);
            if (e.Button == MouseButtons.Left && dragging)
            {
                dragging = false; dragTimer.Enabled = false;
                if (dragMoved < 6)
                {
                    if (uiState == "confirming")
                    {
                        if (allowRect.Contains(e.Location))
                        {
                            Bridge.EmitRaw("{\"type\":\"hotkey\",\"name\":\"confirm\",\"approve\":true}");
                            return;
                        }
                        if (denyRect.Contains(e.Location))
                        {
                            Bridge.EmitRaw("{\"type\":\"hotkey\",\"name\":\"confirm\",\"approve\":false}");
                            return;
                        }
                    }
                    if (tts.Speaking)
                    {
                        // 播报中单击：只打断播报并保持/开启聆听，不关闭麦克风
                        tts.Stop();
                        if (!mic.Continuous) { mic.StartContinuous(); Bridge.EmitRaw("{\"type\":\"hotkey\",\"name\":\"click_toggle\",\"on\":true}"); }
                    }
                    else if (mic.Continuous) { mic.StopContinuous(); Bridge.EmitRaw("{\"type\":\"hotkey\",\"name\":\"click_toggle\",\"on\":false}"); }
                    else { mic.StartContinuous(); Bridge.EmitRaw("{\"type\":\"hotkey\",\"name\":\"click_toggle\",\"on\":true}"); }
                    UpdateStatusText();
                }
            }
        }
    }

    static class Program
    {
        static OverlayForm form;

        [STAThread]
        static void Main(string[] args)
        {
            Win32.SetProcessDPIAware();
            bool selfTest = Array.IndexOf(args, "--selftest") >= 0;
            Bridge.Init();
            if (Array.IndexOf(args, "--tts-selftest") >= 0)
            {
                try
                {
                    using (var s = new SpeechSynthesizer())
                    {
                        string p = Path.Combine(Path.GetTempPath(), "skydive-tts-selftest.wav");
                        s.SetOutputToWaveFile(p);
                        s.Speak("Skydive Flow 语音播报测试。");
                        long len = new FileInfo(p).Length;
                        Bridge.EmitRaw("{\"type\":\"log\",\"message\":\"tts-selftest ok bytes=" + len + " voice=" + Bridge.Esc(s.Voice.Name) + "\"}");
                    }
                }
                catch (Exception ex) { Bridge.EmitError("tts-selftest failed: " + ex.Message); }
                return;
            }
            if (selfTest) { EmitHello(); return; }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            form = new OverlayForm();
            var reader = new Thread(ReaderLoop);
            reader.IsBackground = true;
            reader.Start();
            Application.Run(form);
        }

        public static void EmitHello()
        {
            Bridge.EmitRaw("{\"type\":\"hello\",\"version\":\"0.1.0\",\"screen\":{\"w\":" + Win32.ScreenW() + ",\"h\":" + Win32.ScreenH() + ",\"left\":" + Win32.ScreenL() + ",\"top\":" + Win32.ScreenT() + "}}");
        }

        static void ReaderLoop()
        {
            try
            {
                var utf8 = new UTF8Encoding(false);
                var reader = new StreamReader(Console.OpenStandardInput(), utf8);
                string line;
                while ((line = reader.ReadLine()) != null)
                {
                    line = line.Trim();
                    if (line.Length == 0) continue;
                    try { HandleCommand(line); }
                    catch (Exception ex) { Bridge.EmitError(ex.Message); }
                }
            }
            catch (Exception ex) { Bridge.EmitError("stdin 读取失败: " + ex.Message); }
            try { if (form != null) form.BeginInvoke(new Action(delegate { form.Close(); })); } catch { }
        }

        static void HandleCommand(string line)
        {
            var d = Bridge.Parse(line);
            string cmd = Bridge.Str(d, "cmd");
            string id = Bridge.Str(d, "id");
            if (cmd == "listen")
            {
                // Host 侧要求：开始/停止“持续聆听”；不要打断按住说话
                if (Bridge.Bool(d, "on"))
                {
                    form.Invoke(new Action(delegate { form.StartListening(); }));
                }
                else
                {
                    form.Invoke(new Action(delegate { form.StopListening(); }));
                }
                return;
            }
            if (cmd == "capture_frame")
            {
                ThreadPool.QueueUserWorkItem(delegate
                {
                    try
                    {
                        int w, h; long ts;
                        string b64 = ScreenCapture.CaptureJpegBase64(out w, out h, out ts);
                        Bridge.EmitRaw("{\"type\":\"frame\",\"id\":\"" + Bridge.Esc(id) + "\",\"jpeg\":\"" + b64 + "\",\"w\":" + w + ",\"h\":" + h + ",\"ts\":" + ts + "}");
                    }
                    catch (Exception ex)
                    {
                        Bridge.EmitRaw("{\"type\":\"error\",\"id\":\"" + Bridge.Esc(id) + "\",\"ok\":false,\"message\":\"" + Bridge.Esc("抓屏失败: " + ex.Message) + "\"}");
                    }
                });
                return;
            }
            if (cmd == "action")
            {
                var action = Bridge.Obj(d, "action");
                // 在 UI 线程（窗口消息线程）执行键鼠注入：
                // 实测 SetCursorPos 从 ThreadPool 线程调用会失败(返回 false, GetLastError=0)，
                // 从拥有交互桌面的窗口线程调用则正常。
                form.BeginInvoke(new Action(delegate
                {
                    try
                    {
                        Actions.Execute(action);
                        form.NoteSyntheticAction();
                        Bridge.EmitRaw("{\"type\":\"result\",\"id\":\"" + Bridge.Esc(id) + "\",\"ok\":true}");
                    }
                    catch (Exception ex)
                    {
                        form.NoteSyntheticAction();
                        Bridge.EmitRaw("{\"type\":\"error\",\"id\":\"" + Bridge.Esc(id) + "\",\"ok\":false,\"message\":\"" + Bridge.Esc("动作失败: " + ex.Message) + "\"}");
                    }
                }));
                return;
            }
            if (cmd == "feed_wav")
            {
                try
                {
                    byte[] wav = Convert.FromBase64String(Bridge.Str(d, "wav"));
                    byte[] pcm = MicCapture.WavToPcm(wav);
                    bool realtime = Bridge.Bool(d, "realtime");
                    if (realtime)
                    {
                        int pace = (int)Math.Round(Bridge.Num(d, "paceMs", 100));
                        ThreadPool.QueueUserWorkItem(delegate
                        {
                            try { form.InjectAudioPaced(pcm, pace); }
                            catch (Exception ex) { Bridge.EmitError("WAV 回放失败: " + ex.Message); }
                        });
                    }
                    else
                    {
                        form.Invoke(new Action(delegate { form.InjectAudio(pcm); }));
                    }
                    if (id.Length > 0) Bridge.EmitRaw("{\"type\":\"result\",\"id\":\"" + Bridge.Esc(id) + "\",\"ok\":true}");
                }
                catch (Exception ex)
                {
                    if (id.Length > 0) Bridge.EmitRaw("{\"type\":\"error\",\"id\":\"" + Bridge.Esc(id) + "\",\"ok\":false,\"message\":\"" + Bridge.Esc("WAV 注入失败: " + ex.Message) + "\"}");
                }
                return;
            }
            if (cmd == "stream_frames")
            {
                bool on = Bridge.Bool(d, "on");
                int fps = (int)Math.Round(Bridge.Num(d, "fps", 1));
                form.Invoke(new Action(delegate { form.SetFrameStreaming(on, fps); }));
                if (id.Length > 0) Bridge.EmitRaw("{\"type\":\"result\",\"id\":\"" + Bridge.Esc(id) + "\",\"ok\":true}");
                return;
            }
            if (cmd == "speak")
            {
                string sayText = Bridge.Str(d, "text");
                form.Invoke(new Action(delegate { form.SpeakText(sayText); }));
                if (id.Length > 0) Bridge.EmitRaw("{\"type\":\"result\",\"id\":\"" + Bridge.Esc(id) + "\",\"ok\":true}");
                return;
            }
            if (cmd == "speak_stop")
            {
                form.Invoke(new Action(delegate { form.StopSpeaking(); }));
                if (id.Length > 0) Bridge.EmitRaw("{\"type\":\"result\",\"id\":\"" + Bridge.Esc(id) + "\",\"ok\":true}");
                return;
            }
            if (cmd == "probe")
            {
                double pnx = Bridge.Num(d, "x", 0), pny = Bridge.Num(d, "y", 0);
                bool pf = Bridge.Bool(d, "focus");
                ThreadPool.QueueUserWorkItem(delegate
                {
                    string js = Actions.Probe(pnx, pny, pf);
                    if (id.Length > 0) Bridge.EmitRaw("{\"type\":\"result\",\"id\":\"" + Bridge.Esc(id) + "\",\"ok\":true,\"target\":" + js + "}");
                });
                return;
            }
            if (cmd == "diag")
            {
                string js = "{}";
                form.Invoke(new Action(delegate { js = form.DiagJson(); }));
                if (id.Length > 0) Bridge.EmitRaw("{\"type\":\"result\",\"id\":\"" + Bridge.Esc(id) + "\",\"ok\":true,\"diag\":" + js + "}");
                return;
            }
            if (cmd == "ui")
            {
                form.Invoke(new Action(delegate { form.ApplyUi(d); }));
                return;
            }
            if (cmd == "quit")
            {
                form.Invoke(new Action(delegate { form.Close(); }));
                return;
            }
            Bridge.EmitLog("未知命令: " + cmd);
        }
    }
}
