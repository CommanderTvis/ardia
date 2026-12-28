import Foundation

@MainActor
struct PairProblems {
  private var turn = 0
  private var last: [String: (turn: Int, error: Error)] = [:]

  mutating func begin() -> Int {
    turn += 1
    return turn
  }

  mutating func note(_ error: Error, for pair: String) {
    if error is CancellationError { return }
    last[pair] = (turn, error)
  }

  func since(_ begun: Int, for pair: String) -> Error? {
    guard let known = last[pair], known.turn >= begun else { return nil }
    return known.error
  }
}
