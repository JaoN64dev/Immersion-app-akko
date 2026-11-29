# akko 3.0.1

A small update on top of 3.0.

## New

- **Torrents with several audio tracks.** A "Dual Audio" release often puts English first, and
  browsers only play the first track. akko now reads the start of the episode to see which audio
  tracks it has, tells you in the torrent bar when Japanese (or English, if that is what you learn)
  is there but not first, and switches to it as soon as the episode has finished downloading. Your
  choice is remembered per episode, and subtitles inside the file can be picked too.

## Fixes

- Settings, the LAN PIN, logins and other server files are now written safely: a crash or power cut
  in the middle of saving no longer leaves a broken file behind.
- Speech recognition: the path that skips ffmpeg is only used with OpenAI's own `whisper` command,
  so other Whisper tools keep working as before.

## Under the hood

- Unused code removed and duplicated helpers merged into one copy each.
