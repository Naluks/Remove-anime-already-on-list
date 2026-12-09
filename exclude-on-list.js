function init() {
  $ui.register((ctx) => {
    const EXCLUDE_KEY = "exclude_anime_on_list_enabled"
    const CONTROL_ID = "rw-exclude-on-list-control"
    const BTN_ID = "rw-exclude-on-list-btn"

    const storedEnabled = $storage.get(EXCLUDE_KEY)
    let excludeOnList = typeof storedEnabled === "boolean" ? storedEnabled : true

    function normalizeTitle(str) {
      return String(str || "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim()
    }

    function getListedAnimeSets() {
      const ids = {}
      const titles = {}

      function collectFromCollection(col) {
        const mlc =
          (col && (col.MediaListCollection || col.mediaListCollection)) || null
        const lists = (mlc && mlc.lists) || []
        for (let i = 0; i < lists.length; i++) {
          const entries = (lists[i] && lists[i].entries) || []
          for (let j = 0; j < entries.length; j++) {
            const media = entries[j] && entries[j].media
            if (!media) continue
            if (media.id !== undefined && media.id !== null) {
              ids[String(media.id)] = true
            }
            const t = media.title || {}
            const candidates = [t.userPreferred, t.romaji, t.english, t.native]
            for (let k = 0; k < candidates.length; k++) {
              const norm = normalizeTitle(candidates[k])
              if (norm) titles[norm] = true
            }
          }
        }
      }

      try {
        if (typeof $anilist !== "undefined") {
          if (typeof $anilist.getAnimeCollection === "function") {
            collectFromCollection($anilist.getAnimeCollection(false))
          }
          if (typeof $anilist.getRawAnimeCollection === "function") {
            collectFromCollection($anilist.getRawAnimeCollection(false))
          }
        }
      } catch (err) {
        console.error("Failed to read AniList collections:", err)
      }

      return { ids: ids, titles: titles }
    }

    function cardMatchesUserList(cardEl, sets) {
      if (!cardEl) return false

      const attrCandidates = [
        cardEl.getAttribute("data-media-id"),
        cardEl.getAttribute("data-id"),
        cardEl.getAttribute("id"),
        cardEl.getAttribute("href"),
      ]
      for (let i = 0; i < attrCandidates.length; i++) {
        const raw = String(attrCandidates[i] || "")
        const match = raw.match(/(?:id=|media\/|entry\?id=)(\d+)/) || raw.match(/(\d+)/)
        if (match && sets.ids[match[1]]) {
          return true
        }
      }

      const link = cardEl.querySelector("a[href]")
      if (link) {
        const href = String(link.getAttribute("href") || "")
        const m = href.match(/(?:id=|media\/|entry\?id=)(\d+)/)
        if (m && sets.ids[m[1]]) return true
      }

      const textEls = cardEl.querySelectorAll("p, h2, h3, h4, span, a")
      for (let i = 0; i < textEls.length; i++) {
        const txt = normalizeTitle(textEls[i].textContent)
        if (txt && sets.titles[txt]) {
          return true
        }
      }

      return false
    }

    function applyCarouselExclusion() {
      const homeRoot = document.querySelector("[data-home-screen]") || document.querySelector("main")
      if (!homeRoot) return

      const sets = excludeOnList ? getListedAnimeSets() : { ids: {}, titles: {} }
      const carousels = homeRoot.querySelectorAll("section, [data-home-screen-item]")

      for (let c = 0; c < carousels.length; c++) {
        const carousel = carousels[c]
        // Skip the dedicated "Recently watched" plugin row if present
        if (carousel.hasAttribute("data-rw-row") || carousel.id === "rw-home-section") {
          continue
        }

        const cards = carousel.querySelectorAll(
          '[data-media-card], [class*="MediaEntryCard"], [class*="AnimeCard"], .swiper-slide, [role="group"]'
        )
        for (let i = 0; i < cards.length; i++) {
          const card = cards[i]
          if (!excludeOnList) {
            card.style.display = ""
            continue
          }
          card.style.display = cardMatchesUserList(card, sets) ? "none" : ""
        }
      }
    }

    function paintToggleButton(btn) {
      if (!btn) return
      btn.textContent = excludeOnList ? "Exclude anime on list: ON" : "Exclude anime on list: OFF"
      btn.setAttribute("aria-pressed", excludeOnList ? "true" : "false")
      btn.style.padding = "0.4rem 0.85rem"
      btn.style.borderRadius = "0.5rem"
      btn.style.fontSize = "0.875rem"
      btn.style.fontWeight = "600"
      btn.style.cursor = "pointer"
      btn.style.border = "1px solid rgba(255,255,255,0.12)"
      btn.style.background = excludeOnList
        ? "rgba(97, 82, 223, 0.28)"
        : "rgba(255, 255, 255, 0.06)"
      btn.style.color = excludeOnList ? "#d6d2ff" : "#e4e4e7"
    }

    function injectModalButton() {
      const dialogs = document.querySelectorAll('[role="dialog"]')
      for (let i = 0; i < dialogs.length; i++) {
        const dialog = dialogs[i]
        const text = dialog.textContent || ""
        if (text.indexOf("Configure Anime Carousel") === -1) continue
        if (dialog.querySelector("#" + CONTROL_ID)) continue

        const footerButtons = dialog.querySelectorAll("button")
        let targetParent = null
        for (let j = footerButtons.length - 1; j >= 0; j--) {
          const b = footerButtons[j]
          const label = (b.textContent || "").trim()
          if (label === "Save" || label === "Cancel") {
            targetParent = b.parentElement
            break
          }
        }

        const container = document.createElement("div")
        container.id = CONTROL_ID
        container.style.display = "flex"
        container.style.alignItems = "center"
        container.style.justifyContent = "space-between"
        container.style.gap = "0.75rem"
        container.style.marginTop = "1rem"
        container.style.paddingTop = "0.75rem"
        container.style.borderTop = "1px solid rgba(255,255,255,0.08)"

        const helper = document.createElement("span")
        helper.textContent = "Hides anime in Watching, Planning, Completed, Dropped & Custom lists"
        helper.style.fontSize = "0.75rem"
        helper.style.opacity = "0.65"

        const btn = document.createElement("button")
        btn.type = "button"
        btn.id = BTN_ID
        paintToggleButton(btn)

        btn.addEventListener("click", (ev) => {
          ev.preventDefault()
          ev.stopPropagation()
          excludeOnList = !excludeOnList
          $storage.set(EXCLUDE_KEY, excludeOnList)
          paintToggleButton(btn)
          applyCarouselExclusion()
        })

        container.appendChild(helper)
        container.appendChild(btn)

        if (targetParent && targetParent.parentElement) {
          targetParent.parentElement.insertBefore(container, targetParent)
        } else {
          dialog.appendChild(container)
        }
      }
    }

    ctx.dom.onReady(() => {
      injectModalButton()
      applyCarouselExclusion()

      ctx.dom.observe('[role="dialog"]', () => {
        injectModalButton()
      })

      ctx.dom.observe("[data-home-screen]", () => {
        applyCarouselExclusion()
      })
    })

    if (ctx.screen && ctx.screen.onNavigate) {
      ctx.screen.onNavigate(() => {
        ctx.setTimeout(() => {
          injectModalButton()
          applyCarouselExclusion()
        }, 250)
      })
    }
  })
}