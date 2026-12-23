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
        case .systemMedium: AppGrid.medium.padding(8)
        case .systemExtraLarge: AppGrid.extraLarge.padding(16)
        default: AppGrid.large.padding(16)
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
        .contentMarginsDisabled()
        .supportedFamilies([.systemMedium, .systemLarge, .systemExtraLarge])
    }
}
