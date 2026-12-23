import AppKit
import SwiftUI
import WidgetKit

/// Every app as an icon that links to its website.
struct AppGrid: View {
    let columns: Int
    let iconSize: CGFloat
    var showsNames = true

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

    private func tile(_ app: PromptuaryApp) -> some View {
        Link(destination: app.link) {
            VStack(spacing: 4) {
                AppIcon(id: app.id)
                    .frame(width: iconSize, height: iconSize)
                if showsNames {
                    Text(app.name)
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Open \(app.name)")
    }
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
