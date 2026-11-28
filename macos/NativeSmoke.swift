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
            try await require(browser, """
                const names = ['aiStatus', 'aiSetKey', 'aiDeleteKey', 'aiFetch', 'aiExtract'];
                if (!names.every(name => typeof window.gaoNative?.[name] === 'function')) return false;
                try {
                    await window.gaoNative.aiFetch('http://127.0.0.1/');
                    return false;
                } catch (error) {
                    return String(error?.message ?? error).includes('公开');
                }
                """, "AI 本机桥拒绝回环地址")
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
            try await verifyCooking(browser)
            print("通过 Mac 原生 WebKit 功能验证：AI 桥地址保护、样例、采购、烹饪进度、计时器与历史重载。")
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

    private static func verifyCooking(_ browser: WKWebView) async throws {
        try await require(browser, """
            document.querySelector('[data-page=recipes]').click();
            const start = Array.from(document.querySelectorAll('.detail-actions button'))
                .find(button => button.textContent === '开始烹饪');
            if (!start) return false;
            start.click();
            return true;
            """, "食谱打开大字烹饪模式")
        try await wait(browser, "document.querySelector('.cook-step-panel')?.textContent.includes('番茄炒蛋')", "进入烹饪模式")
        try await require(browser, """
            const next = Array.from(document.querySelectorAll('.cook-navigation button')).find(button => button.textContent === '下一步');
            if (!next) return false;
            next.click();
            return true;
            """, "切换到下一步")
        try await wait(browser, "document.querySelector('.cook-step-progress')?.textContent.includes('第 2 步')", "步骤写入")
        try await require(browser, """
            const form = document.querySelector('.cook-timer-form');
            const [name, minutes, seconds] = form.querySelectorAll('input');
            name.value = '热锅测试'; minutes.value = '1'; seconds.value = '0';
            form.requestSubmit();
            return true;
            """, "添加计时器")
        try await wait(browser, "document.querySelector('.cook-timer-list')?.textContent.includes('热锅测试')", "计时器写入")
        _ = try await evaluate(browser, "document.documentElement.dataset.smokeBeforeReload = 'yes'; return true;")
        browser.reload()
        try await wait(browser,
                       "document.documentElement?.dataset.smokeBeforeReload !== 'yes' && document.querySelector('.recipe-layout')",
                       "从新版资料库重载")
        try await require(browser, """
            document.querySelector('[data-page=cooking]').click();
            const restored = document.querySelector('.cook-step-progress')?.textContent.includes('第 2 步')
                && document.querySelector('.cook-timer-list')?.textContent.includes('热锅测试');
            const finish = Array.from(document.querySelectorAll('#page-actions button')).find(button => button.textContent === '登记本次');
            if (!restored || !finish) return false;
            finish.click();
            document.querySelector('#editor textarea').value = '原生冒烟烹饪记录';
            document.querySelector('#editor form').requestSubmit();
            return true;
            """, "重载恢复进度和计时器后登记")
        try await wait(browser, "document.querySelector('.cook-history')?.textContent.includes('原生冒烟烹饪记录')", "显示烹饪历史")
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
