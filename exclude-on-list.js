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
  var HIDDEN_KEY = "exclude_anime_on_list_hidden_v1"
  var POOL_STORE_KEY = "exclude_anime_on_list_pool_v1"
  var ADDED_KEY = "exclude_anime_on_list_added_v1"
  var POOL_STORE_TTL_MS = 6 * 60 * 60 * 1000
  var SEARCH_MODE_KEY = "exclude_anime_on_list_search_mode_v1"
  var MAX_SHOWS = 50
  var PENDING_TTL_MS = 2 * 60 * 1000

  var AUTO_SYNC_COOLDOWN_MS = 60 * 1000

  // Shared by the collection hook and the UI.
  var state = {
    diag: {}, // per carousel: what the replacement logic is doing
    diagFilters: "",
    apiBase: "",
    rowOpts: {}, // carousel filters from the server, by row key (key#N for carousels sharing a name)
    rowOptsList: {}, // all filters of carousels sharing a name, in layout order
    searchMode: "all", // search page: "all" | "exclude" | "only"
    hidden: {}, // anime the user hid with the eye button: { id: title }
    pools: {}, // extra anime already fetched, by row key
    lastLog: {},
    opened: {}, // rows where the user clicked the + card
    wantMore: {}, // rows with a pending + click
    template: null, // layout copied from a native card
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

    var sm = safeGet(SEARCH_MODE_KEY)
    if (sm === "all" || sm === "exclude" || sm === "only") state.searchMode = sm

    var hid = safeGet(HIDDEN_KEY)
    if (hid && typeof hid === "object") state.hidden = hid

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

  function saveHidden() {
    safeSet(HIDDEN_KEY, state.hidden)
  }

  function hiddenCount() {
    return Object.keys(state.hidden).length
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

    var added = safeGet(ADDED_KEY) || {}
    for (var ad in added) {
      if (Date.now() - added[ad] < 10 * 24 * 60 * 60 * 1000) alIds[ad] = true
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
  var processing = false
  var rerun = false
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
      controls.manageBtn.setText(controls.hiddenOpen ? "Close" : "Manage (" + hiddenCount() + ")")
      controls.diag.setText(
        "Replacement anime: " + (state.diag[rowKey(controls.key)] || state.diagFilters || "waiting for the home screen...")
      )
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
      ["p", "font-size:0.75rem;opacity:0.75;margin-top:0.3rem", ""], // 18 replacement status
      ["div", ROW_CSS], // 19 row C (hidden anime)
      ["div", "flex:1"], // 20 left C
      ["div", TITLE_CSS, "Hidden anime"], // 21 title C
      ["p", DESC_CSS, "Anime you hid with the eye button on a replacement card. Unhide them here."], // 22 desc C
      ["button", SYNC_CSS, "Manage"], // 23 manage button
      ["div", "display:flex;flex-direction:column;gap:0.35rem;margin-top:0.5rem"], // 24 hidden list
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
      els[11].append(els[18])
      els[10].append(els[11])
      els[10].append(els[14])

      els[23].setAttribute("type", "button")
      els[20].append(els[21])
      els[20].append(els[22])
      els[19].append(els[20])
      els[19].append(els[23])

      wrap.append(els[1])
      wrap.append(els[10])
      wrap.append(els[19])
      wrap.append(els[24])

      var c = {
        key: startKey,
        openKey: startKey,
        account: els[6],
        status: els[8],
        syncBtn: els[7],
        toggleBtn: els[9],
        countVal: els[16],
        diag: els[18],
        manageBtn: els[23],
        hiddenList: els[24],
        hiddenOpen: false,
        hiddenEls: [],
      }

      function rebuildHiddenList() {
        for (var r = 0; r < c.hiddenEls.length; r++) {
          try {
            c.hiddenEls[r].remove()
          } catch (e) {}
        }
        c.hiddenEls = []
        if (!c.hiddenOpen) return
        var ids = Object.keys(state.hidden)
        if (ids.length === 0) {
          ctx.dom.createElement("p").then(function (p) {
            p.setCssText("font-size:0.75rem;opacity:0.7")
            p.setText("No hidden anime.")
            c.hiddenList.append(p)
            c.hiddenEls.push(p)
          })
          return
        }
        function addItem(i) {
          if (i >= ids.length || !c.hiddenOpen) return
          var id = ids[i]
          ctx.dom.createElement("div").then(function (row) {
            row.setCssText("display:flex;align-items:center;gap:0.5rem;font-size:0.8rem")
            return ctx.dom.createElement("span").then(function (label) {
              label.setCssText("flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap")
              label.setText(String(state.hidden[id] || id))
              return ctx.dom.createElement("button").then(function (btn) {
                btn.setCssText(SYNC_CSS)
                btn.setAttribute("type", "button")
                btn.setText("Unhide")
                btn.addEventListener("click", function () {
                  delete state.hidden[id]
                  saveHidden()
                  rebuildHiddenList()
                  refreshControls()
                  scheduleProcess(0)
                })
                row.append(label)
                row.append(btn)
                c.hiddenList.append(row)
                c.hiddenEls.push(row)
                addItem(i + 1)
              })
            })
          })
        }
        addItem(0)
      }

      c.manageBtn.addEventListener("click", function () {
        c.hiddenOpen = !c.hiddenOpen
        rebuildHiddenList()
        refreshControls()
      })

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
                }
                // The carousel's filters may have changed: reload them and refill.
                ctx.setTimeout(function () {
                  state.pools = {}
                  state.rowOpts = {}
                  loadHomeItems().then(function () {
                    scheduleProcess(0)
                  })
                }, 1500)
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

  // ---- replacement anime (extra cards) --------------------------------------
  //
  // A carousel only ever loads 20 anime. When some are hidden, the plugin asks
  // AniList for the following pages of the SAME search (filters come from the
  // home item options) and shows them as cards built from a native card.

  var EXTRA_BUFFER = 4
  var POOL_PER_PAGE = 50
  var MAX_POOL_PAGE = 12 // 600 anime per carousel at most
  var POOL_TTL_MS = 20 * 60 * 1000
  var HOME_ITEMS_RETRY_MS = 30 * 1000
  var homeItemsLoading = false
  var homeItemsAt = 0
  var networkWarned = false

  function describeOpts(o) {
    var parts = []
    parts.push("sort " + (o.sorting || "SCORE_DESC"))
    parts.push("status " + (o.status && o.status.length ? o.status.join("/") : "RELEASING/FINISHED"))
    if (o.genres && o.genres.length) parts.push("genres " + o.genres.join("/"))
    if (o.format) parts.push("format " + o.format)
    if (o.season) parts.push("season " + o.season)
    if (o.year) parts.push("year " + o.year)
    if (o.countryOfOrigin) parts.push("country " + o.countryOfOrigin)
    return parts.join(", ")
  }

  function errText(err) {
    return String((err && err.message) || err || "unknown error").slice(0, 140)
  }

  var notified = {}

  function setDiag(key, text) {
    if (state.diag[key] === text) return
    state.diag[key] = text
    if (/failed|cannot|not found|no more|waiting for a card/.test(text) && notified[key] !== text) {
      notified[key] = text
      try {
        ctx.toast.warning("Exclude Anime on List (" + key + "): " + text.slice(0, 220))
      } catch (e) {}
    }
    refreshControls()
  }

  function setFiltersDiag(text) {
    if (state.diagFilters === text) return
    state.diagFilters = text
    refreshControls()
  }

  function parseApiBase(baseURI) {
    var m = /^https?:\/\/([^\/:]+)(?::(\d+))?/.exec(String(baseURI || ""))
    return "http://127.0.0.1:" + (m && m[2] ? m[2] : "43211")
  }

  // Reads the carousels' filters from this Seanime server.
  function loadHomeItems() {
    if (homeItemsLoading) return Promise.resolve(null)
    homeItemsLoading = true
    homeItemsAt = Date.now()

    setFiltersDiag("reading the carousel filters...")

    var baseP = state.apiBase
      ? Promise.resolve(state.apiBase)
      : ctx.dom
          .queryOne("html")
          .then(
            function (html) {
              return html ? html.getProperty("baseURI") : ""
            },
            function () {
              return ""
            }
          )
          .then(function (uri) {
            state.apiBase = parseApiBase(uri)
            return state.apiBase
          })

    return baseP
      .then(function (base) {
        return fetch(base + "/api/v1/status/home-items")
      })
      .then(function (res) {
        if (res && res.ok === false) throw new Error("HTTP " + res.status + " (is the server password protected?)")
        return res.json()
      })
      .then(function (json) {
        var items = json && json.data ? json.data : json
        if (!items || typeof items.length !== "number") throw new Error("unexpected response from the server")
        var found = 0
        var seenNames = {}
        for (var i = 0; i < items.length; i++) {
          var it = items[i]
          if (it && it.type === "anime-carousel" && it.options && it.options.name) {
            var hk = rowKey(it.options.name)
            if (!seenNames[hk]) seenNames[hk] = []
            seenNames[hk].push(it.options)
            found++
          }
        }
        state.rowOptsList = seenNames
        for (var nk in seenNames) {
          for (var ni = 0; ni < seenNames[nk].length; ni++) {
            state.rowOpts[ni === 0 ? nk : nk + "#" + ni] = seenNames[nk][ni]
          }
        }
        setFiltersDiag("filters loaded for " + found + " carousel(s)")
        console.log("exclude-anime-on-list: loaded filters for " + found + " carousel(s) from " + state.apiBase)
        return null
      })
      .then(
        function () {
          homeItemsLoading = false
        },
        function (err) {
          homeItemsLoading = false
          setFiltersDiag("cannot read the carousel filters: " + errText(err) + ". Check the network permission of this plugin.")
          console.error("exclude-anime-on-list: cannot read the carousel filters:", err)
        }
      )
  }

  function poolFor(key) {
    var pool = state.pools[key]
    if (!pool || (!pool.loading && Date.now() - pool.createdAt > POOL_TTL_MS)) {
      pool = state.pools[key] = {
        items: [],
        nextPage: 1, // the carousel's own cards are skipped when picking extras
        exhausted: false,
        loading: false,
        createdAt: Date.now(),
      }
      restorePool(key, pool)
    }
    return pool
  }

  // Results are kept between restarts, so opening Seanime doesn't ask AniList again.
  function poolSig(key) {
    return JSON.stringify(state.rowOpts[key] || {})
  }

  function restorePool(key, pool) {
    if (!state.rowOpts[key]) return
    var store = safeGet(POOL_STORE_KEY)
    var e = store && store[key]
    if (!e || e.sig !== poolSig(key) || Date.now() - e.at > POOL_STORE_TTL_MS || !e.items || !e.items.length) return
    pool.items = e.items
    pool.nextPage = e.nextPage || 2
    pool.exhausted = !!e.exhausted
    pool.onList = !!e.onList
    pool.source = e.source || "saved results"
    pool.seen = {}
    for (var i = 0; i < pool.items.length; i++) pool.seen[String(pool.items[i].id)] = true
  }

  function savePool(key) {
    var pool = state.pools[key]
    if (!pool || !pool.items.length || !state.rowOpts[key]) return
    var store = safeGet(POOL_STORE_KEY) || {}
    store[key] = {
      sig: poolSig(key),
      at: Date.now(),
      items: pool.items.slice(0, 80),
      nextPage: pool.nextPage,
      exhausted: pool.exhausted,
      onList: !!pool.onList,
      source: pool.source || "",
    }
    safeSet(POOL_STORE_KEY, store)
  }

  // Same request the Seanime search page uses (POST /api/v1/anilist/list-anime on the local server).
  function listViaServer(o, page) {
    var body = {
      page: page,
      perPage: POOL_PER_PAGE,
      sort: o.sorting ? [o.sorting] : ["SCORE_DESC"],
      status: o.status && o.status.length ? o.status : ["RELEASING", "FINISHED"],
    }
    if (o.genres && o.genres.length) body.genres = o.genres
    if (o.season) body.season = o.season
    if (o.year) body.seasonYear = o.year
    if (o.format) body.format = o.format
    if (o.isAdult) body.isAdult = true
    if (o.countryOfOrigin) body.countryOfOrigin = o.countryOfOrigin
    return fetch(state.apiBase + "/api/v1/anilist/list-anime", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
      .then(function (res) {
        if (res && res.ok === false) throw new Error("local server answered HTTP " + res.status)
        return res.json()
      })
      .then(function (json) {
        var data = json && json.data ? json.data : json
        if (!data || !data.Page) throw new Error((json && json.error) || "unexpected response from the local server")
        return data.Page.media || []
      })
  }

  // Best source: AniList itself leaves out everything on the user's lists (onList: false),
  // so every result is usable. Needs the AniList token.
  var ONLIST_QUERY =
    "query($page:Int,$perPage:Int,$sort:[MediaSort],$status:[MediaStatus],$genres:[String],$season:MediaSeason,$seasonYear:Int,$format:MediaFormat,$country:CountryCode,$isAdult:Boolean){" +
    "Page(page:$page,perPage:$perPage){media(type:ANIME,onList:false,sort:$sort,status_in:$status,genre_in:$genres,season:$season,seasonYear:$seasonYear,format:$format,format_not:MUSIC,countryOfOrigin:$country,isAdult:$isAdult){" +
    "id idMal title{userPreferred romaji english native} coverImage{extraLarge large} season seasonYear startDate{year} meanScore status}}}"

  function listViaOnList(o, page) {
    try {
      var token = ""
      try {
        token = String($database.anilist.getToken() || "")
      } catch (e) {}
      if (!token) return Promise.reject(new Error("no AniList token (approve the token permission)"))
      var vars = {
        page: page,
        perPage: POOL_PER_PAGE,
        sort: o.sorting ? [o.sorting] : ["SCORE_DESC"],
        status: o.status && o.status.length ? o.status : ["RELEASING", "FINISHED"],
      }
      if (o.genres && o.genres.length) vars.genres = o.genres
      if (o.season) vars.season = o.season
      if (o.year) vars.seasonYear = o.year
      if (o.format) vars.format = o.format
      if (o.countryOfOrigin) vars.country = o.countryOfOrigin
      if (o.isAdult) vars.isAdult = true
      var res = $anilist.customQuery({ query: ONLIST_QUERY, variables: vars }, token)
      if (res && res.errors && res.errors.length) throw new Error(String(res.errors[0].message))
      var data = res && res.data ? res.data : res
      if (!data || !data.Page) throw new Error("unexpected AniList response")
      return Promise.resolve(data.Page.media || [])
    } catch (e) {
      return Promise.reject(e)
    }
  }

  // Fallback: ask AniList through the plugin API (note the extra `tags` argument of the real signature).
  function listViaPlugin(o, page) {
    try {
      var res = $anilist.listAnime(
        page,
        undefined,
        POOL_PER_PAGE,
        o.sorting ? [o.sorting] : ["SCORE_DESC"],
        o.status && o.status.length ? o.status : ["RELEASING", "FINISHED"],
        o.genres && o.genres.length ? o.genres : undefined,
        undefined, // tags
        undefined, // averageScoreGreater
        o.season || undefined,
        o.year ? o.year : undefined,
        o.format || undefined,
        o.isAdult || undefined
      )
      return Promise.resolve((res && res.Page && res.Page.media) || [])
    } catch (e) {
      return Promise.reject(e)
    }
  }

  function fetchPoolPage(key) {
    var pool = poolFor(key)
    var o = state.rowOpts[key]
    if (!o) return Promise.resolve(null)
    var page = pool.nextPage
    var pool0 = poolFor(key)
    return listViaOnList(o, page)
      .then(
        function (media) {
          pool0.source = "AniList, anime not on your lists"
          pool0.onList = true
          return media
        },
        function (errA) {
          if (!pool0.onListWarned) {
            pool0.onListWarned = true
            console.warn("exclude-anime-on-list: the onList search is not available, using the normal search:", errA)
          }
          pool0.source = "normal search (" + errText(errA) + ")"
          return listViaServer(o, page)
        }
      )
      .then(null, function (err1) {
        console.warn("exclude-anime-on-list: local search request failed, trying the plugin API:", err1)
        return listViaPlugin(o, page).then(null, function (err2) {
          throw new Error(errText(err1) + " / " + errText(err2))
        })
      })
      .then(function (media) {
        var list = []
        var allowed = o.status && o.status.length ? o.status : ["RELEASING", "FINISHED"]
        pool.seen = pool.seen || {}
        for (var i = 0; i < media.length; i++) {
          var m = media[i]
          if (!m || m.id === undefined || m.id === null) continue
          if (pool.seen[String(m.id)]) continue // pages can overlap
          pool.seen[String(m.id)] = true
          if (m.status && allowed.indexOf(m.status) === -1) continue // honour Finished / Releasing / Not yet released
          var t = m.title || {}
          list.push({
            id: m.id,
            idMal: m.idMal || 0,
            title: t.userPreferred || t.romaji || t.english || "",
            native: t.native || "",
            english: t.english || "",
            romaji: t.romaji || "",
            cover: (m.coverImage && (m.coverImage.extraLarge || m.coverImage.large)) || "",
            season: m.season || "",
            year: m.seasonYear || (m.startDate && m.startDate.year) || "",
            score: m.meanScore || 0,
          })
        }
        // The carousel itself sorts by mean score, so do the same.
        list.sort(function (a, b) {
          return b.score - a.score
        })
        pool.items = pool.items.concat(list)
        pool.nextPage++
        pool.failures = 0
        // Only the real end of AniList's results stops the "+" card; it keeps offering more until the limit is reached.
        if (media.length < POOL_PER_PAGE) pool.exhausted = true
        return null
      })
  }

  // Loads one more page in the background (spaced out to stay friendly to AniList).
  // ---- one AniList request at a time, spaced out (avoids Seanime's "rate limit" toasts) ----------
  var ANI_SPACING_MS = 4000
  var ANI_PRIORITY_SPACING_MS = 700
  var aniQueue = []
  var aniBusy = false
  var aniLastAt = 0

  function enqueueAni(fn, priority) {
    return new Promise(function (resolve, reject) {
      var job = { fn: fn, resolve: resolve, reject: reject, priority: !!priority }
      if (priority) aniQueue.unshift(job)
      else aniQueue.push(job)
      pumpAni()
    })
  }

  function pumpAni() {
    if (aniBusy || aniQueue.length === 0) return
    aniBusy = true
    var job = aniQueue[0]
    var gap = job.priority ? ANI_PRIORITY_SPACING_MS : ANI_SPACING_MS
    var wait = Math.max(0, gap - (Date.now() - aniLastAt))
    ctx.setTimeout(function () {
      aniQueue.shift()
      aniLastAt = Date.now()
      var p
      try {
        p = job.fn()
      } catch (e) {
        p = Promise.reject(e)
      }
      Promise.resolve(p)
        .then(job.resolve, job.reject)
        .then(function () {
          aniLastAt = Date.now()
          aniBusy = false
          pumpAni()
        })
    }, wait)
  }

  function requestMorePool(key, force) {
    var pool = poolFor(key)
    if (pool.loading || pool.exhausted || !state.rowOpts[key]) return
    if (force) {
      pool.retryAt = 0
      pool.failures = 0
    } else if (pool.retryAt && Date.now() < pool.retryAt) return
    pool.loading = true
    enqueueAni(function () {
      return fetchPoolPage(key)
    }, !!force)
      .then(
        function () {
          savePool(key)
          setDiag(key, "loaded " + pool.items.length + " candidates from " + (pool.source || "AniList") + " (page " + (pool.nextPage - 1) + "), " + describeOpts(state.rowOpts[key] || {}))
        },
        function (e) {
          pool.failures = (pool.failures || 0) + 1
          pool.retryAt = Date.now() + 15000 * pool.failures
          setDiag(key, "AniList request failed (click + to retry): " + errText(e))
          console.error("exclude-anime-on-list: could not load more anime:", e)
        }
      )
      .then(function () {
        pool.loading = false
        scheduleProcess(0)
      })
  }

  function availableFromPool(key, nativeIds) {
    var pool = poolFor(key)
    var out = []
    for (var i = 0; i < pool.items.length; i++) {
      var m = pool.items[i]
      var id = String(m.id)
      if (nativeIds[id]) continue
      if (state.alIds[id]) continue
      if (state.hidden[id]) continue
      if (m.idMal && state.malIds[String(m.idMal)]) continue
      if (state.pending[id]) continue
      out.push(m)
    }
    return out
  }

  // A native card that is not on a list is used as the layout of extra cards.
  function ensureTemplate() {
    if (state.template) return Promise.resolve(null)
    return ctx.dom
      .queryOne(CARD_SELECTOR + ":not([data-list-data]):not([data-rw-extra])", { withInnerHTML: true })
      .then(function (el) {
        var inner = el && el.innerHTML
        if (inner) state.template = { cls: (el.attributes && el.attributes["class"]) || "", inner: inner }
        return null
      })
  }

  function esc(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
  }

  function capitalize(str) {
    str = String(str || "").toLowerCase()
    return str.charAt(0).toUpperCase() + str.slice(1)
  }

  var XCSS =
    ".rw-xcard{position:relative}" +
    ".rw-skel{display:flex;align-items:center;justify-content:center}" +
    ".rw-more{border:2px dashed rgba(255,255,255,.18);background:rgba(255,255,255,.03);transition:background .15s,border-color .15s}" +
    ".rw-xcard:hover .rw-more{background:rgba(255,255,255,.08);border-color:rgba(255,255,255,.35)}" +
    ".rw-plus{font-size:3.2rem;font-weight:300;line-height:1;color:rgba(255,255,255,.55)}" +
    ".rw-spin{width:28px;height:28px;border:3px solid rgba(255,255,255,.15);border-top-color:#8b7cf6;border-radius:50%;animation:rw-rot .8s linear infinite}" +
    "@keyframes rw-rot{to{transform:rotate(360deg)}}" +
    "[data-search-page-list][data-rw-search-on]>:not([data-rw-search-results]){position:absolute!important;left:-9999px!important;top:0!important;width:1px!important;height:1px!important;overflow:hidden!important;opacity:0!important;pointer-events:none!important}" +
    ".rw-cover{position:relative;aspect-ratio:6/8;border-radius:var(--radius,0.5rem);overflow:hidden;background:#161616}" +
    ".rw-cover img{width:100%;height:100%;object-fit:cover;transition:transform .3s;pointer-events:none;-webkit-user-drag:none}" +
    ".rw-xcard:hover .rw-cover img{transform:scale(1.08)}" +
    ".rw-over{position:absolute;inset:0;opacity:0;transition:opacity .15s;pointer-events:none;" +
    "background:linear-gradient(to top,rgba(0,0,0,.95),rgba(0,0,0,.55) 60%,rgba(0,0,0,.7));" +
    "display:flex;flex-direction:column;justify-content:flex-end;padding:.6rem;gap:.25rem}" +
    ".rw-xcard:hover .rw-over{opacity:1!important}" +
    ".rw-jp{font-size:1.2rem;font-weight:800;line-height:1.2;color:#fff;overflow:hidden;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical}" +
    ".rw-en{font-size:.78rem;line-height:1.25;color:rgba(255,255,255,.75);overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}" +
    ".rw-meta{font-size:.75rem;color:rgba(255,255,255,.6)}" +
    ".rw-foot{display:flex;align-items:center;gap:.5rem;margin-top:.35rem}" +
    ".rw-btn{pointer-events:auto;display:inline-flex;align-items:center;justify-content:center;width:2rem;height:2rem;border-radius:.5rem;background:rgba(255,255,255,.16);color:#fff;cursor:pointer}" +
    ".rw-btn:hover{background:rgba(255,255,255,.3)}" +
    ".rw-btn.rw-danger:hover{background:rgba(239,68,68,.6)}" +
    ".rw-mean{margin:0 auto;font-size:.8rem;font-weight:600;padding:.15rem .5rem;border-radius:9999px;background:rgba(0,0,0,.45);color:#6ee7b7}"

  var ICON_ADD =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14"/></svg>'
  var ICON_HIDE =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3l18 18"/><path d="M10.6 6.1A9.8 9.8 0 0 1 12 6c5 0 8.5 4 9.5 6a14 14 0 0 1-2.6 3.4M6.5 7.6A14 14 0 0 0 2.5 12C3.5 14 7 18 12 18a9.7 9.7 0 0 0 4-.9"/><path d="M9.9 10a3 3 0 0 0 4.1 4.1"/></svg>'

  var styleState = 0 // 0 = not added, 1 = adding, 2 = added
  var cardUid = 0

  function ensureStyle() {
    if (styleState !== 0) return Promise.resolve(null)
    styleState = 1
    return ctx.dom
      .createElement("style")
      .then(function (el) {
        el.setText(XCSS)
        return ctx.dom.queryOne("head").then(function (head) {
          if (head) {
            head.append(el)
            return null
          }
          return ctx.dom.queryOne("body").then(function (body) {
            if (body) body.append(el)
            return null
          })
        })
      })
      .then(
        function () {
          styleState = 2
        },
        function (err) {
          styleState = 0
          console.error("exclude-anime-on-list: could not add the card styles:", err)
        }
      )
  }

  function buildExtraHtml(m, uid) {
    var jp = m.native || m.title
    var en = m.english && m.english !== jp ? m.english : m.romaji && m.romaji !== jp ? m.romaji : ""
    if (!en && m.title && m.title !== jp) en = m.title
    var season = (capitalize(m.season) + " " + (m.year || "")).trim()
    var img = m.cover ? '<img src="' + esc(m.cover) + '" alt="' + esc(m.title) + '" loading="lazy">' : ""
    var mean = m.score ? '<div class="rw-mean">&#9829; ' + m.score / 10 + "</div>" : '<div style="flex:1"></div>'
    return (
      '<div class="rw-cover">' +
      img +
      '<div id="rw-open-' + uid + '" style="position:absolute;inset:0;z-index:1;cursor:pointer"></div>' +
      '<div class="rw-over" style="z-index:3;opacity:0">' +
      '<div class="rw-jp">' + esc(jp) + "</div>" +
      (en ? '<div class="rw-en">' + esc(en) + "</div>" : "") +
      (season ? '<div class="rw-meta">' + esc(season) + "</div>" : "") +
      '<div class="rw-foot">' +
      '<div id="rw-add-' + uid + '" class="rw-btn" title="Add to my AniList (Planning)">' + ICON_ADD + "</div>" +
      mean +
      '<div id="rw-hide-' + uid + '" class="rw-btn rw-danger" title="Hide this anime (you can unhide it in the carousel settings)">' + ICON_HIDE + "</div>" +
      "</div></div></div>" +
      '<p class="text-pretty font-medium text-sm lg:text-[1rem] line-clamp-2" style="padding-top:0.5rem">' + esc(m.title) + "</p>" +
      '<p class="text-sm text-[--muted]">' + esc(season) + "</p>"
    )
  }

  function createExtraEl(m, clsOverride) {
    return ensureStyle().then(function () {
      return ctx.dom.createElement("div").then(function (el) {
        var uid = ++cardUid
        el.setAttribute("class", (clsOverride || state.template.cls) + " rw-xcard")
        el.setAttribute("data-media-entry-card-container", "")
        el.setAttribute("data-media-type", "anime")
        el.setAttribute("data-media-id", String(m.id))
        if (m.idMal) el.setAttribute("data-media-mal-id", String(m.idMal))
        el.setAttribute("data-rw-extra", String(m.id))
        el.setInnerHTML(buildExtraHtml(m, uid))
        return { el: el, uid: uid }
      })
    })
  }

  // Click handlers can only be attached once the card is in the page.
  function wireExtra(m, uid, el) {
    // A moment later, so the card is certainly in the page.
    ctx.setTimeout(function () {
      try {
        ctx.dom.asElement("rw-open-" + uid).addEventListener("click", function () {
          ctx.screen.navigateTo("/entry", { id: String(m.id) })
        })
        ctx.dom.asElement("rw-add-" + uid).addEventListener("click", function () {
          try {
            addToAniList(m)
          } catch (err) {
            ctx.toast.error("Could not open the AniList window: " + errText(err))
            console.error("exclude-anime-on-list: add window failed:", err)
          }
        })
        ctx.dom.asElement("rw-hide-" + uid).addEventListener("click", function () {
          state.hidden[String(m.id)] = m.native || m.title || String(m.id)
          saveHidden()
          refreshControls()
          try {
            if (el) el.remove()
          } catch (e) {}
          scheduleProcess(0)
        })
      } catch (err) {
        console.error("exclude-anime-on-list: could not wire the card buttons:", err)
      }
    }, 60)
  }

  // ---- "add to AniList" window ------------------------------------------------

  var STATUS_OPTIONS = [
    { label: "Planning", value: "PLANNING" },
    { label: "Watching", value: "CURRENT" },
    { label: "Completed", value: "COMPLETED" },
    { label: "Repeating", value: "REPEATING" },
    { label: "Paused", value: "PAUSED" },
    { label: "Dropped", value: "DROPPED" },
  ]
  var addTarget = ctx.state(null)
  var statusRef = ctx.fieldRef("PLANNING")
  var scoreRef = ctx.fieldRef("")
  var progressRef = ctx.fieldRef("0")
  var addModal = ctx.newModal({ title: "Exclude Anime on List" })

  addModal.render(function () {
    var target = addTarget.get()
    return addModal.stack([
      addModal.text("Add to AniList"),
      addModal.text(String(target && target.title ? target.title : "Anime")),
      addModal.select("Status", { fieldRef: statusRef, options: STATUS_OPTIONS }),
      addModal.flex(
        [
          addModal.input("Score (0-10)", { fieldRef: scoreRef }),
          addModal.input("Progress", { fieldRef: progressRef }),
        ],
        { gap: 2 }
      ),
      addModal.button("Save", { onClick: "exclude-add-save", intent: "primary" }),
    ])
  })

  ctx.registerEventHandler("exclude-add-save", function () {
    var m = addTarget.get()
    if (!m) return
    var progress = Math.max(0, parseInt(progressRef.current, 10) || 0)
    var score = Math.max(0, Math.min(10, Number(String(scoreRef.current).replace(",", ".")) || 0))
    try {
      $anilist.updateEntry(
        m.id,
        statusRef.current || "PLANNING",
        Math.round(score * 10),
        progress,
        undefined,
        undefined
      )
    } catch (err) {
      ctx.toast.error("Could not update AniList: " + errText(err))
      console.error("exclude-anime-on-list: could not add the anime to AniList:", err)
      return
    }
    var id = String(m.id)
    state.pending[id] = Date.now()
    state.alIds[id] = true
    safeSet(AL_IDS_KEY, state.alIds)
    var addedIds = safeGet(ADDED_KEY) || {}
    addedIds[id] = Date.now()
    safeSet(ADDED_KEY, addedIds)
    ctx.toast.success("AniList updated")
    addModal.close()
    scheduleProcess(0)
  })

  function addToAniList(m) {
    addTarget.set({ id: m.id, title: m.native || m.title })
    statusRef.setValue("PLANNING")
    scoreRef.setValue("")
    progressRef.setValue("0")
    addModal.open()
  }

  // Makes the extra cards in the DOM match what the carousel needs right now.
  // Nothing is requested until the user clicks the "+" card at the end of the row.
  function reconcileExtras(key, cards, extras, needed, nativeIds) {
    var opts = state.rowOpts[key]
    var desired = []
    var prep = Promise.resolve(null)

    if (needed > 0) {
      if (!opts) {
        if (Date.now() - homeItemsAt > HOME_ITEMS_RETRY_MS) {
          loadHomeItems().then(function () {
            scheduleProcess(0)
          })
        } else if (state.diagFilters.indexOf("loaded for") === 0) {
          setDiag(key, "this carousel was not found in the home settings (is it an Anime Carousel?)")
        } else {
          setDiag(key, state.diagFilters || "waiting for the carousel filters...")
        }
      } else {
        prep = ensureTemplate().then(function () {
          if (!state.template) {
            setDiag(key, "waiting for a card to copy (needs one anime not on your lists)")
            return null
          }
          var avail = availableFromPool(key, nativeIds)
          var pool = poolFor(key)
          if (state.opened[key]) desired = avail.slice(0, needed)
          if (state.wantMore[key]) {
            state.wantMore[key] = false
            if (avail.length < needed) requestMorePool(key, true)
          }
          if (!state.opened[key]) {
            setDiag(key, "click the + card at the end of the row to load more anime (" + describeOpts(opts) + ")")
          } else if (desired.length >= needed) {
            setDiag(key, "showing " + desired.length + " extra anime (" + describeOpts(opts) + ")")
          } else if (pool.exhausted) {
            setDiag(key, "no more matching anime: " + pool.items.length + " candidates from " + (pool.source || "AniList") + ", showing " + desired.length + " extra (" + describeOpts(opts) + ")")
          }
          return null
        })
      }
    } else {
      setDiag(key, "not needed: the carousel is already full")
    }

    return prep.then(function () {
      var pool = opts ? poolFor(key) : null
      var moreState = ""
      if (opts && state.template && needed > 0 && pool) {
        if (pool.loading) moreState = "loading"
        else if (!state.opened[key] || (desired.length < needed && !pool.exhausted)) moreState = "idle"
      }

      var summary =
        "needed=" + needed + " cards-in-row=" + cards.length + " opened=" + !!state.opened[key] +
        " filters=" + !!opts + " template=" + !!state.template +
        " loaded=" + (pool ? pool.items.length : "-") + " available=" + desired.length +
        " loading=" + !!(pool && pool.loading) + " exhausted=" + !!(pool && pool.exhausted) +
        " failures=" + ((pool && pool.failures) || 0)
      if (state.lastLog[key] !== summary) {
        state.lastLog[key] = summary
        console.log("exclude-anime-on-list [" + key + "] " + summary)
      }

      // When nothing can be shown, say why in the row itself.
      var diagText = ""
      if (needed > 0) {
        if (!opts) diagText = "Replacements: " + (state.diag[key] || state.diagFilters || "waiting for the carousel filters")
        else if (!state.template) diagText = "Replacements: waiting for an anime card to copy"
        else if (pool && pool.failures > 0 && !pool.loading) diagText = "Replacements: " + (state.diag[key] || "AniList request failed")
        else if (state.opened[key] && pool && pool.exhausted && desired.length < needed) diagText = "No more anime match this carousel."
        else if (!moreState && desired.length === 0) diagText = "Replacements: " + summary
      }

      var want = {}
      for (var i = 0; i < desired.length; i++) want[String(desired[i].id)] = true

      var have = {}
      var anchor = null
      var hasDiag = false
      var hasMore = false
      for (var c = 0; c < cards.length; c++) {
        var attrs = cards[c].attributes || {}
        var extraId = attrs["data-rw-extra"]
        if (extraId === "__diag") {
          if (diagText && !hasDiag && attrs["data-rw-diag"] === diagText) hasDiag = true
          else cards[c].remove()
          continue
        }
        if (extraId === "__more") {
          if (moreState && !hasMore && attrs["data-rw-more-state"] === moreState) hasMore = true
          else cards[c].remove()
          continue
        }
        if (extraId) {
          if (!want[extraId]) {
            cards[c].remove()
            continue
          }
          have[extraId] = true
        }
        anchor = cards[c]
      }
      if (!anchor) return null

      // Build every missing card first, then put them all in the row together.
      var missing = []
      for (var d = 0; d < desired.length; d++) if (!have[String(desired[d].id)]) missing.push(desired[d])
      var built = []
      function build(j) {
        if (j >= missing.length) return Promise.resolve(null)
        return createExtraEl(missing[j]).then(function (made) {
          built.push({ m: missing[j], made: made })
          return build(j + 1)
        })
      }

      return build(0).then(function () {
        // The "+" card must stay last, so it is rebuilt after the new cards.
        var moreCard = Promise.resolve(null)
        if (moreState && !hasMore) moreCard = createMoreCard(key, moreState)
        return moreCard.then(function (more) {
          for (var k = 0; k < built.length; k++) {
            anchor.after(built[k].made.el)
            anchor = built[k].made.el
            wireExtra(built[k].m, built[k].made.uid, built[k].made.el)
          }
          if (more) {
            anchor.after(more)
            anchor = more
          }
          if (diagText && !hasDiag) {
            return ctx.dom.createElement("div").then(function (note) {
              note.setAttribute("data-media-entry-card-container", "")
              note.setAttribute("data-media-type", "anime")
              note.setAttribute("data-rw-extra", "__diag")
              note.setAttribute("data-rw-diag", diagText)
              note.setCssText("flex:none;width:250px;font-size:0.8rem;opacity:0.75;padding:0.75rem;border:1px dashed rgba(255,255,255,0.2);border-radius:0.5rem;align-self:flex-start")
              note.setText(diagText)
              anchor.after(note)
              return null
            })
          }
          return null
        })
      })
    })
  }

  // A card-shaped silhouette with a "+" (or a spinner while loading).
  function createMoreCard(key, moreState) {
    return ensureStyle().then(function () {
      return ctx.dom.createElement("div").then(function (el) {
        el.setAttribute("class", state.template.cls + " rw-xcard")
        el.setAttribute("data-media-entry-card-container", "")
        el.setAttribute("data-media-type", "anime")
        el.setAttribute("data-rw-extra", "__more")
        el.setAttribute("data-rw-more-state", moreState)
        el.setInnerHTML(
          moreState === "loading"
            ? '<div class="rw-cover rw-skel"><div class="rw-spin"></div></div><p class="text-sm" style="padding-top:0.5rem;opacity:0.7">Loading...</p>'
            : '<div class="rw-cover rw-skel rw-more" style="cursor:pointer"><span class="rw-plus">+</span></div><p class="text-sm" style="padding-top:0.5rem;opacity:0.7">Load more</p>'
        )
        if (moreState === "idle") {
          el.setCssText("cursor:pointer")
          el.addEventListener("click", function () {
            state.opened[key] = true
            state.wantMore[key] = true
            scheduleProcess(0)
          })
        }
        return el
      })
    })
  }

  // ---- search page: "My list" filter ----------------------------------------------

  var SEARCH_OPTIONS_SELECTOR = "[data-advanced-search-options-content]"
  var SEARCH_CARD_SELECTOR = "[data-search-page-container] [data-media-entry-card-container]"
  var SEARCH_CONTROL_ATTR = "data-rw-search-control"
  var SEARCH_MODES = [
    { value: "all", label: "Show all" },
    { value: "exclude", label: "Exclude my list" },
    { value: "only", label: "Only my list" },
  ]
  var searchControl = null
  var searchInjecting = false

  function searchBtnCss(active) {
    return (
      "flex:1;padding:0.4rem 0.3rem;font-size:0.78rem;font-weight:600;cursor:pointer;border-radius:0.4rem;white-space:nowrap;" +
      (active
        ? "background:rgba(97,82,223,0.3);color:#d6d2ff;border:1px solid rgba(97,82,223,0.55)"
        : "background:rgba(255,255,255,0.05);color:#d4d4d8;border:1px solid rgba(255,255,255,0.12)")
    )
  }

  function refreshSearchControl() {
    if (!searchControl) return
    try {
      for (var i = 0; i < SEARCH_MODES.length; i++) {
        searchControl.buttons[i].setCssText(searchBtnCss(state.searchMode === SEARCH_MODES[i].value))
      }
    } catch (e) {
      searchControl = null
    }
  }

  function buildSearchControl() {
    return createAll([
      ["div", "grid-column:1/-1;width:100%"], // 0 wrapper
      ["div", "font-size:0.75rem;font-weight:600;opacity:0.8;margin-bottom:0.3rem", "My AniList lists"], // 1 label
      ["div", "display:flex;gap:0.35rem"], // 2 buttons row
      ["button", searchBtnCss(false), SEARCH_MODES[0].label], // 3
      ["button", searchBtnCss(false), SEARCH_MODES[1].label], // 4
      ["button", searchBtnCss(false), SEARCH_MODES[2].label], // 5
    ]).then(function (els) {
      els[0].setAttribute(SEARCH_CONTROL_ATTR, "true")
      var buttons = [els[3], els[4], els[5]]
      for (var i = 0; i < buttons.length; i++) {
        buttons[i].setAttribute("type", "button")
        els[2].append(buttons[i])
      }
      els[0].append(els[1])
      els[0].append(els[2])
      buttons.forEach(function (btn, idx) {
        btn.addEventListener("click", function () {
          state.searchMode = SEARCH_MODES[idx].value
          safeSet(SEARCH_MODE_KEY, state.searchMode)
          SR.sig = ""
          refreshSearchControl()
          scheduleProcess(0)
        })
      })
      return { wrap: els[0], buttons: buttons }
    })
  }

  function injectSearchControl(containers) {
    if (searchInjecting || !containers || containers.length === 0) return
    searchInjecting = true
    var box = containers[0]
    box
      .query("[" + SEARCH_CONTROL_ATTR + "]")
      .then(function (found) {
        if (found && found.length > 0) return null
        return buildSearchControl().then(function (built) {
          return box.query("button").then(function (btns) {
            var trash = btns && btns.length ? btns[btns.length - 1] : null
            if (trash) trash.before(built.wrap)
            else box.append(built.wrap)
            searchControl = { buttons: built.buttons }
            refreshSearchControl()
            return null
          })
        })
      })
      .then(
        function () {
          searchInjecting = false
        },
        function (err) {
          searchInjecting = false
          console.error("exclude-anime-on-list: could not add the search filter:", err)
        }
      )
  }

  // ---- search page: our own results (only anime NOT on / only ON your lists) ---------------------
  // Seanime's search can't filter by list, and hiding its cards fights its grid. So in "Exclude" and
  // "Only" mode the plugin asks AniList itself (onList true/false) with the page's filters and shows
  // the result in its own grid; Seanime's grid is just kept out of sight.

  var TAG_NAMES = ["4-koma", "Achromatic", "Achronological Order", "Acrobatics", "Acting", "Adoption", "Advertisement", "Afterlife", "Age Gap", "Age Regression", "Agender", "Agriculture", "Ahegao", "Airsoft", "Alchemy", "Aliens", "Alternate Universe", "American Football", "Amnesia", "Amputation", "Anachronism", "Anal Sex", "Ancient China", "Angels", "Animals", "Anthology", "Anthropomorphism", "Anti-Hero", "Archery", "Armpits", "Aromantic", "Arranged Marriage", "Artificial Intelligence", "Asexual", "Ashikoki", "Asphyxiation", "Assassins", "Astronomy", "Athletics", "Augmented Reality", "Autobiographical", "Aviation", "Badminton", "Ballet", "Band", "Bar", "Baseball", "Basketball", "Battle Royale", "Biographical", "Bisexual", "Blackmail", "Board Game", "Boarding School", "Body Horror", "Body Image", "Body Swapping", "Bondage", "Boobjob", "Bowling", "Boxing", "Boys' Love", "Bullying", "Butler", "Calligraphy", "Camping", "Cannibalism", "Card Battle", "Cars", "Centaur", "Cervix Penetration", "CGI", "Cheating", "Cheerleading", "Chibi", "Chimera", "Chuunibyou", "Circus", "Class Struggle", "Classic Literature", "Classical Music", "Clone", "Coastal", "Cohabitation", "College", "Coming of Age", "Conspiracy", "Cosmic Horror", "Cosplay", "Cowboys", "Creature Taming", "Crime", "Criminal Organization", "Crossdressing", "Crossover", "Cult", "Cultivation", "Cumflation", "Cunnilingus", "Curses", "Cute Boys Doing Cute Things", "Cute Girls Doing Cute Things", "Cyberpunk", "Cyborg", "Cycling", "Dancing", "Death Game", "Deepthroat", "Defloration", "Delinquents", "Demons", "Denpa", "Desert", "Detective", "DILF", "Dinosaurs", "Disability", "Dissociative Identities", "Double Penetration", "Dragons", "Drawing", "Drugs", "Dullahan", "Dungeon", "Dystopian", "E-Sports", "Eco-Horror", "Economics", "Educational", "Elderly Protagonist", "Elf", "Ensemble Cast", "Environmental", "Episodic", "Ero Guro", "Erotic Piercings", "Espionage", "Estranged Family", "Exhibitionism", "Exorcism", "Facial", "Fairy", "Fairy Tale", "Fake Relationship", "Family Life", "Fashion", "Feet", "Fellatio", "Female Harem", "Female Protagonist", "Femboy", "Femdom", "Fencing", "Filmmaking", "Fingering", "Firefighters", "Fishing", "Fisting", "Fitness", "Flash", "Flat Chest", "Food", "Football", "Foreign", "Found Family", "Fugitive", "Full CGI", "Full Color", "Futanari", "Gambling", "Gangs", "Gender Bending", "Ghost", "Go", "Goblin", "Gods", "Golf", "Gore", "Group Sex", "Guns", "Gyaru", "Hair Pulling", "Handball", "Handjob", "Henshin", "Heterosexual", "Hikikomori", "Hip-hop Music", "Historical", "Homeless", "Horticulture", "Human Pet", "Hypersexuality", "Ice Skating", "Idol", "Incest", "Indigenous Cultures", "Inn", "Inseki", "Irrumatio", "Isekai", "Iyashikei", "Jazz Music", "Josei", "Judo", "Kabuki", "Kaiju", "Karuta", "Kemonomimi", "Kids", "Kingdom Management", "Konbini", "Kuudere", "Lacrosse", "Lactation", "Language Barrier", "Large Breasts", "LGBTQ+ Themes", "Long Strip", "Lost Civilization", "Love Triangle", "Mafia", "Magic", "Mahjong", "Maids", "Makeup", "Male Harem", "Male Pregnancy", "Male Protagonist", "Manzai", "Marriage", "Martial Arts", "Masochism", "Masturbation", "Matchmaking", "Mating Press", "Matriarchy", "Medicine", "Medieval", "Memory Manipulation", "Mermaid", "Meta", "Metal Music", "MILF", "Military", "Mixed Gender Harem", "Mixed Media", "Modeling", "Monster Boy", "Monster Girl", "Mopeds", "Motorcycles", "Mountaineering", "Musical Theater", "Mythology", "Nakadashi", "Natural Disaster", "Necromancy", "Nekomimi", "Netorare", "Netorase", "Netori", "Ninja", "No Dialogue", "Noir", "Non-fiction", "Nudity", "Nun", "Office", "Office Lady", "Oiran", "Ojou-sama", "Omegaverse", "Orphan", "Otaku Culture", "Outdoor Activities", "Oyakodon", "Pandemic", "Parenthood", "Parkour", "Parody", "Pet Play", "Philosophy", "Photography", "Pirates", "Poker", "Police", "Politics", "Polyamorous", "Post-Apocalyptic", "POV", "Pregnancy", "Primarily Adult Cast", "Primarily Animal Cast", "Primarily Child Cast", "Primarily Female Cast", "Primarily Male Cast", "Primarily Teen Cast", "Prison", "Prostitution", "Proxy Battle", "Psychosexual", "Public Sex", "Puppetry", "Rakugo", "Rape", "Real Robot", "Rehabilitation", "Reincarnation", "Religion", "Rescue", "Restaurant", "Revenge", "Reverse Isekai", "Rimjob", "Robots", "Rock Music", "Rotoscoping", "Royal Affairs", "Rugby", "Rural", "Sadism", "Samurai", "Satire", "Scat", "School", "School Club", "Scissoring", "Scuba Diving", "Seinen", "Sex Toys", "Shapeshifting", "Shimaidon", "Ships", "Shogi", "Shoujo", "Shounen", "Shrine Maiden", "Skateboarding", "Skeleton", "Slapstick", "Slavery", "Snowscape", "Software Development", "Space", "Space Opera", "Spearplay", "Squirting", "Steampunk", "Stop Motion", "Succubus", "Suicide", "Sumata", "Sumo", "Super Power", "Super Robot", "Superhero", "Surfing", "Surreal Comedy", "Survival", "Swapping ", "Sweat", "Swimming", "Swordplay", "Table Tennis", "Tanks", "Tanned Skin", "Teacher", "Teens' Love", "Tennis", "Tentacles", "Terrorism", "Threesome", "Time Loop", "Time Manipulation", "Time Skip", "Tokusatsu", "Tomboy", "Torture", "Tragedy", "Trains", "Transgender", "Travel", "Triads", "Tsundere", "Twins", "Unrequited Love", "Urban", "Urban Fantasy", "Vampire", "Vertical Video", "Veterinarian", "Video Games", "Vikings", "Villainess", "Virginity", "Virtual World", "Vocal Synth", "Volleyball", "Vore", "Voyeur", "VTuber", "War", "Watersports", "Werewolf", "Wilderness", "Witch", "Work", "Wrestling", "Writing", "Wuxia", "Yakuza", "Yandere", "Youkai", "Yuri", "Zombie", "Zoophilia"];
  var TAG_SET = {}
  for (var tg = 0; tg < TAG_NAMES.length; tg++) TAG_SET[TAG_NAMES[tg]] = true
  var GENRE_SET = {}
  ;["Action","Adventure","Comedy","Drama","Ecchi","Fantasy","Horror","Mahou Shoujo","Mecha","Music","Mystery","Psychological","Romance","Sci-Fi","Slice of Life","Sports","Supernatural","Thriller"].forEach(function (g) {
    GENRE_SET[g] = true
  })
  var SORT_LABELS = { "Trending": "TRENDING_DESC", "Release date": "START_DATE_DESC", "Highest score": "SCORE_DESC", "Most popular": "POPULARITY_DESC", "Number of episodes": "EPISODES_DESC" }
  var STATUS_LABELS = { "Finished": "FINISHED", "Releasing": "RELEASING", "Upcoming": "NOT_YET_RELEASED", "Hiatus": "HIATUS", "Cancelled": "CANCELLED" }
  var FORMAT_LABELS = { "TV": "TV", "Movie": "MOVIE", "ONA": "ONA", "OVA": "OVA", "TV Short": "TV_SHORT", "Special": "SPECIAL" }
  var SEASON_LABELS = { "Winter": "WINTER", "Spring": "SPRING", "Summer": "SUMMER", "Fall": "FALL" }
  var SEARCH_PAGE_SIZE = 48

  var SEARCH_QUERY =
    "query($page:Int,$perPage:Int,$search:String,$sort:[MediaSort],$status:[MediaStatus],$genres:[String],$tags:[String],$score:Int,$season:MediaSeason,$seasonYear:Int,$format:MediaFormat,$isAdult:Boolean,$onList:Boolean){" +
    "Page(page:$page,perPage:$perPage){media(type:ANIME,onList:$onList,search:$search,sort:$sort,status_in:$status,genre_in:$genres,tag_in:$tags,averageScore_greater:$score,season:$season,seasonYear:$seasonYear,format:$format,format_not:MUSIC,isAdult:$isAdult){" +
    "id idMal title{userPreferred romaji english native} coverImage{extraLarge large} season seasonYear startDate{year} meanScore status}}}"

  var SEARCH_CARD_CLS = "h-full col-span-1 group/media-entry-card relative flex flex-col place-content-stretch focus-visible:outline-0 flex-none"
  var SR = { sig: "", params: null, items: [], seen: {}, page: 0, hasNext: true, loading: false, error: "", wrap: null, grid: null, moreWrap: null, moreBtn: null, note: null, rendered: 0, els: {}, building: false, rendering: false }
  var searchPollOn = false

  function searchReadParams() {
    return ctx.dom.queryOne("[data-advanced-search-options-container]", { withInnerHTML: true }).then(function (box) {
      if (!box || !box.innerHTML) return null
      var texts = []
      box.innerHTML.replace(/>([^<>]+)</g, function (all, t) {
        t = String(t).replace(/&amp;/g, "&").replace(/&#x27;|&#39;/g, "'").trim()
        if (t) texts.push(t)
        return all
      })
      var p = { sort: "SCORE_DESC", status: [], genres: [], tags: [], format: null, season: null, year: null, score: null, manga: false, title: "" }
      for (var i = 0; i < texts.length; i++) {
        var t = texts[i]
        if (t === "Manga") p.manga = true
        else if (SORT_LABELS[t]) p.sort = SORT_LABELS[t]
        else if (STATUS_LABELS[t]) p.status.push(STATUS_LABELS[t])
        else if (FORMAT_LABELS[t]) p.format = FORMAT_LABELS[t]
        else if (SEASON_LABELS[t]) p.season = SEASON_LABELS[t]
        else if (/^\d{4}$/.test(t)) p.year = Number(t)
        else if (/^[1-9]$/.test(t)) p.score = Number(t) * 10
        else if (GENRE_SET[t]) {
          if (p.genres.indexOf(t) < 0) p.genres.push(t)
        } else if (TAG_SET[t]) {
          if (p.tags.indexOf(t) < 0) p.tags.push(t)
        }
      }
      return box.query("input").then(function (inputs) {
        for (var j = 0; j < inputs.length; j++) {
          var ph = (inputs[j].attributes || {}).placeholder
          if (ph === "Title") {
            return inputs[j].getProperty("value").then(function (v) {
              p.title = String(v || "").trim()
              return p
            })
          }
        }
        return p
      })
    })
  }

  function searchVariables(p, page) {
    var status = p.status.slice()
    if (p.sort === "START_DATE_DESC") {
      status = status.filter(function (x) {
        return x !== "NOT_YET_RELEASED"
      })
      if (status.length === 0) status = ["FINISHED", "RELEASING"]
    }
    var v = { page: page, perPage: SEARCH_PAGE_SIZE, sort: p.title ? ["SEARCH_MATCH", p.sort] : [p.sort], isAdult: false, onList: state.searchMode === "only" }
    if (p.title) v.search = p.title
    if (status.length) v.status = status
    if (p.genres.length) v.genres = p.genres
    if (p.tags.length) v.tags = p.tags
    if (p.score) v.score = p.score
    if (p.season) v.season = p.season
    if (p.year) v.seasonYear = p.year
    if (p.format) v.format = p.format
    return v
  }

  function searchFetchPage(p, page) {
    var token = ""
    try {
      token = String($database.anilist.getToken() || "")
    } catch (e) {}
    if (!token) return Promise.reject(new Error("approve the AniList token permission for this plugin"))
    var res = $anilist.customQuery({ query: SEARCH_QUERY, variables: searchVariables(p, page) }, token)
    if (res && res.errors && res.errors.length) throw new Error(String(res.errors[0].message))
    var data = res && res.data ? res.data : res
    if (!data || !data.Page) throw new Error("unexpected AniList response")
    return Promise.resolve(data.Page.media || [])
  }

  function searchResetResults() {
    if (SR.wrap) {
      try {
        SR.wrap.remove()
      } catch (e) {}
    }
    SR.wrap = SR.grid = SR.moreWrap = SR.moreBtn = SR.note = SR.spin = null
    SR.items = []
    SR.seen = {}
    SR.page = 0
    SR.hasNext = true
    SR.loading = false
    SR.error = ""
    SR.startedAt = 0
    SR.rendered = 0
    SR.els = {}
  }

  var SR_CACHE = {}
  var SR_CACHE_ORDER = []

  function searchCacheSave(sig) {
    if (!SR_CACHE[sig]) SR_CACHE_ORDER.push(sig)
    SR_CACHE[sig] = { items: SR.items.slice(), page: SR.page, hasNext: SR.hasNext, at: Date.now() }
    while (SR_CACHE_ORDER.length > 8) delete SR_CACHE[SR_CACHE_ORDER.shift()]
  }

  function searchCacheLoad(sig) {
    var c = SR_CACHE[sig]
    if (!c || Date.now() - c.at > 10 * 60 * 1000) return
    SR.items = c.items.slice()
    SR.page = c.page
    SR.hasNext = c.hasNext
    for (var i = 0; i < SR.items.length; i++) SR.seen[String(SR.items[i].id)] = true
  }

  function searchNote(text) {
    if (SR.note) {
      try {
        SR.note.setText(text)
      } catch (e) {}
    }
  }

  function searchLoadMore() {
    if (SR.loading || !SR.hasNext || !SR.params) return
    SR.loading = true
    SR.error = ""
    searchNote("Loading...")
    var sig = SR.sig
    var params = SR.params
    var page = SR.page + 1
    enqueueAni(function () {
      return searchFetchPage(params, page)
    }, true)
      .then(
        function (media) {
          if (sig !== SR.sig) return null
          SR.page = page
          SR.hasNext = media.length >= SEARCH_PAGE_SIZE
          SR.fresh = true
          for (var i = 0; i < media.length; i++) {
            var m = media[i]
            if (!m || m.id === undefined || m.id === null || SR.seen[String(m.id)]) continue
            SR.seen[String(m.id)] = true
            var t = m.title || {}
            SR.items.push({
              id: m.id,
              idMal: m.idMal || 0,
              title: t.userPreferred || t.romaji || t.english || "",
              native: t.native || "",
              english: t.english || "",
              romaji: t.romaji || "",
              cover: (m.coverImage && (m.coverImage.extraLarge || m.coverImage.large)) || "",
              season: m.season || "",
              year: m.seasonYear || (m.startDate && m.startDate.year) || "",
              score: m.meanScore || 0,
            })
          }
          searchCacheSave(sig)
          return null
        },
        function (err) {
          if (sig === SR.sig) {
            SR.error = errText(err)
            console.error("exclude-anime-on-list: search failed:", err)
          }
          return null
        }
      )
      .then(function () {
        SR.loading = false
        scheduleProcess(0)
      })
  }

  function searchBuildWrap(list) {
    if (SR.wrap || SR.building) return Promise.resolve(null)
    SR.building = true
    return createAll([
      ["div", "width:100%"], // 0 wrap
      ["div", "display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:1rem"], // 1 grid
      ["div", "display:flex;flex-direction:column;align-items:center;gap:0.5rem;padding:1.25rem 0"], // 2 footer
      ["p", "font-size:0.8rem;opacity:0.75;text-align:center", ""], // 3 note
      ["button", ENABLED_CSS, "Load more"], // 4 more
      ["div", "margin:2rem auto"], // 5 spinner
    ]).then(function (els) {
      els[0].setAttribute("data-rw-search-results", "true")
      els[5].setAttribute("class", "rw-spin")
      els[2].append(els[5])
      SR.spin = els[5]
      els[4].setAttribute("type", "button")
      els[4].addEventListener("click", function () {
        SR.error = ""
        searchLoadMore()
      })
      els[2].append(els[3])
      els[2].append(els[4])
      els[0].append(els[1])
      els[0].append(els[2])
      list.append(els[0])
      SR.wrap = els[0]
      SR.grid = els[1]
      SR.moreWrap = els[2]
      SR.note = els[3]
      SR.moreBtn = els[4]
      SR.building = false
      return null
    })
  }

  function searchRender() {
    if (SR.rendering || !SR.grid) return Promise.resolve(null)
    SR.rendering = true
    var sig = SR.sig
    var batch = []
    function next() {
      if (sig !== SR.sig || !SR.grid || SR.rendered >= SR.items.length) return Promise.resolve(null)
      var m = SR.items[SR.rendered++]
      var id = String(m.id)
      if (state.hidden[id] || (state.alIds[id] && state.searchMode === "exclude")) return next()
      return createExtraEl(m, SEARCH_CARD_CLS).then(function (made) {
        batch.push({ m: m, made: made })
        return next()
      })
    }
    // All cards are built first and added to the page together.
    return next().then(
      function () {
        if (sig === SR.sig && SR.grid) {
          for (var i = 0; i < batch.length; i++) {
            SR.grid.append(batch[i].made.el)
            SR.els[String(batch[i].m.id)] = batch[i].made.el
            wireExtra(batch[i].m, batch[i].made.uid, batch[i].made.el)
          }
        }
        SR.rendering = false
      },
      function (err) {
        SR.rendering = false
        console.error("exclude-anime-on-list: could not draw the results:", err)
      }
    )
  }

  function searchPoll() {
    if (searchPollOn) return
    searchPollOn = true
    ctx.setTimeout(function () {
      searchPollOn = false
      if (state.searchMode !== "all") processSearchPage()
    }, 1500)
  }

  function searchTurnOff() {
    if (!SR.sig && !SR.wrap) return Promise.resolve(null)
    searchResetResults()
    SR.sig = ""
    SR.params = null
    return ctx.dom.queryOne("[data-search-page-list]").then(function (list) {
      if (list) list.removeAttribute("data-rw-search-on")
      return null
    })
  }

  var searchRunning = false
  var searchWarned = ""

  function searchWarn(text) {
    if (searchWarned === text) return
    searchWarned = text
    try {
      ctx.toast.warning("Exclude Anime on List: " + text)
    } catch (e) {}
  }

  function processSearchPage() {
    if (searchRunning) return Promise.resolve(null)
    searchRunning = true
    function done() {
      searchRunning = false
      return null
    }
    return processSearchPageInner().then(done, done)
  }

  function processSearchPageInner() {
    if (state.searchMode === "all") return searchTurnOff()
    return ctx.dom.queryOne("[data-search-page-list]").then(function (list) {
      if (!list) {
        SR.sig = ""
        SR.wrap = null
        return null
      }
      return searchReadParams().then(function (p) {
        if (!p) return null
        if (p.manga) return searchTurnOff()
        var sig = state.searchMode + "|" + JSON.stringify(p)
        if (sig !== SR.sig) {
          searchResetResults()
          SR.sig = sig
          SR.params = p
          searchCacheLoad(sig)
        }
        return ensureStyle()
          .then(function () {
            return searchBuildWrap(list)
          })
          .then(function () {
            if (!SR.wrap) return null
            // Never leave the page empty: show Seanime's own results if ours fail or take too long.
            if (SR.error) {
              list.removeAttribute("data-rw-search-on")
              searchWarn("Could not load the list filter results: " + SR.error + ". Showing all results.")
              return null
            }
            if (!SR.startedAt) SR.startedAt = Date.now()
            if (SR.items.length === 0 && SR.loading === false && SR.page === 0 && Date.now() - SR.startedAt > 15000) {
              list.removeAttribute("data-rw-search-on")
              searchWarn("The list filter took too long. Showing all results.")
              return null
            }
            list.setAttribute("data-rw-search-on", "true")
            // Anime that just landed on a list leave the "Exclude" view at once.
            if (state.searchMode === "exclude") {
              for (var id in SR.els) {
                if (state.alIds[id] || state.hidden[id] || (state.pending[id] && Date.now() - state.pending[id] < PENDING_TTL_MS)) {
                  try {
                    SR.els[id].remove()
                  } catch (e) {}
                  delete SR.els[id]
                }
              }
            }
            if (SR.page === 0 && !SR.loading && !SR.error) searchLoadMore()
            return searchRender().then(function () {
              var shown = Object.keys(SR.els).length
              if (SR.error) {
                searchNote("Could not load: " + SR.error)
                SR.moreBtn.setText("Retry")
                SR.moreBtn.setCssText(ENABLED_CSS)
              } else if (SR.loading) {
                searchNote("Loading...")
              } else if (SR.rendering) {
                searchNote("")
              } else if (shown === 0 && !SR.hasNext) {
                searchNote(state.searchMode === "only" ? "Nothing on your lists matches these filters." : "Nothing new matches these filters.")
              } else {
                searchNote("")
              }
              SR.spin.setCssText(SR.loading || SR.rendering ? "margin:2rem auto;display:block" : "display:none")
              if (!SR.error) SR.moreBtn.setText("Load more")
              SR.moreBtn.setCssText(SR.hasNext && !SR.loading ? ENABLED_CSS : "display:none")
              return null
            })
          })
      })
    }).then(
      function () {
        if (SR.sig) searchPoll()
      },
      function (err) {
        console.error("exclude-anime-on-list: search page error:", err)
        searchWarn("search filter error: " + errText(err))
        ctx.dom.queryOne("[data-search-page-list]").then(function (l) {
          if (l) l.removeAttribute("data-rw-search-on")
        })
        if (SR.sig) searchPoll()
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
    if (id && state.hidden[String(id)]) return true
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
  // (when exclusion is on), keep at most `limit` of the rest, and when fewer
  // than the target remain, fill the gap with extra anime from the same search.
  var DEFAULT_ROW_SIZE = 20

  function processRow(row, seen) {
    return row.query(ROW_CARD_SELECTOR).then(function (cards) {
      if (!cards || cards.length === 0) return null
      return row.query("h2").then(function (titles) {
        var nameP = titles && titles[0] ? titles[0].getText() : Promise.resolve("")
        return nameP.then(function (name) {
          var key = rowKey(name)
          var settings = getRow(name)
          var occ = seen[key] || 0
          seen[key] = occ + 1
          var poolKey = occ > 0 ? key + "#" + occ : key
          if (occ > 0 && !state.rowOpts[poolKey] && state.rowOpts[key]) state.rowOpts[poolKey] = state.rowOpts[key]
          var natives = []
          var extras = []
          for (var k = 0; k < cards.length; k++) {
            var a0 = cards[k].attributes || {}
            if (a0["data-rw-extra"]) extras.push(cards[k])
            else natives.push(cards[k])
          }
          var shown = 0
          var nativeIds = {}

          function step(i) {
            if (i >= natives.length) return Promise.resolve(null)
            var card = natives[i]
            var attrs = card.attributes || {}
            var hidden = attrs["data-rw-hidden"] === "true"
            var hasId = !!(attrs["data-media-id"] || attrs["data-media-mal-id"])
            if (attrs["data-media-id"]) nativeIds[String(attrs["data-media-id"])] = true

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

          return step(0).then(function () {
            var target = settings.limit > 0 ? settings.limit : settings.exclude ? Math.max(natives.length, DEFAULT_ROW_SIZE) : natives.length
            var needed = Math.max(0, target - shown)
            return reconcileExtras(poolKey, cards, extras, needed, nativeIds)
          })
        })
      })
    })
  }

  function processAllRows() {
    return processSearchPage().then(null, function () {
      return null
    }).then(function () {
      return processHomeRows()
    })
  }

  function processHomeRows() {
    return ctx.dom.query(ROW_SELECTOR).then(function (rows) {
      var seen = {}
      function next(i) {
        if (!rows || i >= rows.length) return Promise.resolve(null)
        return processRow(rows[i], seen).then(function () {
          return next(i + 1)
        })
      }
      return next(0)
    })
  }

  // Coalesces bursts of DOM changes into a single pass. Filtering always comes
  // first; the (blocking) AniList refresh only runs afterwards.
  function scheduleProcess(delay) {
    if (processing) {
      rerun = true
      return
    }
    if (processScheduled) return
    processScheduled = true
    ctx.setTimeout(function () {
      processScheduled = false
      processing = true
      rerun = false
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
          setFiltersDiag("error while updating the home screen: " + errText(err))
          console.error("exclude-anime-on-list: failed to update the home carousels:", err)
        })
        .then(function () {
          processing = false
          if (rerun) {
            rerun = false
            scheduleProcess(120)
          }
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
      var searchOptsObs = ctx.dom.observe(SEARCH_OPTIONS_SELECTOR, function (boxes) {
        injectSearchControl(boxes)
      })
      stopObservers.push(searchOptsObs[0])
      var searchCardObs = ctx.dom.observe(SEARCH_CARD_SELECTOR, function () {
        scheduleProcess(40)
      })
      stopObservers.push(searchCardObs[0])
    } catch (e) {
      console.error("Could not observe the search page:", e)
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
    loadHomeItems().then(function () {
      scheduleProcess(0)
    })
  })

  ctx.dom.onMainTabReady(function () {
    injecting = false
    scheduleProcess(0)
  })

  ctx.screen.onNavigate(function (e) {
    if (e && e.pathname === "/" || e.pathname === "/search") scheduleProcess(400)
  })
  })
}
