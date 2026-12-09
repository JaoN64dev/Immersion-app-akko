# akko 3.0.2

A small update on top of 3.0.1.

## Fixes

- **Subtitles drifting from the sound until a restart.** With a dual-audio file playing in Japanese
  (or English), the language track now always plays and stops with the video, and catches up after
  a seek or when you come back to the window. Before, if it got paused on its own (media keys, a
  headset button), it stayed behind until akko restarted.
- The video's own sound wakes up again after the computer sleeps or headphones are plugged in or out.
- Mining a card or shadowing a line no longer leaves a recording of the sound running in the
  background, one more per card.

## New

- **Easier subtitle syncing, both ways.** Subs too early: press **X** (or **this line is now**) and
  the line on screen starts right now. Subs too late: **Z** (or **sync to now**), as before.
  Shift-click a line in the transcript to make that line start now. **Shift+[** / **Shift+]** move
  the subs 1 second at a time, and clicking the delay sets it back to 0.
