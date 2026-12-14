# Changelog

All notable changes to this project are documented here.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.17.2] - 2026-12-14

### Fixed
- An agency that publishes the same house again on the same portal, with a new listing number, now
  shows up as one card: same agency, same price, rooms, m², street and number. The other copies go to
  "duplicate" with their link, and can be brought back. Two different agencies on the same portal
  still give two cards, because they can be two identical flats in the same building.
- Duplicates are grouped along the whole chain of copies, not just from the first one found. On 14/12
  via Osasco 32 (two listings on Idealista and two on Casa.it, one agency) was still listed twice.

## [1.17.1] - 2026-12-14

### Fixed
- Wikicasa and Casa.it now stop at the pages already seen. Their links can't filter by number of
  rooms, so every page carried three-room flats that the app drops before saving: they never counted
  as "already seen" and kept every page open. Now only the listings your searches want decide when to
  stop. On 14/12 Casa.it went from 16 pages to 3 and Wikicasa from 42 to 10, with the same houses found.
- Searches that open the same pages are read once. Wikicasa and Casa.it gave the same results for
  one-room and two-room searches, and read them twice.

## [1.17.0] - 2026-12-11

### Changed
- Immobiliare, Idealista, Wikicasa and Casa.it now search only around the area you drew on the map,
  1 km wider, instead of the whole city. On 11/12 the first read of the new portals collected about
  1,700 listings for the ~100 that mattered; with the area, Immobiliare's Torino two-rooms under 825 €
  go from 447 to 51 and Idealista's from 268 to 28. Immobiliare, Idealista and Casa.it get the drawing
  itself; Wikicasa has no drawing in its links, so it reads its neighbourhoods whose centre is near the
  area (10 of 24 in Torino). The rules decide as before what stays (inside, just outside, on the tram).
- Subito, Bakeca and Facebook still read the whole city: many of their listings say no street or
  neighbourhood, and a zone filter would lose exactly the private landlords.
- Without a drawn area every portal reads the whole city, as before. Redrawing the area makes those
  portals read their results once more from the start.
- Wikicasa takes each house's position from the results page, so the rules skip houses outside the
  area before opening their page (on 11/12 it opened 171 pages out of 174).
- The map editor says which portals search only in the area.

## [1.16.0] - 2026-12-11

### Added
- Three new portals: **Bakeca**, **Wikicasa** and **Casa.it** (Casa.it was off since its old reader
  got prices wrong; it is rewritten on the page data). On 11/12 Bakeca had private landlords that no
  other portal showed (corso Unione Sovietica). Each one reads the newest listings
  first, the "private only" search where the portal can filter it (Bakeca, Casa.it; Wikicasa has
  only agencies), and opens the page of new houses for the full text, photos, furnished, floor and
  who publishes. Houses already found on another portal become duplicates of the one you have.
- "Aggiungi annuncio" accepts Bakeca, Wikicasa and Casa.it links too. A Flatsearch link explains
  to open the listing and paste the portal's link.
- Rentals show the price per m² against the rentals nearby in your archive ("13 €/m² · +21% on the
  zone", median of at least 8 houses within 600 m), like houses for sale already did. Information
  only: it does not change the score.
- "Ribassata di X €" also on rentals. When a price drops, the AI scores the house again once (it had
  read the old price); a house dismissed only for a low score goes back in line for a new score.
- The publisher's phone number on the card, when the portal writes it, with a "Copia" button. The
  AI never sees it.
- "Solo portali" button next to "Cerca adesso": every ready channel except Facebook, quicker,
  to check a listing just published.

### Fixed
- Pages showing Cloudflare's "checking your browser" screen ("Ci siamo quasi…", seen on Wikicasa and
  Bakeca on 11/12) are no longer read as empty or blocked: the scan waits up to 25 seconds for the
  browser to pass the check, then reads the real page.
- "Solo privati" counts a house as an agency when the portal says so, even before the AI has scored it.

### Notes
- On 11/12 about 85% of Bakeca's Torino rentals came from three paid "list of private landlords"
  services (Torino Locazioni, Inquilino Diretto, Finalmente Casa): they are recognised from what they
  write on Subito and dismissed as such, like on the other portals.

## [1.15.0] - 2026-12-10

### Changed
- The AI now knows whether a house is inside the area you drew on the map. A house inside the area
  counts as a wanted zone even if its neighbourhood is not in your "keep" list: on 10/12 the houses
  in Cenisia, just added to the area, were scored 14-38 with "zone not in the list".
- Inside the drawn area, up to 10 minutes over your commute limits is a light minus for a good
  house, not a heavy cut. Beyond that the AI still penalizes.
- When your criteria change (or you redraw the area), houses the app had dismissed only for a low
  score, seen in the last 30 days, are scored again once, and come back if the new score reaches
  your minimum. Before, only the houses still in the list were scored again. Houses you dismissed
  yourself are never touched.
- Facebook groups are read faster: once a day each group is read in full, the other scans stop
  scrolling as soon as a pass brings only posts already in the archive (or reposts of them), like
  the portals already did. On 10/12 a group took 45-60 s every scan; now 15-20 s after the first.

## [1.14.0] - 2026-12-10

### Added
- "Già viste" button next to "Solo nuove": only the houses you have already opened on the portal,
  in the order you chose. New houses always sit at the top of the list, so the ones you had already
  seen were pushed down even with the highest score. The two buttons exclude each other, and each
  shows its count with the other filters applied.
- Each source has its own colour on the card: Facebook blue, Subito orange, Idealista yellow,
  Immobiliare magenta.

### Changed
- A house just outside the area drawn on the map (up to 500 m past the edge, with a precise street)
  now stays in the list with its score lowered by 10, instead of being dismissed. The card shows the
  score before and after, so you decide whether to dismiss it. Below your minimum score it is still
  dismissed, and the reason says so. Houses farther out stay dismissed unless they are close on foot
  or by a preferred line, as before.

## [1.13.2] - 2026-12-10

### Fixed
- Facebook posts are read in full again. Since 1.9 the whole text came from the page data, without
  clicking "Altro", but the app still cut it at 500 characters, a leftover from when the text was
  read from the page: on 10/12 one group had 33 posts out of 53 cut, often right before the costs,
  the contract or "only female students". Now the text is kept up to 3000 characters, the same
  limit the AI reads for every portal. Applies to groups and Marketplace.
- A house already in the list whose post had been saved cut, and is now read in full, is scored
  again once with the whole text.

## [1.13.1] - 2026-12-09

### Added
- "New" label on every house you have not opened yet on the portal. It goes away the first time you
  open the listing from the card (also with middle click), on every copy of the same house on other
  portals, and also while a scan is running. "Rimetti come nuova" puts it back.
- New houses come first in the list, in the order you chose. "Solo nuove" shows only them, with the
  count, and the browser tab title says how many there are.
- All the portal photos and floor plans of the houses in the list are copied locally during the
  scan, so the card can browse them without opening the listing. No AI involved; dismissed houses go
  back to the cover photo only, and the copies are cleaned up.

### Changed
- On the first start, houses already in the list are all "new", except those marked as contacted.
- The status filter "Nuovi" is now "Da decidere", so it is not confused with the new label.

## [1.13.0] - 2026-12-09

### Added
- Buying a house, not only renting: each search can be "Affitto" or "Comprare". A buy search reads
  the sale pages of Subito, Immobiliare and Idealista, and its limit is the price of the house.
