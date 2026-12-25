# inspo: context voor Claude

Persoonlijk dashboard waarmee Michiel (video-editor en animator) zijn opgeslagen Instagram-posts, gelikete YouTube-video's en TikTok-favorieten kan doorzoeken en bekijken.
Live op **https://inspo.michielmeilink.com**. Repo `michielmeilink/inspo` (publiek), branch `main`. Gebruiker-docs staan in `README.md`.

## Hosting
- GitHub Pages, deploy vanaf `main` / root. `CNAME` bevat `inspo.michielmeilink.com`. `.nojekyll` aanwezig.
- DNS bij TransIP: `inspo` CNAME `michielmeilink.github.io.` (de punt aan het eind is verplicht in TransIP).
- Geen build-stap, geen framework: `index.html`, `app.js`, `style.css`. JSZip 3.10.1 komt van cdnjs, het lettertype Archivo van Google Fonts.

## Data en beveiliging
- **`data.enc`**: de hele database, versleuteld met AES-256-GCM. De sleutel komt via PBKDF2-SHA256 (310k iteraties) uit Michiels wachtwoord. Formaat: `{v, z, kdf, iter, salt, iv, ct}`, base64. Sinds 19 dec 2026 `v: 2, z: 'gzip'`: eerst gzip, dan versleutelen. `v: 1` (zonder compressie) blijft leesbaar. Reden: elke opslag is een volledige nieuwe versie in git; 330 oude versies namen 519 MB van de repo in (thumbnails 267 MB).
  - **Nooit ontsleutelen of overschrijven.** Het wachtwoord typt hij zelf; Claude kent het niet. De dashboard-pagina commit regelmatig nieuwe versies ("Update inspiratie …", "Sync: N thumbnails").
- **`thumbs/<naam>.bin`**: JPEG-thumbnails (420 px breed), versleuteld met AES-GCM (12 bytes IV + ciphertext).
  - De sleutel is `db.tk` (32 willekeurige bytes in de database) via HKDF. Daardoor staan de thumbnails los van het wachtwoord, en hoeft er na een wachtwoordwissel niets opnieuw versleuteld te worden.
  - De bestandsnaam is een HMAC van de post-code (24 hex-tekens), zodat de repo niet verraadt welke posts het zijn.
  - Thumbnails worden geladen via `raw.githubusercontent.com` (CORS open, geen token nodig). Lukt dat niet, dan via de Contents API.
  - Lokale cache (8 dec 2026): de versleutelde bytes gaan in de Cache API (`insp-thumbs-v1`, sleutel `/__insp-thumbs/<naam>.bin`). Ook de thumbnails die de sync maakt. Een herlaad haalt alleen nieuwe thumbnails op. Lukt ontsleutelen van een cache-item niet, dan wordt het weggegooid en opnieuw opgehaald.
- **Opslaan**: GitHub Contents API (`PUT data.enc`) met een fine-grained token in `localStorage` (`insp.gh`). Het token heeft alleen Contents read & write op `inspo`.
  - Bij een conflict (409/422) wordt eerst samengevoegd met `mergeInto()` en daarna opnieuw geprobeerd.
  - De sync commit thumbnails en `data.enc` samen in één commit (`ghCommitFiles`, batches van ±40; zie Opslaan tijdens een sync).
  - Alle schrijfacties naar GitHub lopen via `ghLocked()`, zodat ze nooit tegelijk lopen.
- `localStorage`-sleutels krijgen het voorvoegsel `insp.`: `gh`, `pw` (onthouden wachtwoord), `cache` (versleutelde blob), `cacheSha` (blob-sha van `cache`; `ghGet` slaat de download van 2+ MB over als die gelijk is aan de sha op GitHub; alleen gezet via `setCache` en alleen als bewaren lukte), `ar` (beeldverhoudingen van embeds), `gone`, `view`, `sort`, `mode`, `cols`, `muted`, `ak` (Anthropic-sleutel voor AI-labels), `clip` (beeldmodel aan in deze browser).
- Alles in `localStorage` is per browser én per origin: localhost:8765 en de live site hebben elk een eigen token en cache. De database en thumbnails zelf staan in de repo en zijn op elk apparaat gelijk, inclusief `syncedAt`. Syncen kan alleen in een desktopbrowser met de extensie; op mobiel alleen kijken (en met token tags/notities opslaan).

## Datamodel (ontsleuteld)
```js
db = { v: 1, posts: { [code]: Post }, collections: [naam...], tk, emb /* beeldmodel-pakketten */, syncedAt, updatedAt, ytClient /* Google OAuth client-ID */, ytSyncedAt, ttSyncedAt, collCheck }
Post = { code, type: 'reel'|'p'|'tv', owner, caption, savedAt, takenAt, collections: [], tags: [], note,
         hidden, gone, acNo /* weggeklikte auto-collecties */, thumb /* naam in thumbs/ */, w, h, dur, mt /* media_type, 8 = carousel */, n /* aantal slides */, addedAt, editedAt,
         audio /* {artist, title, original} */, cl /* kleurnamen + toon */, pal /* hex-palet */, ck /* sorteersleutel kleur */, cv /* versie kleuranalyse */,
         ai /* {f: soort, t: techniek, m: sfeer, l: licht, s: onderwerp} */, aiv /* versie AI-labels */,
         src /* ontbreekt = Instagram, 'yt' of 'tt' */, cm /* {collectienaam: tijdstip laatste wijziging lidmaatschap} */, vid /* id bij de bron */, ch /* YouTube-kanaal-id */, url /* TikTok-link uit de export */,
         slides /* [{t: naam in thumbs/, w, h, v?: video}] carousel-slides */, photo /* TikTok-fotopost */, ttk /* soort (video/foto) bekend */ }
```
**Opslaan tijdens een sync (20 dec 2026):** `ghCommitFiles(files, message, makeDb)` zet ±40 beelden én `data.enc` in één GraphQL-verzoek (`createCommitOnBranch`) met `expectedHeadOid`. `makeDb(head)` leest en mengt de database van precies die commit; is de branch verder, dan opnieuw. Zo overschrijft een sync nooit een opslag van een ander apparaat. Weigert GitHub het verzoek, dan valt de sessie terug op losse blobs (`ghOneCall`). GitHub staat ±500 schrijfverzoeken per uur toe; bij een limiet stopt de sync. Een gewone `save()` laat beelden weg die nog niet op GitHub staan (`pendingImgs`, `withoutPending`) en versleutelt opnieuw als er intussen gesynct is. `state.sha` schuift pas op na geslaagd lezen en mengen: lees de database van GitHub altijd via `pullRemote`. Beelden worden per vier opgehaald (`makeThumb` verzamelt, `drain` haalt op en slaat op); `politePause` tussen pagina's van Instagram en TikTok blijft.

**Tijd per sync-stap (20 dec 2026):** `times` meet elke stap van `runSync` (Instagram en TikTok, niet YouTube) en bewaart de laatste vijf syncs in `insp.syncTimes`, alleen in die browser. Te zien bij instellingen, onder Instagram-sync. Nieuwe stap in de sync: zet er `times.step('naam')` voor. `late` = pauzes die de browser oprekt, meestal in een tabblad op de achtergrond.

