struct SwiftSource {
  private let text: [Character]
  private var at = 0

  static func code(of source: String) -> String {
    var reader = SwiftSource(text: Array(source))
    return reader.read(untilParenthesis: false)
  }

  private init(text: [Character]) {
    self.text = text
  }

  private func sees(_ expected: String) -> Bool {
    text[at...].starts(with: expected)
  }

  private mutating func skip(_ count: Int) {
    at = min(at + count, text.count)
  }

  private mutating func read(untilParenthesis: Bool) -> String {
    var code = ""
    var depth = 0
    while at < text.count {
      if sees("//") {
        while at < text.count, !text[at].isNewline { at += 1 }
      } else if sees("/*") {
        skipComment()
        code.append(" ")
      } else if skipString() {
        code.append("\"\"")
      } else {
        let character = text[at]
        at += 1
        if untilParenthesis {
          if character == ")", depth == 0 { return code }
          if character == "(" { depth += 1 }
          if character == ")" { depth -= 1 }
        }
        code.append(character)
      }
    }
    return code
  }

  private mutating func skipComment() {
    var depth = 0
    repeat {
      if sees("/*") {
        depth += 1
        skip(2)
      } else if sees("*/") {
        depth -= 1
        skip(2)
      } else {
        skip(1)
      }
    } while depth > 0 && at < text.count
  }

  private mutating func skipString() -> Bool {
    let hashes = String(text[at...].prefix { $0 == "#" })
    guard text[(at + hashes.count)...].first == "\"" else { return false }
    skip(hashes.count)
    let isBlock = sees("\"\"\"") && text[(at + 3)...].first { $0 != " " && $0 != "\t" }?.isNewline == true
    let quote = isBlock ? "\"\"\"" : "\""
    let end = quote + hashes
    let escape = "\\" + hashes
    skip(quote.count)
    while at < text.count, !sees(end), isBlock || !text[at].isNewline {
      guard sees(escape) else {
        skip(1)
        continue
      }
      skip(escape.count)
      let interpolates = sees("(")
      skip(1)
      if interpolates { _ = read(untilParenthesis: true) }
    }
    if sees(end) { skip(end.count) }
    return true
  }
}
