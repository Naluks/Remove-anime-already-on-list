/// <reference path="./plugin.d.ts" />
/// <reference path="./app.d.ts" />

function init() {
  const EXCLUDE_KEY = "exclude_anime_on_list_enabled"
  const LAST_SYNC_KEY = "exclude_anime_on_list_last_sync"
  const ACCOUNT_NAME_KEY = "exclude_anime_on_list_account_name"
  const CACHED_IDS_KEY = "exclude_anime_on_list_ids"
  const CACHED_TITLES_KEY = "exclude_anime_on_list_titles"

  function normTitle(str) {
    return String(str || "")
      .toLowerCase()
      .replace(/\b(season|part|cour)\s*\d+\b/g, " ")
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
  }

  function saveCollectionToStorage(col) {
    if (!col || typeof col !== "object") return 0
    const mlc =
      col.MediaListCollection ||
      col.mediaListCollection ||
      (col.data && (col.data.MediaListCollection || col.data.mediaListCollection)) ||
      col

    const lists = (mlc && mlc.lists) || []
    if (!lists.length) return 0

    const ids = {}
    const titles = []

    function pushTitle(raw) {
      if (!raw) return
      if (Array.isArray(raw)) {
        for (let i = 0; i < raw.length; i++) pushTitle(raw[i])
        return
      }
      const n = normTitle(raw)
      if (n && n.length >= 2 && titles.indexOf(n) === -1) {
        titles.push(n)
      }
    }

    let count = 0
    for (let i = 0; i < lists.length; i++) {
      const entries = (lists[i] && lists[i].entries) || []
      for (let j = 0; j < entries.length; j++) {
        const entry = entries[j]
        const media = entry && entry.media
        if (!media) continue
        count++
        if (media.id !== undefined && media.id !== null) ids[String(media.id)] = true
        if (media.idMal !== undefined && media.idMal !== null) ids[String(media.idMal)] = true
        const t = media.title || {}
        pushTitle(t.userPreferred)
        pushTitle(t.romaji)
        pushTitle(t.english)
        pushTitle(t.native)
        pushTitle(media.synonyms)
      }
    }

    const userName =
      (mlc && mlc.user && (mlc.user.name || mlc.user.username)) ||
      (col.user && (col.user.name || col.user.username)) ||
      ""
    if (userName) {
      try { $storage.set(ACCOUNT_NAME_KEY, String(userName)) } catch (e) {}
    }

    if (count > 0) {
      try {
        $storage.set(CACHED_IDS_KEY, ids)
        $storage.set(CACHED_TITLES_KEY, titles)
      } catch (e) {}
    }
    return count
  }

  // Capture AniList collection whenever Seanime loads or refreshes it
  try {
    if (typeof $app !== "undefined") {
      if (typeof $app.onGetAnimeCollection === "function") {
        $app.onGetAnimeCollection((e) => {
          try {
            if (e && e.animeCollection) {
              saveCollectionToStorage(e.animeCollection)
            }
          } catch (err) {}
          e.next()
        })
      }
      if (typeof $app.onGetRawAnimeCollection === "function") {
        $app.onGetRawAnimeCollection((e) => {
          try {
            if (e && e.animeCollection) {
              saveCollectionToStorage(e.animeCollection)
            }
          } catch (err) {}
          e.next()
        })
      }
    }
  } catch (e) {}

  $ui.register((ctx) => {
    const CONTROL_SELECTOR = "[data-exclude-list-option]"
    const BTN_ID = "rw-exclude-on-list-btn"
    const SYNC_BTN_ID = "rw-sync-anilist-btn"
    const SYNC_STATUS_ID = "rw-sync-status-label"
    const HOME_ROOT = "[data-home-screen]"
    const END_DIVIDER = '[data-home-screen] [data-home-screen-item-divider="true"]'

    let enabled = true
    try {
      const saved = $storage.get(EXCLUDE_KEY)
      if (typeof saved === "boolean") enabled = saved
    } catch (e) {}

    let lastSyncText = ""
    try {
      const savedSync = $storage.get(LAST_SYNC_KEY)
      if (typeof savedSync === "string") lastSyncText = savedSync
    } catch (e) {}

    let accountName = ""
    try {
      const savedAcct = $storage.get(ACCOUNT_NAME_KEY)
      if (typeof savedAcct === "string") accountName = savedAcct
    } catch (e) {}

    let isSyncing = false
    let optionUnlisten = []
    let injectingModal = false
    let filteringCards = false
    let filterAgain = false

    function readSavedSets() {
      let ids = {}
      let titles = []
      try {
        const sIds = $storage.get(CACHED_IDS_KEY)
        if (sIds && typeof sIds === "object") ids = sIds
        const sTitles = $storage.get(CACHED_TITLES_KEY)
        if (Array.isArray(sTitles)) titles = sTitles
        const sAcct = $storage.get(ACCOUNT_NAME_KEY)
        if (typeof sAcct === "string" && sAcct) accountName = sAcct
      } catch (e) {}
      return { ids: ids, titles: titles }
    }

    async function fetchFromLocalSeanimeApi(forceRefresh) {
      // 1. Try $anilist directly first
      try {
        if (typeof $anilist !== "undefined") {
          if (forceRefresh && typeof $anilist.refreshAnimeCollection === "function") {
            $anilist.refreshAnimeCollection()
          }
          if (typeof $anilist.getAnimeCollection === "function") {
            const c1 = $anilist.getAnimeCollection(forceRefresh === true)
            saveCollectionToStorage(c1)
          }
          if (typeof $anilist.getRawAnimeCollection === "function") {
            const c2 = $anilist.getRawAnimeCollection(forceRefresh === true)
            saveCollectionToStorage(c2)
          }
        }
      } catch (e) {}

      // 2. Also query Seanime's local backend status + AniList collection endpoints via ctx.fetch
      if (typeof ctx.fetch === "function") {
        try {
          const statusRes = await ctx.fetch("/api/v1/status")
          if (statusRes && statusRes.ok) {
            const statusJson = await statusRes.json()
            const u = statusJson && statusJson.user
            const name =
              (u && u.viewer && (u.viewer.name || u.viewer.username)) ||
              (u && (u.name || u.username)) ||
              ""
            if (name) {
              accountName = String(name)
              try { $storage.set(ACCOUNT_NAME_KEY, accountName) } catch (e) {}
            }
          }
        } catch (e) {}

        try {
          const colRes = await ctx.fetch("/api/v1/anilist/collection", {
            method: forceRefresh ? "POST" : "GET",
          })
          if (colRes && colRes.ok) {
            const colJson = await colRes.json()
            saveCollectionToStorage(colJson)
          }
        } catch (e) {}
      }

      const sets = readSavedSets()
      const total = Object.keys(sets.ids).length
      const now = new Date()
      const hh = String(now.getHours())
      const mm = String(now.getMinutes())
      const padH = hh.length === 1 ? "0" + hh : hh
      const padM = mm.length === 1 ? "0" + mm : mm
      lastSyncText = total > 0 ? "synced (" + total + " anime) " + padH + ":" + padM : "0 anime found"
      try { $storage.set(LAST_SYNC_KEY, lastSyncText) } catch (e) {}
      return sets
    }

    function titleMatchesAny(candidateText, titleList) {
      const norm = normTitle(candidateText)
      if (!norm || norm.length < 3) return false
      for (let i = 0; i < titleList.length; i++) {
        const listed = titleList[i]
        if (norm === listed) return true
        if (listed.length >= 5 && norm.indexOf(listed + " ") === 0) return true
        if (norm.length >= 5 && listed.indexOf(norm + " ") === 0) return true
      }
      return false
    }

    async function extractIdFromElement(el) {
      if (!el) return ""
      const attrs = ["data-media-id", "data-id", "id", "href"]
      for (let i = 0; i < attrs.length; i++) {
        const val = await el.getAttribute(attrs[i])
        if (val) {
          const match =
            String(val).match(/(?:id=|media\/|entry\?id=)(\d+)/) ||
            String(val).match(/^(\d+)$/)
          if (match) return match[1]
        }
      }
      return ""
    }

    async function isCardOnUserList(card, sets) {
      const directId = await extractIdFromElement(card)
      if (directId && sets.ids[directId]) return true

      const links = await card.query("a[href]")
      for (let i = 0; i < links.length; i++) {
        const hrefId = await extractIdFromElement(links[i])
        if (hrefId && sets.ids[hrefId]) return true
      }

      const imgs = await card.query("img")
      for (let i = 0; i < imgs.length; i++) {
        const alt = await imgs[i].getAttribute("alt")
        if (alt && titleMatchesAny(alt, sets.titles)) return true
      }

      const textNodes = await card.query("p, h2, h3, h4, span, a, div")
      for (let i = 0; i < textNodes.length; i++) {
        const rawText = await textNodes[i].getText()
        if (titleMatchesAny(rawText, sets.titles)) return true
      }

      return false
    }

    async function collectCandidateCards(homeRoot) {
      const explicit = await homeRoot.query(
        '[data-media-card], [data-media-entry-card], [class*="MediaEntryCard"], [class*="AnimeCard"], .swiper-slide'
      )
      if (explicit && explicit.length > 0) return explicit

      const items = []
      const sections = await homeRoot.query("section, [data-home-screen-item]")
      for (let s = 0; s < sections.length; s++) {
        const sec = sections[s]
        const links = await sec.query("a[href], img")
        for (let l = 0; l < links.length; l++) {
          const p1 = await links[l].getParent()
          const p2 = p1 ? await p1.getParent() : null
          const p3 = p2 ? await p2.getParent() : null
          items.push(p3 || p2 || p1 || links[l])
        }
      }
      return items
    }

    async function runCarouselFilter() {
      const homeRoot = await ctx.dom.queryOne(HOME_ROOT)
      if (!homeRoot) return

      let sets = readSavedSets()
      if (enabled && Object.keys(sets.ids).length === 0) {
        sets = await fetchFromLocalSeanimeApi(false)
      }

      const cards = await collectCandidateCards(homeRoot)

      for (let i = 0; i < cards.length; i++) {
        const card = cards[i]
        const cardId = await card.getAttribute("id")
        if (cardId && String(cardId).indexOf("rw-card-") === 0) continue

        if (!enabled) {
          card.removeAttribute("data-rw-hidden")
          card.setCssText("")
          continue
        }

        const matched = await isCardOnUserList(card, sets)
        if (matched) {
          card.setAttribute("data-rw-hidden", "true")
          card.setCssText("display: none !important; visibility: hidden;")
        } else {
          card.removeAttribute("data-rw-hidden")
          card.setCssText("")
        }
      }
    }

    async function applyCarouselExclusion() {
      if (filteringCards) {
        filterAgain = true
        return
      }
      filteringCards = true
      try {
        do {
          filterAgain = false
          await runCarouselFilter()
        } while (filterAgain)
      } catch (e) {
        console.error("Failed to filter home carousel cards:", e)
      }
      filteringCards = false
    }

    function optionInnerHTML() {
      const btnStyle = enabled
        ? "padding:0.45rem 0.9rem;border-radius:0.5rem;font-size:0.875rem;font-weight:600;cursor:pointer;background:rgba(97,82,223,0.28);color:#d6d2ff;border:1px solid rgba(97,82,223,0.5)"
        : "padding:0.45rem 0.9rem;border-radius:0.5rem;font-size:0.875rem;font-weight:600;cursor:pointer;background:rgba(255,255,255,0.06);color:#e4e4e7;border:1px solid rgba(255,255,255,0.12)"

      const syncBtnStyle =
        "display:inline-flex;align-items:center;padding:0.1rem 0.45rem;border-radius:0.35rem;font-size:0.75rem;line-height:1.2;font-weight:500;cursor:pointer;background:rgba(255,255,255,0.07);color:#e4e4e7;border:1px solid rgba(255,255,255,0.14)"

      const accountLabel = accountName ? " " + accountName : ""
      const statusNote = lastSyncText
        ? '<span id="' + SYNC_STATUS_ID + '" style="font-size:0.75rem;opacity:0.65">' + lastSyncText + "</span>"
        : '<span id="' + SYNC_STATUS_ID + '" style="font-size:0.75rem;opacity:0"></span>'

      return (
        '<div style="flex:1">' +
        '<div style="font-size:0.875rem;font-weight:600;color:#fff">Exclude anime on list</div>' +
        '<p style="font-size:0.75rem;opacity:0.65;margin-top:0.15rem">Hide anime already in your AniList lists (Watching, Planning, Completed, Dropped, Custom).</p>' +
        '<p style="display:flex;align-items:center;gap:0.4rem;font-size:0.75rem;opacity:0.75;margin-top:0.3rem">' +
        "<span>anilist account:" + accountLabel + "</span>" +
        '<button type="button" id="' + SYNC_BTN_ID + '" style="' + syncBtnStyle + '">' +
        (isSyncing ? "Syncing..." : "Sync") +
        "</button>" +
        statusNote +
        "</p>" +
        "</div>" +
        '<button type="button" id="' + BTN_ID + '" style="' + btnStyle + '">' +
        (enabled ? "Enabled" : "Disabled") +
        "</button>"
      )
    }

    async function bindButton(id, container, onPress) {
      let el = await ctx.dom.queryOne("#" + id)
      if (!el && typeof ctx.dom.asElement === "function") {
        try { el = ctx.dom.asElement(id) } catch (e) { el = null }
      }
      if (!el || typeof el.addEventListener !== "function") return

      const stop = el.addEventListener("click", async () => {
        try {
          await onPress()
          await drawModalControl(container)
        } catch (err) {
          console.error("Button click error (" + id + "):", err)
        }
      })
      if (typeof stop === "function") optionUnlisten.push(stop)
    }

    async function drawModalControl(container) {
      for (let i = 0; i < optionUnlisten.length; i++) {
        try { optionUnlisten[i]() } catch (e) {}
      }
      optionUnlisten = []

      container.setInnerHTML(optionInnerHTML())

      ctx.setTimeout(async () => {
        await bindButton(BTN_ID, container, async () => {
          enabled = !enabled
          try { $storage.set(EXCLUDE_KEY, enabled) } catch (e) {}
          await applyCarouselExclusion()
        })

        await bindButton(SYNC_BTN_ID, container, async () => {
          isSyncing = true
          await drawModalControl(container)
          await fetchFromLocalSeanimeApi(true)
          isSyncing = false
          await drawModalControl(container)
          await applyCarouselExclusion()
        })
      }, 60)
    }

    async function injectModalButton() {
      if (injectingModal) return
      injectingModal = true
      try {
        const existing = await ctx.dom.queryOne(CONTROL_SELECTOR)
        if (existing) {
          injectingModal = false
          return
        }

        const dialogs = await ctx.dom.query('[role="dialog"]')
        for (let i = 0; i < dialogs.length; i++) {
          const dialog = dialogs[i]
          const dialogText = await dialog.getText()
          if (!dialogText || dialogText.indexOf("Configure Anime Carousel") === -1) {
            continue
          }

          const buttons = await dialog.query("button")
          let footerRow = null
          for (let j = buttons.length - 1; j >= 0; j--) {
            const label = ((await buttons[j].getText()) || "").trim()
            if (label === "Save" || label === "Cancel") {
              footerRow = await buttons[j].getParent()
              break
            }
          }

          const container = await ctx.dom.createElement("div")
          container.setAttribute("data-exclude-list-option", "")
          container.setCssText(
            "display:flex;align-items:center;justify-content:space-between;gap:0.75rem;margin-top:1rem;padding-top:0.85rem;border-top:1px solid rgba(255,255,255,0.08)"
          )

          if (footerRow) {
            footerRow.before(container)
          } else {
            dialog.append(container)
          }

          await drawModalControl(container)
          break
        }
      } catch (e) {
        console.error("Could not add Exclude anime on list button:", e)
      }
      injectingModal = false
    }

    ctx.dom.onReady(async () => {
      await fetchFromLocalSeanimeApi(false)
      injectModalButton()
      applyCarouselExclusion()

      ctx.dom.observe('[role="dialog"]', () => {
        injectModalButton()
      })

      ctx.dom.observe(END_DIVIDER, () => {
        applyCarouselExclusion()
      })
    })

    ctx.dom.onMainTabReady(() => {
      injectingModal = false
      filteringCards = false
      applyCarouselExclusion()
    })

    ctx.screen.onNavigate((e) => {
      if (e.pathname === "/") {
        ctx.setTimeout(() => applyCarouselExclusion(), 400)
      }
    })
  })
}