**Opslagdatum (19 dec 2026):** Instagram geeft geen opslagdatum mee, alleen de volgorde. `savedAt` is bij een sync het moment van ontdekken en nooit later te verlagen; gebruik het niet rechtstreeks om te sorteren of te tonen. Gebruik `byNew` (sorteren) en `savedOf` (tonen).
- `db.igSeq = { t, full, n, tried, codes }`: volgorde van de saved-feed, nieuwste eerst. Samenvoegen: hoogste `t` wint als geheel, nooit per post. `full: false` = de volgende sync leest de hele feed (ook na een import of samenvoeging met onbekende posts). De wekelijkse grondige sync leest altijd alles.
- `igSeq.top` (20 dec 2026): de eerste drie codes die Instagram de laatste keer gaf; instellingen tonen de accounts. `igSeq.up`: posts die bovenaan stonden en die Instagram niet meer teruggaf; weer in de feed = eruit. Een post uit `up` of zonder plek in de feed komt in `feedDates` nooit boven de nieuwste uit de feed (datum: export, anders publicatiedatum, anders net eronder). `codes` zelf verliest niets.
- **Instagram-account (v1.1.9, extensie 1.7.0):** `db.igAcct = { id, name, at, mixed, was }`. `igAccount()` vraagt de extensie (`account`: cookie `ds_user_id`, nooit de sessiecookie) welk account is ingelogd (extensie 1.7.1: de naam alleen opvragen als het account nog niet bekend is, en een 429 daarop houdt de sync niet tegen); de eerste keer een bevestiging, automatisch nooit koppelen. `savedPage`, `collections` en `collectionPage` melden `acct`; `sameAcct` weigert elk antwoord van een ander account vóór verwerking. Loskoppelen: "ander Instagram-account" (leeg id, nieuwste `at` wint). Zonder controle (oude extensie) of na een wissel (`mixed`) haalt de sync niets uit Instagram-collecties.
- `safeToRemove`: hooguit 5 posts en hooguit een kwart van de collectie, of één post als er meer in zitten. Extensie-antwoorden mogen geen veld `id` hebben: dat is het berichtnummer.
- `p.sr`: echte opslagdatum uit een export (`realSaved`, TikTok `Date`); alleen uit velden die dat zeker zijn.
- `feedDates` schat de rest uit de buren en slaat niets op. Een opnieuw bewaarde post sorteert op feedplek en toont zijn exportdatum.

`editedAt` bepaalt bij het samenvoegen wiens tags, notitie of `hidden` wint. Collecties: per naam wint de kant met de nieuwste `cm[naam]` (ook een verwijdering); zonder `cm` aan beide kanten worden ze samengevoegd (`mergeColls`). De sync wijzigt lidmaatschap alleen via `setColl`. De rest wordt aangevuld of samengevoegd.

## app.js op hoofdlijnen
- Crypto (`encryptDb`/`decryptDb`), GitHub (`ghGet`/`ghPut`/`ghCommitFiles`), data (`addPost`, `mergeInto`).
- **Export-parser** (`parseExport`): leest `saved_posts.json` en `saved_collections.json` uit een Instagram-export (zip of losse json). Hij werkt robuust voor zowel het oude formaat (`string_map_data`) als het nieuwe (`label_values`, met Nederlandse labels zoals "Onderschrift" en "Gebruikersnaam").
  - `fixText` herstelt UTF-8-tekst die als latin-1 is opgeslagen ("Ã©" wordt "é").
- **Extensie-brug**: `extCall(cmd, args)` via `window.postMessage`. Het content script zet `data-inspo-ext` op `<html>` en meldt zich met `{__inspo:'ready'}`.
- **Sync** (`runSync`): eerst de saved-feed, dan elke collectie. Thumbnails worden **per pagina meteen** gemaakt en elke 40 gecommit (samen met `data.enc`). Onderbreken (herladen, stoppen) kost dus hooguit 40 thumbnails.
  - Een pagina telt als werk als er nieuwe posts, nieuwe collectie-koppelingen of ontbrekende thumbnails in staan. Een incrementele sync stopt bij de eerste pagina zonder werk, waardoor een onderbroken sync vanzelf verdergaat.
  - Posts die niet meer in de feed staan, worden daarna los opgevraagd via `media`, maximaal 120 per sync. Bij een 404 krijgen ze `gone`.
  - **Snel en grondig** (11 dec 2026, Michiel vond de ochtendsync te lang en het venster irritant): `runSync({auto, deep})`. Grondig = eerste keer, "alles opnieuw", of `db.deepAt` ouder dan 7 dagen (`DEEP_EVERY`): alle collecties helemaal, controle en weghalen. Snel: alleen de saved-feed tot de eerste pagina zonder werk, losse posts/carousels max 20, **geen** collectielijst (dus geen Opgeslagen-venster) tenzij nodig.
    - Collecties in de snelle sync: extensie 1.5.0 geeft per feed-item `colls` (`saved_collection_ids` van Instagram) → direct koppelen via `db.igColls` (id → naam, bewaard bij elke lijst-lezing). Onbekend id → lijst één keer vers lezen; nog steeds onbekend → `db.igIdsBad`. Geen `colls` (oudere extensie of Instagram stuurt het niet) en wel nieuwe posts → collecties uit `igColls` lezen tot de eerste pagina zonder werk. **Niet getest tegen echte Instagram** of `saved_collection_ids` er nog in zit; zo niet, dan valt hij terug op dat laatste.
    - TikTok automatisch hooguit elke 20 uur (`TT_EVERY`, opent een venster); bij klikken altijd. Snel slaat TikTok-collecties met gelijk aantal helemaal over.
    - `maybeAutoSync`: na een poging (`db.syncTryAt`) 2 uur rust, zodat een falende sync niet bij elk bezoek opnieuw loopt.
    - Fix: de carousel-fase vroeg ook TikTok-fotoposts op bij Instagrams `media` → "Ongeldige post-code". Nu alleen `!p.src`.
    - TikTok-collectieoverzicht niet te zien: extensie 1.5.0 geeft `collectionsError` en de favorieten worden toch gesynct (melding `sync.ttCollNote`); bij een oudere extensie het profiel van vorige keer (`db.ttProfile`).
  - **Syncmenu** (11 dec 2026, Michiel wilde zelf en per platform syncen, overzichtelijk): de knop `sync` linksonder opent `#syncMenu` (`renderSyncMenu`, `startSync`) met alles / instagram / tiktok / youtube / grondig, per regel `ago(...)` van `syncedAt`, `ttSyncedAt`, `ytSyncedAt`, `deepAt`, of "mislukt: …" uit `sync.lastError`. Uitgeschakeld met reden zonder extensie of client-ID. Tijdens een sync stopt dezelfde knop hem. `runSync({only: 'ig'|'tt'})`: alleen TikTok laat `syncedAt`/`syncStartedAt` staan. Grondig = `runSync({deep: true, only: 'ig'})`.
  - **Volledige sync** (knop `#xFull` in instellingen) wist `syncedAt` en loopt daarna alles door. Alleen nodig als er iets lijkt te ontbreken.
  - `db.syncStartedAt` wordt gezet bij de start en verwijderd als de sync klaar is. `maybeAutoSync` hervat een onderbroken sync, en start elke 6 uur na `syncedAt`.
  - Mislukken 6 thumbnail-downloads achter elkaar, dan stopt de sync met een duidelijke fout. Die blijft staan in `sync.lastError`: rood linksonder en in de instellingen.
  - Tussen verzoeken aan Instagram zit een pauze van 1,4 tot 3 seconden (`politePause`).
  - Les van 26 nov 2026: de eerste versie maakte pas thumbnails na de hele feed-walk. Een herlaad tussendoor leverde zo 0 thumbnails op, en dat zag je als witte en lege tegels.
