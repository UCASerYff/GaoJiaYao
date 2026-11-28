import CoreFoundation
import Darwin
import Foundation

enum LibraryError: LocalizedError, Equatable {
    case invalidPath
    case inUse(String)
    case directoryChanged
    case unexpectedContents
    case invalidLibrary
    case changedOnDisk

    var errorDescription: String? {
        switch self {
        case .invalidPath:
            return "请使用绝对路径指定独立资料目录。"
        case .inUse:
            return "这个资料目录已在另一个搞佳肴窗口中打开。"
        case .directoryChanged:
            return "资料目录已移动或被替换，请重新打开应用。"
        case .unexpectedContents:
            return "资料目录里有其他内容，但找不到 library.json。请核对资料目录。"
        case .invalidLibrary:
            return "library.json 损坏或格式不受支持，原文件已保留。"
        case .changedOnDisk:
            return "资料文件在应用外被修改，请重新打开应用后再保存。"
        }
    }
}

final class LibraryStore {
    let instanceID: String
    private let directory: URL
    private let descriptor: Int32
    private let fileName = "library.json"
    private var loaded = false
    private var lastRead: Data?

    init(directory input: URL) throws {
        directory = input.standardizedFileURL.resolvingSymlinksInPath()
        try FileManager.default.createDirectory(
            at: directory,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
        let opened = Darwin.open(directory.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard opened >= 0 else { throw Self.posixError() }
        var metadata = stat()
        if fstat(opened, &metadata) != 0 {
            let failure = errno
            Darwin.close(opened)
            throw Self.posixError(failure)
        }
        let instanceID = "\(geteuid()).\(metadata.st_dev).\(metadata.st_ino)"
        if Darwin.flock(opened, LOCK_EX | LOCK_NB) != 0 {
            let failure = errno
            Darwin.close(opened)
            if failure == EWOULDBLOCK { throw LibraryError.inUse(instanceID) }
            throw Self.posixError(failure)
        }
        self.instanceID = instanceID
        descriptor = opened
    }

    deinit {
        Darwin.close(descriptor)
    }

    func load() throws -> String? {
        let bytes = try readState()
        let text = try bytes.map(validate)
        lastRead = bytes
        loaded = true
        return text
    }

    func save(_ text: String) throws {
        let bytes = Data(text.utf8)
        _ = try validate(bytes)
        guard loaded, try readState() == lastRead else { throw LibraryError.changedOnDisk }
        try bytes.write(to: directory.appendingPathComponent(fileName), options: .atomic)
        lastRead = bytes
    }

    private func readState() throws -> Data? {
        var current = stat()
        var opened = stat()
        guard fstat(descriptor, &opened) == 0,
              lstat(directory.path, &current) == 0,
              current.st_dev == opened.st_dev, current.st_ino == opened.st_ino else {
            throw LibraryError.directoryChanged
        }
        let file = openat(descriptor, fileName, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        if file < 0 {
            guard errno == ENOENT else { throw Self.posixError() }
            guard try FileManager.default.contentsOfDirectory(atPath: directory.path).isEmpty else {
                throw LibraryError.unexpectedContents
            }
            return nil
        }
        let stream = FileHandle(fileDescriptor: file, closeOnDealloc: true)
        var metadata = stat()
        guard fstat(file, &metadata) == 0 else { throw Self.posixError() }
        guard (metadata.st_mode & S_IFMT) == S_IFREG else { throw LibraryError.invalidLibrary }
        return try stream.readToEnd() ?? Data()
    }

    private func validate(_ bytes: Data) throws -> String {
        guard let text = String(data: bytes, encoding: .utf8),
              let object = (try? JSONSerialization.jsonObject(with: bytes)) as? [String: Any],
              let schema = object["schema"] as? NSNumber,
              CFGetTypeID(schema) != CFBooleanGetTypeID(), [1.0, 2.0].contains(schema.doubleValue),
              object["recipes"] is [Any], object["meals"] is [Any], object["purchases"] is [Any] else {
            throw LibraryError.invalidLibrary
        }
        if schema.doubleValue == 2 {
            let fields = ["stock", "stockTransactions", "manualItems", "shoppingAdjustments", "cookLogs", "timers"]
            guard fields.allSatisfy({ object[$0] is [Any] }), object["shoppingOptions"] is [String: Any],
                  let cooking = object["cooking"], cooking is NSNull || cooking is [String: Any] else {
                throw LibraryError.invalidLibrary
            }
        }
        return text
    }

    private static func posixError(_ code: Int32 = errno) -> Error {
        NSError(domain: NSPOSIXErrorDomain, code: Int(code))
    }
}
