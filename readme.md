# Exclude Anime on List for Seanime

A Seanime UI plugin that adds an **Exclude anime on list** toggle inside the **Configure Anime Carousel** modal, automatically hiding any anime from your Home screen carousels that already exist in your AniList collection (Watching, Completed, Planning, Paused, Dropped, and Custom lists).

## Features

- **Configure Anime Carousel Integration:** Injects a toggle button directly into the **Configure Anime Carousel** settings dialog.
- **Full List Filtering:** Reads your synced AniList collection (`$anilist.getAnimeCollection` / `$anilist.getRawAnimeCollection`) so titles across every status and custom list are excluded.
- **Per-carousel options:** Exclusion and the number of shows are remembered per carousel (matched by its name) using Seanime's `$storage`.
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
2. Near the bottom of the dialog (settings apply to **that carousel only**):
   - **Exclude anime on list** - `Enabled` / `Disabled`. Hides anime already on your AniList lists.
   - **Number of shows** - use `-` / `+` to cap how many anime the carousel shows. `Default` shows everything the carousel loaded.
   - **Sync** - forces an immediate refresh of your AniList lists.
3. Changes apply right away. Adding an anime to a list from a card's own `+` button hides it immediately, and the next loaded anime takes its place.

## Good to Know

- **Replacement limit:** Seanime loads 20 anime per carousel and gives plugins no way to request more or to read a carousel's filters. Hidden anime are replaced by the other anime already loaded in that carousel, so a carousel can show fewer than 20 (or fewer than your chosen number) when many of its anime are on your lists.
- **Renaming a carousel:** Settings follow the name. If you rename a carousel and press Save, they move to the new name.

- **AniList Sync:** The plugin refreshes your lists automatically (at most once a minute, when you open or return to Home, and when carousels load). The **Sync** button in the dialog forces an immediate refresh.
- **Account name:** Shown after `anilist account:` and read from the account linked in Seanime. No AniList token is requested.
- **UI Structure Dependency:** Because Seanime does not provide a native plugin API for filtering built-in Home carousels, this plugin injects into the DOM structure of the **Configure Anime Carousel** dialog and Home screen carousels. Future Seanime UI updates may require selector adjustments.
