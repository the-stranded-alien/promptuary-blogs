import AppKit
import SwiftUI

// Draws the widget's grid at each size, so a build can be checked without a desktop.
// Usage: preview <output folder>, run from inside the app bundle so it finds the icons.
@MainActor func draw(_ name: String, _ size: CGSize, _ scheme: ColorScheme, _ grid: AppGrid, padding: CGFloat = 16) {
    let view = grid
        .padding(padding)
        .frame(width: size.width, height: size.height)
        .background(scheme == .dark ? Color(white: 0.12) : .white)
        .environment(\.colorScheme, scheme)
    // Not ImageRenderer: it needs a GPU, which build machines may not have.
    let host = NSHostingView(rootView: view)
    host.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
    host.frame = CGRect(origin: .zero, size: size)
    let window = NSWindow(contentRect: host.frame, styleMask: .borderless, backing: .buffered, defer: false)
    window.contentView = host
    host.layoutSubtreeIfNeeded()
    RunLoop.main.run(until: .now + 0.5)
    guard let bitmap = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: Int(size.width) * 2, pixelsHigh: Int(size.height) * 2,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)
    else { fatalError("Could not draw \(name)") }
    bitmap.size = size
    host.cacheDisplay(in: host.bounds, to: bitmap)
    guard let png = bitmap.representation(using: .png, properties: [:]) else { fatalError("Could not save \(name)") }
    try! png.write(to: URL(fileURLWithPath: CommandLine.arguments[1]).appending(path: "\(name).png"))
}

_ = NSApplication.shared
MainActor.assumeIsolated {
    for (label, scheme) in [("light", ColorScheme.light), ("dark", .dark)] {
        draw("medium-\(label)", CGSize(width: 329, height: 155), scheme, .medium, padding: 8)
        draw("large-\(label)", CGSize(width: 329, height: 345), scheme, .large)
        draw("extra-large-\(label)", CGSize(width: 690, height: 318), scheme, .extraLarge)
    }
}
