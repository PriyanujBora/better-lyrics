// The Mac app: a small window around the page, plus what macOS knows about the music playing.
import Cocoa
import CryptoKit
import WebKit

/// Answers the page's requests from the files inside the app, so it never needs a server. Or from a newer page that
/// was fetched since (see Updater): then every file comes from there, so an old one is never mixed with new ones.
final class PackedFiles: NSObject, WKURLSchemeHandler {
    static let types = ["html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8", "svg": "image/svg+xml", "woff2": "font/woff2"]
    static var newer = Updater.page()

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        let name = url.lastPathComponent == "/" || url.lastPathComponent.isEmpty ? "index.html" : url.lastPathComponent
        guard let type = PackedFiles.types[(name as NSString).pathExtension],
              let file = PackedFiles.newer.map({ $0.appendingPathComponent(name) }) ?? Bundle.main.url(forResource: name, withExtension: nil, subdirectory: "page"),
              let data = try? Data(contentsOf: file),
              let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": type, "Content-Length": "\(data.count)", "Cache-Control": "no-store"])
        else { return task.didFailWithError(URLError(.fileDoesNotExist)) }
        #if UPDATE_TEST
        if name == "index.html" { print("page: \(file.path)"); fflush(stdout) } // The check stops the app, which loses what isn't written yet.
        #endif
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

/// Keeps the app up to date. Now and then it asks the website which version is newest, and believes only what our key
/// signed (apps/update.mjs). macOS doesn't let an app from no paid developer account replace itself, so it takes the newer
/// page instead, which is almost every update: it's fetched and checked here, and used from the next time the page loads.
/// When the app itself changed, the newer app is fetched and opened, for the person to drag into Applications.
final class Updater {
    #if UPDATE_TEST
    private static let address = URL(string: ProcessInfo.processInfo.environment["LYRICS_UPDATE_URL"] ?? "http://127.0.0.1:9/")!
    private static let key = ProcessInfo.processInfo.environment["LYRICS_UPDATE_PUBLIC"] ?? ""
    private static let first = 1.0
    #else
    private static let address = URL(string: "https://better-lyrics-1x4.pages.dev/update.json")!
    private static let key = "6WwSo4Us++SmShqNkLodoOfQwz0LCsVJqoyyCMh2W5zrJXE6LfKnwmxIgz5dcgCnLVwQIIsOwaVNNzWJW2OuBQ==" // The public half: node apps/update.mjs key
    private static let first = 15.0 // Not while it's starting.
    #endif
    private static let site = URL(string: "https://better-lyrics-1x4.pages.dev/")!
    private static let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Lyrics", isDirectory: true)
    private static let bundled = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
    private static let native = Bundle.main.object(forInfoDictionaryKey: "LyricsNative") as? String ?? ""

    private enum Ready { case page(String), app(String, URL) }
    private final class Missing { var any = false } // Whether a file of the page didn't come, or wasn't the one signed.
    private let send: ([String: Any]) -> Void
    private let reload: () -> Void
    private var ready: Ready? // Everything here happens on the main thread.
    private var next: DispatchWorkItem?

    init(send: @escaping ([String: Any]) -> Void, reload: @escaping () -> Void) {
        self.send = send
        self.reload = reload
    }

