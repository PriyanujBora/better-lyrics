// The Windows app: a small window around the page, plus what Windows knows about the music playing.
// Built with the compiler that comes with Windows (C# 5), see build.ps1.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Windows.Media.Control;

[assembly: AssemblyTitle("Lyrics")]
[assembly: AssemblyProduct("Lyrics")]
[assembly: AssemblyDescription("Synced lyrics for the music you're playing")]
// The version comes from package.json, in Build.cs, which build.ps1 writes.

static class Program
{
#if TEST
    public const string Name = "Lyrics.Test"; // Next to the real app, without touching it.
#else
    public const string Name = "Lyrics";
#endif

    [STAThread]
    static void Main(string[] args)
    {
        // The WebView2 libraries are packed inside this file.
        AppDomain.CurrentDomain.AssemblyResolve += (sender, found) =>
        {
            var data = Packed.Read(new AssemblyName(found.Name).Name + ".dll");
            return data == null ? null : Assembly.Load(data);
        };
        // Started by the version before, which has just put this one in its place: let it finish closing first.
        var after = Given(args, "--after");
        if (after != null)
        {
            try { Process.GetProcessById(int.Parse(after)).WaitForExit(15000); }
            catch (Exception) { } // It's gone already.
        }
        bool first;
        using (var mutex = new Mutex(true, Name + ".App", out first))
        using (var show = new EventWaitHandle(false, EventResetMode.AutoReset, Name + ".App.Show"))
        {
            if (!first) { show.Set(); return; } // Already open: bring that one forward.
            Updater.Tidy();
            Start(show, Given(args, "--at"));
        }
    }

    /// <summary>What comes after `name` among the arguments.</summary>
    static string Given(string[] args, string name)
    {
        var i = Array.IndexOf(args, name);
        return i >= 0 && i + 1 < args.Length ? args[i + 1] : null;
    }

    [MethodImpl(MethodImplOptions.NoInlining)] // Only touch WebView2 once it can be found.
    static void Start(EventWaitHandle show, string at)
    {
        Application.EnableVisualStyles();
        var window = new LyricsWindow(at);
        ThreadPool.RegisterWaitForSingleObject(show, (state, timedOut) => window.Run(window.ComeForward), null, -1, false);
        Application.Run(window);
    }
}

/// <summary>Files packed into the app.</summary>
static class Packed
{
    public static byte[] Read(string name)
    {
        using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
        {
            if (stream == null) return null;
            var memory = new MemoryStream();
            stream.CopyTo(memory);
            return memory.ToArray();
        }
    }
}

class LyricsWindow : Form
{
    const string Home = "https://lyrics.example/"; // Never leaves the app: every request is answered from the packed files.
    static readonly Color Dark = Color.FromArgb(0x23, 0x04, 0x0f); // Like the page before it knows the song.

    readonly WebView2 view = new WebView2();
    readonly MediaReader reader;
    readonly Updater updater;
    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    Rectangle normal;

    /// <summary>`at` is where the version before had its window: x,y,width,height, and ",max" if it filled the screen.</summary>
    public LyricsWindow(string at)
    {
        Text = "Lyrics";
        BackColor = Dark;
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        var scale = GetDpiForSystem() / 96f;
        ClientSize = new Size((int)(900 * scale), (int)(680 * scale));
        MinimumSize = new Size((int)(260 * scale), (int)(200 * scale));
        var place = (at ?? "").Split(',');
        int x, y, width, height;
        if (place.Length >= 4 && int.TryParse(place[0], out x) && int.TryParse(place[1], out y) && int.TryParse(place[2], out width) && int.TryParse(place[3], out height)
            && Screen.AllScreens.Any(screen => screen.WorkingArea.IntersectsWith(new Rectangle(x, y, width, height))))
        {
            StartPosition = FormStartPosition.Manual;
            Bounds = new Rectangle(x, y, width, height);
            if (place.Contains("max")) WindowState = FormWindowState.Maximized;
        }
        view.DefaultBackgroundColor = Dark;
        view.Dock = DockStyle.Fill;
        Controls.Add(view);
        Action<string> send = line => Run(() => { if (view.CoreWebView2 != null) view.CoreWebView2.PostWebMessageAsJson(line); });
        reader = new MediaReader(send);
        updater = new Updater(send);
        Load += async (sender, args) => await Open();
        FormClosed += (sender, args) => updater.Closed();
#if TEST
        updater.Ready = () => Run(() => updater.Now(this));
#endif
    }

    [DllImport("dwmapi.dll")]
    static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