- **Embed-fallback** (geen thumbnail): de officiële Instagram-embed in een iframe, bijgesneden met container-query-eenheden.
  - De embed stuurt een `MEASURE`-postMessage met zijn hoogte. Met kop 57 px en voet ongeveer 151 px volgt daaruit de beeldverhouding (`fitEmbed`).
  - Komt er binnen 7 seconden na het laden geen `MEASURE`, dan is de post verwijderd of afgeschermd ("niet meer beschikbaar").
  - De iframe wordt pas 1 seconde na `MEASURE` zichtbaar, om witte vlakken te voorkomen (het beeld in de embed laadt na de meting).
- **Weergaven**: wall (tegels in 9:16 met 2px naad, 3 tot 10 kolommen) en index (tekstlijst met een preview bij hover).
- **Speler** (`setupStage`/`mountPlayer`): met extensie een eigen `<video>` met een verse video-URL uit `media`-info. Er is een tijdlijn (scrubben, hover-tijd, resterende tijd), snelheid, geluid en carousel-bolletjes.
  - Sneltoetsen: k of spatie (afspelen/pauze), j en l (shuttle, zie hieronder), 3 en 4 (frame terug/vooruit; komma en punt werken ook nog), 1 en 2 (10 frames terug/vooruit), m (geluid), ← → (vorige/volgende post), Esc. Bij een video-slide van een carousel zijn 1 tot 4 frametoetsen; bij foto-slides springen cijfers naar een slide.
  - JKL-shuttle (9 dec 2026, `player.shuttle`): l speelt 1×, nog eens l = 2×, 4×, 8× (YouTube max 2×, TikTok alleen 1×). j speelt achteruit, nog eens j = 2×, 4×, 8×. Achteruit kan een `<video>` niet zelf: `revTick` zoekt stap voor stap terug (ingesloten spelers hooguit ±8 keer per seconde, dus schokkerig bij YouTube). Met lus springt achteruit bij het inpunt naar het uitpunt; aan het begin stopt hij. k/spatie/klik stopt achteruit; na snel vooruit speelt k weer 1×. Scrubben of 3/4 stopt achteruit.
  - In/uit-lus (9 dec 2026): i en o zetten in- en uitpunt (shift+i/o springt erheen), p zet de lus aan/uit, x wist. Zetten zet de lus aan; uit vóór in laat het andere punt vervallen. Tijdens afspelen springt `keepInLoop` (in de rAF-lus) bij het uitpunt terug naar in. Op de tijdlijn `.vp-range` en haken `.vp-in`/`.vp-out`; knop "lus" verschijnt zodra er een punt is. Punten per post+slide in `loopMem` (alleen zolang de pagina open is). Werkt ook bij YouTube (FrameMedia interpoleert `currentTime`).
  - **GIF-export** (16 dec 2026, voor Google Presentaties en Chat; blok "GIF-export" in `app.js`): knop `gif` naast `lus` (`.vp-gifb`, menu `.vp-gifmenu` met fps 12/15/24 en breedte 320/480/640 in `insp.gif`) en toets g. Bereik = `gifRange` (in/uit, anders de hele video als die ≤ 20 s; één punt + te lang → ingekort tot `GIF_MAX` 20 s). Twee routes (`gifRoute`), niet op mobiel:
    - `file` (Instagram, eigen `<video>`): de CDN geeft geen CORS, dus `extCall('bytes')` haalt het mp4 op (bestond al, accepteert elk bestand op cdninstagram/fbcdn; extensie niet gewijzigd). Daarna per frame zoeken in een verborgen `<video>`. Streamt: geen frames in het geheugen.
    - `tab` (YouTube/TikTok-iframe): `getDisplayMedia` (`preferCurrentTab`) + `CropTarget.fromElement(#sCrop)` / `track.cropTo`, één keer in realtime afspelen vanaf het inpunt; `body.gif-rec` verbergt bediening en toasts. Lus en snelheid worden na afloop teruggezet. Frames blijven in het geheugen (max `GIF_MEM` 450 MB, daarna ingekort). Alleen Chrome op de desktop. Michiel bevestigde 17 dec 2026 dat Instagram en de opname werken.
      - **Aanloop** (17 dec 2026; Michiels YouTube-gif had titel, knoppen en "More videos" in beeld): YouTube toont na elke start óf sprong ±4,5 s zijn overlay (gemeten in de pane, ook met `controls=0`; de muis bereikt het iframe niet door `.vp-shield`). Daarom start de opname `GIF_PREROLL` (6 s) vóór het inpunt en neemt pas op vanaf het inpunt, zonder sprong. Wachten op `currentTime ≥ lo` **én** de verstreken aanloop op de klok: FrameMedia kreeg na de sprong nog een oud `infoDelivery`-bericht (42 s i.p.v. 34 s) en begon anders meteen. Inpunt < 6 s: de overlay kan in het begin te zien zijn (melding in de toast).
      - **TikTok**: de embed-speler heeft geen parameter voor kop (avatar, naam) en tellers (likes, reacties, delen); `controls=0` verbergt alleen de bediening (docs gecheckt 17 dec 2026). Die staan bij een liggende video in de zwarte balken, dus `gifContentBox` snijdt balken eraf: vanuit het midden naar buiten tot de eerste rij/kolom die in alle steekproef-frames ≥ 92% donker is, alleen als beide balken ongeveer even dik zijn. Bij een staande TikTok die het hele kader vult blijven kop en tellers zichtbaar.
    - Coderen: gifenc 1.0.3 van jsdelivr (`+esm`), één palet uit 8 steekproef-frames, vertragingen cumulatief afgerond op honderdsten (min 2). Download via `downloadBlob`, naam `<account>-<code>_<in>-<uit>.gif`. Test: `tests/gif.test.mjs` (gifenc lokaal uit `tests/node_modules`, geteld met `ImageDecoder`).
  - Snelheid: - en = door 0,25/0,5/1/2 (knop blijft 1 → 0,5 → 0,25 → 2). Per video weer 1×. TikTok heeft geen snelheid: de knop is daar verborgen. Test: `tests/player.test.mjs` (zelfgemaakte webm via MediaRecorder). Carousels: ↑ ↓ vorige/volgende slide (zoals knippunten in Premiere/Resolve), 1–9 direct naar een slide, klikvlakken links/rechts op het beeld, vegen op touch, teller rechtsboven, buren worden voorgeladen. Op de wall krijgen carousels een markering met het aantal slides. De sneltoetstekst onder de notitie past zich aan (`setKeysHint`).
  - Zonder extensie, of als de video niet laadt: de embed.
  - Laadt de video niet (11 dec 2026): de thumbnail blijft staan en de embed probeert het. Lukt die binnen 7 s ook niet, dan toont de grote viewer de echte reden (`whyNoVideo`, via `frameBlocked`) en komt de post níét in `goneCache`. Eerst stond er "niet meer beschikbaar" bij posts die er gewoon nog waren. Foutcode `ext` (extensie herladen terwijl de pagina openstond, "Extension context invalidated") geeft één keer de toast "herlaad deze pagina".
- **Zoeken en filters**: `hayOf(p)` is een gecachte zoekstring per post (account, caption, notitie, tags, collecties, kleuren, muziek, AI-labels). Die wordt leeggemaakt bij `markDirty`. Elk zoekwoord moet voorkomen.
  - Filters staan in `state.cf` (kleuren en tonen) en `state.lf` (labels als `groep:waarde`, groepen f/t/m/l/s en a = muziekartiest). Alle filters moeten tegelijk kloppen. De zijbalk toont inklapbare groepen (`renderFacets`), en boven de wall staan chips met de actieve filters (`#active`). In de URL: `?k=blauw,warm&l=m:moody|a:bonobo`, ook in de geschiedenis.
  - Op mobiel klapt het filterpaneel open met de knop "filters (n)".
