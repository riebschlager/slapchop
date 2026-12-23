// Read a cached PNG thumbnail on stdin. Keep image data on this Mac.
import Foundation
import Vision

do {
    let request = VNClassifyImageRequest()
    let image = FileHandle.standardInput.readDataToEndOfFile()
    try VNImageRequestHandler(data: image, options: [:]).perform([request])
    let labels = (request.results ?? []).filter { $0.confidence >= 0.25 }
        .prefix(8).map { $0.identifier.replacingOccurrences(of: "_", with: " ") }
    FileHandle.standardOutput.write(try JSONEncoder().encode(labels))
} catch {
    FileHandle.standardError.write(Data(error.localizedDescription.utf8))
    exit(1)
}