    // The framework's own answer is always 96, whatever the screen is set to.
    [DllImport("user32.dll")]
    static extern uint GetDpiForSystem();

    [DllImport("user32.dll")]
    static extern uint GetDpiForWindow(IntPtr window);

    protected override void WndProc(ref Message message)
    {
        base.WndProc(ref message);
        if (message.Msg != 0x02E0) return; // Moved to a screen with another scale: Windows suggests the new size.
        var edges = new int[4];
        Marshal.Copy(message.LParam, edges, 0, 4);
        Bounds = Rectangle.FromLTRB(edges[0], edges[1], edges[2], edges[3]);
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        var on = 1;
        DwmSetWindowAttribute(Handle, 20, ref on, 4); // A dark title bar.
        TitleBar(Dark);
    }

    /// <summary>Windows 11 can give the title bar any colour. Windows 10 ignores this and keeps it dark.</summary>
    void TitleBar(Color colour)
    {
        var number = ColorTranslator.ToWin32(colour);
        DwmSetWindowAttribute(Handle, 35, ref number, 4);
    }

    /// <summary>Do something on the window's own thread.</summary>
    public void Run(Action action)
    {
        try { if (IsHandleCreated && !IsDisposed) BeginInvoke(action); }
        catch (InvalidOperationException) { } // It's closing.
    }

    public void ComeForward()
    {
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
    }

    async Task Open()
    {
        var folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), Program.Name);
        try
        {
            var version = typeof(CoreWebView2Environment).Assembly.GetName().Version.ToString();
            var loader = Path.Combine(folder, "loader-" + version);
            var file = Path.Combine(loader, "WebView2Loader.dll");
            Directory.CreateDirectory(loader);
            var packed = Packed.Read("WebView2Loader.dll");
            if (!File.Exists(file) || !File.ReadAllBytes(file).SequenceEqual(packed)) File.WriteAllBytes(file, packed);
            CoreWebView2Environment.SetLoaderDllFolderPath(loader);
            var environment = await CoreWebView2Environment.CreateAsync(null, Path.Combine(folder, "browser"));
            await view.EnsureCoreWebView2Async(environment);
        }
        catch (WebView2RuntimeNotFoundException)
        {
            var answer = MessageBox.Show(this, "Lyrics needs Microsoft Edge WebView2, which this PC doesn't have yet.\n\nOpen Microsoft's download page?", "Lyrics", MessageBoxButtons.YesNo);
            if (answer == DialogResult.Yes) System.Diagnostics.Process.Start("https://developer.microsoft.com/microsoft-edge/webview2/");
            Close();
            return;
        }
        catch (Exception error)
        {
            MessageBox.Show(this, "Lyrics couldn't start.\n\n" + error.Message, "Lyrics");
            Close();
            return;
        }

        var core = view.CoreWebView2;
        core.Settings.AreDefaultContextMenusEnabled = false;
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.AreBrowserAcceleratorKeysEnabled = false;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.IsZoomControlEnabled = false;
        core.AddWebResourceRequestedFilter(Home + "*", CoreWebView2WebResourceContext.All);
        core.WebResourceRequested += Answer;
        core.WebMessageReceived += Hear;
        core.NavigationStarting += (sender, args) => args.Cancel = !args.Uri.StartsWith(Home);
        core.NewWindowRequested += (sender, args) => args.Handled = true;
        core.ProcessFailed += (sender, args) =>
        {
            if (args.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited) core.Reload();
        };
        core.Navigate(Home);
        reader.Start();
        updater.Start();
    }

    void Answer(object sender, CoreWebView2WebResourceRequestedEventArgs args)
    {
        var name = new Uri(args.Request.Uri).AbsolutePath.Trim('/');
        if (name == "") name = "index.html";
        var type = name.EndsWith(".html") ? "text/html; charset=utf-8" : name.EndsWith(".js") ? "text/javascript; charset=utf-8" : name.EndsWith(".svg") ? "image/svg+xml" : name.EndsWith(".woff2") ? "font/woff2" : null;
        var data = type == null ? null : Packed.Read(name);
        args.Response = data == null
            ? view.CoreWebView2.Environment.CreateWebResourceResponse(null, 404, "Not Found", "")
            : view.CoreWebView2.Environment.CreateWebResourceResponse(new MemoryStream(data), 200, "OK", "Content-Type: " + type + "\r\nCache-Control: no-store");
    }

    void Hear(object sender, CoreWebView2WebMessageReceivedEventArgs args)
    {
        if (!args.Source.StartsWith(Home)) return;
        var order = json.Deserialize<Dictionary<string, object>>(args.WebMessageAsJson);
        var command = order["command"] as string;
        if (command == "ready") { reader.Repeat(); updater.Repeat(); }
        else if (command == "update") updater.Now(this);
        else if (command == "float") Float((bool)order["on"]);
        else if (command == "colour")
        {
            var rgb = ((System.Collections.ArrayList)order["rgb"]).Cast<object>().Select(x => Convert.ToInt32(x)).ToArray();
            TitleBar(Color.FromArgb(rgb[0], rgb[1], rgb[2]));
        }
        else reader.Control(command, order["app"] as string, order["title"] as string, Convert.ToInt64(order["ms"]));
    }

    /// <summary>Shrink to a small window that stays on top, or go back.</summary>
    void Float(bool on)
    {
        if (on)
        {
            normal = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            WindowState = FormWindowState.Normal;
            var screen = Screen.FromControl(this).WorkingArea;
            var scale = GetDpiForWindow(Handle) / 96f;
            ClientSize = new Size((int)(380 * scale), (int)(320 * scale));
            var margin = (int)(16 * scale);
            Location = new Point(screen.Right - Width - margin, screen.Bottom - Height - margin);
        }
        else if (!normal.IsEmpty) Bounds = normal;
        MaximizeBox = !on;
        TopMost = on;
    }
}

