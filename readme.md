# Exclude Anime on List for Seanime

A Seanime UI plugin that adds an **Exclude anime on list** toggle inside the **Configure Anime Carousel** modal, automatically hiding any anime from your Home screen carousels that already exist in your AniList collection (Watching, Completed, Planning, Paused, Dropped, and Custom lists).

## Features

- **Configure Anime Carousel Integration:** Injects a toggle button directly into the **Configure Anime Carousel** settings dialog.
- **Full List Filtering:** Reads your synced AniList collection (`$anilist.getAnimeCollection` / `$anilist.getRawAnimeCollection`) so titles across every status and custom list are excluded.
- **Persistent State:** Remembers whether exclusion is turned on or off across app sessions using Seanime's `$storage`.
- **Non-Destructive:** Leaves dedicated plugin rows (such as *Recently Watched*) untouched while filtering standard Home carousels.

## Installation

1. Open **Seanime** and navigate to **Extensions**.
2. Click **Add extensions** (install from URL) and paste the manifest URL:

   ```
   https://raw.githubusercontent.com/Naluks/Remove-anime-already-on-list/main/exclude-anime-on-list.json
   ```

3. Click **Find**, then **Install**, and approve the requested permissions (`storage`, `anilist`, `database`).

## Usage

1. Open your **Home** screen settings and click the gear icon on any **Anime Carousel** item to open **Configure Anime Carousel**.
2. Toggle **Exclude anime on list** (`ON` / `OFF`) near the bottom of the dialog.
3. Matching anime already present on your AniList lists will immediately be hidden from Home carousels.

## Good to Know

- **AniList Sync:** The plugin refreshes your lists automatically (at most once a minute, and whenever Seanime reloads your collection). The **Sync** button in the dialog forces an immediate refresh.
- **Account name:** Shown after `anilist account:` and read from the account linked in Seanime. No AniList token is requested.
- **UI Structure Dependency:** Because Seanime does not provide a native plugin API for filtering built-in Home carousels, this plugin injects into the DOM structure of the **Configure Anime Carousel** dialog and Home screen carousels. Future Seanime UI updates may require selector adjustments.
