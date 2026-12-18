# Exclude Anime on List

> Stop seeing anime you already have in your Home carousels.

Exclude Anime on List adds an **Exclude anime on list** option to each Home carousel. Anime already on any of your AniList lists disappear from the row and are replaced by new ones, so every row only shows things you have not touched.

| | |
| --- | --- |
| **ID** | `exclude-anime-on-list` |
| **Author** | Naluks |
| **Language** | Multi-language, written in JavaScript |
| **Manifest URL** | `https://raw.githubusercontent.com/Naluks/Remove-anime-already-on-list/main/exclude-anime-on-list.json` |
| **Website** | https://github.com/Naluks/Remove-anime-already-on-list |

## Features

- **Per-carousel settings** inside *Configure Anime Carousel*: **Exclude anime on list** (on/off), **Number of shows** (5 to 40, or a custom number up to 100) and a **Sync** button.
- Works with every status and custom list (Watching, Completed, Planning, Paused, Dropped and custom lists).
- **Replacements:** hidden cards are replaced so the row keeps its size.
- **Eye button** on each card (needs Hover Redesign) hides one anime for good. The **plugin tray** lists hidden anime with search, genre, year, season, format and status filters, sorting, **Unhide** and **Unhide all**.
- **Search page buttons:** **Show all / Exclude my list / Only my list** to filter Search results by your list.
- **Fast search:** with the AniList token it asks AniList directly for anime *not on your list*.
- Adding an anime from a card's **+** button hides it immediately.

## Requirements

- **Seanime 3.x** with plugin support (developed and tested on 3.10).
- An **AniList account** logged in to Seanime.

## Recommended companions

- **[Hover Redesign](https://github.com/Naluks/seanime-hover-redesign) (strongly recommended).** It draws the hover card on every card, replacement cards included, and its **+** button makes an anime leave the row at once.
- [Sequel Alert](https://github.com/Naluks/seanime-sequel-alert): its *Missed sequels* switch follows the Search buttons.

## Installation

1. In Seanime, open **Extensions**.
2. Click **Add extension** and paste this manifest URL:

   ```
   https://raw.githubusercontent.com/Naluks/Remove-anime-already-on-list/main/exclude-anime-on-list.json
   ```

3. Click **Find**, then **Install**.
4. Open the plugin's permission prompt and **grant every permission** it lists (see [Permissions](#permissions) for why each one is needed).
5. Reload the page (**Ctrl+R**) so the plugin starts.

**Updating:** Seanime may not update plugins that use the script permission by itself. If a new version is not picked up, remove the plugin and add it again with the same URL, then reload and grant the permissions again.

## Permissions

| Permission | Why it is needed |
| --- | --- |
| `storage` | Remembers settings per carousel and hidden anime. |
| `anilist` | Reads your whole list (all statuses and custom lists). |
| `database`, `anilist-token` | Fast search: asks AniList for anime not on your list. |
| Network access to `127.0.0.1` / `localhost` only | Reads the carousel filters from your own Seanime server so replacement anime match the row. |

## How to use it

1. Open **Home** settings and click the gear on an **Anime Carousel**.
2. Turn on **Exclude anime on list** and choose the number of shows.
3. Hover a card and use the **eye** to hide anime you never want to see. Open the plugin tray to unhide them.

## Good to know

- Seanime has no plugin API for its Home carousels, so the plugin works through the page. A big Seanime update may need a selector fix.
- If you rename a carousel, settings follow the name after you press Save.
- If your Seanime server is password protected, the carousel filters cannot be read and rows only use the anime they already loaded.
- Your lists are refreshed automatically (at most once a minute); **Sync** forces it.

## More plugins by Naluks

| Plugin | What it does |
| --- | --- |
| [Entry Page Tools](https://github.com/Naluks/seanime-entry-page-tools) | Watch/Continue button, AniList editor, episode tools and skip buttons on every anime page |
| [Sequel Alert](https://github.com/Naluks/seanime-sequel-alert) | Never miss the sequel of an anime you finished |
| [Planning Watch](https://github.com/Naluks/seanime-planning-watch) | A page that reminds you what to start and what to resume |
| [Studio Follow](https://github.com/Naluks/seanime-studio-follow) | Follow studios and staff, browse everything they made |
| [For You](https://github.com/Naluks/seanime-for-you) | Personal recommendations from your highest rated anime |
| [Check Watched Episodes](https://github.com/Naluks/check-watched-episodes) | Green "Watched" marks on the episodes you finished |
| [Recently Watched](https://github.com/Naluks/Recently-watched-seanime) | A "Recently watched" row on your Home screen |
| [Hover Redesign](https://github.com/Naluks/seanime-hover-redesign) | A cleaner hover card on every poster |

---
Made by [Naluks](https://github.com/Naluks). Found a bug or have an idea? [Open an issue](https://github.com/Naluks/Remove-anime-already-on-list/issues).