- **Kleur** (`analyzeColor` → `colorStats`, `runColorAnalysis`; versie 2 sinds 9 dec 2026): lokaal uit elke thumbnail, verkleind naar 40 px breed (verhouding behouden). Draait 2,5 s na het ontgrendelen en na een sync, met 4 tegelijk. Wordt opnieuw gedaan als `COLOR_V` verandert.
  - Rekent in OKLab/OKLCH; tintgrenzen in `HUES` (OKLCH-graden). Kleurpixels wegen naar verzadiging (`min(1, C/0.12)`), zodat een felle kleur wint van een flauwe achtergrond. Kleurnaam bij gewogen aandeel > 8%; zwart, grijs en wit bij > 30% van de oppervlakte.
  - Zwarte balken (`trimBars`) worden eraf gesneden, alleen als boven en onder (of links en rechts) ongeveer even dik zijn.
  - Tonen: warm/koel op tint, waarbij huid (gedempt licht oranje) maar voor 25% meetelt (v1 gaf 50 van 57 posts 'warm'); donker/licht op gemiddelde L; kleurrijk (≥ 3 tinten); accent (rustig beeld met ≥ 0,8% felle pixels van één tint, die tint komt dan ook in `cl`); zwart-wit (zonder accent).
  - `p.ck` = sorteersleutel `[tint°, L×100, C×1000]` van de sterkste tint, of `[-1, L×100, 0]` zonder kleur. Sorteren "op kleur" (`colorKey`) loopt door het kleurenwiel vanaf rood, daarna kleurloos van licht naar donker.
  - Palet: max 5 kleuren, verzadigde voorgetrokken, onderling > 0,1 OKLab-afstand. Tests: `tests/color.test.mjs`.
- **Muziek**: de extensie leest `clips_metadata.music_info`, `original_sound_info` of `music_metadata`. Een sync loopt door zolang er posts zonder muziek in de feed staan.
- **AI-labels** (`runLabeling`): via de officiële `@anthropic-ai/sdk` 1.6.0 van jsdelivr (`+esm`), in de browser met `dangerouslyAllowBrowser`. De API-sleutel van Michiel staat in `insp.ak`.
  - Model `claude-opus-5-5` met effort `low`, structured output (`json_schema` met vaste woordenlijsten in `TAXO`), en `fallbacks: 'default'` met beta `server-side-fallback-2026-07-01`.
  - 6 beelden per verzoek, 3 tegelijk. Voor het starten vraagt een `confirm` om akkoord, met een kostenschatting (ongeveer $0,005 per post, dus ruim $5 voor alles). Een weigering levert lege labels op. Bij 401/403 stopt het labelen.
  - Niet getest met een echte sleutel, alleen met een nagebootste client.
- **Meer zoals dit** (9 dec 2026, blok "Lijkt op" in `app.js`): CLIP (`Xenova/clip-vit-base-patch32`, fp16) via Transformers.js 4.3.2 van jsdelivr, in de browser (WebGPU, anders WASM; WebGPU ±40 ms per beeld). q8 week te veel af (cos ±0,9 met fp16), dus overal fp16.
  - Per browser inschakelen in instellingen (`insp.clip`, model ±300 MB eenmalig, cache van de browser). `runEmbedding` draait na de kleuranalyse (na ontgrendelen en sync) voor posts zonder vingerafdruk. Uitzetten stopt de lopende run (`vis.stop`).
  - Opslag: **niet** in `data.enc` (zou >1 MB groeien, te veel voor localStorage). Pakketten van max 200 posts, versleuteld met `encThumb`, in `thumbs/<willekeurig 24 hex>.bin` (`{m, e: {code: base64 int8[512]}}`), elk in een eigen commit. `db.emb = {m: CLIP_M, packs: [{n, t}], base}`; bij > 20 pakketten één samengevoegd pakket met `base` = nu (oude bestanden blijven in de repo). `mergeInto`: unie van pakketten, pakketten ouder dan `base` vallen weg; 404 → pakket uit de lijst. Pakketten lezen (`clipLoad`) kan op elk apparaat zonder model, ook mobiel.
  - Rangschikken: cosinus + 0,12 × paletovereenkomst (`palSim`, OKLab), bron bovenaan, top 60 (`LIKE_N`). Filters, collectie en zoekterm gelden eerst. `state.like` (URL `?s=code`) en `state.vq` (URL `?v=tekst`, zoeken op beeld, Engels; tekstmodel pas bij de eerste zoekopdracht) negeren de sortering. Chips "lijkt op …" en "beeld: „…”" in `#active`; daar ook de knop "zoek „q” op beeld" bij een zoekterm.
  - Speler: knop "meer zoals dit" (`#sLike`) en toets `s`, alleen als de post een vingerafdruk heeft. Let op: de naam `clip` is al een tekstfunctie; het modelobject heet `vis`.
  - Getest: lokaal met 18 YouTube-thumbnails (echt model, zonder GitHub-token) en `tests/like.test.mjs`. Het committen van pakketten naar GitHub is niet echt getest.
- **YouTube automatisch in collecties** (9 dec 2026, keuze van Michiel: zo min mogelijk zelf instellen; blok "Automatisch indelen" in `app.js`): `runAuto` stemt per YouTube-video met de 15 meest gelijkende Instagram/TikTok-posts (CLIP-cosinus als gewicht) over hun collecties (alleen collecties met ≥ 8 posts, max 2 per video). Zelfafstemming: dezelfde stemming op een steekproef van ≤ 400 eigen posts (zonder de post zelf); `auto.thr` = laagste grens (0,25–0,95) met ≥ 80% juist, anders `Infinity` (niets automatisch). Draait na `clipLoad` bij ontgrendelen en na `runEmbedding`; per apparaat berekend, niets in de database behalve `p.acNo`.
  - `autoColls(p)` / `inColl(p, c)`: gebruikt in `inView`, de tellers in de rail en `hayOf`. `p.collections` blijft onaangeroerd, dus de sync en de collectiecontrole merken er niets van.
  - Speler: auto-collecties met `auto` en een × (`data-acno`), dat zet `p.acNo` via `editPost`; `mergeInto` neemt `acNo` mee met `editedAt`. Instellingen (YouTube-status): "Automatisch ingedeeld: X van N (getest op je eigen posts: Y% klopt)".
  - Getest met synthetische vingerafdrukken (`tests/like.test.mjs`), niet op Michiels echte data.
- **Voortgang**: `progress(frac, label)` toont een dunne balk bovenin (−1 = onbepaald). Wordt gebruikt bij import (uitpakken, verwerken, opslaan) en sync.
- **Geschiedenis**: een collectie, tag of weergave doet `pushState` (`?c=…&t=…&m=index`), een geopende post voegt `#code` toe. De terugknop sluit de speler en gaat daarna naar de vorige collectie. `fromHistory` voorkomt dubbele stappen.

