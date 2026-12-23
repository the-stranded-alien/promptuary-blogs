# Promptuary widget for macOS

A desktop and Notification Center widget with a named icon for each Promptuary app. A click opens that website in the default browser. macOS 14 or later, Mac only.

## Install

Needs Apple's Command Line Tools (`xcode-select --install`), not Xcode.

```bash
./build.sh --install
```

Then right-click the desktop, choose **Edit Widgets**, search for **Promptuary** and drag a size out:

Every size (Medium, Large, Extra Large) shows all the icons with their names.

Keep Promptuary.app in Applications: the widget lives inside it. To uninstall, delete the app.

## Add or change an app

1. Edit the list in `Sources/Shared/Apps.swift`.
2. Put its icon at `Resources/icons/<id>.png` (256 × 256, transparent).
3. Run `./build.sh --install` again.

The layouts have room for 14 icons in Medium and Extra Large, and 16 in Large. Beyond that, change the columns at the end of `AppGrid` in `Sources/Shared/AppGrid.swift`.

## How a click works

macOS sends a widget's links to the app that owns it. The icons use `promptuary-widget://open/<id>`; the app looks the id up in its list, opens the website and quits. It is signed for the Mac that built it, so giving it to other people needs an Apple Developer ID signature and notarization.
