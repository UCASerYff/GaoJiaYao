import Darwin
import Foundation
import WebKit

@MainActor
enum NativeSmoke {
    private static let weekMenu = "document.querySelector('[data-page=week]')"
    private static let shoppingSummary = "document.querySelector('.shopping-progress')"
    private static let ingredientRows = "Array.from(document.querySelectorAll('.shop-item'))"
    private static let tomato = "\(ingredientRows).find(row => row.querySelector('.shopping-description strong').textContent === '番茄')"

    static func run(_ browser: WKWebView) async {
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(60))
            fail("原生 WebKit 流程超过 60 秒。")
        }
        do {
            try await wait(browser, "document.querySelector('.welcome button')?.textContent === '载入示例'",
                           "空资料界面及实际本地桥启动")
            _ = try await evaluate(browser, "document.querySelector('.welcome button').click(); return true;")
            try await wait(browser, "document.querySelector('.recipe-layout') && !\(weekMenu).disabled",
                           "样例食谱写入和展示")
            try await openShopping(browser)

            try await require(browser, """
                const eggs = \(ingredientRows).filter(row => row.querySelector('.shopping-description strong').textContent === '鸡蛋')
                    .map(row => row.querySelector('.amount').textContent);
                return eggs.length === 2 && eggs.includes('7 个') && eggs.includes('100 g')
                    && \(tomato)?.querySelector('.amount').textContent === '800 g';
                """, "兼容单位合并、人数换算和不同单位保留")
            _ = try await evaluate(browser, "(\(tomato)).click(); return true;")
            try await wait(browser, "(\(tomato))?.getAttribute('aria-checked') === 'true'",
                           "勾选并通过实际本地资料桥提交")
            try await require(browser, "return \(shoppingSummary)?.textContent.startsWith('已购 1 /');",
                              "采购进度显示已购一项")

            _ = try await evaluate(browser, "document.documentElement.dataset.smokeBeforeReload = 'yes'; return true;")
            browser.reload()
            try await wait(browser,
                           "document.documentElement?.dataset.smokeBeforeReload !== 'yes' && document.querySelector('.recipe-layout')",
                           "页面重新加载并从正式资料桥读取样例")
            try await openShopping(browser)
            try await require(browser, """
                return (\(tomato))?.getAttribute('aria-checked') === 'true'
                    && \(shoppingSummary)?.textContent.startsWith('已购 1 /');
                """, "重载后保留同一采购勾选")
            print("通过 Mac 原生 WebKit 功能验证：样例、每周菜单、单位合并、勾选及重载保留。")
            exit(0)
        } catch {
            fail(error.localizedDescription)
        }
    }

    static func fail(_ message: String) -> Never {
        FileHandle.standardError.write(Data("Mac 原生 WebKit 验证失败：\(message)\n".utf8))
        exit(1)
    }

    private static func openShopping(_ browser: WKWebView) async throws {
        _ = try await evaluate(browser, "\(weekMenu).click(); return true;")
        try await require(browser, """
            const entry = Array.from(document.querySelectorAll('.week-toolbar button'))
                .find(button => button.textContent === '查看采购单 · 4 道菜');
            if (!entry) return false;
            entry.click();
            return true;
            """, "每周菜单包含四道样例并可打开采购单")
        try await wait(browser, "\(shoppingSummary) && \(ingredientRows).length > 0", "采购清单已生成")
    }

    private static func wait(_ browser: WKWebView, _ expression: String, _ step: String) async throws {
        let deadline = ContinuousClock.now + .seconds(12)
        var detail = ""
        while ContinuousClock.now < deadline {
            do {
                if (try await evaluate(browser, "return Boolean(\(expression));") as? Bool) == true {
                    return
                }
            } catch {
                detail = error.localizedDescription
            }
            try await Task.sleep(for: .milliseconds(100))
        }
        let notice = (try? await evaluate(browser, "return document.querySelector('#notice')?.textContent ?? '';")) as? String
        throw Failure(step: step, detail: notice.flatMap { $0.isEmpty ? nil : $0 } ?? detail)
    }

    private static func require(_ browser: WKWebView, _ script: String, _ step: String) async throws {
        guard (try await evaluate(browser, script) as? Bool) == true else { throw Failure(step: step) }
    }

    private static func evaluate(_ browser: WKWebView, _ script: String) async throws -> Any? {
        try await browser.callAsyncJavaScript(script, arguments: [:], in: nil, contentWorld: .page)
    }

    private struct Failure: LocalizedError {
        let step: String
        var detail = ""

        var errorDescription: String? { detail.isEmpty ? step : "\(step)（\(detail)）" }
    }
}