## Bronnen: YouTube en TikTok (gebouwd 27 nov 2026)
Code staat in het blok "Bronnen" in `app.js`, vlak voor Render. Instagram-posts hebben geen `src` en een kale shortcode als sleutel; YouTube is `yt:<videoId>`, TikTok `tt:<videoId>`. Alles wat Instagram-specifiek is (sync, `missingThumbs`, de `media`-restfase, de IG-embed, "zonder collectie") slaat posts met `src` over. `who(p)`, `postUrl(p)` en `ownerUrl(p)` regelen naam en links per bron. Filtergroep `b` (bron) verschijnt pas bij meer dan één bron.
- **YouTube**: officiële Data API v3 met OAuth via Google Identity Services (`initTokenClient`, scope `youtube.readonly`). Het token blijft alleen in het geheugen. Michiel moet zelf een client-ID maken (stappen in README); die staat in `db.ytClient`.
  - `syncYouTube`: `playlistItems?playlistId=LL` (like-datum = `snippet.publishedAt`), en bij 403/404 op de eerste pagina terugval op `videos?myRating=like`. Daarna `videos?part=contentDetails` voor de duur. Incrementeel: stopt bij de eerste pagina zonder nieuwe video's. Geen automatische sync, want het inlogvenster vraagt een klik.
  - Short herkennen: oEmbed van `youtube.com/shorts/<id>` is staand (113x200). Alleen gecheckt voor video's ≤ 180 s.
  - Ondertitels: `cc_load_policy=0` in de embed-URL is niet genoeg. `FrameMedia._noCaptions()` stuurt `unloadModule('captions')` bij onReady en bij elke start van afspelen. Getest: werkt.
  - Thumbnails: `p.thumb = 'yt:<id>'` of `'yts:<id>'` (short). `thumbUrl` haalt dan `i.ytimg.com/vi/<id>/hqdefault.jpg` op (CORS open) en snijdt de zwarte balken eraf. Er gaat niets naar de repo. Kleur en AI-labels werken gewoon.
  - `runAllSync` (knop linksonder): eerst YouTube-inloggen, want de pop-up moet direct na de klik; daarna de Instagram-sync als de extensie er is, dan YouTube.
- **TikTok** (sync gebouwd 2 dec 2026, extensie 1.3.0): de extensie **leest Michiels eigen pagina's** op tiktok.com (favorieten en collecties), zoals ze voor hem zichtbaar zijn. Er worden geen API-aanroepen gedaan.
  - De interne API is ondertekend (X-Bogus/X-Gnarly). Die aanroepen is door de auto-mode classifier geblokkeerd als omzeiling. **Niet opnieuw proberen.** Ook geen `world: 'MAIN'` op TikTok en geen code in TikToks pagina hangen.
  - **Selectors** staan alleen in `extension/tiktok.js`: `ttReadTiles` (`[data-e2e="favorites-item"]`/`"collection-item"`, link `/@owner/video/<id>`, caption = `img.alt` zonder " gemaakt door …", cover = `img[src]` met `tplv-tiktokx-origin` of anders de `srcset`, alleen https), `ttReadCollections` (overzicht, `{id, name, count, url}`), `ttProfile`, `ttScrollStep`, `ttClick` en `ttLoggedOut`. Verandert TikTok zijn opmaak, dan pas je alleen dit bestand aan en de fixtures in `tests/tiktok.test.mjs`.
  - **Gedrag van TikToks pagina** (2 dec 2026 gezien):
    - `?tab=favorites` in de URL opent de tab níét; de extensie klikt `[data-e2e="favorites-tab"]`.
    - Het collectie-overzicht heeft geen eigen URL. Het opent met `focus()` + `click()` op `[data-e2e="sub-tab-collections"]`, maar pas als Favorieten geladen is. Daarom probeert de extensie het tot 3 keer.
    - Collectiepagina's openen direct via hun URL, maar tonen geen aantal.
    - Covers laden lazy (een `data:`-gif tot de tegel in beeld is) en de lijst is oneindig scrollen. Beide werken alleen in een **zichtbaar** tabblad. Daarom opent de extensie een eigen klein, niet-gefocust venster (`ttTab`), scrolt per 0,8 schermhoogte en sluit het venster met `ttClose`.
  - **Extensie-commando's**:
    - `ttCollections` → `{profile, collections}`;
    - `ttList({url, known, max})` → `{tiles, complete, reason}`. Favorieten = `profile + '?tab=favorites'`. `reason` is `end` (4 rondes onderaan zonder nieuwe tegels), `known` (12 bekende op rij), `max` of `cap` (vangnet na 2000 rondes). Er is géén lage vaste grens: 120 rondes was te weinig voor 686 favorieten (eindreview, 2 dec 2026);
    - Sinds 1.6.0 (20 dec 2026) ook `stuck` (pagina schuift 5 rondes niet mee, of 20 rondes niets nieuws) en `hidden` (venster bedekt), met `why`. Daarvoor scrolde `ttCollect` door tot het dashboard na 20 minuten opgaf en was alles kwijt. Een volledig bedekt venster is voor de browser verborgen en laadt niets: `ensureVisible` haalt het hooguit twee keer per platform naar voren. `db.ttPartial` = favorieten half gelezen, dan stopt de volgende sync niet bij bekende posts. Dat dit bij Michiel de oorzaak was, is een vermoeden; `why` in de melding moet het uitwijzen.
    - `collections` en `ttCollections` geven `partial: true` als de lijst half gelezen is: dan alleen aanvullen, nooit iets weghalen of id's afkeuren.
    - `collections` geeft bij een lege lijst ook `why`. Een lege lijst vervangt `db.igColls` nooit (`db.igCollMiss`); komt de lijst terug, dan zet `deepAt = 0` de volgende sync op grondig.
    - `ttClose`;
    - `bytes` accepteert ook `tiktokcdn(-eu|-us).com`.
    - Sluit Michiel het venster tijdens de sync, dan geeft de extensie foutcode `closed` en opent hij níét stilletjes een nieuw venster (`ttClosed`, gereset door `ttCollections` en `ttClose`).
  - **Dashboard** (`syncTikTok`, blok "TikTok-sync" in `app.js`): draait in `runSync` na Instagram, alleen bij extensie ≥ 1.3.0 (`ttSupported`).
    - Volgorde: eerst de favorieten, dan de collecties, gegroepeerd op naam. Er bestaan twee echte collecties "Colombia"; hun aantallen worden opgeteld.
    - Is het lokale aantal tt-posts gelijk aan wat TikTok meldt en hebben alle posts een thumbnail, dan leest de sync alleen de bovenkant van de collectie (`known` = lokale vids, stop na 12 bekende op rij). Eerst werd zo'n collectie helemaal overgeslagen. Dan miste een nieuwe video als er tegelijk een uit was gehaald (Food, 8 dec 2026). Collecties tonen de nieuwste eerst.
    - Thumbnails: `thumbName('tt:'+vid)`, met dezelfde batches van 40 als Instagram.
    - `db.ttSyncedAt` is los van `syncedAt`. "alles opnieuw synchroniseren" wist ze allebei. `runSync` legt `ttIncremental` aan het begin vast, omdat een flush via `mergeInto` `ttSyncedAt` anders terugzet.
    - `ttSyncedAt` wordt alleen gezet als de favorieten tot het einde of tot de bekende posts zijn gelezen. Anders volgt de fout "favorieten niet helemaal gelezen" en loopt de volgende sync alles door.
    - `p.ttSeen` = gezien op TikTok. Mist een post met `ttSeen` een thumbnail, dan lopen de favorieten helemaal door (zonder `known`). Export-posts die geen favoriet meer zijn, krijgen geen `ttSeen` en veroorzaken dus geen eindeloze volledige runs.
    - Fouten per bron houden elkaar niet tegen. Een TikTok-fout wordt `tiktok: …`; het Instagram-werk blijft bewaard. Een Instagram-fout (`igError` in `runSync`) laat TikTok gewoon draaien. Daarna wordt `sync.lastError` `instagram: … tiktok: …`, `syncedAt` wordt niet gezet en `syncStartedAt` blijft staan, zodat de volgende sync hervat.
  - **Collecties samengevoegd** (besluit van Michiel): een TikTok- en een Instagram-collectie met dezelfde naam zijn één inspo-collectie.
    - Les: de vroege stop van Instagram (`have()`) telt daarom alleen `!p.src`. Anders telt "Food" de TikToks mee en stopt de Instagram-walk te vroeg.
    - TikTok telt alleen `src === 'tt'`.
    - De collectiecontrole heeft rijen met `src: 'tt'` en `collCheckHtml` toont "TikTok meldt …".
  - **Nieuwe favorieten** krijgen `savedAt` = synctijd min de positie; TikTok toont geen opslagdatum. De export-route (`parseTikTok`, zie hieronder) blijft werken en geeft echte datums.
  - **Tegel**: met `thumb` een gewone thumbnail. Zonder `thumb` een kaart zonder iframe (`.crop.ttcard`).
    - Eerst stond er per tegel een `player/v1`-iframe. Met honderden TikToks blokkeerde TikTok (Akamai) daarop het IP-adres met "Access Denied", ook voor losse spelers (30 nov 2026). **Nooit meer spelers in het grid.** Alleen de geopende post krijgt één speler.
  - **Export**: `parseTikTok` zoekt lijsten met "favorite" in de sleutel, met `Link` en `Date` (UTC). Likes (`Like List` → `ItemFavoriteList`) slaat hij over door alleen de directe ouder-key en de key zelf te testen. Niet het hele pad: de hoofdsectie van de echte export heet `Likes and Favorites`.
  - **Getest** met fixtures, een nagebootste extensie en een nagebootste TikTok-pagina (`tests/`), plus alleen-lezend op Michiels echte pagina (favorieten, 33 van 34 collecties, 49 van 50 covers in Food). Eerste echte run (2 dec 2026, in Opera GX): 686 TikToks met thumbnails, collecties overgenomen. Lees de collectiecontrole nog na.