    /// The version of the page that's used: a newer one that was fetched and checked, or else the one inside the app.
    private static func current() -> String {
        let fetched = (try? String(contentsOf: folder.appendingPathComponent("current"), encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return newer(fetched, than: bundled) ? fetched : bundled
    }

    /// Where the newer page is, if there is one. Pages older than the one inside the app are thrown away.
    static func page() -> URL? {
        let version = current()
        let keep = version == bundled ? nil : "page-\(version)"
        for name in (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? [] where name.hasPrefix("page-") && name != keep {
            try? FileManager.default.removeItem(at: folder.appendingPathComponent(name))
        }
        guard let keep else { return nil }
        let page = folder.appendingPathComponent(keep, isDirectory: true)
        return FileManager.default.fileExists(atPath: page.appendingPathComponent("index.html").path) ? page : nil
    }

    func start() { look(in: Updater.first) }

    /// When to ask next. There's only ever one time.
    private func look(in seconds: Double) {
        next?.cancel()
        next = DispatchWorkItem { [weak self] in self?.check() }
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: next!)
    }

    /// The page was (re)loaded and knows nothing yet.
    func again() {
        switch ready {
        case .page(let version)?, .app(let version, _)?: tell(version)
        case nil: break
        }
    }

    private func tell(_ version: String) { send(["update": ["version": version, "ready": true]]) }

    private func check() {
        look(in: 6 * 3600)
        guard ready == nil else { return }
        var request = URLRequest(url: Updater.address)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        URLSession.shared.dataTask(with: request) { data, response, _ in
            DispatchQueue.main.async { [weak self] in if (response as? HTTPURLResponse)?.statusCode == 200, let data { self?.read(data) } }
        }.resume()
    }

    private func read(_ data: Data) {
        guard let outer = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let signed = outer["signed"] as? String, let signature = (outer["signature"] as? String).flatMap({ Data(base64Encoded: $0) }),
              Updater.signed(Data(signed.utf8), signature),
              let newest = try? JSONSerialization.jsonObject(with: Data(signed.utf8)) as? [String: Any],
              let version = newest["version"] as? String, Updater.newer(version, than: Updater.current()),
              let mac = newest["mac"] as? [String: Any] else { return }
        if mac["native"] as? String == Updater.native, let files = newest["page"] as? [String: String] { fetchPage(version, files) }
        else if let file = mac["file"] as? String, let sha = mac["sha256"] as? String { fetchApp(version, file, sha) }
    }

    /// Every file of the page, each checked against what was signed, into a folder of its own that's only named once
    /// it's whole. Cloudflare can still hand out an older file for a moment after a new version goes up: then try again soon.
    private func fetchPage(_ version: String, _ files: [String: String]) {
        let part = Updater.folder.appendingPathComponent("page-\(version).part", isDirectory: true)
        try? FileManager.default.removeItem(at: part)
        guard !files.isEmpty, files.keys.allSatisfy({ $0.range(of: "^[A-Za-z0-9][A-Za-z0-9._-]*$", options: .regularExpression) != nil }),
              (try? FileManager.default.createDirectory(at: part, withIntermediateDirectories: true)) != nil else { return }
        let all = DispatchGroup()
        let missing = Missing()
        for (name, sha) in files {
            all.enter()
            guard let url = URL(string: name, relativeTo: Updater.address) else { missing.any = true; all.leave(); continue }
            URLSession.shared.dataTask(with: url) { data, response, _ in
                DispatchQueue.main.async {
                    if (response as? HTTPURLResponse)?.statusCode != 200 || data.map(Updater.hash) != sha || (try? data?.write(to: part.appendingPathComponent(name))) == nil { missing.any = true }
                    all.leave()
                }
            }.resume()
        }
        all.notify(queue: .main) { [weak self] in
            let page = Updater.folder.appendingPathComponent("page-\(version)", isDirectory: true)
            try? FileManager.default.removeItem(at: page)
            guard !missing.any, (try? FileManager.default.moveItem(at: part, to: page)) != nil,
                  (try? Data(version.utf8).write(to: Updater.folder.appendingPathComponent("current"), options: .atomic)) != nil else {
                try? FileManager.default.removeItem(at: part)
                self?.look(in: 900)
                return
            }
            self?.offer(.page(version), version)
        }
    }

    private func fetchApp(_ version: String, _ file: String, _ sha: String) {
        guard let url = URL(string: file, relativeTo: Updater.address) else { return }
        URLSession.shared.dataTask(with: url) { data, response, _ in
            DispatchQueue.main.async { [weak self] in
                let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("app.lyrics.desktop", isDirectory: true)
                let image = caches.appendingPathComponent("Lyrics \(version).dmg")
                guard (response as? HTTPURLResponse)?.statusCode == 200, let data, Updater.hash(data) == sha,
                      (try? FileManager.default.createDirectory(at: caches, withIntermediateDirectories: true)) != nil,
                      (try? data.write(to: image)) != nil else { self?.look(in: 900); return }
                self?.offer(.app(version, image), version)
            }
        }.resume()
    }

    private func offer(_ what: Ready, _ version: String) {
        ready = what
        tell(version)
        #if UPDATE_TEST
        print("update: \(version) is ready")
        fflush(stdout)
        if ProcessInfo.processInfo.environment["LYRICS_UPDATE_NOW"] == "1" { now() }
        #endif
    }

    /// Someone pressed Update.
    func now() {
        switch ready {
        case .page?:
            ready = nil
            PackedFiles.newer = Updater.page()
            reload()
        case .app(_, let image)?: // Opened, it shows the new app next to Applications. This one has to be closed to be replaced.
            _ = NSWorkspace.shared.open(image)
            NSApp.terminate(nil)
        case nil:
            _ = NSWorkspace.shared.open(Updater.site)
        }
    }

    private static func hash(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }

    private static func newer(_ version: String, than other: String) -> Bool {
        let a = version.split(separator: ".").map { Int($0) ?? 0 }, b = other.split(separator: ".").map { Int($0) ?? 0 }
        for i in 0..<max(a.count, b.count) where (i < a.count ? a[i] : 0) != (i < b.count ? b[i] : 0) {
            return (i < a.count ? a[i] : 0) > (i < b.count ? b[i] : 0)
        }
        return false
    }

    /// Whether our key signed this: ECDSA on P-256 with SHA-256, the signature as r and s.
    private static func signed(_ data: Data, _ signature: Data) -> Bool {
        guard let raw = Data(base64Encoded: key), let half = try? P256.Signing.PublicKey(rawRepresentation: raw),
              let mark = try? P256.Signing.ECDSASignature(rawRepresentation: signature) else { return false }
        return half.isValidSignature(mark, for: data)
    }
}

/// Follows what's playing. macOS only tells its own programs, so this asks through one of them (perl),
/// using mediaremote-adapter by Jonas van den Berg.
final class MediaReader {
    private let send: ([String: Any]) -> Void
    private let work = DispatchQueue(label: "media")
    private var stream: Process?
    private var timer: DispatchSourceTimer?
    private var buffer = Data()
    private var facts: [String: Any] = [:]
    private var alive = false
    private var quitting = false

    // The picture can arrive after the title, and until then it's still the last song's.
    private var song = ""
    private var songSince = Date.distantPast
    private var lastPicture = ""
    private var sentPicture = ""
    private var coverMessage: [String: Any]?

    init(send: @escaping ([String: Any]) -> Void) { self.send = send }

    private func adapter(_ arguments: [String]) -> Process {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/perl")
        process.arguments = [
            Bundle.main.path(forResource: "mediaremote-adapter", ofType: "pl") ?? "",
            Bundle.main.privateFrameworksPath.map { $0 + "/MediaRemoteAdapter.framework" } ?? "",
        ] + arguments
        process.standardInput = FileHandle.nullDevice
        return process
    }

    func start() {
        work.async { [self] in
            listen()
            let timer = DispatchSource.makeTimerSource(queue: work)
            timer.schedule(deadline: .now() + 0.4, repeating: 0.4)
            timer.setEventHandler { [weak self] in self?.report() }
            timer.resume()
            self.timer = timer
        }
    }

    /// The page was (re)loaded and knows nothing yet.
    func again() { work.async { [self] in if let coverMessage { send(coverMessage) } } }

    func stop() {
        work.sync { [self] in
            quitting = true
            stream?.terminate()
        }
    }

    private func listen() {
        guard !quitting else { return }
        let process = adapter(["stream", "--micros", "--debounce=50"])
        let pipe = Pipe()
        process.standardOutput = pipe
        pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil } // It ended.
            else { self?.work.async { self?.take(data) } }
        }
        process.terminationHandler = { [weak self] _ in self?.work.async { self?.lost() } }
        buffer.removeAll()
        facts = [:]
        do {
            try process.run()
            stream = process
            alive = true
        } catch { lost() }
    }