- On every house for sale, estimated by the app: the monthly mortgage payment, the cash needed
  (down payment plus purchase costs), the purchase costs one by one (taxes, mortgage tax, notary,
  agency), the price per m² against the houses for sale nearby (at least 8, asking prices), what a
  similar house rents for in the same area, and price drops since the app first saw the listing.
  Tax rates as of December 2026: 2% / 9% of the cadastral value from a private seller (minimum
  1,000 €), 4% / 10% VAT from a builder, 0.25% / 2% on the mortgage. The under-36 exemptions ended
  in 2024 and are not applied.
- Mortgage settings in the profile (down payment, rate, years, first home), and requirements for
  buyers: no auctions, no bare ownership, no houses sold occupied. Like the others, they dismiss a
  house only when the listing says so.
- The AI reads, for houses for sale, the cadastral income, the building year and the warning signs
  (auction, bare ownership, occupied, extraordinary condominium costs, non-compliance, builder), and
  scores with a separate grid. Missing energy class, year or cadastral income become "to ask".
- "Tutte / Affitto / Da comprare" in the list, when the searches have both.
- Facebook groups: "vendo appartamento" posts are kept for whoever is buying; "vendo divano" never.
- "Search private listings too": one extra search per portal with private listings only (Subito
  filters them; Immobiliare and Idealista put them first, and reading stops at the first agency).
- Dismissing a house asks why, optionally: quick reasons or your own words. The reason stays on the
  card, and the app offers to add it to your criteria (a requirement when there is one, otherwise a
  must-have). Nothing is saved until you confirm.

### Fixed
- "Casa vacanze" listings were not recognised as holiday homes.
- The profile statistics average only rents, not house prices.

## [1.12.0] - 2026-12-09

### Added
- A second look at the photos for the houses that score high (60 and up by default): the AI sees up to
  5 photos and the floor plan in one request, then the house is scored again with what it saw. A
  shower in the kitchen or an open space sold as a two-room flat now shows up even when the cover
  photo hides it. Profile setting: from which score, and how many photos (0 turns it off).
- Photos and floor plans from the portals: Subito from the results list, Immobiliare and Idealista
  from the listing page the app already opens. Pages read before this version are opened once more,
  only for the houses in the list.
- The listing card shows the extra photos and the floor plan with arrows, and says when the score
  changed after the AI looked at them.
- The portal's own "furnished" and floor boxes count for the requirements before the AI: a house the
  portal marks as not furnished, or in a basement, is dismissed without an AI call. Text and box in
  disagreement keep the house.

### Changed
- Every house that reaches the AI has its cover photo described; before, only the first 30 per scan.

## [1.11.0] - 2026-12-09

### Added

- Preferred public transport lines ("tram 10", or just "10"): a direct trip on one of them counts more,
  and the AI is told so. The listing card marks it "linea preferita".
- "Ignore regional lines": rare regional buses (e.g. GTT 1511) no longer make a house look close.
- "Outside the area: only on foot or with a preferred line": with it on, a house outside the drawn area
  stays only if work is within walking distance or reachable with a preferred line and no changes.
- Minimum score: listings below it are dismissed automatically, with the reason, and stay among the
  dismissed. Unset, it stays 10 as before.
- House requirements the app applies by itself: "furnished only" and "no basements". A listing is
  dismissed only when it says the opposite; when it does not say, it stays with a "to ask" label.
- "Only private owners" is now a button next to the listing count, with how many private listings
  match the current filters. Before it was hidden under "More filters".

### Changed

- Public transport: the app now keeps every route the planner returns (up to 10) instead of only the
  fastest, then picks the one that fits the profile: a preferred direct line first, then a direct line
  at most 10 minutes slower than the fastest, then the fastest. Changing these settings does not query
  the planner again. Routes cached by earlier versions are fetched again once.
- The AI scoring grid no longer hardcodes "not furnished = at most 25": requirements and must-haves
  come from the profile, and data a listing does not state no longer drags the score down.

### Fixed

- Saving the profile silently dropped any must-have of 60 characters or more (and zone names as long).
  Limits now match the agent's (500 for must-haves, 200 for zones), longer entries are reported after
  saving, and a must-have typed with commas is no longer split into pieces.
- When a listing was dismissed for what the house is (basement, low score, excluded tenant), its
  never-scored copy on another portal came back into the list in its place. The copy now follows the
  same decision, with the reason.

## [1.10.7] - 2026-12-09

### Changed

- A listing that explicitly excludes the person searching ("students only" for a worker, "women only",
  "no pets" with a pet) is now dismissed whatever its score: there is nothing to ask. Before, with a
  score above the threshold it stayed in the list as "to ask". "To ask" is now for ambiguous terms
  ("students preferred") on a good listing.
- The AI treats a "student contract" (transitional contract for university students) as excluding
  anyone who does not study: by law it is signed only with an enrolled student.

### Added

- Changing the search criteria the AI reads (requirements, who is searching, budget) re-scores the
  listings already in the list once, at the next scan. Before, they kept the score given under the old
  criteria and only new listings followed the change.

## [1.10.6] - 2026-12-09

### Fixed

- Immobiliare answers HTTP 403 with the full listing on the first page of a browser session. The app
  treated that answer as an error: page reading and the removed-listings check gave up after three in a
  row, leaving 55 of 98 pages unread and 82 listings unchecked. Pages are now read when they show the
  listing, whatever the status code, and the removed-listings check counts them as still online.
- When a portal does block the browser session (about 45 pages on Immobiliare), reading and the
  removed-listings check open a fresh session and retry the pages that failed. They stop only if the
  fresh session reads nothing, which is a real block.
- The removed-listings check waits two seconds on each page like a real visitor: closing pages right
  after loading got even a fresh session blocked within seconds.

## [1.10.5] - 2026-12-09

### Fixed

- Reading listing pages stopped after three removed listings in a row, as if the portal were blocking:
  on the first 1.10.4 scan Immobiliare stopped at 41 of 139 pages, and two of the next ones were
  listings already removed but still in the list. A removed listing is now marked as removed and the
  reading goes on. When reading or the removed-listings check does stop, the log says the last answer
  (for example "HTTP 403"), so a real block can be told apart.
- The text of a duplicate copy on another portal now gets all the room left for the AI instead of a fixed
  1000 characters: on via Piazzi 16 "12-month transitional, free from January 2027" was cut off.

## [1.10.4] - 2026-12-09

### Fixed

