using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

[assembly: System.Reflection.AssemblyTitle("MOSS · Codex")]
[assembly: System.Reflection.AssemblyProduct("MOSS")]

internal sealed class Host : Form
{
    const int WM_NCCALCSIZE = 0x83, WM_NCACTIVATE = 0x86, WM_NCLBUTTONDOWN = 0xa1;
    const int WS_CAPTION = 0xc00000, WS_THICKFRAME = 0x40000;
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hwnd, int msg, IntPtr wp, IntPtr lp);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hwnd,out Rect rect);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hwnd,int command);
    [StructLayout(LayoutKind.Sequential)] struct MinMax {
        public Point Reserved, MaxSize, MaxPosition, MinTrack, MaxTrack;
    }
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hwnd,IntPtr after,int x,int y,int width,int height,uint flags);
    static Point MinimumTrack(uint dpi)
    {
        double scale=(dpi==0?96:dpi)/96.0;
        return new Point((int)Math.Ceiling(760*scale),(int)Math.Ceiling(560*scale));
    }
    readonly string folder = AppDomain.CurrentDomain.BaseDirectory;
    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    Process service;
    CoreWebView2Controller controller;
    Uri page;
    Rectangle webBounds;
    bool closing;
    DateTime microphoneRequestUntil;
    readonly OutputMeter outputMeter = new OutputMeter();
    static readonly Dictionary<string,int> Hits = new Dictionary<string,int>{
        {"move",2},{"w",10},{"e",11},{"n",12},{"nw",13},{"ne",14},{"s",15},{"sw",16},{"se",17}
    };

    Host()
    {
        Text = "MOSS · Codex";
        Icon = new Icon(Path.Combine(folder, "art", "moss.ico"));
        BackColor = Color.Black;
        AutoScaleMode = AutoScaleMode.None;
        var area = Screen.FromPoint(Cursor.Position).WorkingArea;
        StartPosition = FormStartPosition.Manual;
        Size = new Size(Math.Min(1480,area.Width-48),Math.Min(900,area.Height-48));
        Location = new Point(area.Left+(area.Width-Width)/2,area.Top+(area.Height-Height)/2);
    }

    protected override CreateParams CreateParams {
        get {
            var p = base.CreateParams;
            p.Style = (p.Style & ~WS_CAPTION) | WS_THICKFRAME;
            return p;
        }
    }
    protected override void WndProc(ref Message m)
    {
        // This window has no non-client insets. Let Win32 restore the saved placement;
        // WinForms otherwise reapplies its estimate for a standard sizing frame.
        if(m.Msg==0x47 || m.Msg==5) {
            DefWndProc(ref m);
            if(controller!=null && m.Msg==5 && m.WParam.ToInt32()!=1) {
                Rect r;
                if(GetClientRect(m.HWnd,out r)) {
                    var bounds=Rectangle.FromLTRB(r.Left,r.Top,r.Right,r.Bottom);
                    if(bounds!=webBounds)controller.Bounds=webBounds=bounds;
                }
            }
            return;
        }
        if(m.Msg==0x24) { // WM_GETMINMAXINFO, coordinates relative to the monitor
            base.WndProc(ref m);
            var screen=Screen.FromHandle(m.HWnd);
            var work=screen.WorkingArea;
            var limits=(MinMax)Marshal.PtrToStructure(m.LParam,typeof(MinMax));
            limits.MinTrack=MinimumTrack(GetDpiForWindow(m.HWnd));
            limits.MaxPosition=new Point(work.Left-screen.Bounds.Left,work.Top-screen.Bounds.Top);
            limits.MaxSize=new Point(work.Width,work.Height);
            Marshal.StructureToPtr(limits,m.LParam,false);
            return;
        }
        if (m.Msg == WM_NCCALCSIZE) {
            if (IsZoomed(m.HWnd)) {
                var r = (Rect)Marshal.PtrToStructure(m.LParam,typeof(Rect));
                var work = Screen.FromRectangle(Rectangle.FromLTRB(r.Left,r.Top,r.Right,r.Bottom)).WorkingArea;
                r.Left=work.Left; r.Top=work.Top; r.Right=work.Right; r.Bottom=work.Bottom;
                Marshal.StructureToPtr(r,m.LParam,false);
            }
            m.Result=IntPtr.Zero;
            return;
        }
        if (m.Msg == WM_NCACTIVATE) { m.Result=new IntPtr(1); return; }
        if(m.Msg==0x02e0) { // WM_DPICHANGED
            var r=(Rect)Marshal.PtrToStructure(m.LParam,typeof(Rect));
            var min=MinimumTrack((uint)(m.WParam.ToInt64() & 0xffff));
            SetWindowPos(m.HWnd,IntPtr.Zero,r.Left,r.Top,Math.Max(min.X,r.Right-r.Left),Math.Max(min.Y,r.Bottom-r.Top),0x14);
            return;
        }
        base.WndProc(ref m);
    }

    protected override void OnMove(EventArgs e)
    {
        base.OnMove(e);
        if(controller!=null) controller.NotifyParentWindowPositionChanged();
    }

    async Task StartHost()
    {
        try { CoreWebView2Environment.GetAvailableBrowserVersionString(); }
        catch(WebView2RuntimeNotFoundException ex) {
            throw new InvalidOperationException("缺少 Microsoft WebView2 Runtime。请安装 Evergreen 运行时，然后重新打开 MOSS。\nhttps://developer.microsoft.com/microsoft-edge/webview2/",ex);
        }
        var node=Environment.GetEnvironmentVariable("MOSS_NODE_EXECUTABLE");
        if(String.IsNullOrEmpty(node)||!File.Exists(node)){
            var bundled=Path.Combine(folder,"runtime","node.exe");
            node=File.Exists(bundled)?bundled:new[]{Environment.GetEnvironmentVariable("ProgramW6432"),Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86)}
                .Where(dir=>!String.IsNullOrEmpty(dir)).Select(dir=>Path.Combine(dir,"nodejs","node.exe")).FirstOrDefault(File.Exists) ?? "node.exe";
        }
        var proc = new ProcessStartInfo(node,"\""+Path.Combine(folder,"app","server","server.cjs")+"\" --stdio") {
            WorkingDirectory=folder, UseShellExecute=false,
            CreateNoWindow=true, RedirectStandardOutput=true, RedirectStandardInput=true
        };
        try { service=Process.Start(proc); }
        catch(System.ComponentModel.Win32Exception ex) {
            if(ex.NativeErrorCode!=2)throw;
            throw new FileNotFoundException("找不到 Node.js。请完整解压 Windows 发行包，或安装 64 位 Node.js 后重试。");
        }
        var endpoint=service.StandardOutput.ReadLineAsync();
        if(await Task.WhenAny(endpoint,Task.Delay(15000))!=endpoint) throw new Exception("MOSS service startup timed out.");
        page=new Uri(await endpoint);
        if(page.Scheme!="http" || page.Host!="127.0.0.1") throw new Exception("Invalid service address.");
        var hwnd=Handle;
        var min=MinimumTrack(GetDpiForWindow(hwnd));
        if(Width<min.X || Height<min.Y)Size=new Size(Math.Max(Width,min.X),Math.Max(Height,min.Y));
        int none=-2, square=1;
        DwmSetWindowAttribute(hwnd,34,ref none,4);
        DwmSetWindowAttribute(hwnd,33,ref square,4);
        var profile=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"MOSS","WebView2");
        var options=new CoreWebView2EnvironmentOptions();
        options.AdditionalBrowserArguments="--autoplay-policy=no-user-gesture-required";
        var env=await CoreWebView2Environment.CreateAsync(null,profile,options);
        controller=await env.CreateCoreWebView2ControllerAsync(hwnd);
        controller.DefaultBackgroundColor=Color.Black;
        controller.Bounds=webBounds=ClientRectangle;
        var web=controller.CoreWebView2;
        web.Settings.IsNonClientRegionSupportEnabled=true;
        web.Settings.AreDefaultScriptDialogsEnabled=false;
        web.Settings.IsPasswordAutosaveEnabled=false;
        web.Settings.IsGeneralAutofillEnabled=false;
        web.PermissionRequested+=(s,e)=>{
            if(e.PermissionKind!=CoreWebView2PermissionKind.Microphone)return;
            bool allowed=SamePage(e.Uri)&&DateTime.UtcNow<microphoneRequestUntil;
            microphoneRequestUntil=DateTime.MinValue;
            e.SavesInProfile=false;
            e.State=allowed?CoreWebView2PermissionState.Allow:CoreWebView2PermissionState.Deny;
            e.Handled=true;
        };
        web.Settings.AreBrowserAcceleratorKeysEnabled=false;
        bool loaded=false;
        web.NavigationCompleted+=(s,e)=>{loaded=e.IsSuccess;};
        FormClosing+=(s,e)=>{
            if(!closing && loaded && e.CloseReason==CloseReason.UserClosing){
                e.Cancel=true;
                RequestClose(web);
            }
        };
        web.NavigationStarting+=(s,e)=>{if(!LocalDocument(e.Uri))e.Cancel=true;};
        web.NewWindowRequested+=(s,e)=>{e.Handled=true;};
        web.WebMessageReceived+=MessageFromPage;
        string script=File.ReadAllText(Path.Combine(folder,"app","windows","native.js"))
            .Replace("MOSS_ORIGIN",json.Serialize(page.GetLeftPart(UriPartial.Authority)));
        await web.AddScriptToExecuteOnDocumentCreatedAsync(script);
        // Expose the final black client surface before the boot animation starts.
        Show();
        controller.IsVisible=true;
        web.Navigate(page.AbsoluteUri);
    }
    async void RequestClose(CoreWebView2 web)
    {
        try {
            if(await web.ExecuteScriptAsync("typeof window.mossRequestClose==='function' && (window.mossRequestClose(),true)")=="true")return;
        } catch(InvalidOperationException){} catch(COMException){}
        if(!IsDisposed){closing=true;Close();}
    }
    bool LocalDocument(string address)
    {
        Uri uri;
        return Uri.TryCreate(address,UriKind.Absolute,out uri)
            && uri.GetLeftPart(UriPartial.Path)==page.GetLeftPart(UriPartial.Path)
            && uri.Query.Length==0;
    }
    bool SamePage(string address)
    {
        Uri uri;
        return LocalDocument(address) && Uri.TryCreate(address,UriKind.Absolute,out uri)
            && (uri.Fragment.Length==0 || uri.Fragment==page.Fragment);
    }
    void MessageFromPage(object sender,CoreWebView2WebMessageReceivedEventArgs e)
    {
        if(closing || !SamePage(e.Source))return;
        var msg=json.Deserialize<Dictionary<string,object>>(e.WebMessageAsJson);
        var op=Convert.ToString(msg["op"]);
        var reply=new Dictionary<string,object>{{"id",msg["id"]}};
        if(op=="microphone"){
            microphoneRequestUntil=DateTime.UtcNow.AddSeconds(5);
            reply["microphone"]=true;
        } else if(op=="audioPeak"){
            reply["peak"]=outputMeter.Read();
        } else if(op=="files"){
            var items=e.AdditionalObjects.Take(20).OfType<CoreWebView2File>()
                .Select(f=>f.Path).Where(p=>File.Exists(p)||Directory.Exists(p))
                .Select(p=>new {path=p,name=Path.GetFileName(p)}).ToArray();
            reply["files"]=items; reply["skipped"]=Math.Min(e.AdditionalObjects.Count,20)-items.Length;
        } else if(op=="max"){
            ShowWindow(Handle,IsZoomed(Handle)?9:3);
        } else if(op=="min") ShowWindow(Handle,6);
        else if(op=="close") {
            closing=true;
            ShowWindow(Handle,0);
            PostMessage(Handle,0x10,IntPtr.Zero,IntPtr.Zero);
            return;
        }
        else if(op=="gesture"){
            int hit;
            if(Hits.TryGetValue(Convert.ToString(msg["edge"]),out hit)){
                var p=Cursor.Position;
                ReleaseCapture();
                // Return from the WebView2 callback before entering the system sizing loop.
                PostMessage(Handle,WM_NCLBUTTONDOWN,new IntPtr(hit),new IntPtr((p.X&65535)|(p.Y<<16)));
            }
        }
        reply["max"]=IsZoomed(Handle);
        controller.CoreWebView2.PostWebMessageAsJson(json.Serialize(reply));
    }
    void StopHost()
    {
        outputMeter.Dispose();
        if(controller!=null){ controller.Close(); controller=null; }
        if(service!=null){service.StandardInput.Close();service.Dispose();}
    }
    [STAThread] static void Main()
    {
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        Application.EnableVisualStyles();
        using(var host=new Host()){
            host.FormClosed+=(s,e)=>Application.ExitThread();
            EventHandler launch=null;
            launch=async(s,e)=>{
                Application.Idle-=launch;
                try{await host.StartHost();}
                catch(Exception ex){
                    if(host.controller!=null){host.controller.Close();host.controller=null;}
                    host.BackColor=Color.FromArgb(16,18,24);
                    var error=new Label{Dock=DockStyle.Fill,ForeColor=Color.WhiteSmoke,
                        TextAlign=ContentAlignment.MiddleCenter,Font=new Font("Microsoft YaHei UI",12),
                        Text="MOSS · 启动失败\n\n"+ex.Message};
                    var close=new Button{Dock=DockStyle.Bottom,Height=46,Text="关闭",
                        FlatStyle=FlatStyle.Flat,ForeColor=Color.White,BackColor=Color.FromArgb(136,22,40)};
                    close.Click+=(sender,args)=>host.Close();
                    host.Controls.Add(error);
                    host.Controls.Add(close);
                    if(ex.InnerException is WebView2RuntimeNotFoundException || ex is WebView2RuntimeNotFoundException){
                        var download=new Button{Dock=DockStyle.Bottom,Height=42,Text="打开微软 WebView2 下载页"};
                        download.Click+=(sender,args)=>{
                            var shell=Path.Combine(Environment.SystemDirectory,@"WindowsPowerShell\v1.0\powershell.exe");
                            var script=File.ReadAllText(Path.Combine(host.folder,"app","server","open-web-link.ps1"));
                            var command=Convert.ToBase64String(System.Text.Encoding.Unicode.GetBytes(script));
                            var info=new ProcessStartInfo(shell,"-NoProfile -NonInteractive -EncodedCommand "+command){UseShellExecute=false,CreateNoWindow=true};
                            info.EnvironmentVariables["MOSS_BROWSER_URL"]="https://developer.microsoft.com/microsoft-edge/webview2/";
                            try{using(var launched=Process.Start(info)){}}
                            catch(System.ComponentModel.Win32Exception){MessageBox.Show(error.Text);}
                        };
                        host.Controls.Add(download);
                    }
                    host.Show();
                }
            };
            Application.Idle+=launch;
            try{Application.Run();}finally{host.StopHost();}
        }
    }
}
