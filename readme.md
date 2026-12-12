# Exclude Anime on List for Seanime

> ## Strongly recommended: install [Hover Redesign](https://github.com/Naluks/seanime-hover-redesign) too
> This plugin works alone, but it is built to be used together with **Hover Redesign** by the same author. Why:
> - **Hover card on every card, replacement cards included.** This plugin only draws posters; Hover Redesign draws the hover (romaji and English title, season | type, next episode, your progress and rating).
> - **Add to AniList from the card.** Its **+** opens the AniList entry window. When you save, this plugin notices and the anime **leaves the carousel at once**, replaced by the next one.
> - **No conflicts.** The two plugins touch different parts of the page. This plugin adds only a small **eye** (hide) button above the bottom-right button of the hover card.
>
> Install it from Extensions, Add extension, paste: `https://raw.githubusercontent.com/Naluks/seanime-hover-redesign/main/hover-redesign.json`
> ([repository](https://github.com/Naluks/seanime-hover-redesign))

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

3. Click **Find**, then **Install**, and approve the requested permissions (`storage`, `anilist`, `database`, plus network access to `127.0.0.1`/`localhost` only).

## Usage

1. Open your **Home** screen settings and click the gear icon on any **Anime Carousel** item to open **Configure Anime Carousel**.
2. Near the bottom of the dialog (settings apply to **that carousel only**):
   - **Exclude anime on list** - `Enabled` / `Disabled`. Hides anime already on your AniList lists.
   - **Number of shows** - a dropdown: `Default (20)`, 5 to 40 in steps of 5, or `Custom...` to type your own number (up to 100).
   - **Sync** - forces an immediate refresh of your AniList lists.
3. Changes apply right away. Adding an anime to a list from a card's own `+` button hides it immediately, and the next loaded anime takes its place.

## Good to Know

- **Replacement anime:** A carousel only loads 20 anime. When some are hidden, the plugin reads that carousel's filters from your own Seanime server (`/api/v1/status/home-items`), asks AniList for the next pages of the same search and adds those anime to the row, so it keeps its size (or your chosen number). Added cards show the cover, title and season and open the entry page, and get the Hover Redesign hover card if that plugin is installed. If your Seanime server is password protected the filters cannot be read and the row only uses the anime it already loaded.
- **Renaming a carousel:** Settings follow the name. If you rename a carousel and press Save, they move to the new name.

- **AniList Sync:** The plugin refreshes your lists automatically (at most once a minute, when you open or return to Home, and when carousels load). The **Sync** button in the dialog forces an immediate refresh.
- **Account name:** Shown after `anilist account:` and read from the account linked in Seanime. No AniList token is requested.
- **UI Structure Dependency:** Because Seanime does not provide a native plugin API for filtering built-in Home carousels, this plugin injects into the DOM structure of the **Configure Anime Carousel** dialog and Home screen carousels. Future Seanime UI updates may require selector adjustments.
## Hide button and the tray

On Home carousels where exclusion is on, every card gets a small **eye** button above the bottom-right button of the hover card (it needs Hover Redesign for the hover card, see above). Click it to hide that anime and make room for another one. It does not appear on the Search page.

Open the **Exclude Anime on List** icon in the plugin tray (the plugin icon in Seanime's side bar) to manage hidden anime:
- Names are shown in romaji, followed by the AniList rating. Click a name to open the anime page in Seanime.
- **Unhide** brings the anime back. The **AniList** link opens its AniList page.
- Filters: search by name, genre, year, season, format, status and sorting (recently hidden, name, score, year). **Unhide all** clears the list.

## Fast search (AniList token)

With the `anilist-token` permission the plugin asks AniList directly for anime that are **not on your lists** (`onList: false`) using the carousel's own sorting, status, genres, format, season, year and country. Without the permission it falls back to the normal Seanime search and removes your listed anime itself.

## Search page filter

The Search page gets a **My AniList lists** filter: *Show all*, *Exclude my list* or *Only my list*. In the last two modes the plugin asks AniList directly (`onList`) using the page's filters (title, sorting, genres, tags, format, season, year, status, score) and shows the result in its own grid, with a **Load more** button. Needs the `anilist-token` permission.

AniList requests made by the plugin are queued and spaced out to avoid Seanime's rate-limit toasts.

## Loading replacement anime

Replacement anime are not requested automatically. At the end of a carousel row there is a card with a **+**; clicking it loads anime (using the carousel's own filters, only anime not on your lists) up to the row's "Number of shows". After that, anime you add or hide are replaced from the already loaded results without new requests.