/// <summary>
/// Keeps the app up to date. Now and then it asks the website which version is newest, and believes only what our key
/// signed (apps/update.mjs). A newer one is fetched next to this file and checked. The page then offers to restart into
/// it, and if nobody does, it takes this one's place when the app closes. Where the app can't write, the button opens
/// the website instead.
/// </summary>
class Updater
{
#if TEST
    static readonly string Address = Environment.GetEnvironmentVariable("LYRICS_UPDATE_URL");
    static readonly string Key = Environment.GetEnvironmentVariable("LYRICS_UPDATE_PUBLIC");
    static readonly TimeSpan First = TimeSpan.FromSeconds(2);
    public Action Ready;
#else
    const string Address = "https://better-lyrics-1x4.pages.dev/update.json";
    const string Key = "6WwSo4Us++SmShqNkLodoOfQwz0LCsVJqoyyCMh2W5zrJXE6LfKnwmxIgz5dcgCnLVwQIIsOwaVNNzWJW2OuBQ=="; // The public half: node apps/update.mjs key
    static readonly TimeSpan First = TimeSpan.FromSeconds(15); // Not while it's starting.
#endif
    const string Site = "https://better-lyrics-1x4.pages.dev/";
    static readonly string Me = Application.ExecutablePath;
    static readonly string Next = Me + ".new", Part = Me + ".part", Old = Me + ".old";

    readonly Action<string> send;
    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    string offered; // The newest version, if it's newer than this one...
    bool waiting; // ...and it's next to this file, checked...
    bool elsewhere; // ...or this folder can't be written to.
    bool swapped;

    public Updater(Action<string> send) { this.send = send; }

    /// <summary>What's left over from the version before.</summary>
    public static void Tidy()
    {
        foreach (var file in new[] { Old, Part })
        {
            try { File.Delete(file); }
            catch (Exception) { } // Still closing: next time.
        }
    }

    public void Start()
    {
        ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
        Task.Run(async () =>
        {
            await Task.Delay(First);
            while (true)
            {
                try { await Check(); }
                catch (Exception) { } // Offline, or the website didn't answer: next time.
                await Task.Delay(TimeSpan.FromHours(6));
            }
        });
    }

    /// <summary>The page was (re)loaded and knows nothing yet.</summary>
    public void Repeat() { if (offered != null) Tell(); }

    void Tell() { send(json.Serialize(new { update = new { version = offered, ready = waiting, site = elsewhere } })); }

    async Task Check()
    {
        if (waiting) return;
        string text;
        using (var web = new WebClient())
        {
            web.Headers[HttpRequestHeader.CacheControl] = "no-cache";
            text = await web.DownloadStringTaskAsync(new Uri(Address));
        }
        var outer = json.Deserialize<Dictionary<string, object>>(text);
        var signed = (string)outer["signed"];
        if (!Signed(Encoding.UTF8.GetBytes(signed), Convert.FromBase64String((string)outer["signature"]))) return;
        var newest = json.Deserialize<Dictionary<string, object>>(signed);
        var version = (string)newest["version"];
        if (!Newer(version, Build.Version)) return;
        var mine = (Dictionary<string, object>)newest["windows"];
        var sha = (string)mine["sha256"];
        offered = version;
        if (!File.Exists(Next) || Hash(File.ReadAllBytes(Next)) != sha)
        {
            try { File.WriteAllBytes(Part, new byte[0]); }
            catch (Exception) { elsewhere = true; Tell(); return; } // Program Files, or a folder someone protected.
            byte[] data;
            using (var web = new WebClient()) data = await web.DownloadDataTaskAsync(new Uri(new Uri(Address), (string)mine["file"]));
            if (data.Length != Convert.ToInt64(mine["size"]) || Hash(data) != sha) { Tidy(); return; }
            File.WriteAllBytes(Part, data);
            File.Delete(Next);
            File.Move(Part, Next);
        }
        waiting = true;
        Tell();
#if TEST
        if (Environment.GetEnvironmentVariable("LYRICS_UPDATE_NOW") == "1" && Ready != null) Ready();
#endif
    }

