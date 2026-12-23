#!/bin/bash
# Builds the Promptuary widget for macOS. Needs only Apple's Command Line Tools, not Xcode.
#   ./build.sh            build into macos-widget/build
#   ./build.sh --install  build, copy to Applications and open it
set -euo pipefail
cd "$(dirname "$0")"

[[ "$(uname)" == Darwin ]] || { echo "This builds only on a Mac." >&2; exit 1; }
xcrun --find swiftc >/dev/null 2>&1 || { echo "Install the Command Line Tools first: xcode-select --install" >&2; exit 1; }

APP="build/Promptuary.app"
EXT="$APP/Contents/PlugIns/PromptuaryWidget.appex"
rm -rf build
mkdir -p "$APP/Contents/"{MacOS,Resources} "$EXT/Contents/"{MacOS,Resources} build/tmp/AppIcon.iconset

# compile <output> <swiftc arguments...>: one binary for Apple silicon and Intel
compile() {
  local out="$1"; shift
  local arch
  for arch in arm64 x86_64; do
    xcrun --sdk macosx swiftc -O -swift-version 5 -target "$arch-apple-macos14.0" "$@" -o "build/tmp/$arch"
  done
  lipo -create build/tmp/arm64 build/tmp/x86_64 -output "$out"
}

echo "Compiling..."
compile "$APP/Contents/MacOS/Promptuary" -module-name Promptuary Sources/Shared/*.swift Sources/App/main.swift
compile "$EXT/Contents/MacOS/PromptuaryWidget" -module-name PromptuaryWidget -parse-as-library \
  -application-extension -Xlinker -e -Xlinker _NSExtensionMain Sources/Shared/*.swift Sources/Widget/*.swift

cp Resources/App-Info.plist "$APP/Contents/Info.plist"
cp Resources/Widget-Info.plist "$EXT/Contents/Info.plist"
cp -R Resources/icons "$APP/Contents/Resources/"
cp -R Resources/icons "$EXT/Contents/Resources/"

for size in 16 32 128 256 512; do
  sips -z $size $size Resources/AppIcon.png --out "build/tmp/AppIcon.iconset/icon_${size}x${size}.png" >/dev/null
  sips -z $((size * 2)) $((size * 2)) Resources/AppIcon.png --out "build/tmp/AppIcon.iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns build/tmp/AppIcon.iconset -o "$APP/Contents/Resources/AppIcon.icns"

# Signed for this Mac only ("-"). macOS ignores a widget that is not sandboxed.
codesign --force --sign - --entitlements Resources/Widget.entitlements "$EXT"
codesign --force --sign - "$APP"
codesign --verify --deep --strict "$APP"
rm -rf build/tmp
echo "Built $PWD/$APP"

if [[ "${1:-}" == --install ]]; then
  DEST=/Applications
  [[ -w "$DEST" ]] || { DEST="$HOME/Applications"; mkdir -p "$DEST"; }
  TARGET="$DEST/Promptuary.app"
  # Never replace some other app that happens to have the same name.
  if [[ -e "$TARGET" && "$(defaults read "$TARGET/Contents/Info" CFBundleIdentifier 2>/dev/null)" != in.promptuary.widget ]]; then
    echo "$TARGET is a different app. Move it away, then run this again." >&2
    exit 1
  fi
  rm -rf "$TARGET"
  # Moved, not copied, so macOS does not list the widget twice.
  mv "$APP" "$TARGET"
  open "$TARGET"
  echo "Installed $TARGET"
  echo "Now right-click the desktop, choose Edit Widgets and search for Promptuary."
fi
