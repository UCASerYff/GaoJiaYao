#!/bin/bash
set -euo pipefail
umask 077
source "$(dirname "${BASH_SOURCE[0]}")/macos-common.sh"

require_mac
mode=${1:-release}
case "$#:$mode" in
    0:release|1:--verify-only|1:--check-signing|2:--verify-candidate) ;;
    *) fail '用法：bash scripts/build-macos.sh [--check-signing|--verify-only|--verify-candidate <目录>]'; exit 1 ;;
esac
if [[ "$mode" == release || "$mode" == --check-signing ]]; then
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

if [[ "$mode" == --verify-candidate ]]; then
    destination=$2
    [[ "$destination" == /* && ! -e "$destination" && ! -L "$destination" ]] ||
        fail '验证产物需要一个不存在的绝对路径目录。'
    xattr -cr "$app"
    /usr/bin/codesign --force --sign - "$app"
    /usr/bin/codesign --verify --strict "$app"
    filename="$executable-$version-build$build-macos-arm64-ADHOC-VERIFY-ONLY.zip"
    ditto -c -k --sequesterRsrc --keepParent "$app" "$work/$filename"
    verification="$work/VerifyCandidate.noindex"
    mkdir "$verification"
    ditto -x -k "$work/$filename" "$verification"
    candidate="$verification/$app_name.app"
    check_bundle "$candidate"
    check_version "$candidate"
    /usr/bin/codesign --verify --strict "$candidate"
    details=$(/usr/bin/codesign -dvv "$candidate" 2>&1)
    grep -Fxq 'Signature=adhoc' <<< "$details"
    grep -Fxq 'TeamIdentifier=not set' <<< "$details"
    if grep -aFq -- '--native-smoke' "$candidate/Contents/MacOS/$executable"; then
        fail '候选中出现调试入口。'
    fi
    native_icon="$candidate/Contents/Resources/$executable.icns"
    cmp "$native_icon" "$project/branding/$executable.icns"
    cmp "$candidate/Contents/Resources/app/icon.png" "$project/branding/AppIcon-128.png"
    icon_frames=$(python3 - "$native_icon" <<'PY'
import struct
import sys
from pathlib import Path

icon = Path(sys.argv[1]).read_bytes()
expected = {
    b"icp4": 16, b"icp5": 32, b"icp6": 64, b"ic07": 128,
    b"ic08": 256, b"ic09": 512, b"ic10": 1024,
    b"ic11": 32, b"ic12": 64, b"ic13": 256, b"ic14": 512,
}
assert icon[:4] == b"icns" and int.from_bytes(icon[4:8], "big") == len(icon)
frames = {}
offset = 8
while offset < len(icon):
    kind, size = struct.unpack_from(">4sI", icon, offset)
    assert kind not in frames and size >= 32 and offset + size <= len(icon)
    png = icon[offset + 8:offset + size]
    assert png[:8] == b"\x89PNG\r\n\x1a\n" and png[12:16] == b"IHDR"
    width, height = struct.unpack_from(">2I", png, 16)
    assert width == height
    frames[kind] = width
    offset += size
assert frames == expected
print(", ".join(f"{tag.decode()}={frames[tag]} px" for tag in frames))
PY
)
    (cd "$work" && shasum -a 256 "$filename" > "$filename.sha256" && shasum -a 256 -c "$filename.sha256")
    mkdir "$destination"
    mv "$work/$filename" "$work/$filename.sha256" "$destination/"
    {
        printf '搞佳肴 macOS ad hoc 验证候选\n'
        printf '仅供独立目录验证。此候选无 Apple Development 签名、无签名团队、未经 Apple 公证。\n'
        printf '采用正式源码和编译参数，ZIP 已在 Apple Silicon 上解包复验。\n'
        printf '源码基线 %s\n' "$(git -C "$project" merge-base HEAD origin/main)"
        printf '验证提交 %s\n' "$(git -C "$project" rev-parse HEAD)"
        printf '版本 %s，构建 %s，架构 arm64，最低系统 macOS %s\n' "$version" "$build" "$(plist_value "$candidate" LSMinimumSystemVersion)"
        printf '应用标识 %s，签名 ad hoc，团队未设置\n' "$bundle_id"
        printf '图标与源码字节一致，11 个原生表示：%s\n' "$icon_frames"
        printf '候选不含原生烟测调试入口。\n'
        cat "$destination/$filename.sha256"
    } > "$destination/CANDIDATE-VERIFICATION.txt"
    cat "$destination/CANDIDATE-VERIFICATION.txt"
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
