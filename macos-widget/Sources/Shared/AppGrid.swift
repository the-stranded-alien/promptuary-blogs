import AppKit
import SwiftUI
import WidgetKit

/// Every app as an icon with its name, linking to its website.
struct AppGrid: View {
    let columns: Int
    let iconSize: CGFloat
    var nameSize: CGFloat = 11
    var nameLines = 1

    private var rows: [[PromptuaryApp]] {
        let all = PromptuaryApp.all
        return stride(from: 0, to: all.count, by: columns).map {
            Array(all[$0..<min($0 + columns, all.count)])
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            ForEach(rows.indices, id: \.self) { row in
                HStack(spacing: 0) {
                    ForEach(rows[row]) { app in
                        tile(app)
                    }
                    // Keeps a short last row aligned with the columns above it.
                    ForEach(rows[row].count..<max(columns, rows[row].count), id: \.self) { _ in
                        Color.clear
                    }
                }
            }
        }
    }

    private func lines(of name: String) -> [String] {
        nameLines > 1 && name.count > 10 ? name.split(separator: " ").map(String.init) : [name]
    }

    private func tile(_ app: PromptuaryApp) -> some View {
        Link(destination: app.link) {
            VStack(spacing: nameLines > 1 ? 2 : 4) {
                AppIcon(id: app.id)
                    .frame(width: iconSize, height: iconSize)
                VStack(spacing: 0) {
                    // Each line shrinks on its own: one wrapped text is cut short instead.
                    ForEach(lines(of: app.name), id: \.self) { line in
                        Text(line)
                            .font(.system(size: nameSize, weight: .medium))
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                            .minimumScaleFactor(0.75)
                    }
                }
                .frame(height: nameSize * 1.3 * CGFloat(nameLines), alignment: .top)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Open \(app.name)")
    }
}

extension AppGrid {
    /// Medium is short on width, so names are smaller and "AI Frameworks" takes two lines.
    static let medium = AppGrid(columns: 7, iconSize: 36, nameSize: 8.5, nameLines: 2)
    static let large = AppGrid(columns: 4, iconSize: 50)
    static let extraLarge = AppGrid(columns: 7, iconSize: 72)
}

private struct AppIcon: View {
    let id: String

    var body: some View {
        if let url = Bundle.main.url(forResource: id, withExtension: "png", subdirectory: "icons"),
           let image = NSImage(contentsOf: url) {
            let icon = Image(nsImage: image).resizable()
            if #available(macOS 15.0, *) {
                // Without this, a tinted or clear desktop flattens each icon to a plain hexagon.
                icon.widgetAccentedRenderingMode(.fullColor).scaledToFit()
            } else {
                icon.scaledToFit()
            }
        }
    }
}
