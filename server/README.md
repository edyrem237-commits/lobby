# Lobby LAN multiplayer (prototype)

One small Node.js program on **your** Windows PC lets friends on the same Wi-Fi / network walk around your Lobby with you.
It serves the multiplayer build of Lobby over HTTP **and** runs the live-sync WebSocket on the same port (default 8080).

- You (the browser on the same PC as the server) are the **host**: your world is the starting world for everyone.
- Friends are **guests**: they see your world, and their edits sync back. Their own single-player save is not touched
  (the shared world autosaves under a separate key in their browser).
- Opened as a plain file or from GitHub Pages, Lobby stays single-player exactly as before.

## 1. Install Node.js (once)

1. Download the **LTS** installer from https://nodejs.org and run it (defaults are fine).
2. Open **PowerShell** and check:

   ```powershell
   node --version   # v18 or newer
   npm --version
   ```

## 2. Install the dependencies (once, and after pulling new code)

```powershell
cd C:\path\to\lobby          # the folder you cloned
npm run lan:install          # = npm install  +  npm install --prefix server
```

## 3. Run it

```powershell
npm run lan
```

This builds `versions/index-v0.9.0-lan-candidate.html` and starts the server. It prints something like:

```
Lobby LAN server running (serving index-v0.9.0-lan-candidate.html)
  On this PC (host):   http://localhost:8080/
  Friends on your LAN: http://192.168.1.23:8080/   (Wi-Fi)
Press Ctrl+C to stop.
```

Open the **localhost** address yourself first (that makes you the host), then send the **192.168…** address to your friends.

Already built? Start only the server: `node server/server.js`. Other options:

```powershell
node server/server.js --port 9000                 # a different port
node server/server.js --html .\index.html          # serve another build (it must include the LAN code)
$env:PORT=9000; node server/server.js             # same, with an environment variable
```

## 4. Allow it through Windows Firewall

The first time, Windows usually pops up "Windows Defender Firewall has blocked some features of Node.js".
Tick **Private networks** and click **Allow access**. (Do not tick Public networks.)

If you missed the pop-up, open **PowerShell as Administrator** and run (use your port if you changed it):

```powershell
New-NetFirewallRule -DisplayName "Lobby LAN 8080" -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow -Profile Private
```

Also make sure your Wi-Fi network is set to **Private** (Settings → Network & internet → Wi-Fi → your network → Private network).
To remove the rule later: `Remove-NetFirewallRule -DisplayName "Lobby LAN 8080"`.

## 5. How friends connect

- They must be on the **same network** as you (same Wi-Fi / router).
- They open the `http://192.168.x.x:8080/` address in Chrome, Edge or Firefox, type a name, and click **Join**.
- The top-right panel lists everyone connected. Each player is a colored capsule with a name tag.
- From a copy of Lobby opened some other way, they can add `?server=192.168.x.x:8080` to the URL
  (only over `http://`; an `https://` page such as GitHub Pages cannot open a plain `ws://` connection).

## Notes and limits (prototype)

- The shared world lives in the server's memory. If you stop the server, the next session starts again from the host's world
  (the host's browser keeps autosaving its copy, including friends' edits).
- Two people editing the **same** object at the same moment: the last change wins for that object.
- Undo/redo only covers your own edits and is cleared when someone else changes the world.
- Papers, boards and other objects sync as whole objects (last change wins), not letter by letter: there is no live
  co-editing of the same paper yet, and two people editing the same open paper at once is not handled (untested).
- No passwords: anyone who can reach the address on your network can join. Stop the server (Ctrl+C) when you are done.
