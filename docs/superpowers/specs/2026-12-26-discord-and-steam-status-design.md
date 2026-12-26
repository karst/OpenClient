# Show friends what you play: Discord and Steam

Asked by Karst on 26 December 2026. He approved the design below the same day.

## Goal

Friends see in Discord which game you play from OpenClient, with its name, picture and play time. Discord's button to stream the game should work for it. While you only browse OpenClient, nothing shows. The same for Steam, as far as Steam can.

## What Karst chose

- Everything shows, also from the shelves Media and Apps. Not only games.
- Games with their own entry in Steam also start through Steam if OpenClient was opened from Windows, with a switch.
- The Discord app is his: `1586186804091031574`. That number is public.

## How

- `discord.rs` talks to the Discord app on the same computer, through its local pipe. No login, no server of ours. It connects when something is really open, and disconnects when it closes. Discord not running? It looks again every 15 seconds.
- It says "Playing <name>" with "via OpenClient" below. Discord answers with the name it uses. If that isn't ours, the name goes on the second line instead, and Discord is asked to use that line in the friends list.
- Two things open? The one that started last shows. If that closes, the other one shows again.
- The picture must have a web address. In this order: a square cover from SteamGridDB, the icon, the cover. Nothing found: Discord shows the picture of the OpenClient app.
- A game inside an emulator: its module gives the name with `process.launch { title, artwork }`. Older versions of OpenClient ignore those.
- A job (making a game) never shows.
- Switches: Settings > OpenClient > *Show in Discord* and *Show in Steam who's playing what*, both on. Per app or tile: *Show friends that you play this*. Hidden also means: not started through Steam only for the name.

## Approaches

1. **Talk to the pipe ourselves** (chosen): about 200 lines, no new package, works with every Discord app that has the pipe.
2. A package from crates.io: most can't change the name, or can't be stopped while they wait for Discord.
3. Discord's own Social SDK: a large closed library, too much for one line of text.

## Not possible, or not certain

- Steam's extra text (like a level) only works for games that are sold on Steam.
- OpenClient can't hide itself from Steam friends if you start OpenClient from Steam.
- On Linux and the Steam Deck, Steam shows OpenClient, because `handoff.rs` only works on Windows.
- Discord decides itself for which programs it shows the stream button. We give it the number of the game's program.