    /// <summary>Someone pressed Update.</summary>
    public void Now(Form window)
    {
        if (waiting && Swap())
        {
            var at = window.WindowState == FormWindowState.Normal ? window.Bounds : window.RestoreBounds;
            var state = window.WindowState == FormWindowState.Maximized ? ",max" : "";
            Process.Start(Me, string.Format("--after {0} --at {1},{2},{3},{4}{5}", Process.GetCurrentProcess().Id, at.X, at.Y, at.Width, at.Height, state));
            window.Close();
        }
        else if (offered != null) Process.Start(Site);
    }

    /// <summary>The app closed: the newer version takes its place for next time.</summary>
    public void Closed() { if (waiting) Swap(); }

    /// <summary>Windows lets a program's file be renamed while it runs, though not replaced.</summary>
    bool Swap()
    {
        if (swapped) return true;
        try
        {
            File.Delete(Old);
            File.Move(Me, Old);
            try { File.Move(Next, Me); }
            catch (Exception) { File.Move(Old, Me); throw; }
            return swapped = true;
        }
        catch (Exception) { return false; }
    }

    static string Hash(byte[] data)
    {
        using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(data)).Replace("-", "").ToLowerInvariant();
    }

    static bool Newer(string version, string than)
    {
        var a = version.Split('.').Select(int.Parse).ToArray();
        var b = than.Split('.').Select(int.Parse).ToArray();
        for (var i = 0; i < Math.Max(a.Length, b.Length); i++)
        {
            int x = i < a.Length ? a[i] : 0, y = i < b.Length ? b[i] : 0;
            if (x != y) return x > y;
        }
        return false;
    }

    /// <summary>Whether our key signed this: ECDSA on P-256 with SHA-256, the signature as r and s.</summary>
    static bool Signed(byte[] data, byte[] signature)
    {
        var point = Convert.FromBase64String(Key);
        var blob = new byte[8 + point.Length];
        BitConverter.GetBytes(0x31534345).CopyTo(blob, 0); // "ECS1": the public half of a P-256 key...
        BitConverter.GetBytes(32).CopyTo(blob, 4); // ...whose numbers are 32 bytes long.
        point.CopyTo(blob, 8);
        using (var key = CngKey.Import(blob, CngKeyBlobFormat.EccPublicBlob))
        using (var check = new ECDsaCng(key))
        {
            check.HashAlgorithm = CngAlgorithm.Sha256;
            return check.VerifyData(data, signature);
        }
    }
}

/// <summary>Follows every player Windows knows about, and presses their buttons.</summary>
class MediaReader
{
    /// <summary>What we know about the cover of a song that's there now.</summary>
    class Cover
    {
        public DateTime Since, Next;
        public int Looks;
        public string Data, Line;
        public bool Seen;
    }

    // Apps change the title first and the picture later, sometimes much later when several tabs take
    // turns. So look often at first, then keep checking for as long as the song is there.
    static readonly int[] CoverDelays = { 300, 1000, 1800, 3000, 6000 };

    readonly Action<string> send;
    readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
    readonly SemaphoreSlim wake = new SemaphoreSlim(0);
    readonly Dictionary<string, Cover> covers = new Dictionary<string, Cover>();
    readonly Dictionary<string, string> lastCover = new Dictionary<string, string>(); // The last picture each app gave us.
    GlobalSystemMediaTransportControlsSessionManager manager;
    volatile bool repeat;

    public MediaReader(Action<string> send) { this.send = send; }

    public void Start() { Task.Run(() => Loop()); }

    /// <summary>The page was (re)loaded and knows nothing yet.</summary>
    public void Repeat() { repeat = true; wake.Release(); }

