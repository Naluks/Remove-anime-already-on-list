/// <reference path="./plugin.d.ts" />
/// <reference path="./app.d.ts" />

function init() {
  $ui.register((ctx) => {
    const EXCLUDE_KEY = "exclude_anime_on_list_enabled"
    const LAST_SYNC_KEY = "exclude_anime_on_list_last_sync"
    const ACCOUNT_NAME_KEY = "exclude_anime_on_list_account_name"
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
    } catch (e) {
      enabled = true
    }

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
    let lastAutoRefreshAt = 0

    function extractAccountName(col) {
      try {
        if (typeof $anilist !== "undefined") {
          const fnNames = ["getViewer", "getCurrentUser", "getUser", "getAccount"]
          for (let i = 0; i < fnNames.length; i++) {
            if (typeof $anilist[fnNames[i]] === "function") {
              const u = $anilist[fnNames[i]]()
              const candidate =
                (u && (u.name || u.username || u.viewerName)) ||
                (u && u.Viewer && (u.Viewer.name || u.Viewer.username)) ||
                (u && u.data && u.data.Viewer && (u.data.Viewer.name || u.data.Viewer.username)) ||
                ""
              if (candidate) return String(candidate)
            }
          }
        }
      } catch (e) {}

      if (!col || typeof col !== "object") return ""
      const mlc =
        col.MediaListCollection ||
        col.mediaListCollection ||
        (col.data && (col.data.MediaListCollection || col.data.mediaListCollection)) ||
        null

      const candidates = [
        col.user && (col.user.name || col.user.username),
        col.viewer && (col.viewer.name || col.viewer.username),
        mlc && mlc.user && (mlc.user.name || mlc.user.username),
        col.username,
      ]
      for (let i = 0; i < candidates.length; i++) {
        if (candidates[i]) return String(candidates[i])
      }
      return ""
    }

    function saveAccountName(name) {
      if (!name) return
      accountName = String(name)
      try {
        $storage.set(ACCOUNT_NAME_KEY, accountName)
      } catch (e) {}
    }

    function normalizeTitle(str) {
      return String(str || "")
        .toLowerCase()
        .replace(/\b(season|part|cour)\s*\d+\b/g, " ")
        .replace(/[^a-z0-9]+/g, " ")
        .trim()
    }

    function getListedAnimeSets(bypassCache) {
      const ids = {}
      const titles = []
      const useBypass = bypassCache === true

      function addTitle(raw) {
        if (!raw) return
        if (Array.isArray(raw)) {
          for (let i = 0; i < raw.length; i++) addTitle(raw[i])
          return
        }
        const norm = normalizeTitle(raw)
        if (norm && norm.length >= 2 && titles.indexOf(norm) === -1) {
          titles.push(norm)
        }
      }

      function addMedia(media) {
        if (!media) return
        if (media.id !== undefined && media.id !== null) {
          ids[String(media.id)] = true
        }
        if (media.idMal !== undefined && media.idMal !== null) {
          ids[String(media.idMal)] = true
        }
        const t = media.title || {}
        addTitle(t.userPreferred)
        addTitle(t.romaji)
        addTitle(t.english)
        addTitle(t.native)
        addTitle(media.synonyms)
      }

      function collectFromCollection(col) {
        if (!col) return
        const foundName = extractAccountName(col)
        if (foundName) saveAccountName(foundName)

        const mlc =
          col.MediaListCollection ||
          col.mediaListCollection ||
          (col.data && (col.data.MediaListCollection || col.data.mediaListCollection)) ||
          col
        const lists = (mlc && mlc.lists) || []
        for (let i = 0; i < lists.length; i++) {
          const entries = (lists[i] && lists[i].entries) || []
          for (let j = 0; j < entries.length; j++) {
            const entry = entries[j]
            addMedia(entry && entry.media)
            if (entry && entry.id !== undefined && entry.id !== null) {
              ids[String(entry.id)] = true
            }
          }
        }
      }

      try {
        if (typeof $anilist !== "undefined") {
          if (typeof $anilist.getAnimeCollection === "function") {
            collectFromCollection($anilist.getAnimeCollection(useBypass))
          }
          if (typeof $anilist.getRawAnimeCollection === "function") {
            collectFromCollection($anilist.getRawAnimeCollection(useBypass))
          }
        }
      } catch (err) {
        console.error("Failed to read AniList collections:", err)
      }

      return { ids: ids, titles: titles }
    }

    function syncAniListAccountCollection() {
      try {
        if (typeof $anilist !== "undefined") {
          if (typeof $anilist.refreshAnimeCollection === "function") {
            $anilist.refreshAnimeCollection()
          }
          if (typeof $anilist.getAnimeCollection === "function") {
            const c1 = $anilist.getAnimeCollection(true)
            const n1 = extractAccountName(c1)
            if (n1) saveAccountName(n1)
          }
          if (typeof $anilist.getRawAnimeCollection === "function") {
            const c2 = $anilist.getRawAnimeCollection(true)
            const n2 = extractAccountName(c2)
            if (n2) saveAccountName(n2)
          }
        }
        const now = new Date()
        const hh = String(now.getHours())
        const mm = String(now.getMinutes())
        const padH = hh.length === 1 ? "0" + hh : hh
        const padM = mm.length === 1 ? "0" + mm : mm
        lastSyncText = "synced " + padH + ":" + padM
        try {
          $storage.set(LAST_SYNC_KEY, lastSyncText)
        } catch (e) {}
      } catch (err) {
        console.error("Failed to sync AniList account collection:", err)
        lastSyncText = "sync error"
      }
    }

    function autoRefreshIfStale() {
      const nowMs = Date.now ? Date.now() : new Date().getTime()
      if (nowMs - lastAutoRefreshAt < 60000) return
      lastAutoRefreshAt = nowMs
      try {
        if (typeof $anilist !== "undefined" && typeof $anilist.refreshAnimeCollection === "function") {
          $anilist.refreshAnimeCollection()
        }
      } catch (e) {}
    }

    function titleMatchesAny(candidateText, titleList) {
      const norm = normalizeTitle(candidateText)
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
      if (explicit && explicit.length > 0) {
        return explicit
      }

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

    async function runCarouselFilter(bypassCache) {
      const homeRoot = await ctx.dom.queryOne(HOME_ROOT)
      if (!homeRoot) return

      const sets = enabled ? getListedAnimeSets(bypassCache) : { ids: {}, titles: [] }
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

    async function applyCarouselExclusion(bypassCache) {
      if (filteringCards) {
        filterAgain = true
        return
      }
      filteringCards = true
      try {
        do {
          filterAgain = false
          await runCarouselFilter(bypassCache)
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
        try {
          el = ctx.dom.asElement(id)
        } catch (e) {
          el = null
        }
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
        try {
          optionUnlisten[i]()
        } catch (e) {}
      }
      optionUnlisten = []

      container.setInnerHTML(optionInnerHTML())

      ctx.setTimeout(async () => {
        await bindButton(BTN_ID, container, async () => {
          enabled = !enabled
          try {
            $storage.set(EXCLUDE_KEY, enabled)
          } catch (e) {}
          await applyCarouselExclusion(false)
        })

        await bindButton(SYNC_BTN_ID, container, async () => {
          isSyncing = true
          await drawModalControl(container)
          syncAniListAccountCollection()
          ctx.setTimeout(async () => {
            isSyncing = false
            await drawModalControl(container)
            await applyCarouselExclusion(true)
          }, 500)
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

    ctx.dom.onReady(() => {
      injectModalButton()
      applyCarouselExclusion(false)

      ctx.dom.observe('[role="dialog"]', () => {
        injectModalButton()
      })

      ctx.dom.observe(END_DIVIDER, () => {
        autoRefreshIfStale()
        applyCarouselExclusion(false)
      })
    })

    ctx.dom.onMainTabReady(() => {
      injectingModal = false
      filteringCards = false
      autoRefreshIfStale()
      applyCarouselExclusion(false)
    })

    ctx.screen.onNavigate((e) => {
      if (e.pathname === "/") {
        autoRefreshIfStale()
        ctx.setTimeout(() => applyCarouselExclusion(false), 400)
      }
    })
  })
}
