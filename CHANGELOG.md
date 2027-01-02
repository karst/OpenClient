# Changelog

What changed in OpenClient, in plain words. You also see this list in the app: Settings > Changelog.
Changed something that people notice? Add a line under today's date (year-month-day), one line per change.

## 2027-01-02

- Pokémon Unbreakable Ties, and other games from MediaFire: press *Download* in OpenClient's own Firefox, and it closes by itself. The download goes on in OpenClient, with the progress on your main page too. You don't have to keep a browser open anymore.
- The zip goes in a folder of OpenClient and is gone after installing. Nothing stays in your Downloads folder.

## 2027-01-01

- Games that get a new MediaFire link for every version: press *New version* and paste the link. OpenClient reads the version from it. Press *Update*: your browser opens MediaFire for the download, and OpenClient installs the zip from your Downloads folder as soon as it's complete.
- Fixed: these games gave "error 403", because MediaFire only lets browsers in.
- Pokémon Unbreakable Ties is in the modules list, and uses this.

## 2026-12-30

- Collections: put games that belong together, like all parts of a series, behind one cover on your main page. Choose *Collection* in the settings of a game. *Edit* in the collection changes its name, shelf, cover, games and order. Your collections go to your other computers.
- Modules can put their own series in a collection. What you change yourself always wins.
- Search, *Updates* and *Favorites* still show the games themselves.
- Adding a game that you already have asks more now: move it to the OpenClient folder, back up the whole game, and add it to Steam. You find it in Settings > Repositories.
- A Windows game that you backed up on your PC can be downloaded on a Steam Deck too. It starts with Proton, and its saves go to the right place on both.
- Flash games (.swf): OpenClient plays them with Ruffle, and gets that by itself. They can't reach the internet, and their saves go in your backup.
- Games on a disc image (.iso, or .cue with .bin): OpenClient unpacks the disc, runs the installer and adds the game.
- Games in OpenClient's folder can be moved out again, or deleted from one computer while the copy in your backup stays. Removing the tile first asks if you want to keep the game.
- On Linux, a new Windows game takes Proton Experimental or the newest Proton that you have, instead of the first one it finds.

## 2026-12-29

- Modules can put things in drawers that you open and close with a chevron. PrismLauncher uses it for the categories of Vanilla Tweaks.

## 2026-12-27

- Start11: OpenClient can put everything that you turned on under Settings > Start menu in a group called Steam, and keeps it up to date. Tiles that you move, resize or take out stay that way.
- Start11: tiles really show their pictures now. After a change, there's a button to restart Windows' desktop, because Start11 only looks then.
- Windows Start menu: games that showed Steam's logo get their own icon.
- Windows Start menu: Start11 shows OpenClient and your Steam games now. It left out the kind of file that we used before. OpenClient is called OpenClient (Steam) there.
- Windows Start menu: tiles get a picture, from SteamGridDB or else from Steam. For Start11 there's a switch for it on the same page.
- Modules can show boxes with pictures that you switch on and off, with an explanation next to the one you're on. PrismLauncher uses it for Vanilla Tweaks.
- Artwork: OpenClient no longer takes the first result of SteamGridDB. Isn't there exactly one with the same name? Then it asks which one it is, and you can say that it isn't there. *Find artwork* on the Appearance tab opens the same window.
- An app that isn't on SteamGridDB keeps the default box, and Discord doesn't show a wrong picture for it.
- Modules can use websites that put a pack together for you. PrismLauncher uses it for its new Vanilla Tweaks tab.
- Links in OpenClient open in the Firefox module now, so you can read them with your controller. Isn't it installed yet? Then OpenClient offers to do that. You can go back to your normal browser in Settings > OpenClient.
- Signing in to Google Drive also works in the Steam Deck's Gaming Mode, if you have the Firefox module.
- Windows: a game or app that you start gets the focus, also when OpenClient wasn't opened through Steam. So your controller works in it right away.
- The B button (and Esc) goes one step back inside a module's page, instead of closing the whole window. PrismLauncher uses it: from browsing mods you go back to the mods you have.
- Modules can show a short message. PrismLauncher uses it to tell which other mods were installed along.
- Apps that can only be open once, like the Firefox module: a tile now closes the open one first, and then starts it again with that tile.
- Windows: *Resume* and *Force close* also work for a browser that you opened from OpenClient.