    static async Task<T> Soon<T>(Windows.Foundation.IAsyncOperation<T> operation)
    {
        var task = operation.AsTask();
        if (await Task.WhenAny(task, Task.Delay(3000)) != task) throw new TimeoutException();
        return await task;
    }

    async Task Loop()
    {
        while (true)
        {
            try
            {
                manager = await Soon(GlobalSystemMediaTransportControlsSessionManager.RequestAsync());
                while (true)
                {
                    await ReadAll();
                    if (await wake.WaitAsync(400)) await Task.Delay(120); // Give the player a moment to react.
                }
            }
            catch (Exception)
            {
                send("{\"down\":true}");
            }
            await Task.Delay(2000);
        }
    }

    async Task ReadAll()
    {
        if (repeat)
        {
            repeat = false;
            foreach (var cover in covers.Values) if (cover.Line != null) send(cover.Line);
        }
        var sessions = new List<object>();
        foreach (var session in manager.GetSessions())
        {
            try
            {
                var about = await Soon(session.TryGetMediaPropertiesAsync());
                var time = session.GetTimelineProperties();
                var info = session.GetPlaybackInfo();
                sessions.Add(new
                {
                    app = session.SourceAppUserModelId,
                    playing = info.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing,
                    title = about.Title ?? "",
                    artist = about.Artist ?? "",
                    album = about.AlbumTitle ?? "",
                    positionMs = time.Position.TotalMilliseconds,
                    durationMs = (time.EndTime - time.StartTime).TotalMilliseconds,
                    updatedMs = time.LastUpdatedTime.ToUnixTimeMilliseconds(),
                    rate = info.PlaybackRate == null || info.PlaybackRate == 0 ? 1.0 : info.PlaybackRate.Value,
                });
                await WatchCover(session, about, DateTime.UtcNow);
            }
            catch (Exception) { } // A session can close between listing it and reading it.
        }
        foreach (var key in covers.Keys.ToList())
        {
            if (covers[key].Seen) covers[key].Seen = false;
            else covers.Remove(key);
        }
        send(json.Serialize(new { sessions = sessions }));
    }

    async Task WatchCover(GlobalSystemMediaTransportControlsSession session, GlobalSystemMediaTransportControlsSessionMediaProperties about, DateTime now)
    {
        var app = session.SourceAppUserModelId;
        var key = app + "\n" + about.Title + "\n" + about.Artist;
        Cover cover;
        if (!covers.TryGetValue(key, out cover)) covers[key] = cover = new Cover { Since = now, Next = now.AddMilliseconds(CoverDelays[0]) };
        cover.Seen = true;
        if (now < cover.Next) return;
        cover.Looks++;
        cover.Next = cover.Looks < CoverDelays.Length ? cover.Since.AddMilliseconds(CoverDelays[cover.Looks]) : now.AddSeconds(5);

        if (about.Thumbnail == null) return;
        string data;
        using (var source = await Soon(about.Thumbnail.OpenReadAsync()))
        using (var stream = source.AsStreamForRead())
        using (var memory = new MemoryStream())
        {
            await stream.CopyToAsync(memory);
            data = Convert.ToBase64String(memory.ToArray());
        }
        if (data == "" || data == cover.Data) return;
        // Still the last song's picture? It may be about to change, or the two may share an album.
        string last;
        if (lastCover.TryGetValue(app, out last) && last == data && (now - cover.Since).TotalMilliseconds < 1800) return;
        // If the song changed while we were reading, we can't tell whose picture this is.
        var after = await Soon(session.TryGetMediaPropertiesAsync());
        if (after.Title != about.Title || after.Artist != about.Artist) return;
        cover.Data = lastCover[app] = data;
        cover.Line = json.Serialize(new { cover = new { app = app, title = about.Title ?? "", artist = about.Artist ?? "", data = data } });
        send(cover.Line);
    }

    public async void Control(string command, string app, string title, long ms)
    {
        try
        {
            if (manager == null) return;
            foreach (var session in manager.GetSessions())
            {
                if (session.SourceAppUserModelId != app || ((await Soon(session.TryGetMediaPropertiesAsync())).Title ?? "") != title) continue;
                if (command == "toggle") await Soon(session.TryTogglePlayPauseAsync());
                if (command == "next") await Soon(session.TrySkipNextAsync());
                if (command == "previous") await Soon(session.TrySkipPreviousAsync());
                if (command == "seek") await Soon(session.TryChangePlaybackPositionAsync(ms * 10000)); // Windows counts in ticks: 10,000 to a millisecond.
                wake.Release();
                return;
            }
        }
        catch (Exception) { } // The player went away or didn't answer.
    }
}
