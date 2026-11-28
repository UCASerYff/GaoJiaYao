import Foundation

@main
struct TestLibraryStore {
    static func main() throws {
        guard CommandLine.arguments.count == 2 else { throw TestFailure(description: "缺少隔离测试目录") }
        let root = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        let directory = root.appendingPathComponent("library")
        let library = directory.appendingPathComponent("library.json")
        let alias = root.appendingPathComponent("library-alias")
        let first = #"{"schema":1,"recipes":[{"name":"炒青菜"}],"meals":[],"purchases":[]}"#
        let next = #"{"schema":2,"recipes":[{"name":"炒青菜"}],"meals":[],"purchases":[{"checked":true}],"stock":[],"stockTransactions":[],"manualItems":[],"shoppingAdjustments":[],"shoppingOptions":{"shortagesOnly":false},"cookLogs":[],"cooking":null,"timers":[]}"#

        try withStore(directory) { store in
            try check(try store.load() == nil, "新资料目录应为空")
            try reject(.inUse(store.instanceID)) { _ = try LibraryStore(directory: directory) }
            try FileManager.default.createSymbolicLink(at: alias, withDestinationURL: directory)
            try reject(.inUse(store.instanceID)) { _ = try LibraryStore(directory: alias) }
            try store.save(first)
            try check(try store.load() == first, "UTF-8 写入和读取")
            try store.save(next)
        }
        try withStore(directory) { store in
            try check(try store.load() == next, "重新打开后采购勾选须保留")
            try check(try FileManager.default.contentsOfDirectory(atPath: directory.path) == ["library.json"],
                      "资料目录只保留 library.json")
            try Data(first.utf8).write(to: library, options: .atomic)
            try reject(.changedOnDisk) { try store.save(next) }
            try check(try String(contentsOf: library, encoding: .utf8) == first, "外部改动不被覆盖")
        }
        for damaged in [
            Data([0xff]),
            Data("{invalid".utf8),
            Data(first.replacingOccurrences(of: #""schema":1"#, with: #""schema":2"#).utf8),
            Data(next.replacingOccurrences(of: #""schema":2"#, with: #""schema":3"#).utf8)
        ] {
            try damaged.write(to: library, options: .atomic)
            try withStore(directory) { store in
                try reject(.invalidLibrary) { _ = try store.load() }
                try reject(.changedOnDisk) { try store.save(next) }
                try check(try Data(contentsOf: library) == damaged, "损坏与更新格式保留原字节")
            }
        }

        let other = root.appendingPathComponent("unexpected")
        try withStore(directory) { firstStore in
            try withStore(other) { otherStore in
                try check(firstStore.instanceID != otherStore.instanceID, "两个资料目录有独立的重新打开通知")
            }
        }
        try withStore(other) { store in
            try Data("previous data".utf8).write(to: other.appendingPathComponent(".unknown"))
            try reject(.unexpectedContents) { _ = try store.load() }
            try check(!FileManager.default.fileExists(atPath: other.appendingPathComponent("library.json").path),
                      "未知资料目录不写入空库")
        }
        print("通过 Mac 原生资料测试：目录互斥、UTF-8、采购状态重开、外部修改和损坏资料保护。")
    }

    private static func withStore(_ directory: URL, action: (LibraryStore) throws -> Void) throws {
        try action(LibraryStore(directory: directory))
    }

    private static func check(_ result: @autoclosure () throws -> Bool, _ description: String) throws {
        guard try result() else { throw TestFailure(description: description) }
    }

    private static func reject(_ expected: LibraryError, _ action: () throws -> Void) throws {
        do {
            try action()
        } catch let error as LibraryError where error == expected {
            return
        }
        throw TestFailure(description: "应当报告 \(expected)")
    }

    private struct TestFailure: Error, CustomStringConvertible {
        let description: String
    }
}
