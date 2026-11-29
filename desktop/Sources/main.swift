import AppKit
import WebKit
import Carbon.HIToolbox
import CoreLocation
import UserNotifications

/**
 * DeepSeeker for macOS.
 *
 * A menu-bar app with one floating panel. Option-Space opens it anywhere,
 * over whatever you are doing, and it stays on top while you read the answer.
 *
 * The UI is the web app in quick mode (?quick=1), so there is one interface to
 * maintain and the Mac and the phone stay in step.
 */

private let appURL = URL(string: "https://deepseeker-sync.rochak10.workers.dev/app/?quick=1")!
/// A hash of the page. The panel is a webview that can sit in memory for days,
/// so it asks whether the interface changed and reloads itself if it did.
/// /app stamps its build into the application-version meta tag.
private let versionURL = URL(string: "https://deepseeker-sync.rochak10.workers.dev/app/")!
private let hotKeySignature: OSType = 0x44534B52 // 'DSKR'

/// Option-Space is taken by Spotlight on many Macs, so the shortcut is a
/// choice rather than a constant. The selection persists in UserDefaults.
struct HotKeyChoice {
    let title: String
    let keyCode: UInt32
    let modifiers: UInt32
}

let hotKeyChoices: [HotKeyChoice] = [
    HotKeyChoice(title: "⌃⌥S", keyCode: UInt32(kVK_ANSI_S), modifiers: UInt32(controlKey | optionKey)),
    HotKeyChoice(title: "⌃⌥D", keyCode: UInt32(kVK_ANSI_D), modifiers: UInt32(controlKey | optionKey)),
    HotKeyChoice(title: "⌥⌘K", keyCode: UInt32(kVK_ANSI_K), modifiers: UInt32(cmdKey | optionKey)),
    HotKeyChoice(title: "⌃⌥⌘Space", keyCode: UInt32(kVK_Space), modifiers: UInt32(controlKey | cmdKey | optionKey)),
]

/// Receives the web app's view changes, so swipe-back can be limited to a chat.
final class ScriptBridge: NSObject, WKScriptMessageHandler {
    weak var delegate: AppDelegate?

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        if let command = message.body as? [String: Any] {
            switch command["type"] as? String {
            case "location":
                delegate?.handleLocationRequest()
            case "done":
                let title = command["title"] as? String ?? "DeepSeeker"
                let preview = command["preview"] as? String ?? ""
                delegate?.notifyAnswerReady(title: title, preview: preview)
            case "watch":
                let title = command["title"] as? String ?? "DeepSeeker"
                let body = command["body"] as? String ?? ""
                let at = (command["at"] as? Double ?? 0) / 1000
                delegate?.notifyWatchFired(title: title, body: body, at: Date(timeIntervalSince1970: at))
            case "update":
                delegate?.applyUpdateNow()
            case "drag":
                // A WKWebView swallows mouse events, so the window cannot be
                // dragged by its background. The page asks us to start the drag
                // from its header instead, and AppKit does the rest.
                delegate?.beginWindowDrag()
            case "theme":
                if let theme = command["theme"] as? String {
                    delegate?.themeDidChange(to: theme)
                }
            case "readFile":
                if let path = command["path"] as? String {
                    delegate?.readFile(at: path)
                }
            case "hide":
                delegate?.hidePanel()
            case "float":
                if let value = command["value"] as? Bool {
                    delegate?.setFloating(value)
                }
            case "busy":
                if let value = command["busy"] as? Bool {
                    delegate?.setBusy(value)
                }
            case "copy":
                let html = command["html"] as? String ?? ""
                let text = command["text"] as? String ?? ""
                delegate?.writeClipboard(html: html, text: text)
            default:
                break
            }
            return
        }
        if let view = message.body as? String {
            delegate?.viewDidChange(to: view)
        }
    }
}

