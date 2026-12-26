import AVFoundation
import Foundation
import Speech

// WHY: Each native port owns one utterance. Only microphone samples already captured
// by the extension enter this process, which never opens an audio device or a file.
enum PreviewError: Error { case unavailable, invalidFrame }

func send(_ message: [String: String]) throws {
    let data = try JSONSerialization.data(withJSONObject: message)
    var size = UInt32(data.count).littleEndian
    var packet = Data(bytes: &size, count: 4)
    packet.append(data)
    try FileHandle.standardOutput.write(contentsOf: packet)
}

func readExactly(_ count: Int) throws -> Data {
    var data = Data()
    while data.count < count {
        guard let part = try FileHandle.standardInput.read(upToCount: count - data.count),
              !part.isEmpty else { throw PreviewError.invalidFrame }
        data.append(part)
    }
    return data
}

func feed(_ stream: AsyncStream<AnalyzerInput>.Continuation, to format: AVAudioFormat) throws {
    guard let input = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24_000, channels: 1, interleaved: false),
          let converter = AVAudioConverter(from: input, to: format) else { throw PreviewError.unavailable }
    for _ in 0...6100 {
        let length = try readExactly(4).withUnsafeBytes { $0.loadUnaligned(as: UInt32.self).littleEndian }
        guard length > 0, length < 2048,
              let value = try JSONSerialization.jsonObject(with: readExactly(Int(length))) as? [String: String]
        else { throw PreviewError.invalidFrame }
        if value["type"] == "finish" { stream.finish(); return }
        guard let encoded = value["pcm"], let samples = Data(base64Encoded: encoded), samples.count == 960,
              let source = AVAudioPCMBuffer(pcmFormat: input, frameCapacity: 480),
              let target = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(format.sampleRate / 50)),
              let destination = source.int16ChannelData?[0] else { throw PreviewError.invalidFrame }
        source.frameLength = 480
        samples.copyBytes(to: UnsafeMutableRawBufferPointer(start: destination, count: samples.count))
        var given = false
        var error: NSError?
        let result = converter.convert(to: target, error: &error) { _, state in
            if given { state.pointee = .noDataNow; return nil }
            given = true
            state.pointee = .haveData
            return source
        }
        guard result != .error else { throw PreviewError.invalidFrame }
        if target.frameLength > 0, case .dropped = stream.yield(AnalyzerInput(buffer: target)) {
            throw PreviewError.unavailable
        }
    }
    throw PreviewError.invalidFrame
}

@available(macOS 26.0, *)
func transcribe() async throws {
    guard let locale = await DictationTranscriber.installedLocales.first(where: { $0.identifier == "zh_CN" }) else {
        throw PreviewError.unavailable
    }
    let module = DictationTranscriber(locale: locale, preset: .progressiveLongDictation)
    let analyzer = SpeechAnalyzer(modules: [module])
    guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module]) else {
        throw PreviewError.unavailable
    }
    let (stream, source) = AsyncStream<AnalyzerInput>.makeStream(bufferingPolicy: .bufferingOldest(250))
    try await analyzer.prepareToAnalyze(in: format)
    try await analyzer.start(inputSequence: stream)
    try send(["type": "ready"])
    let reader = Task {
        var committed = ""
        for try await result in module.results {
            let text = committed + String(result.text.characters)
            if result.isFinal { committed = text }
            try send(["type": "text", "text": text])
        }
    }
    try await Task.detached { try feed(source, to: format) }.value
    try await analyzer.finalizeAndFinishThroughEndOfInput()
    try await reader.value
    try send(["type": "done"])
}

do {
    guard #available(macOS 26.0, *) else { throw PreviewError.unavailable }
    try await transcribe()
} catch {
    try? send(["type": "unavailable"])
}
