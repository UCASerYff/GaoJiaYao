#!/bin/bash

project="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
app_name='搞佳肴'
executable='GaoJiaYao'
bundle_id='com.gaoseries.GaoJiaYao'
team_id='5G96498KGJ'
signing_identity='A15B2B2D22B018CBC842063C9A8A589946647524'
designated_requirement="identifier \"$bundle_id\" and anchor apple generic and certificate leaf[subject.OU] = \"$team_id\""

fail() {
    printf '%s\n' "$*" >&2
    return 1
}

require_mac() {
    [[ "$(uname -s)" == Darwin && "$(uname -m)" == arm64 ]] ||
        fail '需要 Apple Silicon Mac 或 arm64 macOS 运行器。'
}

read_version() {
    version=$(tr -d '\r\n' < "$project/VERSION")
    build=$(tr -d '\r\n' < "$project/BUILD")
    [[ "$version" =~ ^[0-9]+\.[0-9]{2}$ && "$build" =~ ^[1-9][0-9]*$ ]] ||
        fail 'VERSION 或 BUILD 格式无效。'
    package_name="$executable-$version.dmg"
}

plist_value() {
    /usr/libexec/PlistBuddy -c "Print :$2" "$1/Contents/Info.plist"
}

check_bundle() {
    local app=$1
    [[ -d "$app" && ! -L "$app" && -f "$app/Contents/Info.plist" ]] || fail "应用包无效：$app"
    [[ "$(plist_value "$app" CFBundleIdentifier)" == "$bundle_id" &&
       "$(plist_value "$app" CFBundleExecutable)" == "$executable" &&
       "$(plist_value "$app" CFBundleIconFile)" == "$executable.icns" &&
       -s "$app/Contents/Resources/$executable.icns" &&
       -s "$app/Contents/Resources/app/icon.png" &&
       -s "$app/Contents/Resources/app/index.html" ]] || fail "应用标识或资源不匹配：$app"
    [[ "$(xcrun lipo -archs "$app/Contents/MacOS/$executable")" == arm64 ]] ||
        fail "主程序架构不匹配：$app"
}

check_version() {
    [[ "$(plist_value "$1" CFBundleShortVersionString)" == "$version" &&
       "$(plist_value "$1" CFBundleVersion)" == "$build" ]] || fail "版本或构建号不匹配：$1"
}

check_identity() {
    local identities
    identities=$(/usr/bin/security find-identity -v -p codesigning)
    grep -Eq "^[[:space:]]*[0-9]+\)[[:space:]]+$signing_identity \"Apple Development:" <<< "$identities" ||
        fail '原 Apple Development 签名身份及有效私钥需要在当前钥匙串中可用。'
}

check_signature() {
    local app=$1 detail requirement
    /usr/bin/codesign --verify --strict --test-requirement "=$designated_requirement" "$app"
    detail=$(/usr/bin/codesign -dvv "$app" 2>&1)
    requirement=$(/usr/bin/codesign -d -r- "$app" 2>&1)
    grep -Fxq "TeamIdentifier=$team_id" <<< "$detail" &&
        grep -q '^Authority=Apple Development:' <<< "$detail" &&
        grep -Fxq "designated => $designated_requirement" <<< "$requirement" ||
        fail "Apple Development 签名、团队或指定要求不匹配：$app"
}