- **Speler** (`FrameMedia`): een iframe-speler die zich voordoet als `<video>` (currentTime, duration, paused, muted, playbackRate, play/pause, events). Zo werken de tijdlijn, sneltoetsen en knoppen van `mountPlayer` ongewijzigd.
  - YouTube: `youtube-nocookie.com/embed` met `enablejsapi=1&controls=0`, handdruk `{event:'listening'}` tot `onReady`, commando's als JSON-string, status uit `infoDelivery`. Getest: autoplay met geluid, j/k/l/m, snelheid, seek.
  - Geluid (8 dec 2026): het vangnet "autoplay met geluid geblokkeerd → dempen" wacht bij TikTok 6 s (YouTube 1,5 s), want TikTok laadt na `onPlayerReady` nog even; eerst dempte het elke TikTok. Start TikTok zelf gedempt terwijl `_wantSound` aan staat, dan stuurt `_setState(1)` alsnog `unmute`.
  - TikTok: postMessage `{type, value, 'x-tiktok-player': true}`, events `onPlayerReady`, `onStateChange`, `onCurrentTime`, `onMute`, `onPlayerError`. Getest en werkt, maar pas nadat de cookiemelding in de TikTok-iframe is weggeklikt. Daarom: geen `onPlayerReady` binnen 5 s, dan klasse `native` (onze bediening weg, direct in de iframe klikken).
  - Fout (insluiten verboden, video weg): `frameBlocked` toont "open in youtube/tiktok" boven de thumbnail. TikTok-foutcode 2005 (`TOO_MANY_REQUESTS`, tijdelijke blokkade per IP/browser) krijgt de tekst "tiktok blokkeert even".
  - YouTube toont bij pauze altijd zijn eigen overlay; niet te voorkomen.
- Getest op 27 nov 2026 met nagebootste API-antwoorden en echte openbare video's (desktop en mobiel). Niet getest tegen Michiels echte Google-account of een echte TikTok-export; het exportformaat kan afwijken.

## Extensie (`extension/`, Chrome MV3, unpacked geladen)
- `bridge.js`: content script op `inspo.michielmeilink.com` en `localhost:8765`, relayt naar de background.
- `background.js` gebruikt de interne web-API van Instagram met het app-id van instagram.com (`X-IG-App-ID: 936619743392459`), in Michiels eigen sessie.
  - Eerst probeert hij `fetch` direct vanuit de extensie. Bij 401/403 of een antwoord dat geen JSON is, voert hij het verzoek uit in een instagram.com-tab via `chrome.scripting.executeScript({world:'MAIN'})`.
  - TikTok: zie "Bronnen" hierboven (`tiktok.js`, eigen venster, geïsoleerde wereld).
  - **Collectielijst** (2 dec 2026): `/api/v1/collections/list/` geeft 404, ook ingelogd; de saved-feed en `/api/v1/feed/collection/{id}/posts/` werken nog. Gevolg was dat nieuwe posts wel in "alles" kwamen maar niet in hun collectie. Nu: bij `gone`/`http` leest `collections` je **"Opgeslagen"-pagina** (`igpage.js`: `igUsername` via de profiellink met je naam in de alt van de profielfoto, `igReadCollections` = links `/<user>/saved/<slug>/<id>/`). De lijst is gevirtualiseerd, dus: eigen klein niet-gefocust venster, scrollen per 0,8 scherm en opnieuw lezen, daarna dicht. "Audio" en "Alle berichten" vallen buiten het patroon. De pagina toont geen aantallen → `count: 0` → elke collectie loopt elke sync helemaal door (±90 pagina's, een paar minuten) en de controle gebruikt wat Instagram teruggaf als referentie. Twee IG-collecties met dezelfde naam ("Food", "Sri Lanka") worden in `runSync` per naam samengevoegd. De GraphQL-queries van de webapp (doc_id's) gebruiken we bewust niet: die wisselen. Losse proefverzoeken gaven al snel 429.
  - Commando's: `ping`, `media` (`/api/v1/media/{id}/info/`; het id volgt uit de shortcode via base64-decode), `savedPage` (`/api/v1/feed/saved/posts/`), `collections` (`/api/v1/collections/list/`, anders de "Opgeslagen"-pagina), `collectionPage` (`/api/v1/feed/collection/{id}/posts/`) en `bytes` (CDN-afbeelding als base64, alleen `cdninstagram.com`/`fbcdn.net`; lukt dat direct niet, dan via de instagram.com-tab).
  - Foutcodes: `rate` (429), `login`, `gone`, `http`. Het dashboard toont die als melding. Een HTML-pagina met status 200 (ook via de tab) = niet ingelogd → `login` (2 dec 2026; gaf eerst de vage melding "Instagram gaf status 200"). Een `gone` (404) uit de saved-feed of de collectielijst maakt `runSync` een melding "herlaad de extensie / log in"; in Opera GX gaf dat eerst "instagram: Post niet gevonden" (2 dec 2026).
- Na een wijziging aan de extensie moet Michiel in `chrome://extensions` op herladen klikken.
- Dit is niet getest tegen een echte Instagram-sessie vanuit Claude. Michiel heeft bevestigd dat de sync werkt (26 nov 2026). De interne API van Instagram kan veranderen.