## 2026-12-26

- Modules can download from links that only have a number in them. OpenRCT2 uses it for RCTgo.
- Settings > Changelog > Apps: what changed in the apps you installed, in the words of the projects themselves. It also marks the version you have.
- A small music player at the bottom right. It goes on while you look at something else, and you can pause, go to another song, or close it with the X.
- Long lists of modules scroll on without pages. Only the lines close to your screen are loaded.
- Modules can install programs from more websites, like Firefox from Mozilla. The new Firefox module uses it: browse and stream with a controller, with tiles for Netflix, your own Jellyfin server and other websites.
- New, on Windows: Settings > Start menu. Put OpenClient and the games in your Steam library in the Windows Start menu, one by one or all at once. They start through Steam.
- Modules can play music, and have tabs inside a tab. OpenRCT2 uses it for its new file browser.
- Modules can show pictures from inside a packed file. OpenRCT2 uses it for scenery.
- Modules can turn your own music into the right kind of file, with a progress bar. If the program FFmpeg isn't there, OpenClient offers to download it.
- Modules can make files for a game, and show colors that you can change. OpenRCT2 uses it for ride music, scenery groups and palettes.
- Modules can show the details of a download, with pictures, under a small arrow. OpenRCT2 uses it.
- Modules can install a pack with different things in it, like scenery, scenarios and tracks. Every file goes to the right folder.
- New: Discord shows what you play, with its name, picture and time. Nothing shows while you only look around in OpenClient. Turn it off in Settings > OpenClient, or for one app in its own settings.
- Windows: friends on Steam see the name of a game that you added to Steam, also when you opened OpenClient without Steam. You can turn this off.
- Settings > Changelog > Modules: every module is a closed row now, with the date of its newest change. Choose one to open it.
- The backup only checks apps with something new, instead of all of them every 15 minutes. Once a day it still looks at everything.
- New: Settings > Backup > Scan everything, for when you changed or added saves yourself, outside OpenClient.
- A module's page updates by itself when a save comes in from another computer.
- Modules can show small pictures like a team, and a row of numbers. Long lists have a search box.
- Modules can use the helper programs that come with an app, like one that changes saves. You see that when you turn the module on.
- "Last played" is the moment you stopped playing. Before, it was the moment you started, so after midnight it said "Yesterday".
- PokeV-Recomp gets your newest save from your other computers when you press Launch.

## 2026-12-25

- Windows: Steam can start a game for you, also when you opened OpenClient without Steam. A controller then works as a controller, and not as a keyboard. PokeV-Recomp uses it.
- Windows: an app can get a shorter folder for its files, because Windows can't handle very long paths. PokeV-Recomp needed that.
- Linux: OpenClient finds back what a module started before you closed OpenClient, and can stop it.
- A progress bar, with the time that's left, while a program does a long job for a module.
- New: a Folders tab for every app. It shows where the program, saves, games and mods are, and opens them in Explorer or your file manager.
- The Launch button can go through a module, for an app that first needs something from it.
- Two modules can share files, like the save of a game that both can play.
- New: a Changelog tab in the settings, with what changed in OpenClient and in your modules.
- After you press Launch, the button says "Starting..." until the game is there, so you can't start it twice by accident.
- Force close stops a game, and everything it started.
- Windows: Resume brings a game that's still open back to the front.
- Every app shows when its latest save was made, and on which computer.
- Windows: games that you start from Steam's Big Picture fill the screen without edges, and come to the front. You can change this per app.
- Windows: a game with its own entry in Steam now shows its own name in Steam's menu, and closing it there closes only the game.
- Windows: Steam's menu closes properly when a game starts, and your buttons go to the right window.
- Windows: controller presses no longer get lost.
- Controllers: even steps while you hold a direction, and a controller that shows up twice counts once.
- Steam Deck: an app can listen to Steam's controller only, so that your presses in Steam's menu stay out of the game.
- Linux: an app can start without Steam's graphics layer, which may help with games that crash.
- OpenClient finds out how a game ended: a crash, full memory, or stopped by something else. Modules can show that.
- Google Drive: a sync no longer stops when another computer just replaced its list, or when one file is damaged. The message now names the file.
- A progress bar while a module copies something big.

