import SwiftUI
import WidgetKit

struct LauncherEntry: TimelineEntry {
    let date: Date
}

/// The icons never change, so there is one entry and no refresh.
struct LauncherProvider: TimelineProvider {
    func placeholder(in context: Context) -> LauncherEntry { LauncherEntry(date: .now) }

    func getSnapshot(in context: Context, completion: @escaping (LauncherEntry) -> Void) {
        completion(LauncherEntry(date: .now))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<LauncherEntry>) -> Void) {
        completion(Timeline(entries: [LauncherEntry(date: .now)], policy: .never))
    }
}

struct LauncherView: View {
    @Environment(\.widgetFamily) private var family

    var body: some View {
        grid
            .widgetURL(PromptuaryApp.hub.link)
            .containerBackground(.background, for: .widget)
    }

    @ViewBuilder private var grid: some View {
        switch family {
        case .systemMedium: AppGrid(columns: 7, iconSize: 38, showsNames: false)
        case .systemExtraLarge: AppGrid(columns: 7, iconSize: 72)
        default: AppGrid(columns: 4, iconSize: 50)
        }
    }
}

@main
struct PromptuaryWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "PromptuaryLauncher", provider: LauncherProvider()) { _ in
            LauncherView()
        }
        .configurationDisplayName("Promptuary")
        .description("Open any Promptuary app in your browser.")
        // No small size: macOS gives a small widget a single link, not one per icon.
        .supportedFamilies([.systemMedium, .systemLarge, .systemExtraLarge])
    }
}
