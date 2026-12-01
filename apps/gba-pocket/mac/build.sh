#!/bin/bash
set -euo pipefail

MAC_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
APP_ROOT=$(dirname -- "$MAC_DIR")
OUTPUT_DIR=${1:-"$APP_ROOT/build/macos"}
APP_NAME='掌上匣.app'
TARGET_ARCH=$(uname -m)

if [[ ! -f "$APP_ROOT/dist/index.html" ]]; then
    printf '%s\n' 'Build the web app in dist/ before packaging.' >&2
    exit 1
fi

mkdir -p "$OUTPUT_DIR"
OUTPUT_DIR=$(CDPATH= cd -- "$OUTPUT_DIR" && pwd)
STAGING_DIR=$(mktemp -d "$OUTPUT_DIR/.gba-pocket.XXXXXXXX")
FINAL_APP="$OUTPUT_DIR/$APP_NAME"
PREVIOUS_APP="$STAGING_DIR/previous.app"

cleanup() {
    if [[ -e "$PREVIOUS_APP" ]]; then
        if [[ ! -e "$FINAL_APP" ]] && mv -- "$PREVIOUS_APP" "$FINAL_APP"; then
            rm -rf -- "$STAGING_DIR"
        else
            printf 'Previous build retained at %s\n' "$PREVIOUS_APP" >&2
        fi
    else
        rm -rf -- "$STAGING_DIR"
    fi
}
trap cleanup EXIT

APP="$STAGING_DIR/$APP_NAME"
CONTENTS="$APP/Contents"
mkdir -p "$CONTENTS/MacOS" "$CONTENTS/Resources/site" "$STAGING_DIR/AppIcon.iconset"
cp "$MAC_DIR/Info.plist" "$CONTENTS/Info.plist"
/usr/bin/ditto --norsrc "$APP_ROOT/dist" "$CONTENTS/Resources/site"

xcrun --sdk macosx swiftc -O -target "$TARGET_ARCH-apple-macos13.0" \
    "$MAC_DIR/main.swift" "$MAC_DIR/LocalSiteServer.swift" -o "$CONTENTS/MacOS/GBAPocket"
xcrun --sdk macosx swift "$MAC_DIR/DrawIcon.swift" "$STAGING_DIR/AppIcon.iconset"
/usr/bin/iconutil -c icns "$STAGING_DIR/AppIcon.iconset" -o "$CONTENTS/Resources/AppIcon.icns"
/usr/bin/xattr -cr "$APP"
/usr/bin/codesign --force --sign "${GBA_POCKET_CODE_SIGN_IDENTITY:--}" "$APP"
/usr/bin/codesign --verify --strict "$APP"

if [[ -e "$FINAL_APP" ]]; then
    EXISTING_ID=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$FINAL_APP/Contents/Info.plist" 2>/dev/null || true)
    if [[ "$EXISTING_ID" != 'com.zcjingbb.gbapocket' ]]; then
        printf 'Refusing to overwrite a different app: %s\n' "$FINAL_APP" >&2
        exit 1
    fi
    mv -- "$FINAL_APP" "$PREVIOUS_APP"
fi
mv -- "$APP" "$FINAL_APP"
if ! /usr/bin/xattr -cr "$FINAL_APP" || ! /usr/bin/codesign --verify --strict "$FINAL_APP"; then
    mv -- "$FINAL_APP" "$STAGING_DIR/failed.app"
    exit 1
fi
if [[ -e "$PREVIOUS_APP" ]]; then rm -rf -- "$PREVIOUS_APP"; fi
printf '%s\n' "$FINAL_APP"
