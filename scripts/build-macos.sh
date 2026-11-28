#!/bin/bash
set -euo pipefail
umask 077
source "$(dirname "${BASH_SOURCE[0]}")/macos-common.sh"

mode=${1:-release}
case "$#:$mode" in
    0:release|1:--check-resources|1:--verify-only|1:--check-signing) ;;
    *) fail '用法：bash scripts/build-macos.sh [--check-resources|--check-signing|--verify-only]'; exit 1 ;;
esac
if [[ "$mode" != --check-resources ]]; then
    require_mac
fi
if [[ "$mode" == release || "$mode" == --check-signing ]]; then
    check_identity
fi
if [[ "$mode" == --check-signing ]]; then
    printf 'Apple Development 签名身份可用，Team %s。\n' "$team_id"
    exit 0
fi

stage_resources() {
    local LC_ALL=C resources=$1 source="$project/app" manifest="$project/app/resources.txt"
    local name references seen=$'\n' count=0 required=1
    [[ -d "$source" && ! -L "$source" && -f "$manifest" && ! -L "$manifest" && -s "$manifest" ]] ||
        fail '找不到可读取的 app/resources.txt 清单。'
    # Reject non-ASCII bytes before read, which can skip NUL bytes.
    if ! LC_ALL=C tr -d 'a-z0-9.\r\n-' < "$manifest" | cmp -s - /dev/null; then
        fail '资源清单须为 ASCII 文件名列表，使用 UTF-8 且无 BOM。'
    fi

    mkdir -p "$resources"
    mkdir "$resources/app"
    while IFS= read -r name || [[ -n "$name" ]]; do
        name=${name%$'\r'}
        [[ "$name" =~ ^[a-z0-9][a-z0-9.-]*\.(html|css|js)$ ]] ||
            fail '资源清单含有空行或无效文件名。'
        [[ ! -e "$resources/app/$name" ]] || fail "资源清单含有重复条目：$name"
        [[ -f "$source/$name" && ! -L "$source/$name" && -s "$source/$name" ]] ||
            fail "资源清单对应的文件缺失、为空或为链接：$name"
        cp "$source/$name" "$resources/app/$name"
        count=$((count + 1))
    done < "$manifest"
    [[ -s "$resources/app/index.html" ]] || fail '资源清单必须列出 index.html。'

    references=$(awk -v single="'" '
        BEGIN { RS = ">" }
        match(tolower($0), /<script[[:space:]]/) {
            reference=value(substr($0, RSTART), "src")
            if (reference != "") print reference
        }
        match(tolower($0), /<link[[:space:]]/) {
            part=substr($0, RSTART)
            if (tolower(value(part, "rel")) ~ /(^|[[:space:]])stylesheet([[:space:]]|$)/) {
                reference=value(part, "href")
                if (reference == "") exit 1
                print reference
            }
        }
        function value(part, attribute,    rest, quote, finish) {
            if (!match(tolower(part), "[[:space:]]" attribute "[[:space:]]*=[[:space:]]*")) return ""
            rest=substr(part, RSTART+RLENGTH)
            quote=substr(rest, 1, 1)
            if (quote == "\"" || quote == single) {
                rest=substr(rest, 2)
                finish=index(rest, quote)
                if (finish < 2) exit 1
            } else {
                finish=match(rest, /[[:space:]]/)
                if (!finish) finish=length(rest)+1
            }
            if (finish < 2) exit 1
            return substr(rest, 1, finish-1)
        }
    ' "$resources/app/index.html") || fail '无法核对 index.html 引用的资源。'
    while IFS= read -r name; do
        [[ -n "$name" ]] || continue
        name=${name#./}
        [[ "$name" =~ ^[a-z0-9][a-z0-9.-]*\.(html|css|js)$ && -f "$resources/app/$name" ]] ||
            fail "index.html 引用了清单未列出的资源：$name"
        [[ "$seen" != *$'\n'"$name"$'\n'* ]] || fail "index.html 重复引用资源：$name"
        seen="$seen$name"$'\n'
        if [[ "$name" != index.html ]]; then
            required=$((required + 1))
        fi
    done <<< "$references"
    [[ "$count" == "$required" ]] || fail '资源清单含有 index.html 未引用的条目。'

    local native_icon="$project/branding/$executable.icns" web_icon="$project/branding/AppIcon-128.png"
    [[ -f "$native_icon" && ! -L "$native_icon" && -s "$native_icon" &&
       -f "$web_icon" && ! -L "$web_icon" && -s "$web_icon" ]] || fail '缺少可用的品牌图标。'
    cp "$native_icon" "$resources/$executable.icns"
    cp "$web_icon" "$resources/app/icon.png"
    printf '已核对 %s 个清单资源及独立的网页图标和原生 ICNS。\n' "$count"
}

work=$(mktemp -d "${TMPDIR:-/tmp}/gaojiayao-build.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
app="$work/Build.noindex/$app_name.app"
resources="$app/Contents/Resources"
stage_resources "$resources"
if [[ "$mode" == --check-resources ]]; then
    exit 0
fi
read_version
xcrun xcodebuild -version
mkdir -p "$app/Contents/MacOS" "$work/cache"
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
