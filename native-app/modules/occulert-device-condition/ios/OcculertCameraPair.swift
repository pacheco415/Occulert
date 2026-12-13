// Pair only logical inputs in one supported set. Constituents identify a lens
// behind a virtual front input, never a replacement set of inputs.
struct OcculertCameraPair {
  struct Camera {
    let id: String
    let type: String
    let front: Bool
    let back: Bool
    let rank: Int
    let constituents: [String: String]
  }

  struct Directions {
    let sequence: Int
    let forward: [[String: String]]
    let backward: [[String: String]]

    var known: Bool {
      let all = forward + backward
      let ids = all.compactMap { $0["uniqueID"] }
      return !all.isEmpty && Set(ids).count == all.count && !ids.contains("")
        && all.allSatisfy { !($0["deviceType"] ?? "").isEmpty
          && ["outer", "inner", "wide", "ultraWide", "dualWide"].contains($0["role"] ?? "") }
    }

    func matches(_ camera: Camera, _ descriptor: [String: String], allowConstituent: Bool) -> Bool {
      guard let id = descriptor["uniqueID"], let type = descriptor["deviceType"] else { return false }
      return (id == camera.id && type == camera.type) || (allowConstituent && camera.constituents[id] == type)
    }
  }

  static func select(from sets: [[Camera]], directions: Directions, legacy: Bool) -> (front: String, back: String)? {
    guard legacy || directions.known else { return nil }
    let all = directions.forward + directions.backward
    // Inner visible in either direction is evidence against a folded pairing.
    if !legacy && all.contains(where: { $0["role"] == "inner" }) { return nil }
    let duo = all.contains { $0["role"] == "outer" }
    let candidates = sets.flatMap { devices -> [(Camera, Camera)] in
      let fronts = devices.filter { camera in
        camera.front && (legacy || directions.forward.contains {
          (!duo || $0["role"] == "outer") && directions.matches(camera, $0, allowConstituent: true)
        })
      }
      let backs = devices.filter { camera in
        if legacy { return camera.back }
        return !camera.front && directions.backward.contains {
          ["wide", "ultraWide", "dualWide"].contains($0["role"] ?? "")
            && directions.matches(camera, $0, allowConstituent: false)
        }
      }
      return fronts.flatMap { front in backs.map { (front, $0) } }
    }
    // Rank across all supported sets, regardless of discovery order.
    let pair = candidates.min {
      ($0.1.rank, $0.0.rank, $0.1.id, $0.0.id) < ($1.1.rank, $1.0.rank, $1.1.id, $1.0.id)
    }
    guard let pair else { return nil }
    return (pair.0.id, pair.1.id)
  }
}