- Immobiliare listings were scored on the one-line summary of the results page (about 110
  characters): the full text and the contract type live only on the listing page, which the app
  opened just to read the costs. It now reads them too, with the contract first ("CONTRATTO: Affitto,
  transitorio"), so the AI sees "contract for students" or "12-month transitional" before voting. A
  listing scored 88 turned out to be reserved for university students.
- Idealista labels under the price ("Affitto stagionale") are read from the listing page and passed to
  the AI. The contract type shows as a badge on the card; it does not raise or lower the score by
  itself, and when the text and the label disagree the text wins and the difference is noted.
- Listings no longer in the search results are checked on the portal with no per-scan limit: with 20
  checks per scan, Idealista listings were never checked and removed listings stayed in the list.
  A portal that keeps answering ambiguously (anti-bot) is left alone after three answers in a row.

### Changed

- When the same home is on two portals, the AI reads the text of the copy marked as duplicate together
  with the one kept in the list: a contract or a cost written only on the other portal now counts.
- A listing whose text changes after its score (full page read later, a duplicate copy read) is scored
  again once. Listings already in the list get their pages read once by the next scan.
- Facebook posts older than 30 days are dismissed as probably no longer available (reversible; posts
  without a date, favourites and contacted ones stay).

## [1.10.3] - 2026-12-07

### Added

- "Interrompi" button on the search screen while a scan runs. The scan finishes the piece it is on
  (a results page, a group of AI scores, a Facebook group, one address), saves everything already
  read and closes the browser; scores, minutes and listing pages it did not reach are done by the
  next scan. Before, the only way to stop a scan was closing the app, even in the middle of a save.
  Also available as `POST /api/runs/stop`; `GET /api/runs/current` reports `stopping`.

### Changed

- Listings with street and house number in the title ("Monolocale in Via Saluzzo, 1, San Salvario")
  are located before the AI vote, so the area rule can dismiss them without spending a score. On the
  first full Idealista read, whose results carry no coordinates, 153 of the 189 listings dismissed for
  the area went through the AI first. Without a house number nothing changes: a long street would give
  a point anywhere along it. Homes outside the drawn area are still measured on foot and by transit
  and come back to the list, with a score, when they are close enough.

## [1.10.2] - 2026-12-07

### Changed

- No per-scan limits any more. Positions, walking and transit minutes, re-scoring and scores for
  listings in the list without one are all done in the same scan, however many there are: before,
  dozens of homes stayed half-done (no position, no minutes, no score) for several scans. Requests to
  the free map services stay at one per second and are cached on disk, so only the first scan after a
  large search is long; the log says how many are queued, the expected minutes, and progress every 100.
- The listing page of Immobiliare and Idealista is opened for every listing that reaches the AI, and
  once for every listing in the list read before (no limit of 25-30). A page without fees is marked as
  read ("COSTI: non indicate nella scheda") and not opened again. Three unreadable pages in a row stop
  the round for that portal; the rest is retried at the next scan.

## [1.10.1] - 2026-12-06

### Fixed

- Listings dismissed for the area before the AI vote and brought back by the walking or transit
  minutes stayed in the list without a score (70 on the first 1.10.0 scan). Each scan now scores up
  to 40 of them, nearest first, after the usual re-scoring.
- The same home on two portals was missed when one portal shortened the street name ("via De Canal"
  and "via Bernardo De Canal 31", same agency, price and size). Streets now match when the first and
  last words are the same and every word of the shorter name is in the longer one.

## [1.10.0] - 2026-12-06

### Added

- More than one page per portal. Each scan read only the newest page of each portal: on Immobiliare
  25 of about 500 results, on Idealista 30 regardless of the rooms you search. Six Idealista listings
  found by hand (one 5 minutes on foot from work) had never entered the archive. Now Subito (`&o=N`),
  Immobiliare (`&pag=N`) and Idealista (`lista-N.htm`, with the rooms filter) are read page after page,
  newest first. The first time, each search is read to the end (up to 12 pages, even past listings
  already in the archive, which held only page 1); after that, until a whole page is already known, up
  to 6 pages. Changing a search (for example a higher budget) reads it to the end again.
  An error on a later page keeps the pages already read. The log says which pages were read and why
  it stopped.
- All-inclusive monthly budget (optional, from the app and from the assistant). Rent + condominium
  fees + an estimate for utilities: within budget nothing changes; a little above (default 10%) the
  home stays visible with "+N € sopra budget" and the AI lowers the score; beyond that it is dismissed
  with the sum written out. Fees are read from the listing ("70 €/mese", "incluse", "600 annue",
  "250 inverno / 150 estate", "40-45"); unknown fees are never invented, and fees that already cover
  electricity and gas are not counted twice. With a budget, portals are read up to its upper limit.
  Condominium fees written by the portal win over the AI summary: Immobiliare shows them only on the
  listing page, so that page is now opened for new listings that reach the AI and, once, for visible
  ones read before (up to 30 per scan); monthly and yearly items are added up ("€ 70/mese · € 720/anno"
  = 130 € a month).
- Public transport with Transitous (official GTT timetables, free, no key). For homes with a precise
  position the app computes the minutes to the reference point on a weekday, arriving at the time
  you choose. A home outside the drawn area stays visible if it is within your walking minutes or
  your transit minutes with at most N changes (default 30 on foot, 25 by transit, 1 change, arrival
  09:00, all editable). The card shows "19 min coi mezzi: 4N · nessun cambio" and a "fuori area" badge.
  For a precise position, the card also links the same trip on Google Maps (a link you open; nothing is
  sent by the app).
  Transit minutes go to the scoring AI too: within either limit the home counts as close, whatever the
  notes say about walking distance, and a score given before the transit minutes were known is redone
  (up to 10 per scan, best first). A "no route" answer is remembered, homes outside the area farther
  than transit can cover are not asked, and the nearest are asked first (60 per scan). Up to 100
  addresses and 100 walking routes per scan (was 60), so the many new listings of the first scan get a
  position sooner.
- Move-in date (optional): the AI rewards homes free around that date and notes "libero subito" as a
  con; nothing is dismissed. The card shows "Libero: …" when the listing says it.
- Your notes on each card ("I tuoi appunti"), saved with an explicit button, kept across scans,
  searchable in the list, readable by the assistant and the chat but never sent to the scoring AI.
- Add a listing by pasting its link (Subito, Immobiliare, Idealista). It is read like a scanned one
  (photos, score, position, minutes) and is never hidden by the rules: a reason that would dismiss it
  appears as a warning. A link already in the archive is brought back among the visible listings.
  Facebook links are not supported yet.
- The assistant (MCP) can propose budget, transport and move-in date; as before, they apply only when
  you confirm them in the app, and the proposal shows them in plain words.

### Changed

- Facebook posts without a price are dismissed ("ask the author if it interests you"), after the other
  rules, so a removal service or a three-room flat keeps its own reason. Marketplace prices below
  100 € count as missing.
- Facebook titles skip the long date line ("Lunedì 30 novembre 2026 alle ore 13:27"), "Autore" and the
  "Name · 2 sett" prefix.
- The same home on two portals: with the same street, sizes may differ by up to 30% (portals measure
  differently: via Caboto, 25 m² on Subito and 20 m² on Immobiliare). Matching by distance alone keeps
  the 10% limit.

### Fixed

- "Soggiorni brevi" / "brevi soggiorni" are recognised as short stays.
- A duplicate's reason said "you already dismissed it on Immobiliare" while that copy was visible, and
  the card lost "Pubblicato anche"; both now follow the copy that is actually kept.

## [1.9.13] - 2026-12-04

### Added

- The same home on two portals appears once. The same agency often publishes a flat on Subito and
  Idealista (or Immobiliare): on the real archive, via Tunisi 131 was the first and the second
  candidate. When price (±5%), rooms and size (±10%) all match, and the street is the same (house
  numbers not in conflict) or two precise positions are within 80 m, one listing stays and the others
  are marked "doppione", reversible and with the reason. The one kept is your own choice first, then
  the private owner over an agency, then the higher score. Its card links the copies by portal name
  ("Pubblicato anche: Idealista"). A missing figure means "not the same home": a doubtful pair
  (25 m² against 20 m², 156 m apart) stays separate. If you dismissed the home on one portal, its copy
  on another one does not come back among the new listings.

### Fixed

- Listings missing from an AI answer are asked again right away. With the Claude Code connection a
  valid answer held 2 of 6 listings, and the other 4 stayed without a score until the next scan; the
  API chain already asked the next model for the missing ones. Now they are asked once more, apart,
  on the same connection, and the log says for each one whether it was absent or rejected, and why.
- A score written as text ("80") is read as the number; a missing or empty score still leaves the
  listing to be scored, never a made-up zero.

## [1.9.12] - 2026-12-04

### Fixed

- Short stays are dismissed even when the listing type looks like a home. The "not a rental to live
  in" rule only read the type ("casa vacanza", "affitto breve"), so a "monolocale" whose contract
  said "breve periodo (13-30 dicembre)" or "affitto turistico" stayed among the candidates. The rule
  now also reads the contract extracted by the AI. Fixed-term rentals you live in ("transitorio",
  "18 mesi", "breve, minimo 90 giorni") stay: in doubt, nothing is dismissed. The dismissal is
  reversible and shows its reason, like the other rules.
- A paid listing service is recognised by its name too. A service such as INQUILINO DIRETTO was
  only caught when the listing text said "servizio informativo" or "unica quota"; one of its listings
  without those words was the 8th candidate on the real archive, while 32 others from the same
  advertiser were already dismissed. Now a company advertiser that declares itself a paid service in
  any listing is treated as one in all of them, also before the AI vote (no call spent). No name is
  written in the code: the archive decides, so it works in every city. The reason says how it was
  recognised.
- "Per brevi periodi" is recognised as a short stay, so the price of such a Facebook post is no
  longer shown as a monthly rent.

## [1.9.11] - 2026-12-03

### Changed

- Photos can be described by the Claude Code connection (the Claude subscription): the runtime now
  sends images with `--input-format stream-json`, and "Legge le foto" can be ticked on a Claude Code
  connection. The free OpenRouter models stay as the fallback: if the chosen connection fails, the
  photos of that scan go to the configured providers. On 9 real photos Claude Sonnet described 9 of 9
  in about 2 s each; the free Gemma models answered 429 to every request, so the app had been using
  Nemotron Nano, which described a pencil drawing as "camera ristrutturata con arredi moderni".
- The photo prompt asks to start with "NON È UNA FOTO REALE:" for drawings, renders, generated
  images, floor plans or logos, and the scoring prompt tells the AI not to infer the condition from
  them and to lower the score. The top listing of the last scan (score 90) had a pencil drawing as
  its photo.
- Nemotron 3.5 Super VL added to the free photo models.

### Fixed

- Subito thumbnails served as AVIF (`rule=…-auto`) are downloaded again as JPEG (`…-jpeg`): neither
  Claude nor the free models read AVIF, so those photos were never described. AVIF copies already in
  the cache are replaced at the next scan.
- A photo in a format the photo connection cannot read skips only that photo; before, one AVIF photo
  turned the connection off for the rest of the scan.

## [1.9.10] - 2026-12-03

### Added

- Walking time to the reference point (e.g. the workplace): "14 min a piedi" on the card and on the
  map, a "min a piedi" filter in place of the km one, and "Più vicini" sorts by walking minutes.
  The route comes from the OpenStreetMap foot router (routing.openstreetmap.de), only for listings
  with a street or house number, one request per second, at most 60 per scan, cached in
  `state/walkcache.json`; minutes = metres / 80. Without a route the card shows an estimate from the
  straight line (× 1.3), marked as such.
- The AI scores with the real walking minutes ("A PIEDI: 14 min…" at the top of the listing) and is
  told not to guess minutes or km when they are missing: it used to write "~2-2,5 km, al limite" for
  a 14-minute walk. Visible listings scored before their minutes were known are scored again once
  (at most 10 per scan, like the publisher changes of 1.9.9); on that listing the score went 78 → 90.
- Facebook group posts are read from the data the group page already loads (the embedded JSON and
  the GraphQL answers that arrive while scrolling) instead of the page layout: every post now has its
  id, exact date, author, first photo and full text (the layout cut it at "Altro…"). On three groups
  the posts without an id went from about 40 per group to 2-19 (comments), and one group gave 54 posts
  instead of 16. Suggested posts from other groups are left out. Hovering the time link is no longer
  needed and was removed. The page layout is still read for comments and as a fallback.
- Posts older than 30 days are skipped (`FB_MAX_POST_AGE_DAYS`), and so are comments under them; a
  post whose date is unknown is kept. "Affitti per Lavoratori TORINO" had 47 such posts out of 54. The
  card says "pubblicato il dd/mm".
- Idealista says who publishes: the agency logo on the result card, and "Privato" / "Professionista"
  on the listing page for the ones that get opened.

### Changed

- Rules that need no AI (price and rooms declared by the source, portal position outside the area,
  paid information services, a room in a shared flat) are applied before scoring: those listings no
  longer cost an AI call. On the 2 December scan, 70 of 191 Facebook posts were rooms scored only to
  be dismissed. A room is recognised from the post text only with explicit phrases ("posto letto",
  "stanza singola", "in appartamento condiviso"), never when the title starts with a whole home.
  On the 101 rooms in the archive the text alone recognises 96 (54 before this was widened with
  "ho una camera doppia per 2 persone", "camera con bagno privato, cucina condivisa", "ultima
  stanza", "stanza in un trilocale", "camere private", "Solo stanza" on Marketplace), and none of
  the 389 whole homes.

### Fixed

- A private Facebook group the account has not joined failed with "Timeout 15000ms exceeded". It
  now says so ("gruppo privato e non sei iscritto"); joining stays the user's choice.
- Marketplace prices were always empty: Facebook puts a non-breaking space in "600 €".
  Prices also skip a non-price like "piano 1 €550" (it was read as 1 €, then discarded).
- A street the map does not know ("Via Rosario di Santa Fè, 27" is not in OpenStreetMap) left the
  listing with no position at all, outside the area rule and the walking filter, with a score of 90.
  The neighbourhood is used instead, as an approximate position, and the card no longer says
  "l'annuncio non dice la via" but that the street was not found on the map.

## [1.9.9] - 2026-12-02

### Fixed

- Facebook groups: posts were almost never read. Facebook now marks only comments with
  `role="article"`, so the scraper saw comments (46 of 47 saved items). Posts are read from the
  feed item (`aria-posinset`, `story_message`), their link comes from the date link (revealed by
  hovering, never clicking) or the photos; comments keep their own id instead of the post's.
  A live run on two groups found 38 offers, 34 of them posts.
- "Sto cercando / cerchiamo / stiamo cercando" followed by a kind of home is a request, not an
  offer; "cerchiamo studentessa" inside an offer still counts as an offer.
- Scores given before the app knew who publishes (portal data, paid services) are redone once,
  for visible listings only, telling the AI who publishes (via Gorizia: 90 to 72).
- Turning on Marketplace saved an address without a city, so Facebook followed the account's
  location (Trieste, Udine, Genova). For Torino it now searches /marketplace/turin/ ("torino" is not
  a valid Facebook city name); other cities keep the generic address until checked.

### Added

- Listings removed from the portal: after a search, visible listings it no longer found are
  opened (at most 20, each at most once every 20 hours). Subito 410, Immobiliare and Idealista
  "non più disponibile / pubblicato" mark them removed; anything else changes nothing. Managed
  listings are dismissed with the reason, favourites and contacted ones show "Non più online".

## [1.9.8] - 2026-12-02

### Fixed

- Photos from Subito were saved in AVIF, which the vision models refuse: 8 photos out of 10 had no
  description. The image rule now asks Subito for JPEG/PNG (10 out of 10 described in a real run),
  and the vision step logs which model failed and why.
- A listing with a precise street a few metres outside the drawn area was dismissed (via San Paolo
  44 at 60 m). Streets within 300 m of the border are kept; the reason now says how far it is.
- Listings from other cities (Marketplace brought Trieste, Udine, Genova…) are dismissed with
  "a Trieste, non a Torino"; posts the AI scores below 10 (comments, requests, furniture) are
  dismissed with the AI's own reason.
- Immobiliare declares the agency on every result: the card now shows "Agenzia · name".
- "Privato" is shown only when the portal confirms it; a guess from the text reads "Privato?".
- Subito's "No agenzie" flag (the advertiser refuses agencies) is no longer written in a way the AI
  read as "this is a private owner"; the AI no longer infers the neighbourhood from the street.

### Added

- Paid-service cards show a warning ("don't pay anything before seeing the house"), the same house
  if another advertiser published it in the archive, and a "Cerca questa casa altrove" link.

## [1.9.7] - 2026-12-02

### Fixed

- Subito listings from agencies were labelled "Privato". The contact type was the AI's guess from
  the text, and two advertisers (INQUILINO DIRETTO, Finalmente Casa) write "not a real-estate
  agency" and tick "No agenzie". Subito declares who publishes: it is now read from the page and
  wins over the AI, and the card shows the advertiser's name.
- Listings from paid "information services" (they say so themselves: "un'unica quota per usufruire
  del servizio", for owners' listings "available for free on other portals") were at the top of the
  ranking. They are now recognised from their text, labelled "Servizio a pagamento" and dismissed
  automatically with the reason written on the card. Your own choices are kept, only labelled.

## [1.9.6] - 2026-12-02

### Fixed

- Listings with an address outside the drawn area showed no position and no distance, so the area
  rule never dismissed them (a flat in Barriera di Milano was third by score). The address search
  was bounded to the area: a street outside it came back "not found". Now, when nothing is found
  inside the area, the search runs again in the whole city and accepts a result up to ~25 km away;
  empty answers cached by earlier versions are retried once.
- Addresses written as two streets ("Via Mazzini 32, angolo Via Accademia Albertina", "corso
  Trapani 26; via Passo Buole 5") were never found: only the first one is searched now.
- Listings with no address but a neighbourhood (Subito titles like "MONOLOCALE TORINO CROCETTA")
  had no position at all. The neighbourhood now gives an approximate one, which the area rule
  dismisses only when it is far outside even with the margin. A neighbourhood equal to the city
  name gives nothing.

## [1.9.5] - 2026-12-02

### Fixed

- Photo descriptions used only the first vision model of the chain: when it was rate-limited
  (429, common on free tiers) every photo of the scan stayed without a description, silently. Now
  a failing model is penalised and skipped for the rest of the run, and the next ones are tried
  (up to three, as for the other AI tasks).
- The same Facebook author reposting the same flat with different words (four posts in three
  days is common in groups) showed up as separate listings. A new rule keeps one per author +
  type + area, preferring your own choice, then the post with a price, then the best score; the
  others are dismissed with the reason written on them and linked from the kept card. Different
  prices (over 10%) stay separate listings, and manual choices are never touched.

## [1.9.4] - 2026-11-27

### Security

- The local server now refuses requests whose `Host` is not localhost (DNS rebinding) or whose
  `Origin` is another site. Before, only the agent routes checked it, so a web page could read the
  archive or send stored API keys and the mail password to a server of its choice.
- Changing a provider address or the mail server without entering a new key/password now drops the
  stored one, so it is never sent to the new host.
- The image proxy follows redirects only towards allowed hosts, serves only images (no SVG/HTML),
  and sets `nosniff` and a sandboxing CSP.
- Links taken from listings are used only if they are `http(s)`; map tooltips are plain text.
- The Claude/Codex CLI no longer receives the app's secrets (IMAP password, Telegram token, …) in
  its environment.
- `.gitignore` now covers private backups (`.house-finder-private/`) and session/key files
  wherever they are.

### Fixed

- A listing the user put back among the new ones was dismissed again by the rules at the next
  scan or profile save. A manual choice is now remembered and the rules never touch it.
- Facebook prices: the next number after a line break or a space was glued to the price
  ("€650⏎2 camere" became 6502 €) and the listing was dismissed as too expensive.
- "Arredato moderno" was read as *not* furnished, "senza ascensore" as *with* lift.
- An unrecognised tenant-conflict answer ("possibile", "n/d") counted as a conflict and could
  dismiss the listing; it is now "forse" (doubt never dismisses).
- "Bilocale con giardino condiviso" was dismissed as a room in a shared flat.
- Listings located only by neighbourhood are now dismissed when the neighbourhood is more than
  1.5 km outside the drawn area; nearer ones stay, marked "posizione approssimata".
- A portal's neighbourhood-only position no longer replaces a street/house position already found,
  and an address written in the listing can now improve it.
- An alert e-mail for a listing already scraped no longer wipes its description, zone and photo.
- An async error in a route (unreadable config file, antivirus locking a file) crashed the whole
  server, scan included. Every route now answers 500 instead; IMAP disconnections are logged.
- When the Facebook window is closed during a scan, the scan stops with one clear message instead
  of one error per remaining group.
- An unreadable `providers.json`/`mail.json` (e.g. a BOM added by an editor) was treated as empty,
  and the next save wiped every other key. Saving is now refused until the file is fixed.
- Paid providers configured only through environment variables are never used as a silent
  fallback; small models with unknown health go to the end of the chain; chat and quick questions
  penalise models that truncate or rate-limit.
- Long chat context no longer exceeds the Windows command-line limit with a Claude connection.
- Saving Facebook groups showed "Salvato." even when the server refused; a group without a city
  was silently dropped. The AI-generated neighbourhood list is requested only on a button press.
- Profile changes saved during a scan are applied when the scan ends; the message says so.
- Floor filter: basements ("-1", "S1") count as ground floor, "5 su 5" as top floor. The "only in
  the area" filter no longer hides listings of cities without a drawn area.
- The area map opens on the city instead of the whole of Italy for a new user; the city filter
  appears without reloading after the first search is saved.
- The updater uses Windows' own `tar.exe` instead of whichever `tar` comes first in `PATH`.
- README: search files edited by hand belong in `data/local/` — the copies in `data/` are examples
  and an update overwrites them.

## [1.9.3] - 2026-11-26

### Fixed

- "Chi cerca casa" no longer assumes "Lavoro" for a new user. The occupation starts empty, the
  other fields unlock once it is chosen, and until then tenant restrictions are not checked, so a
  student who saves without looking does not lose the "solo studenti" listings.

## [1.9.2] - 2026-11-26

### Fixed

- Addresses with a house number found by OpenStreetMap were stored as "neighbourhood only"
  (Nominatim answers `addresstype: place`, `type: house`), so listings far outside the drawn area
  stayed visible. Both fields are read now; positions saved as neighbourhood by 1.9.0/1.9.1 are
  looked up again at the next scan.

## [1.9.1] - 2026-11-26

### Fixed

- Tenant restrictions ("solo studenti") were never recognised: an invisible control character in
  the pattern that reads the AI answer made "si" fail, so those listings were neither dismissed nor
  marked "Da chiedere". Boolean answers are accepted too, and listings already evaluated with a
  reason but no outcome are treated as a conflict when rules are applied again.
- Many listings had no position and no distance because the AI only reported the street when a
  house number was written. The AI now reports the street alone as well, and when it does not, the
  street written in the title ("CORSO TRAPANI ALLOGGIO CON BOX") is used.
- A test now fails if a source file contains invisible control characters.

## [1.9.0] - 2026-11-26

### Added

- Profile rules applied in code, not only through the AI score. A new listing is dismissed
  automatically (reversibly, with the reason on the card) when its rooms, price or "room in a
  shared flat" type fall outside your searches, when its known position is outside the area you
  drew, or when it excludes you as a tenant. Rules run after every scan, after saving the search and
  from *Config → App → Riapplica le regole*; they never touch a status you set yourself, and a
  listing that no longer breaks any rule comes back among the new ones.
- "Chi cerca casa" in the search profile (occupation, and optionally gender, pets, smoking). The AI
  now reports whether a listing excludes you ("solo studenti", "solo ragazze") separately from the
  score of the home itself. If the home scores at least the chosen threshold (70 by default) it
  stays visible as **Da chiedere**, with a ready-to-copy message for the owner.
- Area drawn on a map and a reference point (e.g. your workplace) for each city, in
  *Config → La tua ricerca → Dove*. Each card shows the distance from the reference point; listings
  without a known street stay visible with "posizione da verificare".
- Listing positions: coordinates from Immobiliare (street level) and Subito (only when precise),
  otherwise the street the AI reads in the text, looked up on OpenStreetMap Nominatim (one request
  per second, at most 60 per scan, cached in `state/geocache.json`).
- Listings filters in the style of the portals: price range, rooms 1/2/3/4+, size, bathrooms,
  floor, furnished, lift, air conditioning, independent heating, private contact, seen in the last
  N days, within X km of the reference point, only inside the area. New "distance" sort, list/map
  toggle with pins coloured by score, and a "Da chiedere" status.
- The same Facebook post published in several groups is kept once, with "Pubblicato anche in".
- Facebook session from Brave, Edge, Vivaldi, Opera or Firefox (browser closed), not only Brave.
  Chrome cannot be read from outside: the app says so and offers "Accedi da qui".
- "Accedi da qui" and Facebook scans share one persistent browser profile, so Facebook asks for
  device verification once instead of at every sign-in.

### Changed

- Listings open on "Da vedere" (everything except dismissed) and say how many listings the profile
  dismissed automatically.
- Config redesigned: side navigation with the state of each section, search split into clear
  blocks (who, what, where, must-haves, neighbourhoods, AI notes), explicit Keep/Avoid neighbourhood
  buttons, Facebook groups added by pasting a link with a warning for student-only groups, email
  presets for Virgilio, Gmail and Outlook, AI tasks and connections on one page with live status.
- Labels are no longer uppercase monospace across the interface.
- The AI score judges the home; tenant restrictions are reported apart instead of lowering it.
- The email reminder in the header only appears when email is an active source.
- Requires Node 22.13 or newer (the bundled runtime is 22.23.4).

### Privacy

- The map loads tiles from OpenStreetMap, and addresses (yours and the listings') are looked up on
  OpenStreetMap Nominatim. Nothing else leaves the computer.

## [1.8.3] - 2026-11-24

### Added

- Config → Facebook → "Prendi la sessione da Brave": copies the Facebook session from the Brave
  profile where the user is already signed in, without a new login or verification. Shown only when
  Brave is installed; asks to close Brave when its profile is locked. `npm run fb:from-brave` shares
  the same code.

### Fixed

- After falling back to a spare port the server now exports it to its own environment. The updater
  inherits that environment and verified the restart on port 3000, so it rolled the update back and
  closed whatever the app was doing, including an open Facebook sign-in window.

## [1.8.2] - 2026-11-24

### Fixed

- Facebook sign-in no longer saves the session while Facebook is still asking for verification:
  the `c_user` cookie appears on the checkpoint page already, which left a half-verified session
  and triggered a new verification every time. The app now waits until no verification page is open.
- Facebook sign-in and group reading use the installed Chrome (or Edge) instead of Chrome for
  Testing, so Facebook sees one known device for both. `BROWSER_CHANNEL` still overrides.
- The browser keeps its real user agent; the fixed "Chrome 131" string mismatched newer browsers'
  client hints. Headless mode still hides "HeadlessChrome" with the real version.
- Sign-in waits up to ten minutes and stops with a clear message if the window is closed.

## [1.8.1] - 2026-11-24

### Fixed

- Codex installed by the desktop app is found even when it is not on the PATH, so the app
  started with a double click no longer reports it as missing. The newest installed build is used.
- A model that is no longer available to the account now reports a clear "model unavailable"
  error instead of a generic unusable-response message.
- Claude Code connection diagnostics no longer fail while chat works: the status check passed
  its arguments in an order the CLI parsed as tool names.
- When the configured port is reserved by Windows (Hyper-V/WSL), the server falls back to a fixed
  spare port and records it in `.env`, instead of exiting without a visible error.

## [1.8.0] - 2026-11-03

### Added

- Local Codex account runtime, optional Claude Code support and explicit per-task connections
  for listing scores, photos, search assistance, neighbourhoods and the new listing chat.
- Local chat history with a preview of selected listing context, cancellation and no automatic actions.
- Authenticated House Finder MCP tools over STDIO and local HTTP, sharing the application's
  archive owner. Profile and scan proposals require confirmation in the browser.
- Connection diagnostics and explicit synthetic tests. API credentials and legacy routing remain
  available; selecting a local account does not silently fall back to API providers.

### Fixed

- Update locks are acquired exclusively and heartbeats, file replacement and release verify
  ownership, preventing a previous updater from interfering with its successor.
- Windows launcher and tray share a seven-size icon. Release builds fail if the executable
  cannot be compiled, instead of silently shipping an incomplete launcher.
- Updated schema validation dependency to resolve the constrained-collection memory advisory.

### Compatibility

- Existing JSON archives, installation layout, personal configuration and release asset name
  are preserved. Claude live access requires a separate eligible account; Hermes support uses
  an already configured OpenAI-compatible endpoint or MCP client, not a bundled native runtime.

## [1.7.1] - 2026-10-02

### Fixed

- Empty searches cannot start a scan or activate example cities. Legacy search requirements
  retain explanations and free-text sections when converted to the profile editor.
- Scan summaries report source, AI and persistence failures. Unrecognized portal layouts and
  suspicious email alerts are reported instead of silently appearing as empty searches.
- Facebook collects posts while waiting for delayed feed updates after navigation and scrolling.
- Incomplete AI batches retain valid results and retry missing listings. Models with known
  unhealthy endpoints stay excluded, and runtime penalties last for the entire scan.
- Listings without an AI evaluation are retried on subsequent scans without losing user status.
- The app and CLI acquire exclusive ownership of the archive to prevent competing writers.
- Search and AI information refresh immediately after saving configuration.
- Studios and single rooms remain distinct in the search editor. Whole-home searches exclude
  listings explicitly advertising individual rooms.
- Startup loads environment settings before application modules and handles the bundle layout.
- New installations leave email and AI credentials empty instead of treating example keys as configured.
- Updates verify the new server version before reporting success and restore application files
  after failed replacement or restart, while preserving personal configuration and listings.
- Updates cannot start during an active scan.

### Changed

- Release builds run server/UI checks and verify version consistency before packaging.
- Unit checks cover Windows as well as Linux. Personal configuration remains excluded from bundles.

## [1.7.0] - 2026-08-02

### Fixed

- **The city was free text, and the engine knew two cities.** Typing "Milano" saved without a
  warning and the scraper then requested `https://www.subito.it/undefined` — no error, no listing,
  no way to tell why. Cities are now a list of **109 provincial capitals** (`src/config/cities.ts`)
  from which all three portals compose their own paths, and an unknown one stops the run with a
  message instead of quietly producing a broken address.
  The list is verified rather than hoped for: `npm run try:cities` asks every portal about every
  city. It found six that did not exist — Subito ignores "e della Brianza", writes the town as
  "reggio-nell-emilia" but the province as "reggio-emilia", and drops the "e" from Pesaro e Urbino.
  Those five are now measured overrides; Carbonia was removed, because on Subito it does not exist
  in any form and a city that finds nothing on one portal out of three should not be offered.

### Added

- **Describe what you are looking for, and the fields fill themselves.** In front of an empty form
  the real question is not *how much do I want to spend*, it is *what am I supposed to type here*.
  A sentence like "bilocale arredato a Torino sotto 700" is something anyone can produce. What the
  model understands is **not saved**: it fills the fields below, which stay the truth and are
  corrected by hand.
- **Neighbourhoods are picked, not typed from memory.** An included list for the cities that have
  one, the AI for the ones that do not; one click keeps a neighbourhood, two discards it, three
  makes it indifferent. It used to be an empty box with a placeholder and no way of knowing what
  the other options were — the thing that prompted this whole revision.
- **"Tipo di casa"** replaces *Locali min* and *Locali max*: the section title promised a field
  that did not exist, and translating "bilocale" into `2` and `2` was left to the reader.

### Changed

- The app opens where there is something to do. On a new installation it used to open on eight
  filters above an empty archive — the right screen for someone who already has listings, the
  worst for someone who has none yet.
- Settings tabs mark what is still missing, warnings lead to the tab they talk about (the AI badge
  used to land on the search screen), and two signposts that pointed at renamed tabs are gone.
- Switching settings tabs no longer destroys unsaved work, and a failed save no longer replaces
  the screen with a read error, taking the edits with it.
- *Cerca* pre-selects the channels that are **ready** instead of e-mail — the one needing the most
  setup outside the app — explains why the button is disabled, and shows how many listings arrived
  with a link to them. The summary was already being sent by the server and thrown away.
- A fresh installation no longer starts with must-haves already ticked and a notes field full of
  text the user never wrote: those came from the example file, which is an example of the format,
  not a starting configuration.
- The Facebook channel filter now matches the listings it collects, which arrive under two
  distinct channel ids and were therefore never found.
- The profile card reads the structured search instead of re-parsing the generated markdown with
  regular expressions — two views of the same thing, which is why one said "29 neighbourhoods" and
  the other 15.

## [1.6.0] - 2026-08-02

### Changed

- **Settings are organised by what you want to do, not by which file sits underneath.** The tabs
  used to be named after the files — "Criteri (AI)" was a markdown prompt in a textarea,
  "Ricerche/zone" was a raw JSON array with `minRooms` and `maxRooms`. To say you wanted a
  two-room flat in Turin under €750 you edited JSON in one box and repeated it in prose in
  another, keeping them aligned by hand.
  **"La tua ricerca"** replaces both: a row per search (city, name, max price, rooms), the
  must-haves as buttons, the neighbourhoods as two lists per city — keep and avoid — and a free
  text box for everything a field cannot express. The text the model reads is generated from all
  of it and still visible, read-only, at the bottom: checking what the AI actually receives was
  the one good thing about the old editor.
- Free-text criteria are not a fallback here, they are the point. The form covers the skeleton;
  the nuances that no field anticipates ("the centre only if it is under half the budget") keep
  their own box, verbatim, and go into the prompt as written.
- Facebook groups are a list with name, city and address instead of a JSON blob.
- The danger zone — *Svuota archivio* — appears once, under *App*, instead of at the bottom of
  every settings screen.

### Fixed

- **"Modifica" on the profile card now goes where it says.** It always navigated to the settings,
  but it landed on the raw criteria text: mechanically working, practically indistinguishable
  from a dead button. It opens the search editor.
- **The versioned example config no longer contains a real search.** `data/criteria.md` and
  `data/searches.json` shipped one person's cities, budgets and neighbourhood lists — in a public
  repository, and as the defaults inside every downloaded package, so a new user opened the app on
  someone else's search. They are now a recognisable example and an empty list, and a fresh
  install asks you what you are looking for. Personal configuration lives in `data/local/`, which
  is what the layout always intended.

## [1.5.0] - 2026-08-02

### Changed

- **The folder now has three entries and one of them is obviously the app.** `HouseFinder.exe`,
  `LEGGIMI.txt`, and `app\` holding everything else — `node.exe`, `node_modules`, the compiled
  server, the interface. It used to open on eleven entries including `package-lock.json`, with the
  thing to click being a `.vbs` sitting next to a `node.exe` that looked just as clickable. Someone
  opening that folder had no way to know where to start. It is the shape of the two sibling
  projects, where PyInstaller hides everything in `_internal\`.
- The launcher is a real executable with its own icon, compiled at build time by the C# compiler
  that ships inside Windows — no toolchain to install, and if it is ever missing the build falls
  back to the old `.vbs` rather than producing nothing. The icon is drawn during the build, so
  there is still no binary in the repository.
- `install-browsers.bat` is gone: it is a button now. The console launcher survives as
  `app\avvio-con-console.bat`, for when something refuses to start.

### Fixed

- The bundle build quotes its arguments. `shell: true` on Windows pastes them together unquoted,
  and this project lives under a path with a space in it — the resulting errors talk about
  anything but the real cause, and cost three separate detours in one afternoon.

## [1.4.1] - 2026-08-02

### Fixed

- **The ZIP now contains a single `HouseFinder/` folder**, like the sibling projects. It used to
  hold eleven loose entries, so extracting it into Downloads scattered them among everything else.
  Installations from 1.3.0 onwards update across the change without noticing: the updater already
  unwrapped a wrapper folder when it found one, and now it finds one.
- The build refuses to produce an incomplete package. `tsconfig.build.json` had the output
  directory hardcoded, so renaming the staging folder made the compiler write to one place while
  the packer read from another — the ZIP came out the right size, full of dependencies and without
  a single line of our own code. The path is now passed explicitly, and the build checks that the
  files it cannot work without are actually there before compressing.

## [1.4.0] - 2026-08-02

### Added

- **Nothing needs a terminal any more.** Three things still lived outside the interface, and from
  the downloadable bundle — where there is no npm — one of them was not merely awkward but
  impossible.
  - **Facebook sign-in from the UI.** *Config → Gruppi FB* opens a real browser window and lets you
    sign in by hand. Two-factor is not an obstacle here, and that is precisely why this beats the
    old shortcut that reused a Brave profile: the code is typed by the person, not guessed by the
    app — and it works for anyone, not only for someone who has that browser with the account
    already signed in. The card also shows *which* account is connected and until when its cookies
    are valid, so "is the session still good?" stops being a guess.
  - **Mailbox credentials in the UI.** *Config → Email*, with a real connection test on save. The AI
    keys were pasted into the interface while the mail password lived in `.env` — a text file you
    had to open in Notepad, which from a downloaded bundle is the same barrier as a command to
    type, only better disguised. Same rule as the AI keys: the password never travels back to the
    browser, and an empty field means "unchanged", not "delete it".
  - **Browser installation from a button**, in *Config → App*. Chromium is ~400 MB and ships
    separately; without it four channels out of five are unavailable.
- Long operations report progress through a small job API (`GET /api/jobs/:id`), so reloading the
  page mid-way — or watching from a second tab — shows the same state.

### Changed

- The "channel unavailable" messages name a place in the interface instead of a shell command:
  they are read by people who have no terminal to open.
- Mail settings resolve file-then-environment, like the AI keys, so what you type in the UI wins
  over what is in `.env`.

## [1.3.0] - 2026-08-02

### Added

- **The app updates itself.** *Config → App* checks the latest GitHub release and, one button later,
  downloads the bundle, verifies it, replaces the files and restarts — your archive, `.env` and
  personal config are never touched, and nothing is ever deleted. The comparison is numeric
  (`0.10 > 0.9`, which string comparison gets backwards) and requires the release to be strictly
  newer, so a local build ahead of the last release is never "updated" backwards.
- **A tray icon**, and a launcher with no console window. `HouseFinder.vbs` starts the server
  silently and leaves an icon in the notification area: open · copy address · quit. Quitting shuts
  the server down properly instead of killing a window. `HouseFinder-console.bat` keeps the visible
  window for when something refuses to start. Because the console can now be hidden, everything
  printed also goes to `state\logs\house-finder.log`.
- **You can pick the model**, per task, from *Config → Provider AI*. The engine already computed
  which one it recommends and which it would pick on its own — the browser was throwing that away,
  and the only way to pin a model was an environment variable. The dropdown groups models into
  recommended / other free / paid, and the "Automatic" entry always says who it would fall back to.
- `npm run try:update` runs the whole update against the real installed bundle — real process, real
  locked `node.exe`, real restart — with only the GitHub release feed faked locally.

### Changed

- The app version now lives in `src/version.ts`, is reported by `/api/meta`, and a test fails if the
  copies in `package.json` and `ui/package.json` drift from it.
- A pinned model is now honoured even when the health ranking would have dropped it: an explicit
  choice outranks a heuristic, and the failover still moves on if that model refuses. The pin also
  no longer leaks into the candidate list of *other* providers, where it could only 404.
- `index.html` is served with `Cache-Control: no-cache`. The hashed Vite assets can be cached
  forever, but the file that names them cannot — otherwise the first page load after an update
  points at files that no longer exist.
- Only one instance runs at a time: if the port is already answering as House Finder, the second
  launch opens the browser on it and exits instead of failing.

## [1.2.0] - 2026-08-01

### Fixed

- **Listing photos actually show up.** Thumbnails are now downloaded during a run and served from
  disk (`state/thumbs/`, gitignored) instead of being hotlinked. Facebook photo URLs are signed and
  expire within days — every card scraped more than a week ago had lost its picture — and Subito's
  CDN answers `400` unless the `?rule=` parameter is present. The cache key ignores Facebook's
  volatile signature, so the same photo is fetched once and not re-downloaded at every run.
- Listings already in the archive repair themselves: a re-run replaces a remote URL with the local
  copy. `npm run fix:thumbs` does the same in one pass for everything already stored.
- Cards fall back through local copy → remote URL → "no photo" placeholder. A broken image used to
  leave an empty grey box, which is why the problem looked worse than it was.
- The **vision stage** sends the photo as a base64 data URI instead of a raw URL, so it finally works
  on Subito and Facebook — where the provider previously received a `403` every single time. The
  Anthropic adapter unpacks the data URI into `media_type` + `data`, the form its API requires.
- `/thumbs/*` answers `404` for a missing file instead of falling through to the SPA's `index.html`.

### Changed

- OpenRouter's scoring pool drops `openai/gpt-oss-120b:free` (removed from the catalogue, zero
  endpoints) and `nvidia/nemotron-3-ultra-550b-a55b:free` (a reasoning model that burns the token
  budget on hidden chain-of-thought and truncates the JSON). What is left is the 26-40B instruct
  band, verified live: gemma-4-26b → gemma-4-31b → nemotron-3-nano-30b.
- README screenshots are regenerated from the demo dataset, which now carries free
  [Unsplash](https://unsplash.com/license) interior photos (`ui/public/demo/`, see
  [docs/CREDITS.md](docs/CREDITS.md)) — four listings stay photo-less on purpose, because that is
  what the app does when a listing has no usable image.

### Added

- `npm run fix:thumbs` — one-shot repair of the thumbnails already in the archive (run it with the
  server stopped, or the next save will overwrite the result).
- `npm run docs:shots` — regenerates `docs/*.png` from the demo dataset with the real config kept
  out of frame.

## [1.1.0] - 2026-07-30

### Added

- **Eleven LLM providers** behind one interface (OpenRouter, Cerebras, Groq, Google, Mistral,
  OpenAI, Anthropic, DeepSeek, xAI, Z.ai, and a custom OpenAI-compatible endpoint for Ollama /
  LM Studio). Keys are entered from the UI and stored in `data/local/providers.json`; the server
  returns only `configured`/`keyState`, never the key itself.
- **Failover chain** that tries other models on the same provider before switching provider, with
  per-reason penalty cooldowns (a truncation lasts an hour, a 429 five minutes) and an anti-brick
  rebuild when everything is penalized.
- **Profile tab**: search criteria in plain sight, per-channel and per-status counts, score
  distribution, and the active model with its failover chain.
- New endpoints: `/api/ai/providers`, `/api/ai/providers/:id/key`, `/api/ai/providers/:id/models`,
  `/api/ai/primary`, `/api/ai/health`, `/api/stats`.

### Changed

- **Design system**: semantic colour tokens with a real light/dark toggle (system-aware, persisted),
  self-hosted variable fonts, and twelve shared UI primitives replacing hand-written variants.
- Accessibility: labels on every control, a global focus-visible style, `role="tablist"` navigation
  with arrow keys, an accessible score badge (no longer colour-only), `prefers-reduced-motion`
  support, and a proper confirmation dialog instead of `window.confirm`.

### Fixed

- The listing grid now refreshes when a run finishes, filters survive tab switches, search is
  debounced with request cancellation, and a dead server shows an error instead of an empty page.

## [1.0.1] - 2026-07-30

### Fixed

- `GET /api/meta` now reports whether the Playwright browsers are actually installed, and marks the
  Subito / Immobiliare / Idealista / Facebook channels as unavailable when they are not. Previously
  the dashboard offered them even in the Windows bundle, which ships without the browsers, so
  starting a run failed with a Playwright error instead of an explanation.

## [1.0.0] - 2026-07-30

First public release.

### Added

- **Five ingestion channels** into a single deduplicated archive: portal e-mails over IMAP, and
  headed-browser adapters for Subito, Immobiliare, Idealista and Facebook (groups + Marketplace).
- **Batch AI scoring** (`src/ai/score.ts`): ~10 listings per request, extracting normalised fields
  (furnished, floor, lift, energy class, tenant constraints, contact type) and a 0-100 score with
  pros/cons in the same call. Per-field `zod` `.catch(null)` so a malformed free-tier JSON degrades
  one field instead of failing the run.
- **Health-aware model selection** (`src/ai/endpoint-health.ts`): live `/endpoints` check, uptime
  banding, 26-40B size sweet spot, sticky empirical penalties on `finish_reason=length` / empty
  answers / 429, chained failover. `npm run try:health` prints the chain without spending quota.
- **Vision stage** for listing photos.
- **Local web dashboard** (Express + React + Vite + Tailwind): filters, SSE live run log, favourite /
  contacted / discarded status, in-app config editor, one-click archive cleanup.
- **Durability**: atomic writes with `.bak`, fail-loud loading, per-channel isolation with
  incremental saves, store mutex, collision-safe dedup keys.
- **Server hardening**: `127.0.0.1` bind, CSRF guard, prototype-pollution guard, SSE cap, image proxy
  with host allowlist (anti-SSRF), Express error middleware.
- **Two-layer configuration**: versioned examples in `data/`, personal overrides in `data/local/`
  (gitignored) that win on read and receive every write from the UI.
- **Demo dataset** (`state/listings.demo.json`) with fictional listings, for screenshots and manual
  testing without touching the real archive.
- **CI** on Node 20 and 22 (type-check + 101 tests) and a Windows release bundle.

[Unreleased]: https://github.com/DiegoRiccardi1234/house-finder/compare/v1.2.0...HEAD
[1.2.0]: https://github.com/DiegoRiccardi1234/house-finder/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/DiegoRiccardi1234/house-finder/compare/v1.0.1...v1.1.0
[1.0.1]: https://github.com/DiegoRiccardi1234/house-finder/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/DiegoRiccardi1234/house-finder/releases/tag/v1.0.0
