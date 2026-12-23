import AppKit
import SwiftUI

/// The app that carries the widget. A click on a widget icon starts it with a link: it opens the
/// website and quits, without a window or a Dock icon. Opened by hand, it shows the same icons.
final class AppDelegate: NSObject, NSApplicationDelegate {
    private var window: NSWindow?
    private var openedLink = false

    func application(_ application: NSApplication, open urls: [URL]) {
        openedLink = true
        let sites = urls.compactMap { PromptuaryApp.matching($0)?.site }
        for site in sites {
            NSLog("Opening %@", site.absoluteString)
            NSWorkspace.shared.open(site)
        }
        if window == nil {
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
                if self.window == nil { NSApp.terminate(nil) }
            }
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        // A link that started the app can arrive just after launch.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
            if !self.openedLink { self.showWindow() }
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        showWindow()
        return false
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    private func showWindow() {
        if window == nil {
            let new = NSWindow(contentViewController: NSHostingController(rootView: WelcomeView()))
            new.title = "Promptuary"
            new.styleMask = [.titled, .closable, .miniaturizable]
            new.isReleasedWhenClosed = false
            new.center()
            window = new
        }
        NSApp.setActivationPolicy(.regular)
        window?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }
}

struct WelcomeView: View {
    var body: some View {
        VStack(spacing: 16) {
            AppGrid(columns: 7, iconSize: 64)
                .frame(width: 640, height: 220)
            Text("To add the widget, right-click the desktop, choose Edit Widgets and search for Promptuary.")
                .font(.callout)
                .foregroundStyle(.secondary)
        }
        .padding(24)
    }
}

let delegate = AppDelegate()
NSApplication.shared.delegate = delegate
NSApplication.shared.run()
