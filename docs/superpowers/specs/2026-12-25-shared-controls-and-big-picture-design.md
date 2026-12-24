# Shared controls, and games in Big Picture

Asked by Karst on 25 December 2026.

## The same controls on all computers

**Why:** you set your buttons once, and every computer has them. A controller and a keyboard need different ones.

- Two sets per app: `OpenClient/controls/pad.json` (controllers and Steam Deck) and `keys.json` (mouse and keyboard). They go in the backup.
- A set has the layout only. The device, how worn out a stick is, back buttons, touchpads and gyro stay on their own computer.
- Dolphin has other button names per kind of device. The sets use the names of Windows. The module translates them.
- `OpenClient/local.json` remembers what both sides looked like the last time. Only here changed: it goes up. Only there: it comes down. Both, or the first time: you choose. The layout from before is kept, with a button to bring it back.
- Nothing changes while the app is open. You can switch it off per computer.
- Not possible: profiles that only have button numbers (`evdev`, `DInput` joysticks). The page names them.

**Other ways we didn't choose:** syncing the settings files themselves (the device name is different everywhere, so the controller stops working), or one set for everything (keys mean nothing on a controller).

## Games fill the screen in Big Picture (Windows)

**Why:** many games open in a window, sometimes behind Big Picture.

- First the app's own option, if a side repo names one in `data.fullscreen`. It's only for that one time.
- Then `screen.rs` waits for the window of the game, or of what its launcher starts. Not yet over the whole screen? It takes off the edges and makes it as big as the screen that Big Picture is on. It tries at most five times in the first 25 seconds.
- Small windows that can't change size, questions, text windows and browsers are left alone.
- Automatic means: games. Apps are only brought to the front. You can choose per app.

**Other ways we didn't choose:** real full screen (switching takes long, and Steam's menu often doesn't show), or pressing Alt+Enter for you (not every game knows it, and it can do the opposite).
