// A pretend music player for check.sh: silent, but macOS shows it as playing. Prints the buttons it's sent.
import AVFoundation
import Cocoa
import MediaPlayer

setvbuf(stdout, nil, _IOLBF, 0)
let length = 199.0
let file = FileManager.default.temporaryDirectory.appendingPathComponent("silence.wav")
let format = AVAudioFormat(standardFormatWithSampleRate: 8000, channels: 1)!
do {
    let out = try AVAudioFile(forWriting: file, settings: format.settings)
    let part = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 8000)!
    part.frameLength = 8000
    for _ in 0..<Int(length) { try out.write(from: part) }
}
let player = try? AVAudioPlayer(contentsOf: file)
var start = Date().addingTimeInterval(-15)
var paused: Double?
let center = MPNowPlayingInfoCenter.default()
let art = NSImage(size: NSSize(width: 300, height: 300), flipped: false) { rect in
    NSColor.systemRed.setFill(); rect.fill()
    NSColor.systemOrange.setFill(); NSRect(x: 150, y: 0, width: 150, height: 300).fill()
    return true
}
func show() {
    center.nowPlayingInfo = [
        MPMediaItemPropertyTitle: "God's Plan", MPMediaItemPropertyArtist: "Drake", MPMediaItemPropertyAlbumTitle: "Scorpion",
        MPMediaItemPropertyPlaybackDuration: length, MPNowPlayingInfoPropertyElapsedPlaybackTime: paused ?? Date().timeIntervalSince(start),
        MPNowPlayingInfoPropertyPlaybackRate: paused == nil ? 1.0 : 0.0,
        MPMediaItemPropertyArtwork: MPMediaItemArtwork(boundsSize: art.size) { _ in art },
    ]
    center.playbackState = paused == nil ? .playing : .paused
}
let remote = MPRemoteCommandCenter.shared()
func on(_ command: MPRemoteCommand, _ name: String, _ action: @escaping (MPRemoteCommandEvent) -> Void) {
    command.isEnabled = true
    command.addTarget { event in print(name); action(event); show(); return .success }
}
func pause() { if paused == nil { paused = Date().timeIntervalSince(start); player?.pause() } }
func play() { if let at = paused { start = Date().addingTimeInterval(-at); paused = nil; player?.play() } }
on(remote.togglePlayPauseCommand, "toggle") { _ in paused == nil ? pause() : play() }
on(remote.playCommand, "play") { _ in play() }
on(remote.pauseCommand, "pause") { _ in pause() }
on(remote.nextTrackCommand, "next") { _ in }
on(remote.previousTrackCommand, "previous") { _ in }
on(remote.changePlaybackPositionCommand, "seek") { event in
    let to = (event as! MPChangePlaybackPositionCommandEvent).positionTime
    print("to", to)
    start = Date().addingTimeInterval(-to)
    if paused != nil { paused = to }
}
NSApplication.shared.setActivationPolicy(.accessory)
print("audio", player?.play() ?? false)
show()
NSApplication.shared.run()