## 2026-12-24

- Add apps from GitLab, Codeberg, and sites that run Forgejo or Gitea.
- Search for projects on those sites from the app browser.
- Add your own programs from your computer, and back up their saves or the whole program.
- Did you already have an app before OpenClient? It can bring over the saves and settings, and uninstall the old one. You choose per setting what comes along.
- Scan again for apps that you already had, with a button in Settings > Storage.
- Apps, games and ROMs from your other computers wait in "In your cloud" until you choose them. Saves still sync by themselves.
- Covers that you change on one computer now also change on the others.
- Choose per tile if the title is shown on its cover.
- Every progress bar says how much is done, how fast it goes and how long it still takes.
- Started from Steam on Windows, OpenClient fills the screen and leaves room for Steam's menu.
- Windows: add a game or app to Steam from its settings.
- Steam Deck: the keyboard opens when you choose a text box.
- Modules can back up a game together with the files it needs, and copy saves between folders.

## 2026-12-23

- Shelves on the main page: Games, Media and Apps.
- A module browser: you pick the modules you want from a repository, instead of getting all of them.
- Side repos can suggest apps and games, which you find in the same browser.
- Back up to Google Drive by signing in, also on a Steam Deck.
- A sync icon next to the gear shows how much is left.
- Show in Steam: adds OpenClient to your Steam library with its own artwork.
- A controller layout of its own for each app, through Steam, with a Controller button next to Launch.
- Battery percentage at the top right, on computers with a battery.
- Turn on the modules that you use on another computer with one question.
- You can keep API keys in your backup. This is off until you switch it on.
- OpenClient finds saves that are missing from the backup and puts them back, or tells you which ones are gone.
- Choose in which folder OpenClient keeps its own files.
- OpenClient asks before it closes, and warns you if a backup is still running.
- Linux: a .tar.gz download that updates itself.
- Install apps from inside their module, and .7z downloads on Windows.
- Long windows now fit on the screen of a Steam Deck.
- Steam Deck: links open in your own browser instead of Discover.

## 2026-12-22

- OpenClient updates itself, with a switch for test versions.
- Backup and sync of saves, settings and play time through a folder. You choose per app what goes in.
- Storage locations: choose where apps go, and move them.
- Apps keep their files in a folder of their own.
- Play time per app.
- Develop versions: a switch per app for betas and nightlies.
- Menu sounds.
- A Modules tab in the settings.
- Modules can put tiles on the main page, and can have a full page for one thing inside an app.
- Install apps from a project's own website, if its side repo says where.
- Keep copies of your own games in your backup.
- OpenClient looks for the files of an original game by itself.
- Tiles look for their own artwork.
- A repo that you added twice, by itself and through a side repo, becomes one app.
- Apps from side repos are in the repo list, and stay when you remove the side repo.
- A clear message when Windows can't delete a file because it's in use.
- Downloads for Windows, Linux and macOS.

## 2026-12-21

- OpenClient was rebuilt from the ground up, for Windows, Linux and macOS.
- A main page with covers in the style of Steam's Big Picture, for controller, keyboard and mouse.
- Add a GitHub repo, then install, update and launch its app, or go back to the previous version.
- Covers from SteamGridDB, which you can change.
- Modules, which run in a sealed frame and ask for permission first.

## 2026-10-29

- The first try-out of OpenClient, which could update and launch apps.
