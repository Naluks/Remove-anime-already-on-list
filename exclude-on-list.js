/// <reference path="./plugin.d.ts" />
/// <reference path="./app.d.ts" />

/**
 * Exclude Anime on List
 *
 * Hides anime that are already on your AniList lists from the "Anime Carousel"
 * rows of the Seanime home screen. The "Configure Anime Carousel" dialog gets,
 * per carousel: an exclude on/off toggle, a "Number of shows" option and a Sync
 * button.
 *
 * Hidden cards are replaced by the next anime the row already loaded. The
 * check also reacts live to the native cards (adding an anime to a list from
 * a card hides it immediately).
 *
 * Implementation notes (Goja runtime):
 *  - No async/await and no `new Promise`: ctx.dom calls are chained with .then().
 *  - The control row is built once with ctx.dom.createElement() and updated with
 *    setText()/setCssText(). It is never re-rendered with setInnerHTML(), so the
 *    click listeners stay attached.
 *  - The whole plugin lives inside the $ui.register callback: Seanime runs that
 *    callback in its own VM, so nothing declared outside it is visible there.
 *  - Data comes from $anilist.getRawAnimeCollection() / getAnimeCollection()
 *    (every list, custom lists included). No AniList token is needed.
 *  - The account name comes from $database.anilist.getUsername().
 *  - Home cards expose data-media-id (AniList id) and data-media-mal-id (MAL id),
 *    so matching is done on ids. Title matching is only a fallback.
 */

