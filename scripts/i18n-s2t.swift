// 简体 → 繁体（macOS 自带的 ICU 转换 Hans-Hant）。scripts/i18n.mjs 调用：标准输入一行一个 JSON 字符串数组，输出同样格式
import Foundation
let data = FileHandle.standardInput.readDataToEndOfFile()
let input = try! JSONSerialization.jsonObject(with: data) as! [String]
let out = input.map { $0.applyingTransform(StringTransform("Hans-Hant"), reverse: false) ?? $0 }
let json = try! JSONSerialization.data(withJSONObject: out, options: [])
FileHandle.standardOutput.write(json)