## Afspelen per browser en delen met anderen (19 dec 2026)
- **Autoplay weg, uitgezocht**: geen regressie in 1.1. Vergeleken met de versie van 17 dec (Chrome en WebKit, nagebootste extensie) start de eigen speler in beide. Zonder werkende extensie valt een Instagram-video terug op de embed, en die start nooit vanzelf. Kijk bij deze klacht dus eerst of de extensie aan staat. Sinds 19 dec 2026 staat de reden in de viewer (`embedNote` → `#sWhy`), alleen op desktop en alleen bij video's.
- **Opera GX**: in een extra profiel (`_side_profiles`) zet Opera de extensie uit met "herkend als kwaadaardig". De bestanden waren gelijk aan `main` en het id stond niet op Opera's lokale blokkeerlijst, dus waarschijnlijk vals alarm. Een Opera-gebruiker meldt hetzelfde bij Ghostery. Niet omzeilen; gebruik het **standaardprofiel**. Daar werkt autoplay, bevestigd door Michiel.
- **Andere browser of pc** (Chrome, Edge, Brave, Opera): repo als ZIP downloaden en uitpakken op een vaste plek, map `extension/` uitgepakt laden, inloggen op instagram.com, inspo herladen. Opslaan en syncen vraagt daar ook de GitHub-koppeling. Niet mogelijk op de telefoon en niet zo in Safari of Firefox; daar blijft Instagram de embed.
- **Anderen** met het wachtwoord zien dezelfde bibliotheek: alle posts, thumbnails, collecties en tags. Zonder extensie (en eigen Instagram-login) starten Instagram-video's bij hen niet vanzelf. Zonder token blijven hun wijzigingen in hun eigen browser.
  - Er is één wachtwoord, dat alles ontsleutelt; geen gastrol of deel per collectie. Intrekken kan maar half: de repo is publiek, dus oude versies van `data.enc` in de git-geschiedenis blijven met het oude wachtwoord leesbaar, en de thumbnailsleutel verandert niet mee.
- **Open idee** (nog niet akkoord): een aparte gastweergave met eigen wachtwoord.

## Design
- Een donkere montagekamer: puur zwart (`#000`), tekst `#f2f1ec`, gedimd `#7b7a75`. Geen accentkleur; selectie is wit tegen gedimd grijs.
- Eén lettertype, Archivo, waarbij de breedte-as (`wdth` 62–125) het verschil maakt. Het woordmerk `inspo` is `wdth 125` en `850`. Labels en interfacetekst in kleine letters.
- Referenties die Michiel zelf gaf: dannygevirtz.com (beeld edge-to-edge) en joannanguyen.com (kale tekstindex). Hij vond het resultaat goed. Houd deze richting aan.

## Werkwijze en valkuilen
- **Tests**: `node tests/run.mjs` (eenmalig `cd tests && npm install`). Playwright gebruikt de headless Chromium uit `~/Library/Caches/ms-playwright` (`tests/lib.mjs`). Suites:
  - `tiktok` (lees-functies tegen fixtures);
  - `background` (extensie met een nagebootste chrome-API en een nep-TikTok-pagina);
  - `sync` (de echte app met testdatabase, nagebootste extensie en GitHub; `data.enc` en `thumbs/` worden nooit geserveerd);
  - trage suites (`sync`, `background`) tegelijk in delen: `DEEL=1/4 node tests/run.mjs sync` t/m `4/4`;
  - `times` (tijd per sync-stap);
  - `stuck` (extensie leest niets of een deel);
  - `save` (sync opslaan: één verzoek, tweede apparaat, oude route, mislukte opslag; nagebootste repo);
  - `order` (opslagvolgorde: `igSeq`, `feedDates`, `sr`, samenvoegen, afgebroken feed);
  - `wall` (nieuwe posts op de wall tijdens een lopende sync);
  - `data` (compressie, oud formaat, laden op het wachtwoordscherm; eigen nagemaakte `data.enc`);
  - `cache` (thumbnail- en data.enc-cache, TikTok-geluid);
  - `color` (kleuranalyse met nagemaakte beelden, sorteren op kleur);
  - `like` (meer zoals dit, zonder echt model);
  - `player` (in/uit-lus en snelheid);
  - `embed` (melding waarom een video niet vanzelf start);
  - `gif` (gif-export, beide routes).

  De repo is publiek: gebruik in fixtures nooit echte accounts, video-id's of collecties van Michiel. `node tests/screenshot.mjs <map>` maakt screenshots van de wall.
- **Lokaal testen**: zet in `.claude/launch.json` van de sessie een python `http.server` op poort 8765 met `-d` naar deze map.
  - Gebruik een **testdatabase**: `state.blob = null; await unlock('testtest123', false)`. De lokale `data.enc` is Michiels echte data.
  - Importeer testdata via `importFiles([new File([json], 'saved_collections.json')])`.
  - Boots de extensie na met een `message`-listener die op `{__inspo:'req'}` antwoordt, en stub `ghCommitFiles`, `ghGet` en `ghPut`.
  - Ruim na afloop alle `insp.*`-sleutels in `localStorage` op.
- **Pushen**: eerst `git pull --rebase origin main`, want het dashboard commit zelf naar `main`. Wacht daarna tot Pages de nieuwe `app.js` serveert (ongeveer een minuut). Push alleen als Michiel daarom vraagt.
- Schrijf geen curl- of crawler-verzoeken naar instagram.com met een gespoofde user-agent. De auto-mode classifier blokkeert dat, terecht.
- Grote bewerkingen in `app.js` gaan het betrouwbaarst met een klein Python-patchscript (exacte string vervangen, met een check of de string bestaat). Heredocs met `rm` erin struikelen over een veiligheidscheck.
- Commits eindigen met `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Bekende beperkingen
- Opgelost (30 nov 2026): nieuw opgeslagen posts kwamen in "zonder collectie". Oorzaak: Instagram zet een post die je aan een collectie toevoegt niet altijd bovenaan de collectie-feed, en de incrementele sync stopte na de eerste pagina zonder werk. Nu stopt een collectie pas vroeg als het lokale aantal posts gelijk is aan `collection_media_count` van Instagram.
- Collectiecontrole (30 nov 2026): `runSync` schrijft `db.collCheck = {at, complete, colls: [{name, ig, local, seen?, extra?, skipped?}]}`. `ig` = `collection_media_count`, `seen` = codes die Instagram echt teruggaf (alleen bij een volledige doorloop), `extra` = posts die lokaal in de collectie staan maar niet meer op Instagram. `collCheckHtml` toont afwijkingen in instellingen (`#cStatus`). Zonder aantal van Instagram loopt de sync de collectie helemaal door. Nog open: een video uit Vrijgezellenfeest ontbreekt; de oorzaak is onbekend. Lees eerst de controle na Michiels volgende sync.
- Verwijderen uit een collectie (8 dec 2026, Instagram en TikTok): na een volledige doorloop haalt de sync posts die de bron niet meer in die collectie teruggeeft eruit (`row.removed`, gemeld in de controle). Veiligheidsgrens `safeToRemove`: alleen als de doorloop iets teruggaf en het om hooguit 3 posts of de helft van de collectie gaat; anders blijven ze als `extra` staan. Bij TikTok gebeurt dat alleen na een volledige lezing: vindt de snelle check (known) iets nieuws en klopt het aantal daarna niet meer, dan leest hij de collectie meteen helemaal.
- Een tegel zonder thumbnail is een embed. Bij een staande reel met een liggende video blijven daar soms zwarte balken in zitten, of een "Watch on Instagram"-label. Na een volledige sync heeft elke post een echte thumbnail.
- De embed-fallback heeft geen eigen tijdlijn. Video-URL's van Instagram verlopen; de speler haalt ze daarom elke keer vers op (met 20 minuten cache).
- GitHub Pages bouwt bij elke commit opnieuw (zachte limiet van ongeveer 10 builds per uur). Data en thumbnails komen via de API en raw, dus daar heeft dat geen last van.

## Openstaand (stand 20 dec 2026, avond; hier verder)
Live: dashboard v1.1.10, extensie 1.7.1.