/// A panel that can take the keyboard without behaving like a document window.
final class FloatingPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    /// Escape belongs to the page (the conversation list, dialogs). AppKit's
    /// default for an unhandled Escape is to close the window — which yanked
    /// the panel away the moment the list opened.
    override func cancelOperation(_ sender: Any?) {}

    /// The panel is non-activating so it never steals focus from a call. When
    /// the user clicks into it, though, the app must become active: WebKit
    /// suspends a background WebContent process, and a suspended page cannot
    /// paint an answer that is already on its way.
    override func mouseDown(with event: NSEvent) {
        NSApp.activate(ignoringOtherApps: true)
        super.mouseDown(with: event)
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, CLLocationManagerDelegate {
    static let shared = AppDelegate()

    private var panel: FloatingPanel!
    private var webView: WKWebView!
    private var statusItem: NSStatusItem!
    private var hotKeyRef: EventHotKeyRef?
    private var bridge: ScriptBridge?
    private var currentView = "list"
    /// Keeps App Nap from suspending the panel while it is open. Held for the
    /// lifetime of the visible panel, released when it hides.
    private var panelActivity: NSObjectProtocol?
    /// The served version waiting to be applied by the update row.
    private var pendingVersion: String?
    /// Float on Top's item in the original Window menu; kept so its
    /// checkmark follows any toggle path.
    private var floatMenuItem: NSMenuItem?
    /// Float on Top's menu item, kept so its checkmark follows any toggle path.
    /// Releases the assertion if an answer never reports back (crash, quit).
    private var busyRelease: DispatchWorkItem?
    private var hasShownPanel = false
    private var reloadAttempts = 0
    private var reloadTimer: Timer?
    /// Persisted, so quitting and reopening still counts as "reopening".
    private var hiddenAt: Date? {
        get { UserDefaults.standard.object(forKey: "hiddenAt") as? Date }
        set {
            if let newValue {
                UserDefaults.standard.set(newValue, forKey: "hiddenAt")
            } else {
                UserDefaults.standard.removeObject(forKey: "hiddenAt")
            }
        }
    }
    /// Reopening within this window resumes the chat that was open; after it,
    /// the shortcut starts a fresh one.
    private let resumeWindow: TimeInterval = 60 * 60
    private let locationManager = CLLocationManager()
    private var shortcutMenu: NSMenu?
    private var selectedShortcut: Int {
        get {
            // The user's own choice: ⌥⌘K is the default until the menu is used.
            if UserDefaults.standard.object(forKey: "shortcutIndex") == nil {
                return hotKeyChoices.firstIndex(where: { $0.title == "⌥⌘K" }) ?? 0
            }
            return UserDefaults.standard.integer(forKey: "shortcutIndex")
        }
        set { UserDefaults.standard.set(newValue, forKey: "shortcutIndex") }
    }

    private var showDockIcon: Bool {
        // Visible by default: an app with no dock icon AND a crowded menu bar
        // is invisible — the user could not tell it was running at all.
        get {
            if UserDefaults.standard.object(forKey: "showDockIcon") == nil {
                return true
            }
            return UserDefaults.standard.bool(forKey: "showDockIcon")
        }
        set { UserDefaults.standard.set(newValue, forKey: "showDockIcon") }
    }

    /// Off at every launch and never persisted: a remembered "always on top"
    /// turned a one-off choice into the default for every later conversation,
    /// and the panel then looked like it floated when the user had not asked
    /// for it. Session-only, so "off" means off.
    private var floatOnTop = false
    /// The UserDefaults key older builds wrote. Cleared once at launch so a
    /// leftover `true` cannot resurrect the old behaviour.
    private static let legacyFloatKey = "floatOnTop"

    func setFloating(_ value: Bool) {
        if value && !floatOnTop {
            // Remember the normal window exactly as it is before shrinking.
            saveNormalFrame()
        }
        floatOnTop = value
        applyFloatingState()
        if value {
            applyFloatingLayout()
        }
        // Turning float off used to restore the large frame and reopen the
        // sidebar, so the button could never mean "stop floating, stay small".
        // Now it changes the window level only: the size is the user's, and
        // Window ▸ Restore Window Size brings the large frame back deliberately.
    }

    /// Undo the compact size: the large frame the panel had before it floated.
    @objc private func restoreWindowSize() {
        restoreNormalFrame()
        showSiderAfterFloat()
    }

    /// One place applies the floating state, so the three things a user can
    /// observe always agree: the window level, whether the panel follows you
    /// across Spaces, and the state the page's pin shows.
    private func applyFloatingState() {
        panel?.level = floatOnTop ? .floating : .normal
        // Level alone is not "floating": at .normal the panel still joined
        // every Space, which is exactly what made it look pinned on top while
        // the pin read "off". Off now stays on the Space it was opened in.
        // Off means the window belongs to the Space it was opened in and goes
        // behind other apps, like any window. On means every Space, above them.
        panel?.collectionBehavior = floatOnTop
            ? [.canJoinAllSpaces, .fullScreenAuxiliary]
            : [.fullScreenAuxiliary]
        floatMenuItem?.state = floatOnTop ? .on : .off
        webView?.evaluateJavaScript(
            "window.__dsFloat = \(floatOnTop); window.dispatchEvent(new Event('ds:float'));",
            completionHandler: nil
        )
    }

    @objc private func toggleFloatingFromMenu(_ sender: NSMenuItem) {
        setFloating(!floatOnTop)
    }

    private func applyWindowLevel() {
        applyFloatingState()
    }

    /// The page hands over finished markup and this writes the pasteboard
    /// itself. WebKit would otherwise add the app's computed font size and
    /// colours, which is why a paste into Gmail arrived larger than the mail
    /// around it.
    func writeClipboard(html: String, text: String) {
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        pasteboard.declareTypes([.html, .string], owner: nil)
        if !html.isEmpty { pasteboard.setString(html, forType: .html) }
        pasteboard.setString(text, forType: .string)
    }

    /// Atomic per-step flags: proves how far launch actually gets.
    static func step(_ name: String) {
        FileManager.default.createFile(atPath: "/tmp/ds-step-\(name)", contents: nil)
    }

    /// Unbuffered diagnostics: os_log buffers hide the truth when a process
    /// idles in the run loop.
    static func debugLog(_ message: String) {
        let line = "\(Date().timeIntervalSince1970) \(message)\n"
        if let data = line.data(using: .utf8) {
            let path = "/tmp/ds-debug.log"
            if let handle = FileHandle(forWritingAtPath: path) {
                handle.seekToEndOfFile()
                handle.write(data)
                try? handle.close()
            } else {
                FileManager.default.createFile(atPath: path, contents: data)
            }
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        buildMainMenu()
        buildPanel()
        buildStatusItem()
        registerHotKey()
        installSwipeBack()
        locationManager.delegate = self

        // The panel can stay open for days: look for a newer interface at
        // launch and every ten minutes, not only when it is shown. A stale
        // panel is how it sat on an old build while the web app moved on.
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in
            self?.checkForUpdate()
        }
        Timer.scheduledTimer(withTimeInterval: 600, repeats: true) { [weak self] _ in
            self?.checkForUpdate()
        }

        // Clear the old persisted choice so an existing install comes back as
        // an ordinary window too.
        UserDefaults.standard.removeObject(forKey: "floatWindow")
        // Float on Top is session-only now; a stored `true` from an older build
        // would contradict the pin the moment the panel opens.
        UserDefaults.standard.removeObject(forKey: Self.legacyFloatKey)

        let center = UNUserNotificationCenter.current()
        center.requestAuthorization(options: [.alert, .sound]) { _, _ in }
        locationManager.desiredAccuracy = kCLLocationAccuracyKilometer

        // Launching the app must open the panel: it has no Dock icon, so a
        // silent launch would look like nothing happened. It waits for the
        // first paint, though — ordering an empty window front is the flash
        // people see when the page has not rendered yet. The delay is a
        // fallback for a slow or offline start.
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) {
            self.showPanelOnce()
        }
    }

    /// `~/.config/deepseeker/token` holds the same sync token the phone uses.
    private static func readToken() -> String? {
        let path = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".config/deepseeker/token")
        guard let raw = try? String(contentsOf: path, encoding: .utf8) else { return nil }
        let token = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !token.isEmpty else { return nil }
        return token.replacingOccurrences(of: "\"", with: "")
    }

    func windowDidMove(_ notification: Notification) {
        saveNormalFrame()
    }

    func windowDidResize(_ notification: Notification) {
        saveNormalFrame()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showPanel()
        return true
    }

    /// Right-clicking the Dock icon offers the same commands as the menu bar.
    func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
        let menu = NSMenu()

        let compose = NSMenuItem(title: "New Chat", action: #selector(openComposer), keyEquivalent: "n")
        compose.keyEquivalentModifierMask = [.command]
        compose.target = self
        menu.addItem(compose)

        let history = NSMenuItem(title: "Conversation List", action: #selector(openConversationList), keyEquivalent: "")
        history.target = self
        menu.addItem(history)

        let settings = NSMenuItem(title: "Settings…", action: #selector(openSettings), keyEquivalent: "")
        settings.target = self
        menu.addItem(settings)
        Self.dropMenuImage(settings)

        let dockItem = NSMenuItem(title: "Show Dock Icon", action: #selector(toggleDockIcon(_:)), keyEquivalent: "")
        dockItem.target = self
        dockItem.state = showDockIcon ? .on : .off
        menu.addItem(dockItem)

        let shortcut = NSMenuItem(title: "Shortcut", action: nil, keyEquivalent: "")
        shortcut.submenu = buildShortcutMenu()
        menu.addItem(shortcut)
        return menu
    }

    /// AppKit gives any item titled “Settings…” a gear symbol as soon as it is
    /// added to a menu, even when its image is nil, so it looked out of place in
    /// these text-only menus. A blank one-point image suppresses it, and it has
    /// to be set after the item is added.
    private static func dropMenuImage(_ item: NSMenuItem) {
        item.image = NSImage(size: NSSize(width: 1, height: 1))
    }

    /// Without a main menu, macOS never routes ⌘V into a text field, so pasting
    /// an API key silently did nothing.
    private func buildMainMenu() {
        let mainMenu = NSMenu()

        let appItem = NSMenuItem()
        let appMenu = NSMenu(title: "DeepSeeker")
        let settings = NSMenuItem(title: "Settings…", action: #selector(openSettings), keyEquivalent: ",")
        settings.target = self
        appMenu.addItem(settings)
        Self.dropMenuImage(settings)
        let reload = NSMenuItem(title: "Reload", action: #selector(reloadPage), keyEquivalent: "r")
        reload.target = self
        appMenu.addItem(reload)
        appMenu.addItem(.separator())
        let quit = NSMenuItem(title: "Quit DeepSeeker", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        quit.target = NSApp
        appMenu.addItem(quit)
        appItem.submenu = appMenu
        mainMenu.addItem(appItem)

        let editItem = NSMenuItem()
        let edit = NSMenu(title: "Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(.separator())
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = edit
        mainMenu.addItem(editItem)

        let windowItem = NSMenuItem()
        let windowMenu = NSMenu(title: "Window")
        windowMenu.addItem(withTitle: "Minimise", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windowMenu.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        // Float on top lives in version one's own Window menu, with ⌘P.
        let floatItem = windowMenu.addItem(
            withTitle: "Float on Top",
            action: #selector(toggleFloatingFromMenu(_:)),
            keyEquivalent: "p"
        )
        floatItem.target = self
        // The way back to the big window, now that float no longer does it.
        let restoreItem = windowMenu.addItem(
            withTitle: "Restore Window Size",
            action: #selector(restoreWindowSize),
            keyEquivalent: "0"
        )
        restoreItem.keyEquivalentModifierMask = [.command, .option]
        restoreItem.target = self
        windowItem.submenu = windowMenu
        mainMenu.addItem(windowItem)

        NSApp.mainMenu = mainMenu
        // The menu item exists now: sync its checkmark with the real state.
        applyFloatingState()
    }

    // MARK: - Panel

    /// A link to a file the app built is a download, and a link that asks for a
    /// new window has nowhere to go: without this both clicks did nothing at
    /// all, which is what a "Download …docx" link looked like.
    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow)
            return
        }

        if url.path.hasPrefix("/media/") || navigationAction.shouldPerformDownload {
            saveDownload(url)
            decisionHandler(.cancel)
            return
        }

        if navigationAction.targetFrame == nil {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }

        decisionHandler(.allow)
    }

    /// WebKit has no download UI of its own here, so the file is fetched and put
    /// in Downloads, then shown in Finder.
    private func saveDownload(_ url: URL) {
        setPageStatus("Downloading…")
        URLSession.shared.downloadTask(with: url) { [weak self] temporary, response, error in
            guard let self else { return }
            guard let temporary, error == nil else {
                DispatchQueue.main.async { self.setPageStatus("Download failed") }
                return
            }
            let suggested = response?.suggestedFilename ?? ""
            let name = suggested.isEmpty ? url.lastPathComponent : suggested
            let folder = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
                ?? FileManager.default.homeDirectoryForCurrentUser
            let destination = folder.appendingPathComponent(name)
            do {
                if FileManager.default.fileExists(atPath: destination.path) {
                    try FileManager.default.removeItem(at: destination)
                }
                try FileManager.default.moveItem(at: temporary, to: destination)
            } catch {
                DispatchQueue.main.async { self.setPageStatus("Could not save the file") }
                return
            }
            DispatchQueue.main.async {
                self.setPageStatus("Saved to Downloads")
                NSWorkspace.shared.activateFileViewerSelecting([destination])
            }
        }.resume()
    }

    private func setPageStatus(_ text: String) {        let quoted = Self.jsString(text)
        webView?.evaluateJavaScript(
            "if (typeof setStatus === 'function') { setStatus(\(quoted)); setTimeout(() => setStatus(''), 2600); }",
            completionHandler: nil
        )
    }

    /// The window title follows the page, so a glance at the window list (or
    /// Mission Control) says whether the app actually loaded.
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        let title = webView.title?.isEmpty == false ? webView.title! : "DeepSeeker"
        panel.title = "DeepSeeker · \(title)"
        reloadAttempts = 0
        reloadTimer?.invalidate()
        reloadTimer = nil
        // Show the panel as soon as there is something to look at.
        showPanelOnce()
    }

    /// The first show happens once, from whichever comes first: the page
    /// finishing its load, or the launch fallback timer.
    private func showPanelOnce() {
        guard !hasShownPanel else { return }
        hasShownPanel = true
        // The page restores the conversation that was open (it keeps it for an
        // hour), so the launch must not call newChat first — that was the
        // flash of the old chat followed by an empty one.
        presentPanel()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        panel.title = "DeepSeeker · offline"
        scheduleReload()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        panel.title = "DeepSeeker · offline"
        scheduleReload()
    }

    /// WebKit kills a web process that runs out of memory or trips a bug, and
    /// the panel then stays blank for as long as the app is open. Reloading is
    /// the whole recovery, and it should not need the user to relaunch.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        NSLog("DeepSeeker: web process terminated, reloading")
        webView.reload()
    }

    /// A refused connection is usually a moment, not a state: try again a few
    /// times with a growing gap instead of leaving WebKit's error page on
    /// screen until the app is restarted.
    private func scheduleReload() {
        guard reloadAttempts < 5 else { return }
        reloadAttempts += 1
        reloadTimer?.invalidate()
        let delay = min(8.0, pow(2.0, Double(reloadAttempts - 1)))
        NSLog("DeepSeeker: load failed, retrying in %.0fs (attempt %d)", delay, reloadAttempts)
        reloadTimer = Timer.scheduledTimer(withTimeInterval: delay, repeats: false) { [weak self] _ in
            guard let self, self.panel.isVisible else { return }
            self.webView.reload()
        }
    }


    private func buildPanel() {
        // A 560pt column reads as a phone with a desktop font; the wider
        // default gives a measure closer to a desktop chat, which is the thing
        // that actually made the other app look calm.
        let frame = NSRect(x: 0, y: 0, width: 720, height: 680)

        panel = FloatingPanel(
            contentRect: frame,
            styleMask: [.titled, .nonactivatingPanel, .resizable, .closable],
            backing: .buffered,
            defer: false
        )
        panel.title = "DeepSeeker"
        panel.titleVisibility = .hidden
        panel.titlebarAppearsTransparent = true
        // The page's own header is the chrome; a separate title bar repeated the
        // product name and wasted 28 points above every screen.
        panel.styleMask.insert(.fullSizeContentView)
        // The page header replaced the title bar, which was the drag surface.
        // With no title bar there is nothing to grab, so the window is made
        // draggable by its background — drag anywhere that is not a button.
        panel.isMovableByWindowBackground = true
        panel.isMovableByWindowBackground = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.backgroundColor = NSColor(calibratedWhite: 0.03, alpha: 1)
        applyWindowLevel()

        // The coloured traffic lights sat on top of the page's own header and
        // stole the top-left corner. The page is the chrome; the window does
        // not need buttons — ⌥⌘K, the menu, and the Dock close it.
        for button in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
            panel.standardWindowButton(button)?.isHidden = true
        }

        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()

        let bridge = ScriptBridge()
        bridge.delegate = self
        self.bridge = bridge
        configuration.userContentController.add(bridge, name: "deepseeker")

        // The webview has its own storage, so the phone's token is not there.
        // One file supplies it once and the app opens on your history.
        if let token = Self.readToken() {
            let script = WKUserScript(
                source: "try{localStorage.setItem('ds.token', \"\(token)\");}catch(e){}",
                injectionTime: .atDocumentStart,
                forMainFrameOnly: true
            )
            configuration.userContentController.addUserScript(script)
        }
        // The header's pin reads this on first paint, so it shows the state the
        // window actually has rather than a guess.
        let floatState = floatOnTop ? "true" : "false"
        let floatScript = WKUserScript(
            source: "window.__dsFloat = \(floatState);",
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        configuration.userContentController.addUserScript(floatScript)
        webView = WKWebView(frame: frame, configuration: configuration)
        webView.autoresizingMask = [.width, .height]
        webView.setValue(false, forKey: "drawsBackground")
        // Enabled only while a conversation is open; on the list a horizontal
        // swipe belongs to the row actions, not to history.
        webView.allowsBackForwardNavigationGestures = false
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.load(URLRequest(url: appURL))
        panel.contentView = webView

        if let saved = savedNormalFrame {
            panel.setFrame(saved, display: false)
        } else {
            applyDefaultFrame()
        }
        panel.delegate = self
    }

    /// The normal panel keeps whatever frame the user last had. Nothing about
    /// the shortcut changes its size or position.
    private var savedNormalFrame: NSRect? {
        get {
            guard let value = UserDefaults.standard.string(forKey: "normalPanelFrame") else { return nil }
            let rect = NSRectFromString(value)
            return rect.width > 200 && rect.height > 200 ? rect : nil
        }
        set {
            if let newValue {
                UserDefaults.standard.set(NSStringFromRect(newValue), forKey: "normalPanelFrame")
            } else {
                UserDefaults.standard.removeObject(forKey: "normalPanelFrame")
            }
        }
    }

    /// A compact window is not the "normal" frame.
    ///
    /// Turning float off now leaves the panel small, and every resize or move
    /// in that state used to overwrite the remembered large frame. Restore
    /// Window Size then restored the small frame — which looked broken.
    private func saveNormalFrame() {
        guard panel != nil, !floatOnTop else { return }
        // Below the desktop breakpoint the app is in its phone layout: a
        // drawer, not the left sidebar. That is not the frame to remember.
        guard panel.frame.width >= 768 else { return }
        savedNormalFrame = panel.frame
    }

    /// The default: a desktop-sized window, centred, so the sidebar has room.
    ///
    /// It used to be 720 wide and parked in the top-right corner. 720 is below
    /// the app's 768 breakpoint, so the "large" window came back in its phone
    /// layout with a drawer instead of the sidebar.
    private func applyDefaultFrame() {
        guard panel != nil, let screen = panel.screen ?? NSScreen.main else { return }
        let visible = screen.visibleFrame
        let width = min(max(visible.width * 0.78, 960), 1180)
        let height = min(max(visible.height * 0.78, 640), 780)
        panel.setFrame(
            NSRect(
                x: visible.midX - width / 2,
                y: visible.midY - height / 2,
                width: width,
                height: height
            ),
            display: true
        )
    }

    private func restoreNormalFrame() {
        guard panel != nil else { return }
        // A remembered frame only counts if it can show the desktop layout and
        // is still on a screen. Otherwise the default is the honest answer.
        let visible = (panel.screen ?? NSScreen.main)?.visibleFrame ?? .zero
        if let frame = savedNormalFrame, frame.width >= 768, visible.intersects(frame) {
            panel.setFrame(frame, display: true)
        } else {
            applyDefaultFrame()
        }
    }

    /// The float button is a different mode, not a smaller version of the same
    /// window: roughly a quarter of the screen, right edge, list hidden.
    private func applyFloatingLayout() {
        guard panel != nil, let screen = panel.screen ?? NSScreen.main else { return }
        let visible = screen.visibleFrame
        // 60% wider than the original 340–400 px: the conversation was
        // cramped for anything with a card or a table in it.
        let width = min(max(visible.width * 0.384, 544), 640)
        let height = min(max(visible.height * 0.72, 500), 760)
        panel.setFrame(
            NSRect(
                x: visible.maxX - width - 24,
                y: visible.maxY - height - 48,
                width: width,
                height: height
            ),
            display: true
        )
        hideSiderForFloat()
    }

    /// The floating panel shows the conversation only; the list is reopened
    /// deliberately with the menu item.
    private func hideSiderForFloat() {
        guard currentView == "chat" else { return }
        webView?.evaluateJavaScript(
            "window.dispatchEvent(new Event('ds:collapse-sider'));",
            completionHandler: nil
        )
    }

    private func showSiderAfterFloat() {
        webView?.evaluateJavaScript(
            "window.dispatchEvent(new Event('ds:expand-sider'));",
            completionHandler: nil
        )
    }

    /// Check the deployed page's application-version. A different version is
    /// offered to the user as an update row at the bottom of the conversation
    /// list (ChatGPT-style); clicking it applies. No silent reloads.
    private func checkForUpdate() {
        Self.debugLog("update check start")
        var request = URLRequest(url: versionURL)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = 20
        URLSession.shared.dataTask(with: request) { [weak self] data, response, error in
            let status = (response as? HTTPURLResponse)?.statusCode ?? -1
            Self.debugLog("update check answered status=\(status) bytes=\(data?.count ?? 0) error=\(error.map(String.init(describing:)) ?? "none")")
            guard let self, let data,
                  let html = String(data: data, encoding: .utf8) else {
                Self.debugLog("update check: no response")
                return
            }
            // <meta content="0.2.9" name="application-version">
            let marker = "content=\""
            let nameTag = "\" name=\"application-version\""
            guard let nameRange = html.range(of: nameTag) else {
                Self.debugLog("update check: no version tag; head=\(String(html.prefix(120)))")
                return
            }
            let head = html[html.startIndex..<nameRange.lowerBound]
            guard let valueRange = head.range(of: marker, options: .backwards) else {
                Self.debugLog("update check: no content marker; head=\(String(head.suffix(80)))")
                return
            }
            let start = valueRange.upperBound
            // nameRange starts with the quote that CLOSES the content attribute
            // (the tag is `" name="application-version"`), so the value ends
            // exactly there. Searching for the quote before that point found
            // nothing and silently disabled the update offer.
            guard start < nameRange.lowerBound else { return }
            let version = String(html[start..<nameRange.lowerBound])
            guard !version.isEmpty else { return }
            let loaded = UserDefaults.standard.string(forKey: "interfaceVersion")
            Self.debugLog("update check: served=\(version) loaded=\(loaded ?? "nil") pending=\(self.pendingVersion ?? "nil")")
            DispatchQueue.main.async {
                guard version != loaded, self.pendingVersion != version else { return }
                self.pendingVersion = version
                Self.debugLog("update check: dispatching ds:update-available")
                NSLog("DeepSeeker: update available (%@ -> %@), offering it in the list", loaded ?? "-", version)
                self.webView?.evaluateJavaScript(
                    "window.dispatchEvent(new Event('ds:update-available'))",
                    completionHandler: nil
                )
            }
        }.resume()
    }

    /// The user clicked the update row: mark the version installed and reload,
    /// unless an answer is streaming — then the row simply stays and they can
    /// click again when it finishes.
    func applyUpdateNow() {
        webView?.evaluateJavaScript("typeof busy !== 'undefined' && busy === true") { [weak self] value, _ in
            guard let self, (value as? Bool) != true else {
                NSLog("DeepSeeker: update clicked while an answer is streaming; waiting")
                return
            }
            if let version = self.pendingVersion {
                UserDefaults.standard.set(version, forKey: "interfaceVersion")
            }
            NSLog("DeepSeeker: applying update, reloading the page")
            self.webView?.reload()
        }
    }

    private func showPanel(startChat: Bool = true) {
        checkForUpdate()
        // The shortcut is a composer, not a history browser: if the panel was
        // left on the list, opening it starts a fresh chat. The panel is only
        // ordered front once that chat has rendered, so the previous screen
        // never flashes in front of the user.
        let stale = hiddenAt.map { Date().timeIntervalSince($0) > resumeWindow } ?? false
        if startChat, hasShownPanel, currentView != "chat" || stale {
            webView.evaluateJavaScript("if (typeof newChat === 'function') newChat();") { [weak self] _, _ in
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) {
                    self?.presentPanel()
                }
            }
            return
        }
        presentPanel()
    }

    private func keepPanelAwake(_ awake: Bool) {
        if awake {
            guard panelActivity == nil else { return }
            panelActivity = ProcessInfo.processInfo.beginActivity(
                options: [.userInitiatedAllowingIdleSystemSleep, .latencyCritical],
                reason: "DeepSeeker panel is open"
            )
        } else if let activity = panelActivity {
            ProcessInfo.processInfo.endActivity(activity)
            panelActivity = nil
        }
    }

    /// App Nap is held off only while an answer is pending. The page reports
    /// the start and end of a turn, so an idle panel sleeps normally.
    func setBusy(_ busy: Bool) {
        keepPanelAwake(busy)
        busyRelease?.cancel()
        busyRelease = nil
        guard busy else { return }
        let release = DispatchWorkItem { [weak self] in
            self?.keepPanelAwake(false)
        }
        busyRelease = release
        DispatchQueue.main.asyncAfter(deadline: .now() + 180, execute: release)
    }

    private func presentPanel() {
        hiddenAt = nil
        // The shortcut must not resize, move or re-layout the window. Floating
        // mode is the only thing that changes the frame.
        applyFloatingState()
        NSApp.activate(ignoringOtherApps: true)
        // An ordinary window (the default) would otherwise open behind the app
        // you are already in, which looks like the shortcut did nothing.
        // A reopen event can arrive before the panel or webview exist — the
        // Dock icon is clickable during startup — so nothing is force-unwrapped.
        panel?.orderFrontRegardless()
        panel?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        webView?.evaluateJavaScript("document.getElementById('input')?.focus();", completionHandler: nil)
    }

    @objc private func openComposer() {
        showPanel(startChat: true)
    }

    @objc private func openConversationList() {
        showPanel(startChat: false)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
            self.webView.evaluateJavaScript("if (typeof showList === 'function') showList();", completionHandler: nil)
        }
    }

    func hidePanel() {
        hiddenAt = Date()
        busyRelease?.cancel()
        busyRelease = nil
        keepPanelAwake(false)
        panel.orderOut(nil)
    }

    @objc private func reloadPage() {
        reloadAttempts = 0
        webView.reload()
    }

    @objc private func openSettings() {
        showPanel(startChat: false)
        // The panel's own gear, pressed for the user.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
            self.webView.evaluateJavaScript("document.getElementById('configure')?.click();", completionHandler: nil)
        }
    }

    @objc private func togglePanel() {
        // "Visible" stays true when another app is in front, so the first press
        // used to hide an already-open panel and the second one reopened it.
        // Only hide it when it is actually the key window.
        if panel.isVisible && panel.isKeyWindow {
            hidePanel()
        } else {
            showPanel(startChat: false)
        }
    }

    /// Without this, getUserMedia is refused and the microphone button does
    /// nothing at all in the panel.
    @available(macOS 12.0, *)
    func webView(
        _ webView: WKWebView,
        requestMediaCapturePermissionFor origin: WKSecurityOrigin,
        initiatedByFrame frame: WKFrameInfo,
        type: WKMediaCaptureType,
        decisionHandler: @escaping (WKPermissionDecision) -> Void
    ) {
        decisionHandler(type == .microphone ? .grant : .prompt)
    }

    /// A WKWebView shows no file panel unless the app provides one, which is
    /// why the attach button did nothing.
    func webView(
        _ webView: WKWebView,
        runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping ([URL]?) -> Void
    ) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.canChooseFiles = true
        panel.canCreateDirectories = false
        panel.prompt = "Attach"

        // A sheet keeps the panel attached to the floating window.
        if let window = self.panel {
            panel.beginSheetModal(for: window) { response in
                completionHandler(response == .OK ? panel.urls : nil)
            }
        } else {
            panel.begin { response in
                completionHandler(response == .OK ? panel.urls : nil)
            }
        }
    }

    // MARK: - Location

    /// WKWebView's own geolocation is unreliable on macOS, so the app asks
    /// CoreLocation and hands the coordinate to the page instead.
    func beginWindowDrag() {
        // 脚本消息总是在 mouse-down 派发之后才到，那时事件已经进过 WebKit，
        // NSApp.currentEvent 也不再可靠；而「等下一次按下」的模式让拖动慢一拍
        // （只有碰巧的按法才起效）。这里就在当前光标位置合成一个 leftMouseDown
        // 交给 performDrag：这一次按下就能拖动，从标题栏任何空白处都可以。
        guard let panel else { return }
        let windowPoint = panel.convertPoint(fromScreen: NSEvent.mouseLocation)
        let event = NSEvent.mouseEvent(
            with: .leftMouseDown,
            location: windowPoint,
            modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime,
            windowNumber: panel.windowNumber,
            context: nil,
            eventNumber: 0,
            clickCount: 1,
            pressure: 1
        )
        if let event {
            panel.performDrag(with: event)
        }
    }

    func handleLocationRequest() {
        switch locationManager.authorizationStatus {
        case .notDetermined:
            locationManager.requestWhenInUseAuthorization()
        case .authorized, .authorizedAlways:
            locationManager.requestLocation()
        default:
            sendLocation(nil)
        }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        switch manager.authorizationStatus {
        case .authorized, .authorizedAlways:
            manager.requestLocation()
        case .denied, .restricted:
            sendLocation(nil)
        default:
            break
        }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        sendLocation(locations.last?.coordinate)
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        sendLocation(nil)
    }

    private func sendLocation(_ coordinate: CLLocationCoordinate2D?) {
        let script: String
        if let coordinate {
            script = "window.__dsLocation = {lat: \(coordinate.latitude), lon: \(coordinate.longitude)}; window.dispatchEvent(new Event('ds:location'));"
        } else {
            script = "window.__dsLocation = null; window.dispatchEvent(new Event('ds:location'));"
        }
        webView.evaluateJavaScript(script, completionHandler: nil)
    }

    /// Post an OS notification when a long answer finishes while the panel
    /// is not the thing the user is looking at.
    func notifyAnswerReady(title: String, preview: String) {
        guard !panel.isVisible || !panel.isKeyWindow else { return }
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = preview.isEmpty ? "Your answer is ready." : preview
        content.sound = .default
        let request = UNNotificationRequest(
            identifier: UUID().uuidString,
            content: content,
            trigger: nil
        )
        UNUserNotificationCenter.current().add(request, withCompletionHandler: nil)
    }

    /// A watch the server fired on its own. It is the one notification that can
    /// arrive with nothing happening in the panel, which is the point of it.
    /// A watch fired hours ago is still worth showing, but it must not pretend
    /// to have just happened.
    func notifyWatchFired(title: String, body: String, at when: Date) {
        let content = UNMutableNotificationContent()
        content.title = title
        let age = Date().timeIntervalSince(when)
        if when.timeIntervalSince1970 > 0, age > 300 {
            let formatter = DateFormatter()
            formatter.dateFormat = "HH:mm"
            content.body = "\(body) (\(formatter.string(from: when)))"
        } else {
            content.body = body
        }
        content.sound = .default
        let request = UNNotificationRequest(
            identifier: UUID().uuidString,
            content: content,
            trigger: nil
        )
        UNUserNotificationCenter.current().add(request, withCompletionHandler: nil)
        // A watch is worth showing even when the panel is closed behind the
        // user: bring it forward if nothing is focused.
        if !panel.isVisible {
            showPanel(startChat: false)
        }
    }

    /// Called from the page whenever the visible view changes.
    func viewDidChange(to view: String) {
        // The native history gesture is off: its slide cannot be shortened, and
        // the web app plays its own short fade instead.
        webView.allowsBackForwardNavigationGestures = false
        currentView = view
        // The window's level belongs to the pin in the chat header, not to the
        // view: switching to the list must not quietly change it.
        NSLog("DeepSeeker: view=%@ level=%d", view, panel.level.rawValue)
    }

    /// Finder puts a *path* on the pasteboard, not an image. The page cannot
    /// read local files, so it asks here and gets the bytes back as a data URL.
    func readFile(at path: String) {
        let expanded = (path as NSString).expandingTildeInPath
        guard let data = FileManager.default.contents(atPath: expanded) else {
            webView.evaluateJavaScript(
                "window.__dsFile = null; window.dispatchEvent(new Event('ds:file'));",
                completionHandler: nil
            )
            return
        }
        let name = (expanded as NSString).lastPathComponent
        let type = Self.mimeType(for: expanded)
        let dataURL = "data:\(type);base64,\(data.base64EncodedString())"
        let script = "window.__dsFile = { name: \(Self.jsString(name)), type: \(Self.jsString(type)), dataUrl: \(Self.jsString(dataURL)) }; window.dispatchEvent(new Event('ds:file'));"
        webView.evaluateJavaScript(script, completionHandler: nil)
    }

    private static func jsString(_ value: String) -> String {
        guard
            let data = try? JSONSerialization.data(withJSONObject: [value]),
            let json = String(data: data, encoding: .utf8)
        else { return "\"\"" }
        return String(json.dropFirst().dropLast())
    }

    private static func mimeType(for path: String) -> String {
        switch (path as NSString).pathExtension.lowercased() {
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "gif": return "image/gif"
        case "webp": return "image/webp"
        case "heic", "heif": return "image/heic"
        case "pdf": return "application/pdf"
        case "txt", "md", "csv", "json", "log": return "text/plain"
        case "docx": return "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        case "xlsx": return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        case "pptx": return "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        default: return "application/octet-stream"
        }
    }

    /// The page paints its own background, but the window's backing colour shows
    /// for the first frame. Matching it means no flash of the other theme.
    func themeDidChange(to theme: String) {
        if theme == "light" {
            panel.backgroundColor = NSColor(srgbRed: 244.0 / 255.0, green: 244.0 / 255.0, blue: 247.0 / 255.0, alpha: 1)
        } else {
            panel.backgroundColor = NSColor(srgbRed: 7.0 / 255.0, green: 8.0 / 255.0, blue: 12.0 / 255.0, alpha: 1)
        }
    }

    /// Back to the list is a three-finger swipe right, and nothing else.
    /// Two-finger horizontal movement is left alone so it scrolls a code block
    /// or a table instead of navigating.
    ///
    /// AppKit reports three-finger swipes as `.swipe` events, with `deltaX` of
    /// -1 for a right swipe and 1 for a left swipe. macOS only sends them when
    /// System Settings → Trackpad → More Gestures → "Swipe between pages" is
    /// set to a three-finger option; with the two-finger setting the gesture
    /// never reaches the app and the header's Back button remains the way out.
    private func installSwipeBack() {
        NSEvent.addLocalMonitorForEvents(matching: .swipe) { event in
            guard self.currentView == "chat" else { return event }
            guard event.deltaX < 0, abs(event.deltaX) > abs(event.deltaY) else { return event }
            self.webView.evaluateJavaScript(
                "if (typeof showList === 'function') showList();",
                completionHandler: nil
            )
            // Consumed: the page's own back handling, if any, must not run twice.
            return nil
        }
    }

    // MARK: - Menu bar

    private func buildStatusItem() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let button = statusItem.button {
            // Version one's menu bar item, unchanged: the template sparkle
            // symbol the user liked, with the same fallback.
            let symbol =
                NSImage(systemSymbolName: "sparkles", accessibilityDescription: "DeepSeeker")
                ?? NSImage(systemSymbolName: "magnifyingglass", accessibilityDescription: "DeepSeeker")
            if let symbol {
                symbol.isTemplate = true
                button.image = symbol
                button.imagePosition = .imageOnly
            } else {
                button.title = "DS"
                button.font = NSFont.systemFont(ofSize: 12, weight: .semibold)
            }
            statusItem.isVisible = true
            button.target = self
            button.action = #selector(statusItemClicked)
            button.sendAction(on: [.leftMouseUp, .rightMouseUp])
            button.toolTip = "DeepSeeker — \(hotKeyChoices[min(selectedShortcut, hotKeyChoices.count - 1)].title)"
        }

        let menu = NSMenu()

        let compose = NSMenuItem(title: "New Chat", action: #selector(openComposer), keyEquivalent: "")
        compose.target = self
        menu.addItem(compose)

        let history = NSMenuItem(title: "Conversation List", action: #selector(openConversationList), keyEquivalent: "")
        history.target = self
        menu.addItem(history)

        let settings = NSMenuItem(title: "Settings…", action: #selector(openSettings), keyEquivalent: "")
        settings.target = self
        menu.addItem(settings)
        Self.dropMenuImage(settings)

        let dockItem = NSMenuItem(title: "Show Dock Icon", action: #selector(toggleDockIcon(_:)), keyEquivalent: "")
        dockItem.target = self
        dockItem.state = showDockIcon ? .on : .off
        menu.addItem(dockItem)

        let shortcutItem = NSMenuItem(title: "Shortcut", action: nil, keyEquivalent: "")
        shortcutItem.submenu = buildShortcutMenu()
        menu.addItem(shortcutItem)

        menu.addItem(NSMenuItem.separator())
        let quit = NSMenuItem(title: "Quit DeepSeeker", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        quit.target = NSApp
        menu.addItem(quit)
        statusItem.menu = menu

    }

    private func buildShortcutMenu() -> NSMenu {
        let menu = NSMenu()
        for (index, choice) in hotKeyChoices.enumerated() {
            let item = NSMenuItem(title: choice.title, action: #selector(chooseShortcut(_:)), keyEquivalent: "")
            item.tag = index
            item.target = self
            item.state = index == selectedShortcut ? .on : .off
            menu.addItem(item)
        }
        shortcutMenu = menu
        return menu
    }

    @objc private func statusItemClicked() {
        let isRightClick = NSApp.currentEvent?.type == .rightMouseUp
        if isRightClick, let menu = statusItem.menu {
            statusItem.popUpMenu(menu)
        } else {
            togglePanel()
        }
    }


    @objc private func toggleDockIcon(_ sender: NSMenuItem) {
        showDockIcon = !showDockIcon
        sender.state = showDockIcon ? .on : .off
        let alert = NSAlert()
        alert.messageText = "DeepSeeker needs to restart"
        alert.informativeText = "Changing the Dock icon takes effect on the next launch."
        alert.addButton(withTitle: "Relaunch now")
        alert.addButton(withTitle: "Later")
        if alert.runModal() == .alertFirstButtonReturn {
            let url = Bundle.main.bundleURL
            let task = Process()
            task.executableURL = URL(fileURLWithPath: "/usr/bin/open")
            task.arguments = ["-n", url.path]
            try? task.run()
            NSApp.terminate(nil)
        }
    }

    @objc private func chooseShortcut(_ sender: NSMenuItem) {
        selectedShortcut = sender.tag
        for item in shortcutMenu?.items ?? [] {
            item.state = item.tag == sender.tag ? .on : .off
        }
        statusItem.button?.toolTip = "DeepSeeker — \(hotKeyChoices[sender.tag].title)"
        registerHotKey()
    }

    // MARK: - Global hotkey

    private func registerHotKey() {
        if let existing = hotKeyRef {
            UnregisterEventHotKey(existing)
            hotKeyRef = nil
        }

        let index = min(max(selectedShortcut, 0), hotKeyChoices.count - 1)
        let choice = hotKeyChoices[index]
        let hotKeyID = EventHotKeyID(signature: hotKeySignature, id: 1)
        let status = RegisterEventHotKey(
            choice.keyCode,
            choice.modifiers,
            hotKeyID,
            GetApplicationEventTarget(),
            0,
            &hotKeyRef
        )
        NSLog("DeepSeeker: shortcut %@ registered (status %d)", choice.title, status)

        var eventType = EventTypeSpec(
            eventClass: OSType(kEventClassKeyboard),
            eventKind: UInt32(kEventHotKeyPressed)
        )

        InstallEventHandler(
            GetApplicationEventTarget(),
            { _, _, _ -> OSStatus in
                DispatchQueue.main.async { AppDelegate.shared.togglePanel() }
                return noErr
            },
            1,
            &eventType,
            nil,
            nil
        )
    }

}

let app = NSApplication.shared
// Mirror showDockIcon's default: a fresh install is a regular app with a Dock
// icon. An agent app with no Dock icon and a full menu bar is invisible.
let dockIconConfigured = UserDefaults.standard.object(forKey: "showDockIcon") == nil
    ? true
    : UserDefaults.standard.bool(forKey: "showDockIcon")
app.setActivationPolicy(dockIconConfigured ? .regular : .accessory)
app.delegate = AppDelegate.shared
app.run()
