param([Parameter(Mandatory=$true)][string]$TestExecutable,
      [Parameter(Mandatory=$true)][string]$LaunchArgs)
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

public class MiniProbeForm : Form {
    protected override bool ShowWithoutActivation { get { return true; } }
}

public static class MiniProbe {
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int left, top, right, bottom; }
    [StructLayout(LayoutKind.Sequential)] struct Point { public int x, y; }
    delegate bool EnumProc(IntPtr h, IntPtr unused);
    delegate void EventProc(IntPtr hook, uint e, IntPtr h, int obj, int child, uint thread, uint time);
    [DllImport("user32")] static extern bool EnumWindows(EnumProc callback, IntPtr arg);
    [DllImport("user32")] static extern bool GetWindowRect(IntPtr h, out Rect r);
    [DllImport("user32", EntryPoint="GetWindowLongW")] static extern int GetWindowLong(IntPtr h, int index);
    [DllImport("user32")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
    [DllImport("user32")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("dwmapi")] static extern int DwmGetWindowAttribute(IntPtr h,uint attr,out int value,int bytes);
    [DllImport("user32")] static extern IntPtr GetAncestor(IntPtr h, uint mode);
    [DllImport("user32")] static extern IntPtr WindowFromPoint(Point pt);
    [DllImport("user32")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hgt, uint flags);
    [DllImport("user32")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
    [DllImport("user32")] static extern IntPtr SetWinEventHook(uint first,uint last,IntPtr module,EventProc proc,uint pid,uint tid,uint flags);
    [DllImport("user32")] static extern bool UnhookWinEvent(IntPtr hook);
    [DllImport("user32")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32")] static extern IntPtr GetThreadDesktop(uint tid);
    [DllImport("kernel32")] static extern uint GetCurrentThreadId();
    [DllImport("user32")] static extern bool CloseDesktop(IntPtr h);
    [DllImport("user32", CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr h,int n,StringBuilder v,int bytes,out int needed);

    static MiniProbeForm form;
    static IntPtr main, peer, mini, armedForeground;
    static bool armedForeign, armedOrdinary;
    static bool requestedFromOther;
    static List<IntPtr> foregroundEvents = new List<IntPtr>();
    static EventProc observe = delegate(IntPtr hook,uint e,IntPtr h,int obj,int child,uint tid,uint time) {
        if (foregroundEvents.Count < 512) foregroundEvents.Add(h);
    };
    static string Role(IntPtr h) {
        if (h == IntPtr.Zero) return "none";
        if (h == form.Handle) return "external";
        if (h == mini) return "mini";
        if (h == peer) return "peer";
        if (h == main) return "main";
        return "other";
    }
    static bool OnInputDesktop() {
        IntPtr active = OpenInputDesktop(0,false,1);
        if (active == IntPtr.Zero) return false;
        try {
            var a = new StringBuilder(256); var b = new StringBuilder(256); int needed;
            return GetUserObjectInformation(active,2,a,512,out needed) &&
                GetUserObjectInformation(GetThreadDesktop(GetCurrentThreadId()),2,b,512,out needed) &&
                String.Equals(a.ToString(),b.ToString(),StringComparison.OrdinalIgnoreCase);
        } finally { CloseDesktop(active); }
    }
    static int Flag(bool value) { return value ? 1 : 0; }
    static int Cloaked(IntPtr h) {
        int value;
        return h!=IntPtr.Zero && DwmGetWindowAttribute(h,14,out value,4)==0 ? value : -1;
    }
    static void Arm() {
        foregroundEvents.Clear();
        IntPtr h=GetForegroundWindow();
        armedForeground=IsWindowVisible(h) && !IsIconic(h) ? h : IntPtr.Zero;
        uint pid, appPid;
        GetWindowThreadProcessId(armedForeground,out pid);GetWindowThreadProcessId(main,out appPid);
        armedForeign=pid!=0 && appPid!=0 && pid!=appPid;
        // An ordinary top-level window lacks both WS_EX_TOPMOST and WS_EX_TOOLWINDOW.
        armedOrdinary=armedForeground!=IntPtr.Zero && GetAncestor(h,2)==h && (GetWindowLong(h,-20)&0x88)==0;
    }
    static string Sample(IntPtr normal) {
        Rect a, b;
        bool validA=GetWindowRect(mini,out a),validB=GetWindowRect(normal,out b);
        int l=Math.Max(a.left,b.left),r=Math.Min(a.right,b.right);
        int t=Math.Max(a.top,b.top),bt=Math.Min(a.bottom,b.bottom);
        bool overlap=validA && validB && r-l>16 && bt-t>16;
        IntPtr hit=overlap ? GetAncestor(WindowFromPoint(new Point{x=l+(r-l)/2,y=t+(bt-t)/2}),2) : IntPtr.Zero;
        var z=new List<IntPtr>(); EnumWindows(delegate(IntPtr h,IntPtr arg){z.Add(h);return true;},IntPtr.Zero);
        int m=z.IndexOf(mini),o=z.IndexOf(normal);
        return "fg="+Role(GetForegroundWindow())+" input="+Flag(OnInputDesktop())+
            " visible="+Flag(IsWindowVisible(mini))+" iconic="+Flag(IsIconic(mini))+
            " top="+Flag((GetWindowLong(mini,-20)&8)!=0)+" normalTop="+Flag((GetWindowLong(normal,-20)&8)!=0)+
            " cloaked="+Cloaked(mini)+" normalCloaked="+Cloaked(normal)+" enumerated="+Flag(m>=0 && o>=0)+
            " above="+Flag(m>=0 && o>=0 && m<o)+" overlap="+Flag(overlap)+" hit="+Role(hit)+
            " hitTop="+Flag((GetWindowLong(hit,-20)&8)!=0)+
            " sameForeground="+Flag(armedForeground!=IntPtr.Zero && GetForegroundWindow()==armedForeground)+
            " startForeign="+Flag(armedForeign)+" startOrdinary="+Flag(armedOrdinary)+
            " switched="+Flag(armedForeground!=IntPtr.Zero && foregroundEvents.Exists(h=>h!=IntPtr.Zero && h!=armedForeground))+
            " stole="+Flag(mini!=IntPtr.Zero && foregroundEvents.Contains(mini));
    }
    static string Dispatch(string line,string exe,string args) {
        string[] words=line.Split(' ');
        switch(words[0]) {
            case "handles":
                main=new IntPtr(Int64.Parse(words[1]));peer=new IntPtr(Int64.Parse(words[2]));mini=new IntPtr(Int64.Parse(words[3]));break;
            case "align":
                Rect area;
                if (!GetWindowRect(mini==IntPtr.Zero ? peer : mini,out area)) throw new Exception("missing reference HWND");
                if (!form.Visible) form.Show();
                if (!SetWindowPos(form.Handle,IntPtr.Zero,area.left,area.top,area.right-area.left,area.bottom-area.top,0x14))
                    throw new Exception("cannot overlap ordinary window");
                break;
            case "external":
                // Let Windows arbitrate one ordinary request when input belongs to another app.
                // Subsequent requests only exchange focus between the fixture's own windows.
                string role=Role(GetForegroundWindow());
                if (OnInputDesktop() && role!="external" &&
                    (role=="main" || role=="peer" || role=="mini" || !requestedFromOther)) {
                    if (role=="other" || role=="none") requestedFromOther=true;
                    bool granted=SetForegroundWindow(form.Handle);
                    return "activate=attempted api="+Flag(granted)+" immediate="+Role(GetForegroundWindow());
                }
                return "activate="+(role=="external" ? "already" : "skipped");
            case "arm": Arm();break;
            case "control":
                // Only the fixture's own WinForms window is changed; never modify CogniX.
                bool set=SetWindowPos(form.Handle,new IntPtr(-1),0,0,0,0,0x13);
                bool raised=(GetWindowLong(form.Handle,-20)&8)!=0;
                bool reset=SetWindowPos(form.Handle,new IntPtr(-2),0,0,0,0,0x13);
                if (!reset || (GetWindowLong(form.Handle,-20)&8)!=0) throw new Exception("normal control was not restored");
                return "win32Set="+Flag(set)+" win32Style="+Flag(raised)+" restored=1";
            case "launch":
                if (words[1]!="mini" && words[1]!="quick-chat") throw new Exception("invalid launch");
                using(var child=Process.Start(new ProcessStartInfo(exe,args+" --"+words[1]) {
                    UseShellExecute=false,CreateNoWindow=true })) {}
                break;
            case "sample": return Sample(words[1]=="peer" ? peer : form.Handle);
            case "quit": Application.ExitThread();break;
            default: throw new Exception("invalid test command");
        }
        return "ok";
    }
    public static void Run(string exe,string args) {
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        form=new MiniProbeForm{Text="CogniX Mini acceptance window",ShowInTaskbar=false};
        IntPtr handle=form.Handle;
        IntPtr hook=SetWinEventHook(3,3,IntPtr.Zero,observe,0,0,0);
        if (hook==IntPtr.Zero) throw new Exception("Windows foreground event hook unavailable");
        try {
            var input=new Thread((ThreadStart)delegate {
                string line;
                while ((line=Console.ReadLine())!=null) {
                    var command=line;
                    form.Invoke((Action)delegate {
                        try {Console.WriteLine(Dispatch(command,exe,args));}
                        catch(Exception e){Console.WriteLine("ERROR "+e.Message);}
                        Console.Out.Flush();
                    });
                    if (command=="quit") return;
                }
                form.BeginInvoke((Action)Application.ExitThread);
            });
            input.IsBackground=true;input.Start();
            Console.WriteLine("ready");Console.Out.Flush();Application.Run();
        } finally {UnhookWinEvent(hook);form.Dispose();}
    }
}
'@
[MiniProbe]::Run($TestExecutable,$LaunchArgs)
