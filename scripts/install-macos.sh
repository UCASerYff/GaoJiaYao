#!/bin/bash
set -euo pipefail
umask 077
source "$(dirname "${BASH_SOURCE[0]}")/macos-common.sh"

data_state() {
    local directory=${1%/} detail file
    file="$directory/library.json"
    if [[ -e "$directory" || -L "$directory" ]]; then
        [[ -d "$directory" && -r "$directory" && -x "$directory" ]] ||
            { fail '无法读取或访问现用资料目录。'; return 1; }
    fi
    # A false file test also covers denied traversal and invalid path components.
    if ! detail=$(LC_ALL=C /usr/bin/stat "$file" 2>&1); then
        [[ "$detail" == *': No such file or directory' ]] ||
            { fail '无法确认现用资料文件的状态。'; return 1; }
        printf '%s\n' absent
        return 0
    fi
    [[ -f "$file" && ! -L "$file" && -r "$file" ]] ||
        { fail '无法核对现用资料文件。'; return 1; }
    shasum -a 256 "$file" | awk '{print $1}'
}

launch=true
case "$#:${1:-}" in
    0:) ;;
    1:--no-launch) launch=false ;;
    2:--check-data-state)
        [[ "$2" == /* ]] || fail '请用绝对路径指定核对资料目录。'
        data_state "$2"
        exit 0
        ;;
    *) fail '用法：bash scripts/install-macos.sh [--no-launch | --check-data-state 绝对资料目录]'; exit 1 ;;
esac
require_mac
read_version

destination="/Applications/$app_name.app"
data_directory="$HOME/Library/Application Support/GaoSeries/$executable"
package="$project/Release/$package_name"
registration='/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'
[[ -x "$registration" && -f "$package" && -f "$package.sha256" ]] ||
    fail '需要 LaunchServices 工具及对应版本的 DMG 和 SHA-256 文件。'
expected_hash=$(awk 'NR == 1 && NF == 2 {print $1}' "$package.sha256")
actual_hash=$(shasum -a 256 "$package" | awk '{print $1}')
[[ "$expected_hash" =~ ^[[:xdigit:]]{64}$ && "$actual_hash" == "$expected_hash" ]] ||
    fail 'DMG 的 SHA-256 核对失败。'

require_closed() {
    if pgrep -x "$executable" >/dev/null; then
        fail '请先从菜单栏完全退出搞佳肴，再安装。'
    fi
}

work=$(mktemp -d /Applications/.GaoJiaYao-install.noindex.XXXXXXXX)
lock=/Applications/.GaoJiaYao-install.lock
if ! mkdir "$lock"; then
    rmdir "$work"
    fail '另一个搞佳肴安装正在使用安装目标。'
    exit 1
fi
mount="$work/Mount.noindex"
source_app="$mount/$app_name.app"
candidate="$work/New.noindex/$app_name.app"
mounted=false

cleanup() {
    local status=$?
    trap - EXIT
    if $mounted; then
        if ! hdiutil detach -quiet "$mount"; then
            printf '%s\n' "镜像无法卸载，暂存目录：$work" >&2
            rmdir "$lock"
            exit 1
        fi
    fi
    rm -rf -- "$work" || status=1
    rmdir "$lock" || status=1
    exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

require_closed
before_data=$(data_state "$data_directory")
if [[ -e "$destination" || -L "$destination" ]]; then
    check_bundle "$destination"
    check_signature "$destination"
    installed_build=$(plist_value "$destination" CFBundleVersion)
    [[ "$installed_build" =~ ^[1-9][0-9]*$ ]] || fail '已安装应用的构建号无效。'
    (( installed_build <= build )) || fail '已安装构建较新。'
fi

mkdir -p "$mount" "$(dirname "$candidate")" "$work/cache"
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$mount" "$package"
mounted=true
check_bundle "$source_app"
check_version "$source_app"
check_signature "$source_app"
ditto "$source_app" "$candidate"
check_bundle "$candidate"
check_version "$candidate"
check_signature "$candidate"
"$registration" -u "$source_app" >/dev/null 2>&1 || true
hdiutil detach -quiet "$mount"
mounted=false

require_closed
if [[ -e "$destination" || -L "$destination" ]]; then
    check_bundle "$destination"
    check_signature "$destination"
    GAO_MAC_INSTALL_SOURCE="$candidate" GAO_MAC_INSTALL_TARGET="$destination" \
        xcrun swift -module-cache-path "$work/cache" -e '
import Darwin
import Foundation
let paths = ProcessInfo.processInfo.environment
guard let source = paths["GAO_MAC_INSTALL_SOURCE"], let target = paths["GAO_MAC_INSTALL_TARGET"] else { exit(1) }
if renamex_np(source, target, UInt32(RENAME_SWAP)) != 0 {
    perror("renamex_np(RENAME_SWAP)")
    exit(1)
}
' || fail '无法原子替换已核对的应用。'
    rm -rf -- "$candidate"
else
    mv "$candidate" "$destination"
fi
check_signature "$destination"
check_version "$destination"
after_data=$(data_state "$data_directory")
[[ "$after_data" == "$before_data" ]] || fail '安装后现用资料状态有变动。'
"$registration" -f "$destination"

registered=$(xcrun swift -module-cache-path "$work/cache" -e '
import AppKit
let matches = NSWorkspace.shared.urlsForApplications(withBundleIdentifier: "com.gaoseries.GaoJiaYao")
for path in Set(matches.map { $0.standardizedFileURL.path }).sorted() { print(path) }
')
[[ "$registered" == "$destination" ]] || fail "已安装，LaunchServices 入口仍需核对：$registered"

mdimport "$destination"
for ((attempt = 0; attempt < 10; attempt++)); do
    indexed=$(mdfind "kMDItemCFBundleIdentifier == '$bundle_id'")
    if [[ "$indexed" == "$destination" ]]; then
        printf '已安装 %s，V%s，构建 %s。资料摘要和唯一系统入口已核对。\n' "$destination" "$version" "$build"
        if $launch; then open "$destination"; fi
        exit 0
    fi
    sleep 2
done
fail "已安装，Spotlight 入口仍需核对：$indexed"
