import AppKit
import SwiftUI

// Draws the widget's grid at each size, so a build can be checked without a desktop.
// Usage: preview <output folder>, run from inside the app bundle so it finds the icons.
@MainActor func draw(_ name: String, _ size: CGSize, _ scheme: ColorScheme, _ grid: AppGrid) {
    let view = grid
        .padding(16)
        .frame(width: size.width, height: size.height)
        .background(scheme == .dark ? Color(white: 0.12) : .white)
        .environment(\.colorScheme, scheme)
    let renderer = ImageRenderer(content: view)
    renderer.scale = 2
    guard let image = renderer.cgImage,
          let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
    else { fatalError("Could not draw \(name)") }
    try! png.write(to: URL(fileURLWithPath: CommandLine.arguments[1]).appending(path: "\(name).png"))
}

MainActor.assumeIsolated {
    for (label, scheme) in [("light", ColorScheme.light), ("dark", .dark)] {
        draw("medium-\(label)", CGSize(width: 329, height: 155), scheme, AppGrid(columns: 7, iconSize: 38, showsNames: false))
        draw("large-\(label)", CGSize(width: 329, height: 345), scheme, AppGrid(columns: 4, iconSize: 50))
        draw("extra-large-\(label)", CGSize(width: 690, height: 318), scheme, AppGrid(columns: 7, iconSize: 72))
    }
}
