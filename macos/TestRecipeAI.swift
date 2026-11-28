import Foundation
import Security

@main
struct TestRecipeAI {
    static func main() async throws {
        guard CommandLine.arguments.count == 2 else { throw Failure("缺少验证目录") }
        let work = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        try verifyKeychain(work)
        try await verifyRequests()
        try await verifyPublicSources()
        print("通过 Mac 原生 AI 测试：合成钥匙串隔离、凭据更新、请求结构、地址防护、重定向及媒体限制。")
        if ProcessInfo.processInfo.environment["GAO_VERIFY_PUBLIC_FETCH"] == "1" {
            let source = try await PublicSourceFetcher().fetch("https://example.com/")
            try check(source.mime == "text/html" && source.text?.contains("Example Domain") == true,
                      "公开 HTTPS 固定地址传输")
            print("通过真实公开 HTTPS 抓取，无需 API 凭据。")
        }
    }

    private static func verifyKeychain(_ work: URL) throws {
        let profile = work.appendingPathComponent("synthetic-ai-profile", isDirectory: true)
        let other = work.appendingPathComponent("other-ai-profile", isDirectory: true)
        try FileManager.default.createDirectory(at: profile, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: other, withIntermediateDirectories: true)
        let keychainPath = work.appendingPathComponent("AI-Fixture.keychain")
        let password = Data(UUID().uuidString.utf8)
        var handle: SecKeychain?
        let created = keychainPath.path.withCString { path in
            password.withUnsafeBytes { bytes in
                SecKeychainCreate(path, UInt32(bytes.count), bytes.baseAddress, false, nil, &handle)
            }
        }
        guard created == errSecSuccess, let handle else { throw Failure("无法创建合成钥匙串") }
        defer { SecKeychainDelete(handle) }
        let first = AIKeyVault(directory: profile, keychain: handle)
        let second = AIKeyVault(directory: other, keychain: handle)
        let original = "sk-fixture-key-alpha"
        let updated = "sk-fixture-key-omega"
        try check(try first.read() == nil && second.read() == nil, "初始资料目录没有凭据")
        _ = try first.write(original)
        let values = try first.status().bridgeValue
        try check(values["configured"] as? Bool == true && values["masked"] as? String == "••••••••"
                  && Set(values.keys) == ["configured", "masked"], "桥只返回配置状态和固定遮盖")
        try check(try first.read() == original && !second.status().configured, "资料目录间不共享凭据")
        _ = try first.write(updated)
        try check(try first.read() == updated, "钥匙串更新")
        _ = try first.delete()
        _ = try first.delete()
        try check(try first.read() == nil, "删除可重试")
        try check(try FileManager.default.contentsOfDirectory(atPath: profile.path).isEmpty, "资料目录不包含凭据")
    }