    private func lost() {
        guard !quitting else { return }
        alive = false
        send(["down": true])
        work.asyncAfter(deadline: .now() + 2) { [weak self] in self?.listen() }
    }

    private func take(_ data: Data) {
        buffer.append(data)
        while let end = buffer.firstIndex(of: 10) {
            let line = buffer[buffer.startIndex..<end]
            buffer = Data(buffer[(end + 1)...])
            guard let update = try? JSONSerialization.jsonObject(with: Data(line)) as? [String: Any],
                  let payload = update["payload"] as? [String: Any] else { continue }
            if update["diff"] as? Bool == true {
                for (key, value) in payload { facts[key] = value is NSNull ? nil : value }
            } else {
                facts = payload.filter { !($0.value is NSNull) }
            }
            report()
        }
    }

    private func number(_ key: String) -> Double {
        let value = (facts[key] as? NSNumber)?.doubleValue ?? 0
        return value.isFinite ? value : 0
    }

    private func report() {
        guard alive else { return }
        guard let title = facts["title"] as? String, !title.isEmpty else {
            song = ""
            return send(["sessions": []])
        }
        let app = facts["parentApplicationBundleIdentifier"] as? String ?? facts["bundleIdentifier"] as? String ?? ""
        let artist = facts["artist"] as? String ?? ""
        let playing = facts["playing"] as? Bool ?? false
        let rate = number("playbackRate")
        lookAtCover(app: app, title: title, artist: artist)
        send(["sessions": [[
            "app": app, "playing": playing, "title": title, "artist": artist, "album": facts["album"] as? String ?? "",
            "positionMs": number("elapsedTimeMicros") / 1000, "durationMs": number("durationMicros") / 1000,
            "updatedMs": number("timestampEpochMicros") / 1000, "rate": rate > 0 ? rate : 1,
        ] as [String: Any]]])
    }