**Klaar:** volgorde klopt (door Michiel bevestigd). De verkeerde volgorde en de afwijkende collecties kwamen vrijwel zeker door een sync met een ander Instagram-account. De drie weggehaalde posts zijn teruggezet met "zet terug". TikTok-sync met de nieuwe extensie liep door in hooguit 4 minuten (eerder 20 minuten vast); niets nieuws, en dat klopt.

**Michiel doet op 21 dec, op zijn werk-pc:**
1. instagram.com op het goede account zetten en extensie 1.7.1 laden, vóór inspo opengaat (de extensie en de login staan per browser).
2. Sync → instagram en het account bevestigen. Op 20 dec gaf Instagram hier een 429; bij herhaling een dag wachten.
3. Later: grondig, met het venster zichtbaar. Daarna een schermafbeelding van instellingen.

**Dan nakijken:** "Laatste TikTok-sync" = 20 dec, kloppen de vijf afwijkende collecties, en staan de teruggezette posts er nog.

**Nog te bouwen of te kiezen:**
- Een extensie ouder dan 1.7.1 controleert het account niet, ook niet bij automatisch syncen. Afvangen in `app.js`: Instagram-sync weigeren of niet automatisch starten zonder accountcontrole.
- Drie TikTok-beelden worden sinds 14 dec bij elke TikTok-sync opnieuw opgehaald: waarschijnlijk een fotopost waarvan een slide mislukt (`makeSlides` zet dan geen `p.slides`).
- Melding "Extension context invalidated" vervangen door "Herlaad deze pagina" (komt als de extensie wel en inspo niet is herladen).
- Posts van het andere account staan nog in inspo en in de vijf collecties: houden of weghalen is Michiels keuze.
- "Grondig" in het syncmenu doet alleen Instagram; TikTok apart kiezen.

## Volgende wensen (nog niet gebouwd)
- **YouTube**: *Later bekijken* zit niet in de API, wel in Google Takeout (CSV). Eigen playlists kunnen via `playlists?mine=true`.
- **Vimeo**: een API voor likes en *Watch later*, met een bestuurbare speler.
- **Behance**: de openbare API geeft geen nieuwe sleutels meer uit, dus moodboards alleen via de extensie in een ingelogde tab. Vooral beelden, dus een galerijweergave.
- Nieuwe bronnen volgen hetzelfde patroon als YouTube en TikTok: `src` + `vid`, sleutel `src:id`, en een tak in `who`, `postUrl`, `ownerUrl`, `thumbUrl`, `mountEmbed` en `setupStage`.

## Carousels (8 dec 2026, keuze van Michiel: eigen viewer)
- De sync bewaart elke slide als versleutelde afbeelding van 720 px (`SLIDE_W`) in `thumbs/`, naam `thumbName(code + '#' + k)`; daarna `p.slides` en `p.n`. Pas als alle slides gelukt zijn, krijgt een post `slides` (`makeSlides`); anders opnieuw bij de volgende sync. `needsSlides(p)` bepaalt wat nog moet; instellingen tonen hoeveel er wachten.
  - Instagram: fase na de losse posts in `runSync`, via `media` (items: `image`/`thumb`, `video` → `v: 1`), hooguit 40 per sync.
  - TikTok: `ttReadTiles` geeft `kind` (`video`/`photo`) → `p.photo`, `p.url` met `/photo/`. Daarna `ttPhotos({url})` (extensie 1.4.0) leest de fotopagina in het TikTok-venster met `ttReadPhoto`: eerst de pagina-JSON (`imagePost.images[].imageURL.urlList`, jpeg eerst), anders `<img>` in `.swiper-slide`. **Niet getest tegen een echte fotopagina**; mislukt het, dan meldt de toast "N tiktok-fotoposts zonder slides". Hooguit 30 per sync. Zolang van eerder gesyncte posts `ttk` ontbreekt, lopen de favorieten één keer helemaal door.
- Viewer (`setupStage`): TikTok-fotoposts altijd uit `slides` (zonder muziek), Instagram uit `slides` alleen zonder extensie (mobiel); met extensie blijft de live `media`, zodat video-slides afspelen. Een video-slide uit `slides` is een still met de link "video, speel af in instagram" (`.vp-still`). Bladeren: ↑↓, 1–9, stippen, klikvlakken, horizontaal vegen (mountPlayer).

## Mobiel overzicht (8 dec 2026, keuzes van Michiel)
- Onder 900px is de rail één kopregel: `inspo` | zoekveld | `filters` `menu` (`.m-rail`), met daaronder de collecties als veegstrook. De wall begint zo rond 160–195px in plaats van 290px.
  - `filters` (`body.filters-open`) toont tags en kenmerken; `menu` (`body.menu-open`) toont status en sync/importeer/instellingen. Er staat er steeds één open (`toggleRailPanel`). Een stip op `menu` = status `warn`/`err`.
- Horizontaal vegen over wall of index (`setupWallSwipe`, `.stage { touch-action: pan-y }`) = vorige/volgende collectie in de volgorde van de strook; filters blijven staan. Verticaal blijft scrollen, de klik na een veeg wordt ingeslikt, aan begin/eind van de strook alleen weerstand. `revealActiveColl` schuift de actieve collectie in de strook in beeld.
- Kolommen op de telefoon: `#mCols` wisselt 2 → 3 → 4 (`insp.mcols`, CSS-variabele `--mcols`), los van `insp.cols` op desktop.
- Formuliervelden en de sorteerkeuze zijn op mobiel ≥ 16px, anders zoomt iOS Safari in. Tikvlakken in kop en balk zijn ~44px hoog via padding. Instellingen zijn op mobiel schermvullend.

## Mobiele viewer (1 dec 2026)
- Onder 900px is `#screen` een verticale feed: `setupSwipe()` in `app.js`. Verticaal vegen op `.screen-frame` = volgende/vorige post; `#sGhost` toont de buurpost (thumbnail) en schuift mee. De afstand `drag.D` is de halve hoogte van huidige plus volgende post plus 28px, zodat ze aansluiten. Doorschakelen bij 22% van D of een flick (>0,5 px/ms en >48px).
- Na het wisselen blijft de thumbnail (`.poster`) boven een YouTube/TikTok-iframe tot `playing`, anders zie je een zwarte flits.
- `.screen-info` is onderin een vel: dicht alleen `.s-head` (account, meta, collecties), hoogte via `--peek`. `#sSheet` of een tik op de kop opent het. Op desktop is `.s-head` `display: contents`.
- IG-embeds krijgen op mobiel een `.m-shield`, zodat vegen werkt. Het schild blijft: een tik mag nooit naar Instagram gaan (Michiel opent Instagram via de naam). IG-video's spelen op de telefoon dus niet af; zonder extensie is er alleen de embed.
- Op mobiel starten spelers gedempt tot je in deze sessie geluid aanzet (`mobileSound`, `rememberSound`; niet in localStorage, want na herladen is er geen tik en mag autoplay met geluid niet). Daarna houden volgende video's het geluid. Blokkeert de browser het toch, dan zet het vangnet de speler gedempt en meldt `automuted`, waarna `mobileSound` uit gaat. Getest in de pane met YouTube (8 dec 2026); TikTok gaf toen `TOO_MANY_REQUESTS`.
- Sluiten tekent het grid alleen opnieuw als er iets is bewerkt (`state.viewEdited`, gezet in `editPost`). Tegels met een thumbnail in `thumbMem` krijgen meteen `src` en `.in`, zonder opnieuw in te faden.
- Testen: synthetische `PointerEvent`s met `pointerType: 'touch'` op `.screen-frame`; de muis van de testbrowser telt niet als touch.

