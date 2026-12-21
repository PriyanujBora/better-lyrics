// The website can't see what other tabs play, so there the music plays in YouTube's own player.
// It reports in the same shape as the media readers in the apps.

let api = null;

function loadApi() {
  api ??= new Promise((resolve, reject) => {
    window.onYouTubeIframeAPIReady = () => resolve(window.YT);
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.onerror = () => {
      api = null;
      script.remove();
      reject(new Error("Couldn't reach YouTube. Check your connection, or an ad blocker."));
    };
    document.head.append(script);
  });
  return api;
}

const PROBLEMS = {
  2: "That link doesn't point to a video.",
  100: 'That video is private or no longer there.',
  101: "This video can't be played outside YouTube. Another upload of the song may work.",
  150: "This video can't be played outside YouTube. Another upload of the song may work.",
};

/** Puts a player in `frame`. `read` gets its reports, `problem` gets anything to tell the listener. */
export function createYouTube(frame, { read, problem }) {
  let player = null;
  let ready = null;
  let last = null; // The last position it gave, and when that changed.
  let timer = null;
  let held = false; // Someone pressed pause while it was still loading.

  /** `link` is { video, list } from parseLink(). */
  async function play(link) {
    problem('');
    const YT = await loadApi();
    if (player && link.list && link.video) { // Only a new player can start a playlist at a given song.
      player.destroy();
      player = null;
    }
    if (!player) {
      const spot = document.createElement('div'); // YouTube puts its player in place of this.
      frame.replaceChildren(spot);
      const playerVars = { autoplay: 1, playsinline: 1, rel: 0, origin: location.origin };
      if (link.list) Object.assign(playerVars, { listType: 'playlist', list: link.list });
      ready = new Promise((resolve) => {
        player = new YT.Player(spot, {
          width: '100%', height: '100%', playerVars, ...(link.video && { videoId: link.video }),
          events: { onReady: resolve, onError: ({ data }) => problem(PROBLEMS[data] ?? "YouTube couldn't play this video.") },
        });
      });
      timer ??= setInterval(report, 50); // Its position only updates now and then; notice quickly when it does.
      return;
    }
    await ready;
    last = null;
    if (link.list && !link.video) player.loadPlaylist({ listType: 'playlist', list: link.list });
    else player.loadVideoById(link.video);
  }

  /** Loading counts as playing, unless it's been told to pause. */
  const isPlaying = (status) => status === 1 || (status === 3 && !held);

  let sent = '';
  function report() {
    const about = player?.getVideoData?.();
    if (!about?.title) return;
    const status = player.getPlayerState();
    if (status === 1) held = false;
    const at = player.getCurrentTime() ?? 0;
    const playing = isPlaying(status);
    const id = [about.video_id, about.author, at, status, playing].join();
    if (id === sent) return;
    sent = id;
    if (last?.at !== at || last.video !== about.video_id) last = { at, video: about.video_id, when: Date.now() };
    read({
      sessions: [{
        app: 'youtube', playing, title: about.title, artist: about.author ?? '', album: '',
        positionMs: at * 1000, durationMs: (player.getDuration() || 0) * 1000, updatedMs: last.when,
        rate: status === 3 ? 0 : player.getPlaybackRate() || 1, // Loading: it's on its way, but not moving yet.
        cover: `https://i.ytimg.com/vi/${about.video_id}/mqdefault.jpg`,
      }],
    });
  }

  function control({ command, ms }) {
    if (!player?.getPlayerState) return;
    if (command === 'toggle') {
      held = isPlaying(player.getPlayerState());
      if (held) player.pauseVideo();
      else player.playVideo();
    }
    if (command === 'seek') player.seekTo(ms / 1000, true);
    if (command === 'next') player.nextVideo();
    if (command === 'previous') player.getCurrentTime() > 5 || !(player.getPlaylistIndex() > 0) ? player.seekTo(0, true) : player.previousVideo();
  }

  return { play, control };
}