    private func lookAtCover(app: String, title: String, artist: String) {
        let current = [app, title, artist].joined(separator: "\n")
        if current != song {
            song = current
            songSince = Date()
            lastPicture = sentPicture
            sentPicture = ""
        }
        guard let picture = facts["artworkData"] as? String, !picture.isEmpty, picture != sentPicture else { return }
        // Still the last song's picture? It may be about to change, or the two may share an album.
        if picture == lastPicture && Date().timeIntervalSince(songSince) < 1.8 { return }
        sentPicture = picture
        let message: [String: Any] = ["cover": ["app": app, "title": title, "artist": artist, "data": picture.filter { !$0.isWhitespace }]]
        coverMessage = message
        send(message)
    }

    func control(_ command: String, title: String, ms: Double) {
        work.async { [self] in
            guard facts["title"] as? String == title else { return } // The song changed in the meantime.
            let codes = ["toggle": "2", "next": "4", "previous": "5"]
            if command == "seek" { try? adapter(["seek", String(Int(ms * 1000))]).run() }
            else if let code = codes[command] { try? adapter(["send", code]).run() }
        }
    }
}

final class App: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate {
    private let dark = NSColor(srgbRed: 0x23 / 255, green: 0x04 / 255, blue: 0x0f / 255, alpha: 1) // Like the page before it knows the song.
    private let home = URL(string: "lyrics://app/")!
    private var window: NSWindow!
    private var view: WKWebView!
    private var reader: MediaReader!
    private var updater: Updater!
    private var normal: NSRect?