function init() {
  // Fires the moment an entry is added/edited (before AniList even answers) and
  // tells the UI through $store, so the card disappears instantly. The hook runs
  // in its own VM: it must stay self-contained.
  $app.onPreUpdateEntry(function (e) {
    try {
      if (e && e.mediaId) {
        var seq = ($store.get("rw_added_seq") || 0) + 1
        $store.set("rw_added_seq", seq)
        $store.set("rw_added", { id: e.mediaId, seq: seq })
      }
    } catch (err) {}
    e.next()
  })

  // NOTE: Seanime serializes this callback and runs it in a separate VM, so
  // everything it uses (state, helpers, constants) MUST be defined inside it.
  $ui.register(function (ctx) {
  var LAST_SYNC_KEY = "exclude_anime_on_list_last_sync"
  var ACCOUNT_NAME_KEY = "exclude_anime_on_list_account_name"
  var AL_IDS_KEY = "exclude_anime_on_list_al_ids_v2"
  var MAL_IDS_KEY = "exclude_anime_on_list_mal_ids_v2"
  var TITLES_KEY = "exclude_anime_on_list_titles_v2"
  var ROW_SETTINGS_KEY = "exclude_anime_on_list_rows_v1"
  var MAX_SHOWS = 50
  var PENDING_TTL_MS = 2 * 60 * 1000

  var AUTO_SYNC_COOLDOWN_MS = 60 * 1000

  // Shared by the collection hook and the UI.
  var state = {
    pending: {}, // anime just added from the UI, hidden before AniList confirms: { id: timestamp }
    rows: {}, // per carousel (keyed by its name): { exclude: boolean, limit: number }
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
    var rows = safeGet(ROW_SETTINGS_KEY)
    if (rows && typeof rows === "object") state.rows = rows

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

  // ---------------------------------------------------------------------------
  // Per-carousel settings
  // ---------------------------------------------------------------------------

  function rowKey(name) {
    return String(name || "").trim().toLowerCase()
  }

  // Carousels never configured keep the previous behaviour: exclusion on, default size.
  function getRow(name) {
    var r = state.rows[rowKey(name)]
    return {
      exclude: r && typeof r.exclude === "boolean" ? r.exclude : true,
      limit: r && typeof r.limit === "number" && r.limit > 0 ? Math.min(r.limit, MAX_SHOWS) : 0,
    }
  }

  function setRow(name, patch) {
    var key = rowKey(name)
    var cur = getRow(name)
    if (patch.exclude !== undefined) cur.exclude = patch.exclude
    if (patch.limit !== undefined) cur.limit = patch.limit
    state.rows[key] = cur
    safeSet(ROW_SETTINGS_KEY, state.rows)
  }

  function moveRow(fromName, toName) {
    var from = rowKey(fromName)
    var to = rowKey(toName)
    if (!from || !to || from === to || !state.rows[from]) return
    state.rows[to] = state.rows[from]
    delete state.rows[from]
    safeSet(ROW_SETTINGS_KEY, state.rows)
  }

  // ---------------------------------------------------------------------------
  // UI
  // ---------------------------------------------------------------------------

  var CONTROL_ATTR = "data-exclude-list-option"
  var CONTROL_SELECTOR = "[" + CONTROL_ATTR + "]"
  var DIALOG_SELECTOR = '[role="dialog"]'
  var DIALOG_TITLE = "Configure Anime Carousel"
  var HOME_DIVIDER_SELECTOR = "[data-home-screen] [data-home-screen-item-divider]"
  // One element per home item that is a "space-y-0" row (Anime Carousel rows included).
  var ROW_SELECTOR = "[data-home-screen] [data-page-wrapper].space-y-0"
  var ROW_CARD_SELECTOR =
    '[role="region"] [data-media-entry-card-container][data-media-type="anime"]'
  var CARD_SELECTOR = ROW_SELECTOR + " " + ROW_CARD_SELECTOR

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
  var STEP_CSS =
    "width:2rem;height:2rem;display:inline-flex;align-items:center;justify-content:center;" +
    "border-radius:0.5rem;font-size:1rem;font-weight:600;cursor:pointer;" +
    "background:rgba(255,255,255,0.06);color:#e4e4e7;border:1px solid rgba(255,255,255,0.12)"

  var isSyncing = false
  var injecting = false
  var controls = null // controls of the open dialog
  var stopObservers = []
  var processScheduled = false

  // ---- control rows (inside "Configure Anime Carousel") --------------------

  function accountText() {
    return "anilist account: " + (state.accountName || "(not detected)")
  }

  function statusText() {
    return isSyncing ? "" : state.lastSyncText || ""
  }

  function limitText(limit) {
    return limit > 0 ? String(limit) : "Default"
  }

  function refreshControls() {
    if (!controls) return
    try {
      var row = getRow(controls.key)
      controls.account.setText(accountText())
      controls.status.setText(statusText())
      controls.syncBtn.setText(isSyncing ? "Syncing..." : "Sync")
      controls.toggleBtn.setText(row.exclude ? "Enabled" : "Disabled")
      controls.toggleBtn.setCssText(row.exclude ? ENABLED_CSS : DISABLED_CSS)
      controls.countVal.setText(limitText(row.limit))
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

  // The carousel being configured is identified by the dialog's "Name" field.
  function readDialogName(dialog) {
    return dialog.query("input").then(function (inputs) {
      if (!inputs || inputs.length === 0) return ""
      return inputs[0].getProperty("value").then(function (v) {
        return String(v || "").trim()
      })
    })
  }

  function buildControl(dialog, startKey) {
    var ROW_CSS =
      "display:flex;align-items:center;justify-content:space-between;gap:0.75rem"
    var DESC_CSS = "font-size:0.75rem;opacity:0.65;margin-top:0.15rem"
    var TITLE_CSS = "font-size:0.875rem;font-weight:600;color:#fff"
    var start = getRow(startKey)

    return createAll([
      ["div", "margin-top:1rem;padding-top:0.85rem;border-top:1px solid rgba(255,255,255,0.08);display:flex;flex-direction:column;gap:1rem"], // 0 wrap
      ["div", ROW_CSS], // 1 row A
      ["div", "flex:1"], // 2 left A
      ["div", TITLE_CSS, "Exclude anime on list"], // 3 title A
      [
        "p",
        DESC_CSS,
        "Hide anime already in your AniList lists (Watching, Planning, Completed, Dropped, Custom). Applies to this carousel only.",
      ], // 4 desc A
      ["p", "display:flex;align-items:center;gap:0.4rem;font-size:0.75rem;opacity:0.85;margin-top:0.3rem"], // 5 status line
      ["span", "", accountText()], // 6 account
      ["button", SYNC_CSS, "Sync"], // 7 sync button
      ["span", "opacity:0.65", statusText()], // 8 status
      ["button", start.exclude ? ENABLED_CSS : DISABLED_CSS, start.exclude ? "Enabled" : "Disabled"], // 9 toggle
      ["div", ROW_CSS], // 10 row B
      ["div", "flex:1"], // 11 left B
      ["div", TITLE_CSS, "Number of shows"], // 12 title B
      [
        "p",
        DESC_CSS,
        "Most anime this carousel shows. Default shows everything the carousel loaded. Hidden anime are replaced by the next ones it loaded.",
      ], // 13 desc B
      ["div", "display:flex;align-items:center;gap:0.5rem"], // 14 stepper
      ["button", STEP_CSS, "-"], // 15 minus
      ["span", "min-width:3.5rem;text-align:center;font-size:0.875rem;font-weight:600;color:#fff", limitText(start.limit)], // 16 value
      ["button", STEP_CSS, "+"], // 17 plus
    ]).then(function (els) {
      var wrap = els[0]
      wrap.setAttribute(CONTROL_ATTR, "true")
      els[7].setAttribute("type", "button")
      els[9].setAttribute("type", "button")
      els[15].setAttribute("type", "button")
      els[17].setAttribute("type", "button")

      els[5].append(els[6])
      els[5].append(els[7])
      els[5].append(els[8])
      els[2].append(els[3])
      els[2].append(els[4])
      els[2].append(els[5])
      els[1].append(els[2])
      els[1].append(els[9])

      els[14].append(els[15])
      els[14].append(els[16])
      els[14].append(els[17])
      els[11].append(els[12])
      els[11].append(els[13])
      els[10].append(els[11])
      els[10].append(els[14])

      wrap.append(els[1])
      wrap.append(els[10])

      var c = {
        key: startKey,
        openKey: startKey,
        account: els[6],
        status: els[8],
        syncBtn: els[7],
        toggleBtn: els[9],
        countVal: els[16],
      }

      // Re-read the Name field so the right carousel gets the change even if
      // the user renamed it while the dialog is open.
      function withKey(fn) {
        readDialogName(dialog).then(
          function (name) {
            if (name) c.key = name
            fn()
          },
          function () {
            fn()
          }
        )
      }

      c.toggleBtn.addEventListener("click", function () {
        withKey(function () {
          setRow(c.key, { exclude: !getRow(c.key).exclude })
          refreshControls()
          scheduleProcess(0)
        })
      })

      function changeLimit(delta) {
        withKey(function () {
          var next = getRow(c.key).limit + delta
          if (next < 0) next = 0
          if (next > MAX_SHOWS) next = MAX_SHOWS
          setRow(c.key, { limit: next })
          refreshControls()
          scheduleProcess(0)
        })
      }
      els[15].addEventListener("click", function () {
        changeLimit(-1)
      })
      els[17].addEventListener("click", function () {
        changeLimit(1)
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
          scheduleProcess(0)
        }, 60)
      })

      return { wrap: wrap, controls: c }
    })
  }

  function findFooterRow(dialog) {
    return dialog.query("button").then(function (buttons) {
      function check(j) {
        if (j < 0) return Promise.resolve(null)
        return buttons[j].getText().then(function (label) {
          label = (label || "").trim()
          if (label === "Save" || label === "Cancel") {
            return buttons[j].getParent().then(function (parent) {
              return { footer: parent, save: label === "Save" ? buttons[j] : null }
            })
          }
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
        return readDialogName(dialog).then(function (name) {
          return findFooterRow(dialog).then(function (found) {
            return buildControl(dialog, name).then(function (built) {
              if (found && found.footer) {
                found.footer.before(built.wrap)
              } else {
                dialog.append(built.wrap)
              }
              controls = built.controls
              refreshControls()
              hookSaveButton(dialog, found && found.footer, built.controls)
              return null
            })
          })
        })
      })
    })
  }

  // If the carousel gets renamed and saved, carry its settings over to the new name.
  function hookSaveButton(dialog, footer, c) {
    if (!footer) return
    footer.query("button").then(function (buttons) {
      function find(j) {
        if (j >= buttons.length) return
        buttons[j].getText().then(function (label) {
          if ((label || "").trim() === "Save") {
            buttons[j].addEventListener("click", function () {
              readDialogName(dialog).then(function (name) {
                if (name && rowKey(name) !== rowKey(c.openKey)) {
                  moveRow(c.openKey, name)
                  c.openKey = name
                  scheduleProcess(400)
                }
              })
            })
          } else {
            find(j + 1)
          }
        })
      }
      find(0)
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

  // ---- home carousels ------------------------------------------------------

  // Native cards carry data-list-data once the anime is on a list, so an anime
  // added through the card's own "+" button is detected immediately.
  function onNativeList(attrs) {
    var raw = attrs["data-list-data"]
    if (!raw || raw === "undefined" || raw === "null" || raw === "{}") return false
    try {
      var parsed = JSON.parse(raw)
      return !!(parsed && parsed.status)
    } catch (e) {
      return false
    }
  }

  function isListed(attrs) {
    var id = attrs["data-media-id"]
    var mal = attrs["data-media-mal-id"]
    if (id && state.alIds[String(id)]) return true
    if (mal && state.malIds[String(mal)]) return true
    if (id && state.pending[String(id)]) {
      if (Date.now() - state.pending[String(id)] < PENDING_TTL_MS) return true
      delete state.pending[String(id)]
    }
    return onNativeList(attrs)
  }

  function hideCard(card) {
    card.setAttribute("data-rw-hidden", "true")
    card.setCssText("display: none !important;")
  }

  function showCard(card) {
    card.removeAttribute("data-rw-hidden")
    card.removeStyle("display")
  }

  // Fallback for a card without ids: compare the poster alt text to listed titles.
  function titleListed(card) {
    return card.query("img").then(function (imgs) {
      for (var i = 0; i < imgs.length; i++) {
        var alt = imgs[i].attributes && imgs[i].attributes["alt"]
        var norm = normalizeTitle(alt)
        if (norm.length >= 4 && state.titles[norm]) return true
      }
      return false
    })
  }

  // Decides which cards of one carousel are visible: skip the ones on a list
  // (when exclusion is on), then keep at most `limit` of the rest. The cards
  // after the limit stay loaded, so they take the place of anything hidden.
  function processRow(row) {
    return row.query(ROW_CARD_SELECTOR).then(function (cards) {
      if (!cards || cards.length === 0) return null
      return row.query("h2").then(function (titles) {
        var nameP = titles && titles[0] ? titles[0].getText() : Promise.resolve("")
        return nameP.then(function (name) {
          var settings = getRow(name)
          var shown = 0

          function step(i) {
            if (i >= cards.length) return Promise.resolve(null)
            var card = cards[i]
            var attrs = card.attributes || {}
            var hidden = attrs["data-rw-hidden"] === "true"
            var hasId = !!(attrs["data-media-id"] || attrs["data-media-mal-id"])

            var listedP = !settings.exclude
              ? Promise.resolve(false)
              : hasId
                ? Promise.resolve(isListed(attrs))
                : titleListed(card)

            return listedP.then(function (listed) {
              var wantHidden = listed
              if (!wantHidden) {
                if (settings.limit > 0 && shown >= settings.limit) {
                  wantHidden = true
                } else {
                  shown++
                }
              }
              if (wantHidden && !hidden) hideCard(card)
              else if (!wantHidden && hidden) showCard(card)
              return step(i + 1)
            })
          }
          return step(0)
        })
      })
    })
  }

  function processAllRows() {
    return ctx.dom.query(ROW_SELECTOR).then(function (rows) {
      function next(i) {
        if (!rows || i >= rows.length) return Promise.resolve(null)
        return processRow(rows[i]).then(function () {
          return next(i + 1)
        })
      }
      return next(0)
    })
  }

  // Coalesces bursts of DOM changes into a single pass. Filtering always comes
  // first; the (blocking) AniList refresh only runs afterwards.
  function scheduleProcess(delay) {
    if (processScheduled) return
    processScheduled = true
    ctx.setTimeout(function () {
      processScheduled = false
      processAllRows()
        .then(function () {
          var synced = false
          try {
            synced = maybeAutoSync()
          } catch (e) {
            console.error("Auto sync failed:", e)
          }
          return synced ? processAllRows() : null
        })
        .then(null, function (err) {
          console.error("Failed to filter home carousel cards:", err)
        })
    }, delay === undefined ? 40 : delay)
  }

  // ---- wiring ----------------------------------------------------------------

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
      // Fires for new cards and whenever a card changes (e.g. its list status).
      var cardObs = ctx.dom.observe(CARD_SELECTOR, function () {
        scheduleProcess(40)
      })
      stopObservers.push(cardObs[0])
    } catch (e) {
      console.error("Could not observe cards:", e)
    }

    try {
      var dividerObs = ctx.dom.observe(HOME_DIVIDER_SELECTOR, function () {
        scheduleProcess(40)
      })
      stopObservers.push(dividerObs[0])
    } catch (e) {}
  }

  try {
    $store.watch("rw_added", function (v) {
      if (v && v.id) {
        state.pending[String(v.id)] = Date.now()
        scheduleProcess(0)
      }
    })
  } catch (e) {
    console.error("Could not watch for added anime:", e)
  }

  ctx.dom.onReady(function () {
    startObservers()
    scheduleProcess(0)
  })

  ctx.dom.onMainTabReady(function () {
    injecting = false
    scheduleProcess(0)
  })

  ctx.screen.onNavigate(function (e) {
    if (e && e.pathname === "/") scheduleProcess(400)
  })
  })
}
