#!/bin/bash
set -euo pipefail
umask 077
source "$(dirname "${BASH_SOURCE[0]}")/macos-common.sh"

require_mac
mode=${1:-release}
case "$#:$mode" in
    0:release|1:--verify-only|1:--check-signing) ;;
    *) fail '用法：bash scripts/build-macos.sh [--check-signing|--verify-only]'; exit 1 ;;
esac
if [[ "$mode" != --verify-only ]]; then
    check_identity
fi
if [[ "$mode" == --check-signing ]]; then
    printf 'Apple Development 签名身份可用，Team %s。\n' "$team_id"
    exit 0
fi
read_version
xcrun xcodebuild -version
[[ -s "$project/app/index.html" && -s "$project/branding/$executable.icns" &&
   -s "$project/branding/AppIcon-128.png" ]] || fail '缺少共享界面或应用图标。'

work=$(mktemp -d "${TMPDIR:-/private/tmp}/gaojiayao-build.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
app="$work/Build.noindex/$app_name.app"
resources="$app/Contents/Resources"
mkdir -p "$app/Contents/MacOS" "$resources" "$work/cache"
sdk=$(xcrun --sdk macosx --show-sdk-path)
swift_flags=(-swift-version 5 -O -parse-as-library -target arm64-apple-macos14.0 -sdk "$sdk" -module-cache-path "$work/cache")
ai_sources=("$project/macos/RecipeAI.swift" "$project/macos/PublicSource.swift")
ai_frameworks=(-framework Security -framework CryptoKit -framework CFNetwork)
sources=("$project/macos/GaoJiaYao.swift" "$project/macos/LibraryStore.swift" "${ai_sources[@]}")
if [[ "$mode" == --verify-only ]]; then
    swift_flags+=(-D GAO_MAC_VERIFY)
    sources+=("$project/macos/NativeSmoke.swift")
fi
xcrun --sdk macosx swiftc "${swift_flags[@]}" \
    "${sources[@]}" \
    -framework AppKit -framework WebKit "${ai_frameworks[@]}" -o "$app/Contents/MacOS/$executable"
ditto "$project/app" "$resources/app"
cp "$project/branding/$executable.icns" "$resources/"
cp "$project/branding/AppIcon-128.png" "$resources/app/icon.png"
info="$app/Contents/Info.plist"
cp "$project/macos/Info.plist" "$info"
plutil -insert CFBundleShortVersionString -string "$version" "$info"
plutil -insert CFBundleVersion -string "$build" "$info"
plutil -lint "$info"
check_bundle "$app"
check_version "$app"

if [[ "$mode" == --verify-only ]]; then
    /usr/bin/codesign --force --sign - "$app"
    /usr/bin/codesign --verify --strict "$app"
    xcrun --sdk macosx swiftc "${swift_flags[@]}" \
        "$project/macos/LibraryStore.swift" "$project/macos/TestLibraryStore.swift" \
        -o "$work/TestLibraryStore"
    "$work/TestLibraryStore" "$work"
    xcrun --sdk macosx swiftc "${swift_flags[@]}" "${ai_sources[@]}" \
        "$project/macos/TestRecipeAI.swift" "${ai_frameworks[@]}" -o "$work/TestRecipeAI"
    "$work/TestRecipeAI" "$work"
    "$app/Contents/MacOS/$executable" --data-dir "$work/NativeSmoke" --native-smoke
    printf 'macOS ARM64 原生构建核验通过，V%s，构建 %s。\n' "$version" "$build"
    exit 0
fi

xattr -cr "$app"
/usr/bin/codesign --force --sign "$signing_identity" --identifier "$bundle_id" --timestamp=none \
    --requirements "=designated => $designated_requirement" "$app"
check_signature "$app"

disk="$work/Disk.noindex"
mkdir "$disk"
ditto "$app" "$disk/$app_name.app"
check_signature "$disk/$app_name.app"
ln -s /Applications "$disk/Applications"
hdiutil create -quiet -volname "$app_name V$version" -srcfolder "$disk" -format UDZO "$work/$package_name"
hdiutil verify -quiet "$work/$package_name"
(cd "$work" && shasum -a 256 "$package_name" > "$package_name.sha256")
mkdir -p "$project/Release"
mv -f "$work/$package_name" "$work/$package_name.sha256" "$project/Release/"
printf '%s\n' "$project/Release/$package_name" "$project/Release/$package_name.sha256"
