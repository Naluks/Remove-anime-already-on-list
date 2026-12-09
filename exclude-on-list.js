/// <reference path="./plugin.d.ts" />
/// <reference path="./app.d.ts" />

/**
 * Exclude Anime on List
 *
 * Hides anime that are already on your AniList lists from the "Anime Carousel"
 * rows of the Seanime home screen, and adds an on/off + Sync control to the
 * "Configure Anime Carousel" dialog.
 *
 * Implementation notes (Goja runtime):
 *  - No async/await and no `new Promise`: ctx.dom calls are chained with .then().
 *  - The control row is built once with ctx.dom.createElement() and updated with
 *    setText()/setCssText(). It is never re-rendered with setInnerHTML(), so the
 *    click listeners stay attached.
 *  - Data comes from $anilist.getRawAnimeCollection() / getAnimeCollection()
 *    (every list, custom lists included). No AniList token is needed.
 *  - The account name comes from $database.anilist.getUsername().
 *  - Home cards expose data-media-id (AniList id) and data-media-mal-id (MAL id),
 *    so matching is done on ids. Title matching is only a fallback.
 */

function init() {
  var EXCLUDE_KEY = "exclude_anime_on_list_enabled"
  var LAST_SYNC_KEY = "exclude_anime_on_list_last_sync"
  var ACCOUNT_NAME_KEY = "exclude_anime_on_list_account_name"
  var AL_IDS_KEY = "exclude_anime_on_list_al_ids_v2"
  var MAL_IDS_KEY = "exclude_anime_on_list_mal_ids_v2"
  var TITLES_KEY = "exclude_anime_on_list_titles_v2"

  var AUTO_SYNC_COOLDOWN_MS = 60 * 1000

  // Shared by the collection hook and the UI.
  var state = {
    enabled: true,
    alIds: {},
    malIds: {},
    titles: {},
    accountName: "",
    lastSyncText: "",
    lastPullAt: 0,
  }

  function safeGet(key) {
    try {
      return $storage.get(key)
    } catch (e) {
      return undefined
    }
  }

  function safeSet(key, value) {
    try {
      $storage.set(key, value)
    } catch (e) {}
  }

  function loadState() {
    var en = safeGet(EXCLUDE_KEY)
    if (typeof en === "boolean") state.enabled = en

    var al = safeGet(AL_IDS_KEY)
    if (al && typeof al === "object") state.alIds = al
    var mal = safeGet(MAL_IDS_KEY)
    if (mal && typeof mal === "object") state.malIds = mal
    var titles = safeGet(TITLES_KEY)
    if (titles && typeof titles === "object") state.titles = titles

    var acct = safeGet(ACCOUNT_NAME_KEY)
    if (typeof acct === "string") state.accountName = acct
    var sync = safeGet(LAST_SYNC_KEY)
    if (typeof sync === "string") state.lastSyncText = sync
  }

  function normalizeTitle(str) {
    return String(str || "")
      .toLowerCase()
      .replace(/\b(season|part|cour)\s*\d+\b/g, " ")
      .replace(/[^a-z0-9]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  }

  function pad2(n) {
    var s = String(n)
    return s.length === 1 ? "0" + s : s
  }

  // ---------------------------------------------------------------------------
  // AniList data
  // ---------------------------------------------------------------------------

  // Reads every entry of the given collections and replaces the cached sets.
  // Returns the number of entries found. An empty result never wipes the cache
  // (a failed fetch must not make every card reappear).
  function ingestCollections(collections) {
    var alIds = {}
    var malIds = {}
    var titles = {}
    var count = 0

    function addTitle(raw) {
      if (!raw) return
      var norm = normalizeTitle(raw)
      // Very short titles would create false positives.
      if (norm.length >= 4) titles[norm] = true
    }

    for (var c = 0; c < collections.length; c++) {
      var col = collections[c]
      var mlc = col && col.MediaListCollection
      var lists = (mlc && mlc.lists) || []
      for (var i = 0; i < lists.length; i++) {
        var entries = (lists[i] && lists[i].entries) || []
        for (var j = 0; j < entries.length; j++) {
          var media = entries[j] && entries[j].media
          if (!media) continue
          count++
          if (media.id !== undefined && media.id !== null) alIds[String(media.id)] = true
          if (media.idMal !== undefined && media.idMal !== null) malIds[String(media.idMal)] = true
          var t = media.title || {}
          addTitle(t.userPreferred)
          addTitle(t.romaji)
          addTitle(t.english)
          addTitle(t.native)
          var syn = media.synonyms || []
          for (var k = 0; k < syn.length; k++) addTitle(syn[k])
        }
      }
    }

    if (count > 0) {
      state.alIds = alIds
      state.malIds = malIds
      state.titles = titles
      safeSet(AL_IDS_KEY, alIds)
      safeSet(MAL_IDS_KEY, malIds)
      safeSet(TITLES_KEY, titles)
    }
    return count
  }

  function readAccountName() {
    try {
      if (typeof $database !== "undefined" && $database.anilist && typeof $database.anilist.getUsername === "function") {
        var name = $database.anilist.getUsername()
        if (typeof name === "string" && name) {
          state.accountName = name
          safeSet(ACCOUNT_NAME_KEY, name)
        }
      }
    } catch (e) {
      console.error("Could not read the AniList username:", e)
    }
    return state.accountName
  }

  // Pulls the user's AniList collection through Seanime. Synchronous.
  // `force` bypasses Seanime's cache so recent AniList changes are picked up.
  function pullAniListData(force) {
    var collections = []
    var failed = false
    try {
      if (typeof $anilist !== "undefined") {
        if (typeof $anilist.getRawAnimeCollection === "function") {
          try {
            collections.push($anilist.getRawAnimeCollection(force === true))
          } catch (e) {
            failed = true
            console.error("getRawAnimeCollection failed:", e)
          }
        }
        if (typeof $anilist.getAnimeCollection === "function") {
          try {
            collections.push($anilist.getAnimeCollection(force === true))
          } catch (e) {
            failed = true
            console.error("getAnimeCollection failed:", e)
          }
        }
      }
    } catch (e) {
      failed = true
      console.error("AniList pull error:", e)
    }

    var total = ingestCollections(collections)
    readAccountName()
    state.lastPullAt = Date.now()

    var now = new Date()
    var hhmm = pad2(now.getHours()) + ":" + pad2(now.getMinutes())
    if (total > 0) {
      state.lastSyncText = "synced " + hhmm + " (" + Object.keys(state.alIds).length + " anime)"
    } else if (failed) {
      state.lastSyncText = "sync failed " + hhmm
    } else {
      state.lastSyncText = "no list data " + hhmm
    }
    safeSet(LAST_SYNC_KEY, state.lastSyncText)
    return total
  }

  // Automatic refresh with a cooldown so Home mutations never spam AniList.
  function maybeAutoSync() {
    var empty = Object.keys(state.alIds).length === 0
    var stale = Date.now() - state.lastPullAt > AUTO_SYNC_COOLDOWN_MS
    if (stale || (empty && state.lastPullAt === 0)) {
      pullAniListData(false)
      return true
    }
    return false
  }

  loadState()

  // Whenever Seanime itself fetches the collection, refresh our cache for free.
  try {
    if (typeof $app !== "undefined" && typeof $app.onGetAnimeCollection === "function") {
      $app.onGetAnimeCollection(function (e) {
        try {
          if (e && e.animeCollection) {
            if (ingestCollections([e.animeCollection]) > 0) {
              state.lastPullAt = Date.now()
            }
          }
        } catch (err) {}
        e.next()
      })
    }
  } catch (e) {}

  // ---------------------------------------------------------------------------
  // UI
  // ---------------------------------------------------------------------------

  $ui.register(function (ctx) {
    var CONTROL_ATTR = "data-exclude-list-option"
    var CONTROL_SELECTOR = "[" + CONTROL_ATTR + "]"
    var DIALOG_SELECTOR = '[role="dialog"]'
    var DIALOG_TITLE = "Configure Anime Carousel"
    var HOME_DIVIDER_SELECTOR = '[data-home-screen] [data-home-screen-item-divider]'
    // Only cards inside "Anime Carousel" home items (carousel region of a
    // space-y-0 page wrapper). "My lists", "Continue watching" etc. are untouched.
    var CARD_SELECTOR =
      '[data-home-screen] [data-page-wrapper].space-y-0 [role="region"] ' +
      '[data-media-entry-card-container][data-media-type="anime"]'

    var ENABLED_CSS =
      "padding:0.45rem 0.9rem;border-radius:0.5rem;font-size:0.875rem;font-weight:600;cursor:pointer;" +
      "background:rgba(97,82,223,0.28);color:#d6d2ff;border:1px solid rgba(97,82,223,0.5)"
    var DISABLED_CSS =
      "padding:0.45rem 0.9rem;border-radius:0.5rem;font-size:0.875rem;font-weight:600;cursor:pointer;" +
      "background:rgba(255,255,255,0.06);color:#e4e4e7;border:1px solid rgba(255,255,255,0.12)"
    var SYNC_CSS =
      "display:inline-flex;align-items:center;padding:0.1rem 0.45rem;border-radius:0.35rem;" +
      "font-size:0.75rem;line-height:1.2;font-weight:500;cursor:pointer;" +
      "background:rgba(255,255,255,0.07);color:#e4e4e7;border:1px solid rgba(255,255,255,0.14)"

    var isSyncing = false
    var injecting = false
    var controls = null // { account, status, syncBtn, toggleBtn } of the open dialog
    var stopObservers = []

    // ---- control row -------------------------------------------------------

    function accountText() {
      return "anilist account: " + (state.accountName || "(not detected)")
    }

    function statusText() {
      return isSyncing ? "" : state.lastSyncText || ""
    }

    function refreshControls() {
      if (!controls) return
      try {
        controls.account.setText(accountText())
        controls.status.setText(statusText())
        controls.syncBtn.setText(isSyncing ? "Syncing..." : "Sync")
        controls.toggleBtn.setText(state.enabled ? "Enabled" : "Disabled")
        controls.toggleBtn.setCssText(state.enabled ? ENABLED_CSS : DISABLED_CSS)
      } catch (e) {
        // The dialog was closed; the next injection replaces `controls`.
        controls = null
      }
    }

    function mk(tag, css, text) {
      return ctx.dom.createElement(tag).then(function (el) {
        if (css) el.setCssText(css)
        if (text !== undefined && text !== null) el.setText(text)
        return el
      })
    }

    function createAll(specs, i, out) {
      i = i || 0
      out = out || []
      if (i >= specs.length) return Promise.resolve(out)
      var s = specs[i]
      return mk(s[0], s[1], s[2]).then(function (el) {
        out.push(el)
        return createAll(specs, i + 1, out)
      })
    }

    function buildControl() {
      return createAll([
        ["div", "display:flex;align-items:center;justify-content:space-between;gap:0.75rem;margin-top:1rem;padding-top:0.85rem;border-top:1px solid rgba(255,255,255,0.08)"], // 0 row
        ["div", "flex:1"], // 1 left column
        ["div", "font-size:0.875rem;font-weight:600;color:#fff", "Exclude anime on list"], // 2 title
        [
          "p",
          "font-size:0.75rem;opacity:0.65;margin-top:0.15rem",
          "Hide anime already in your AniList lists (Watching, Planning, Completed, Dropped, Custom).",
        ], // 3 description
        ["p", "display:flex;align-items:center;gap:0.4rem;font-size:0.75rem;opacity:0.85;margin-top:0.3rem"], // 4 status line
        ["span", "", accountText()], // 5 account
        ["button", SYNC_CSS, "Sync"], // 6 sync button
        ["span", "opacity:0.65", statusText()], // 7 status
        ["button", state.enabled ? ENABLED_CSS : DISABLED_CSS, state.enabled ? "Enabled" : "Disabled"], // 8 toggle
      ]).then(function (els) {
        var row = els[0]
        row.setAttribute(CONTROL_ATTR, "true")
        els[6].setAttribute("type", "button")
        els[8].setAttribute("type", "button")

        els[4].append(els[5])
        els[4].append(els[6])
        els[4].append(els[7])
        els[1].append(els[2])
        els[1].append(els[3])
        els[1].append(els[4])
        row.append(els[1])
        row.append(els[8])

        var c = { account: els[5], status: els[7], syncBtn: els[6], toggleBtn: els[8] }

        c.toggleBtn.addEventListener("click", function () {
          state.enabled = !state.enabled
          safeSet(EXCLUDE_KEY, state.enabled)
          refreshControls()
          applyToAllCards()
        })

        c.syncBtn.addEventListener("click", function () {
          if (isSyncing) return
          isSyncing = true
          refreshControls()
          // Let the "Syncing..." label reach the screen before the blocking pull.
          ctx.setTimeout(function () {
            try {
              pullAniListData(true)
              try {
                $anilist.refreshAnimeCollection()
              } catch (e) {}
            } catch (err) {
              console.error("Manual sync failed:", err)
            }
            isSyncing = false
            refreshControls()
            applyToAllCards()
          }, 60)
        })

        return { row: row, controls: c }
      })
    }

    function findFooterRow(dialog) {
      return dialog.query("button").then(function (buttons) {
        function check(j) {
          if (j < 0) return Promise.resolve(null)
          return buttons[j].getText().then(function (label) {
            label = (label || "").trim()
            if (label === "Save" || label === "Cancel") return buttons[j].getParent()
            return check(j - 1)
          })
        }
        return check(buttons.length - 1)
      })
    }

    function injectIntoDialog(dialog) {
      return dialog.getText().then(function (text) {
        if (!text || text.indexOf(DIALOG_TITLE) === -1) return null
        return dialog.query(CONTROL_SELECTOR).then(function (existing) {
          if (existing && existing.length > 0) return null
          return findFooterRow(dialog).then(function (footer) {
            return buildControl().then(function (built) {
              if (footer) {
                footer.before(built.row)
              } else {
                dialog.append(built.row)
              }
              controls = built.controls
              refreshControls()
              return null
            })
          })
        })
      })
    }

    function injectControl(dialogs) {
      if (injecting || !dialogs || dialogs.length === 0) return
      injecting = true
      function next(i) {
        if (i >= dialogs.length) return Promise.resolve(null)
        return injectIntoDialog(dialogs[i]).then(function () {
          return next(i + 1)
        })
      }
      next(0).then(
        function () {
          injecting = false
        },
        function (err) {
          injecting = false
          console.error("Could not add the Exclude anime on list control:", err)
        }
      )
    }

    // ---- card filtering ----------------------------------------------------

    function isListed(attrs) {
      var id = attrs["data-media-id"]
      var mal = attrs["data-media-mal-id"]
      if (id && state.alIds[String(id)]) return true
      if (mal && state.malIds[String(mal)]) return true
      return false
    }

    function hideCard(card) {
      card.setAttribute("data-rw-hidden", "true")
      card.setCssText("display: none !important;")
    }

    function showCard(card) {
      card.removeAttribute("data-rw-hidden")
      card.removeStyle("display")
    }

    // Only touches the DOM when a card actually has to change, so the observer
    // that calls this never retriggers itself.
    function applyToCards(cards) {
      if (!cards) return
      for (var i = 0; i < cards.length; i++) {
        var card = cards[i]
        var attrs = card.attributes || {}
        var hidden = attrs["data-rw-hidden"] === "true"

        if (!state.enabled) {
          if (hidden) showCard(card)
          continue
        }

        var hasId = !!(attrs["data-media-id"] || attrs["data-media-mal-id"])
        if (hasId) {
          var listed = isListed(attrs)
          if (listed && !hidden) hideCard(card)
          else if (!listed && hidden) showCard(card)
        } else if (!hidden) {
          applyTitleFallback(card)
        }
      }
    }

    // Fallback for a card without ids: compare the poster alt text to listed titles.
    function applyTitleFallback(card) {
      card.query("img").then(function (imgs) {
        for (var i = 0; i < imgs.length; i++) {
          var alt = imgs[i].attributes && imgs[i].attributes["alt"]
          var norm = normalizeTitle(alt)
          if (norm.length >= 4 && state.titles[norm]) {
            hideCard(card)
            return
          }
        }
      })
    }

    function applyToAllCards() {
      return ctx.dom.query(CARD_SELECTOR).then(
        function (cards) {
          applyToCards(cards)
        },
        function (err) {
          console.error("Failed to filter home carousel cards:", err)
        }
      )
    }

    function onCardsChanged(cards) {
      try {
        maybeAutoSync()
        applyToCards(cards)
      } catch (err) {
        console.error("Card filter error:", err)
      }
    }

    // ---- wiring ------------------------------------------------------------

    function startObservers() {
      for (var i = 0; i < stopObservers.length; i++) {
        try {
          stopObservers[i]()
        } catch (e) {}
      }
      stopObservers = []

      try {
        var dialogObs = ctx.dom.observe(DIALOG_SELECTOR, function (dialogs) {
          injectControl(dialogs)
        })
        stopObservers.push(dialogObs[0])
      } catch (e) {
        console.error("Could not observe dialogs:", e)
      }

      try {
        var cardObs = ctx.dom.observe(CARD_SELECTOR, onCardsChanged)
        stopObservers.push(cardObs[0])
      } catch (e) {
        console.error("Could not observe cards:", e)
      }

      try {
        // Carousel rows are (re)built when the home layout changes.
        var dividerObs = ctx.dom.observe(HOME_DIVIDER_SELECTOR, function () {
          maybeAutoSync()
          applyToAllCards()
        })
        stopObservers.push(dividerObs[0])
      } catch (e) {}
    }

    ctx.dom.onReady(function () {
      maybeAutoSync()
      startObservers()
      applyToAllCards()
    })

    ctx.dom.onMainTabReady(function () {
      injecting = false
      maybeAutoSync()
      applyToAllCards()
    })

    ctx.screen.onNavigate(function (e) {
      if (e && e.pathname === "/") {
        ctx.setTimeout(function () {
          maybeAutoSync()
          applyToAllCards()
        }, 400)
      }
    })
  })
}
