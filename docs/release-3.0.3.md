# akko 3.0.3

A small update on top of 3.0.2, mostly for the companion extension (1.0.1, in this release's
`akko-companion-1.0.1.zip` and in the app's extension folder).

## Fixes

- **Netflix: subtitles from the right episode.** Netflix loads the next episode's subtitle list while
  you watch. When Netflix's id for the episode didn't match the one in the address, the extension
  took whichever list came last, and could show the next episode's subtitles over this one: they
  drifted further and further off, and a reload only sometimes helped. It now picks the list whose
  length matches the video.
- **Netflix:** a subtitle file Netflix downloads ahead of time for the next episode no longer
  replaces the lines that are playing.

## New

- **Syncing both ways in the extension**, like in the app: **Z** (or **next line is now** in the
  akko ▾ panel) when the subtitles are late, **X** (or **this line is now**) when they're early.

## Under the hood

- The syntax test now covers the extension's scripts too.