    private static func verifyRequests() async throws {
        let input = try AIRecipeInput(model: "", text: "番茄切块。", images: ["data:image/jpeg;base64,/9j//9k="])
        let request = try OpenAIRecipes.request(input, key: "sk-fixture-network-key")
        try check(request.url?.absoluteString == "https://api.openai.com/v1/chat/completions" && request.httpMethod == "POST",
                  "固定 OpenAI HTTPS POST")
        let raw = try JSONSerialization.jsonObject(with: request.httpBody ?? Data())
        guard let body = raw as? [String: Any],
              let messages = body["messages"] as? [[String: Any]],
              let parts = messages.last?["content"] as? [[String: Any]],
              let format = body["response_format"] as? [String: Any] else {
            throw Failure("请求结构不完整")
        }
        try check(body["model"] as? String == AIRecipeInput.defaultModel && body["tools"] == nil && body["store"] as? Bool == false
                  && parts.last?["type"] as? String == "image_url" && format["type"] as? String == "json_schema",
                  "结构化提取只发送文字与图片，不包含工具")
        try check(request.httpBody?.range(of: Data("sk-fixture-network-key".utf8)) == nil, "密钥只放认证请求头")
        try await reject(.invalidRequest) { _ = try AIRecipeInput(model: "bad model", text: "unit", images: []) }
        try await reject(.invalidRequest) { _ = try AIRecipeInput(model: "gpt-example", text: "", images: ["data:image/png;base64,AA=="]) }
        try await reject(.invalidRequest) { _ = try AIRecipeInput(model: "gpt-example", text: "<html>正文</html>", images: []) }
        try await reject(.invalidRequest) { _ = try AIRecipeInput(model: "gpt-example", text: String(repeating: "a", count: 60_001), images: []) }

        let draft = #"{"title":"馄饨","servings":null,"minutes":null,"ingredients":[{"name":"面粉","amount":null,"unit":null}],"steps":[]}"#
        let completion = try JSONSerialization.data(withJSONObject: ["choices": [
            ["finish_reason": "stop", "message": ["content": draft]]
        ]])
        try check(try OpenAIRecipes.draft(from: completion) == draft, "原始结构化食谱 JSON 保留")
        let invalid = try JSONSerialization.data(withJSONObject: ["choices": [
            ["finish_reason": "stop", "message": ["content": #"{"ingredients":[],"steps":[]}"#]]
        ]])
        try await reject(.invalidRecipe) { _ = try OpenAIRecipes.draft(from: invalid) }
    }

    private static func verifyPublicSources() async throws {
        for address in ["0.0.0.0", "10.2.3.4", "100.100.100.200", "127.0.0.1", "169.254.169.254", "172.16.1.1",
                        "192.168.0.1", "198.18.0.1", "224.0.0.8", "168.63.129.16", "::1", "::ffff:127.0.0.1",
                        "fe80::1", "fc00::1", "2001:db8::1", "2002:7f00:1::", "64:ff9b::7f00:1"] {
            try check(PublicAddress.check(address) == nil, "私有、特殊及转换地址被拒绝")
        }
        try check(PublicAddress.check("8.8.8.8") != nil && PublicAddress.check("2606:4700::1111") != nil,
                  "公开 IPv4 与 IPv6 可固定")
        for url in ["file:///tmp/input", "https://localhost/", "http://127.1/", "http://2130706433/",
                    "http://[::ffff:127.0.0.1]/", "https://user:password@example.com/", "https://example.com:0/",
                    "https://internal.local/", "https://example.com\\@127.0.0.1/"] {
            try await reject(.invalidSource) { _ = try PublicTarget(url) }
        }
        let fetcher = PublicSourceFetcher(resolver: { host, _ in
            host == "example.com" ? ["8.8.8.8"] : ["2606:4700::1111"]
        }, transfer: { target, address, _ in
            if target.host == "example.com" {
                try check(address.value == "8.8.8.8", "第一跳使用固定 IPv4")
                return SourceHTTPResponse(status: 302, headers: ["location": "https://example.net/subtitles.srt"], body: Data())
            }
            try check(address.curlValue == "[2606:4700::1111]", "第二跳重新验证并固定 IPv6")
            let command = PinnedCurl.arguments(target, address: address, seconds: 8)
            try check(command.first == "--disable" &&
                      command.contains("example.net:443:[2606:4700::1111]") &&
                      command.contains("--noproxy") && !command.contains("--location"),
                      "curl 单跳、固定地址且禁代理")
            return SourceHTTPResponse(status: 200, headers: ["content-type": "application/octet-stream"],
                                      body: Data("1\n00:00:00,000 --> 00:00:01,000\n番茄".utf8))
        })
        let captured = try await fetcher.fetch("https://example.com/")
        try check(captured.mime == "application/x-subrip" && captured.text?.contains("番茄") == true && captured.base64 == nil,
                  "从允许的媒体类型返回可读取文字")
        let mixed = PublicSourceFetcher(resolver: { _, _ in ["8.8.8.8", "127.0.0.1"] },
                                        transfer: { _, _, _ in throw Failure("混合 DNS 不能发请求") })
        try await reject(.invalidSource) { _ = try await mixed.fetch("https://example.com/") }
        let blocked = PublicSourceFetcher(resolver: { _, _ in ["8.8.8.8"] }, transfer: { _, _, _ in
            SourceHTTPResponse(status: 302, headers: ["location": "http://169.254.169.254/"], body: Data())
        })
        try await reject(.invalidSource) { _ = try await blocked.fetch("https://example.com/") }
        let loop = PublicSourceFetcher(resolver: { _, _ in ["8.8.8.8"] }, transfer: { _, _, _ in
            SourceHTTPResponse(status: 302, headers: ["location": "/"], body: Data())
        })
        try await reject(.invalidSource) { _ = try await loop.fetch("https://example.com/") }

        let endpoint = try PublicTarget("https://example.com/media.mp4")
        var reader = SourceReader(url: endpoint.url)
        _ = try reader.appendHeaders(Data("HTTP/1.1 103 Early Hints\r\nLink: <public>\r\n\r\nHTTP/1.1 200 OK\r\nContent-T".utf8))
        _ = try reader.appendHeaders(Data("ype: video/mp4\r\n\r\n".utf8))
        let video = Data([0, 0, 0, 12, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])
        try reader.appendBody(video)
        _ = try reader.appendHeaders(Data("X-Trailer: trailer is never media data\r\n".utf8))
        let response = try reader.final()
        let media = try SourceMedia(headers: response.headers, url: endpoint.url)
        try check(try media.decode(response.body, url: endpoint.url).base64 == video.base64EncodedString(), "媒体头与 HTTP 元数据隔离")
        try await reject(.unsupportedSource) { _ = try media.decode(Data("<html>".utf8), url: endpoint.url) }
        try await reject(.sourceTooLarge) {
            _ = try SourceMedia(headers: ["content-type": "video/mp4", "content-length": String(SourceMedia.videoLimit + 1)], url: endpoint.url)
        }
        let text = try PublicTarget("https://example.com/data.txt")
        var stream = SourceReader(url: text.url)
        _ = try stream.appendHeaders(Data("HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n\r\n".utf8))
        try await reject(.sourceTooLarge) { try stream.appendBody(Data(count: 2 * 1024 * 1024 + 1)) }
    }

    private static func check(_ value: @autoclosure () throws -> Bool, _ description: String) throws {
        guard try value() else { throw Failure(description) }
    }

    private static func reject(_ expected: AIError, _ operation: () async throws -> Void) async throws {
        do {
            try await operation()
        } catch let error as AIError where error == expected {
            return
        }
        throw Failure("预期保护未触发。")
    }

    private struct Failure: LocalizedError {
        let errorDescription: String?
        init(_ value: String) { errorDescription = value }
    }
}