    func applicationDidFinishLaunching(_ notification: Notification) {
        let settings = WKWebViewConfiguration()
        settings.setURLSchemeHandler(PackedFiles(), forURLScheme: "lyrics")
        settings.userContentController.add(self, name: "host")
        view = WKWebView(frame: .zero, configuration: settings)
        view.navigationDelegate = self
        view.underPageBackgroundColor = dark
        view.setValue(false, forKey: "drawsBackground") // No white flash before the page is there.

        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: 680), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "Lyrics"
        window.appearance = NSAppearance(named: .darkAqua)
        window.titlebarAppearsTransparent = true
        window.backgroundColor = dark
        window.contentMinSize = NSSize(width: 260, height: 200)
        window.isReleasedWhenClosed = false
        window.contentView = view
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        reader = MediaReader { [weak self] message in self?.tell(message) }
        reader.start()
        updater = Updater(send: { [weak self] message in self?.tell(message) }, reload: { [weak self] in self?.view.reload() })
        updater.start()
        view.load(URLRequest(url: home))
    }

    /// Something for the page to hear, from any thread.
    private func tell(_ message: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: message), let text = String(data: data, encoding: .utf8) else { return }
        DispatchQueue.main.async { self.view.evaluateJavaScript("window.hear?.(\(text))", completionHandler: nil) }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.protocol == home.scheme,
              let order = message.body as? [String: Any], let command = order["command"] as? String else { return }
        switch command {
        case "ready": reader.again(); updater.again()
        case "update": updater.now()
        case "float": float(order["on"] as? Bool ?? false)
        case "colour": // The title bar is see-through, so this is what it looks like.
            guard let rgb = (order["rgb"] as? [NSNumber])?.map({ CGFloat($0.doubleValue) / 255 }), rgb.count == 3 else { return }
            window.backgroundColor = NSColor(srgbRed: rgb[0], green: rgb[1], blue: rgb[2], alpha: 1)
        default: reader.control(command, title: order["title"] as? String ?? "", ms: (order["ms"] as? NSNumber)?.doubleValue ?? 0)
        }
    }

    /// Shrink to a small window that stays on top, or go back.
    private func float(_ on: Bool) {
        if on {
            if window.styleMask.contains(.fullScreen) { window.toggleFullScreen(nil) }
            normal = window.frame
            let size = window.frameRect(forContentRect: NSRect(x: 0, y: 0, width: 380, height: 320)).size
            let screen = (window.screen ?? NSScreen.main)?.visibleFrame ?? .zero
            window.setFrame(NSRect(x: screen.maxX - size.width - 16, y: screen.minY + 16, width: size.width, height: size.height), display: true, animate: true)
        } else if let normal {
            window.setFrame(normal, display: true, animate: true)
        }
        window.level = on ? .floating : .normal
        window.collectionBehavior = on ? [.canJoinAllSpaces, .fullScreenAuxiliary] : []
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(action.request.url?.scheme == home.scheme ? .allow : .cancel)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.load(URLRequest(url: home)) }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) { reader.stop() }
}

func makeMenu() -> NSMenu {
    let bar = NSMenu()
    func add(_ title: String, _ items: [NSMenuItem]) {
        let menu = NSMenu(title: title)
        items.forEach(menu.addItem)
        let holder = NSMenuItem()
        holder.submenu = menu
        bar.addItem(holder)
    }
    add("Lyrics", [
        NSMenuItem(title: "About Lyrics", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: ""),
        .separator(),
        NSMenuItem(title: "Hide Lyrics", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h"),
        NSMenuItem(title: "Quit Lyrics", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"),
    ])
    add("Edit", [NSMenuItem(title: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")])
    add("Window", [
        NSMenuItem(title: "Minimise", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m"),
        NSMenuItem(title: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w"),
    ])
    return bar
}

let app = NSApplication.shared
let delegate = App()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.mainMenu = makeMenu()
app.run()
