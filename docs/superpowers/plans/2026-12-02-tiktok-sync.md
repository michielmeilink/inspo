# TikTok-sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** De TikTok-favorieten en de 34 collecties van Michiel automatisch overnemen, met echte, versleutelde thumbnails, net als bij Instagram.

**Architecture:** De inspo-extensie leest Michiels eigen tiktok.com-pagina's (favorieten en collecties) in een vastgezet achtergrondtabblad. Dat gebeurt met `chrome.scripting.executeScript` in de geïsoleerde wereld: scrollen en tegels lezen, zonder API-aanroepen en zonder handtekeningen. `runSync` in `app.js` krijgt na Instagram een TikTok-stap die hetzelfde patroon volgt: posts aanvullen, collecties koppelen, thumbnails per batch van 40 committen en een collectiecontrole bijhouden.

**Tech Stack:** Vanilla JS zonder build. Chrome MV3-extensie (`extension/`). Testen in de browser: lokaal op `localhost:8765` met een nagebootste extensie, en de lees-functies alleen-lezend op de echte TikTok-pagina via Claude in Chrome.

**Spec:** `docs/superpowers/specs/2026-12-02-tiktok-sync-design.md`

## Global Constraints
- Nooit TikToks interne API aanroepen, geen handtekeningen (X-Bogus/X-Gnarly) namaken en geen `world: 'MAIN'` op tiktok.com.
- Geen spelers of iframes in het grid.
- Tempo: `politePause` (1,4 tot 3 s) tussen het laden van pagina's; scrollen met pauzes van 1,2 tot 2,5 s; minimaal 60 ms tussen cover-downloads.
- Sleutel `tt:<vid>`, `src: 'tt'`, en de thumbnail-naam `thumbName('tt:' + vid)`, versleuteld in `thumbs/`. Thumbnails zijn maximaal 420 px breed.
- Gelijknamige collecties van TikTok en Instagram zijn **één** collectie (besluit van Michiel, 2 dec 2026).
- Extensieversie `1.3.0`.
- `data.enc` niet ontsleutelen of overschrijven. Test met de testdatabase (`unlock('testtest123', false)`) en stub `ghCommitFiles`, `ghGet` en `ghPut`.
- Niet pushen zonder Michiels akkoord. Commits eindigen met `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Interfacetekst in het Nederlands en in kleine letters, zoals de rest van de app.

## Review Focus
1. **Samengevoegde collectie telt verkeerd.** De Instagram-telling `have()` voor de vroege stop telt nu álle posts in "Food", ook TikToks. Daardoor stopt de IG-sync te vroeg. Verwacht: IG telt alleen `!p.src` en TikTok alleen `p.src === 'tt'`. De test staat in Task 3.
2. **Niet ingelogd op TikTok.** De pagina toont "Inloggen" in plaats van favorieten. Verwacht: foutcode `login` en de melding "Log in op tiktok.com in deze browser". De Instagram-sync blijft bewaard. De test staat in Task 3 (TikTok-fout breekt de IG-sync niet) en Task 1 (herkenning van de login).
3. **Covers zonder URL** (lazy-load in een achtergrondtabblad). Verwacht: de post komt wel binnen, zonder thumbnail, en een volgende sync vult hem aan. Zes mislukte downloads achter elkaar stopt de sync met een duidelijke fout, net als bij Instagram. De test staat in Task 3.
4. **Bestaande export-TikToks.** Een `tt:<vid>` uit de export met een eigen `savedAt` houdt die datum, en krijgt `owner`, `caption` en `thumb` erbij. De test staat in Task 3.
5. **Onderbroken sync** (herladen of stoppen). Verwacht: hooguit 40 thumbnails verloren, en de volgende sync gaat verder omdat posts zonder `thumb` als werk tellen. De test staat in Task 3.

---

### Task 1: Lees-functies voor TikTok-pagina's (extensie)

**Files:**
- Create: `extension/tiktok.js`. Pure functies die als `func` naar `executeScript` gaan. Alle selectors staan alleen hier.

**Interfaces:**
- Produces:
  - `ttReadTiles(): { login: boolean, tiles: {vid: string, owner: string, caption: string, cover: string}[] }`. Leest `[data-e2e="favorites-item"]` en `[data-e2e="collection-item"]` (dat laatste alleen met een `a[href*="/video/"]` erin; foto-posts `/photo/` tellen ook mee, met `vid` uit `/photo/<id>`). `cover` is de eerste URL uit `picture source[srcset]` of anders `img.currentSrc`. Ontdubbelen op `vid`, in paginavolgorde. `login` is waar als er geen `[data-e2e="nav-profile"]` is of als er een zichtbare knop "Inloggen" staat.
  - `ttReadCollections(): {id: string, name: string, count: number}[]`. Uit `a[href*="/collection/"]` binnen `[data-e2e="collection-item-list"]`. `id` = het getal na het laatste `-` in het pad. `name` = de eerste regel van `innerText`. `count` = het getal uit "N video's" of "1 video".
  - `ttScrollStep(): { height: number }`. Doet `scrollTo(0, document.body.scrollHeight)` en geeft de hoogte terug.

- [ ] **Step 1: Schrijf de functies in `extension/tiktok.js`** als losse `function`-declaraties zonder afhankelijkheden, zodat `executeScript({func})` ze kan serialiseren.
- [ ] **Step 2: Verifieer alleen-lezend op de echte pagina.** Plak met Claude in Chrome (nieuwe tab, ingelogd) de functies via `javascript_tool` in:
  - op `https://www.tiktok.com/@michielesss`, tab Favorieten: verwacht `login:false`, ≥ 12 tiles, elke `vid` matcht `/^\d{15,}$/` en `cover` begint met `https://`;
  - op Collecties: verwacht 34 items waarvan er één `{name:'Home', id:'7706915347207490337', count:2}` is;
  - op `/@michielesss/collection/Home-7706915347207490337`: verwacht precies 2 tiles.
  - Niets aanklikken behalve de subtabs. Tab daarna sluiten.
- [ ] **Step 3: Commit** `extension/tiktok.js`, met de bericht "Extensie: TikTok-pagina's lezen".

### Task 2: Extensie-commando's `ttCollections`, `ttList` en TikTok-`bytes`

**Files:**
- Modify: `extension/manifest.json`: versie `1.3.0`, `host_permissions` + `https://www.tiktok.com/*`, `https://*.tiktokcdn.com/*`, `https://*.tiktokcdn-eu.com/*`, `https://*.tiktokcdn-us.com/*`.
- Modify: `extension/background.js`: `importScripts('tiktok.js')` bovenaan, en de nieuwe handlers.

**Interfaces:**
- Consumes: Task 1-functies.
- Produces (via `extCall`):
  - `ttCollections() → { profile: string, collections: {id, name, count}[] }`. `syncTikTok` gebruikt `profile` als basis voor alle URL's ("profiel" hieronder).
  - `ttList({ url: string, known?: string[], max?: number }) → { tiles: {vid, owner, caption, cover}[], complete: boolean }`. `complete` = het einde van de lijst is bereikt.
  - `bytes({ url })` accepteert ook de TikTok-CDN-hosts uit het manifest.
  - Fouten: `login` ("Log in op tiktok.com in deze browser en probeer het opnieuw."), `http` (pagina laadt niet of geen tegels na 20 s).

- [ ] **Step 1: `ttTabId()`**, zoals `igTabId()`: bestaand `https://www.tiktok.com/*`-tabblad, of een nieuw tabblad met `active:false, pinned:true`. `ttGo(url)`: `chrome.tabs.update(id, {url})` + `waitLoaded`, plus een wachtlus tot `ttReadTiles` tegels of `login` geeft (maximaal 20 s, poll elke 800 ms).
- [ ] **Step 2: `ttList`**: `ttGo(url)`. Daarna in een lus: lees de tegels en voeg ze samen in een `Map` op `vid`. Stop als
  - (a) `max` bereikt is, of
  - (b) `known` gezet is en de laatste 12 gelezen tiles allemaal in `known` staan, of
  - (c) de hoogte 3 rondes niet groeit (dan `complete: true`).

  Anders `ttScrollStep` en een pauze van 1,2 tot 2,5 s. Hard maximum: 120 rondes.
- [ ] **Step 3: `ttCollections`**:
  - Laad eerst `https://www.tiktok.com/`.
  - Lees het profiel uit de `href` van `[data-e2e="nav-profile"]` of een link daarbinnen (`/@<handle>`). Codeer het niet hard.
  - Ga dan naar `<profiel>?tab=favorites` en klik de subtab `[data-e2e="sub-tab-collections"]` via `executeScript` (geïsoleerde wereld, `element.click()`).
  - Scrol tot de hoogte niet meer groeit en geef `{ profile: 'https://www.tiktok.com/@<handle>', collections: ttReadCollections() }` terug.
- [ ] **Step 4: `bytes`**: breid de host-regex uit met `tiktokcdn(-eu|-us)?\.com`. Lukt het direct niet, dan via `ttTabId()` in plaats van `igTabId()`, afhankelijk van de host.
- [ ] **Step 5: Verifieer.** Michiel herlaadt de extensie. Vraag hem daarna in de devtools-console van `inspo.michielmeilink.com` (of `localhost:8765`) uit te voeren: `await extCall('ttCollections')`. Verwacht: 34 collecties. Dan `await extCall('ttList',{url:'https://www.tiktok.com/@michielesss/collection/Home-7706915347207490337'})`. Verwacht: 2 tiles, `complete:true`. Omdat dit Michiels sessie is, voert hij het zelf uit; jij leest de uitkomst.
- [ ] **Step 6: Commit** `extension/`, met de bericht "Extensie 1.3.0: TikTok-favorieten en collecties lezen".

### Task 3: TikTok-stap in de sync (`app.js`)

**Files:**
- Modify: `app.js`:
  - `runSync` (r. 653–811): de IG-`have()` krijgt het filter `!p.src`, en er komt een aanroep van `syncTikTok`;
  - `mergeInto` (r. 129): `ttSyncedAt`;
  - een nieuwe functie `syncTikTok` in het blok "Bronnen", na `addTikToks`.

**Interfaces:**
- Consumes: `extCall('ttCollections')`, `extCall('ttList', …)`, `extCall('bytes', …)`; bestaand `addPost`, `thumbName`, `encThumb`, `toJpeg`, `politePause`.
- Produces:
  - `async function syncTikTok(ctx)`. `ctx = { makeThumb(p, url), check, incremental }` wordt vanuit `runSync` doorgegeven, zodat de batches van 40 en `flush` gedeeld worden. Haal daarvoor `makeThumb` en `flush` binnen `runSync` naar `ctx`. Geeft `{ added, skipped: string[] }` terug.
  - `db.ttSyncedAt: number`.
  - Collectiecontrole-rijen `{ name, src: 'tt', ig: count, local, seen?, extra? }`.

Gedrag:
- **Favorieten**: `ttList({url: profiel + '?tab=favorites', known: incremental ? bekende tt-vids met thumb : []})`. Voor elke tile, nieuwe eerst: `addPost(db, {code:'tt:'+vid, type:'tiktok', owner, caption, savedAt: start - idx*1000})`. Bij een nieuwe post: `src:'tt', vid, w:9, h:16, url: 'https://www.tiktok.com/@'+owner+'/video/'+vid`. Een bestaande `savedAt` niet overschrijven; let op: `addPost` neemt de hoogste `savedAt`, dus geef `savedAt` alleen mee bij nieuwe posts. `owner` en `caption` aanvullen als ze leeg zijn. Zonder `thumb` en met `cover`: `await ctx.makeThumb(p, cover)`.
- **Collecties**: voor elke `{id,name,count}` uit `ttCollections`: voeg de naam toe aan `db.collections`. `localTt = posts met src==='tt' die de naam in collections hebben`. Als `incremental` en `localTt === count` en alle tt-posts in die collectie een thumb hebben: rij zonder walk. Anders `ttList({url: profiel+'/collection/'+encodeURIComponent(name)+'-'+id})` volledig, de naam toevoegen aan elke post, thumbs maken, en `seen` en `extra` vullen (`extra` = lokale tt-posts in die collectie die niet gezien zijn). Tussen collecties `politePause()`.
- **Fouten**: `login` of `http` in TikTok → `sync.lastError = 'tiktok: ' + bericht`, toast. De IG-resultaten worden wel geflusht en bewaard. Gooi niet door naar de IG-catch.
- **Volgorde in `runSync`**: na de IG-rest-fase, vóór de laatste `flush()`. Overslaan als `sync.stop`. Zet `db.ttSyncedAt = Date.now()` als hij volledig klaar is.

- [ ] **Step 1: Testopstelling.** Maak `.claude/launch.json` (python `http.server` 8765, `-d ~/inspo`), en een testscript `.localtest/ttmock.js` (zit in de gitignore). Dat script:
  - beantwoordt `{__inspo:'req'}` voor `ping`, de IG-commando's (lege feed, 1 collectie "Food" met `count:1` en 1 IG-post), `ttCollections` (`Food` count 2, `Home` count 1), `ttList` (favorieten: 3 tiles, waarvan `vid` 111 al bestaat uit een export met `savedAt` 1700000000000; collecties volgens de counts) en `bytes` (een 8×8 JPEG in base64);
  - stubt `ghCommitFiles`, `ghGet` en `ghPut`.
- [ ] **Step 2: Schrijf de browsertests** als een functie `ttTests()` in `.localtest/ttmock.js`, uitgevoerd via `javascript_tool` na `unlock('testtest123', false)`. Asserties:
  - `db.posts['tt:222'].src === 'tt'` en `.thumb` is een string van 24 hex-tekens;
  - `db.posts['tt:111'].savedAt === 1700000000000` en `.owner` is gevuld;
  - `db.posts['tt:333'].collections` bevat `'Food'`;
  - "Food" staat één keer in `db.collections`;
  - de IG-post in Food staat er ook nog in, en de IG-walk voor Food is niet vroeg gestopt: de mock telt hoe vaak `collectionPage` is aangeroepen, en dat is ≥ 1 bij een incrementele run waarin Food lokaal al 2 TikToks heeft (Review Focus 1);
  - `db.collCheck.colls` heeft rijen met `src:'tt'` voor Food (`ig:2, local:2`) en Home;
  - mock-`ttList` gooit `{code:'login'}` → `sync.lastError` begint met `'tiktok:'` en de IG-post staat er nog (Review Focus 2);
  - een tile zonder `cover` → de post bestaat zonder `thumb`. Een tweede run met cover vult de thumb aan (Review Focus 3);
  - `sync.stop = true` na 1 thumbnail → er wordt gecommit en een volgende run maakt de rest (Review Focus 5).
- [ ] **Step 3: Draai de tests.** Verwacht: ze falen, omdat `syncTikTok` niet bestaat.
- [ ] **Step 4: Implementeer** `syncTikTok`, het `!p.src`-filter in de IG-`have()`, `ttSyncedAt` in `mergeInto`, en de aanroep in `runSync`.
- [ ] **Step 5: Draai de tests.** Verwacht: alle asserties slagen en er zijn geen console-fouten (`read_console_messages`, `onlyErrors`).
- [ ] **Step 6: Commit** `app.js`, met de bericht "Sync: TikTok-favorieten, collecties en thumbnails".

### Task 4: Tegels en controle-weergave

**Files:**
- Modify: `app.js`: `cropHtml` (r. 1920), `ghostFill` (r. 2222), `collCheckHtml` (r. 607), `updateSyncUi` (r. 623).

**Interfaces:**
- Consumes: `p.thumb` op tt-posts (Task 3) en de collectiecontrole-rijen met `src:'tt'`.

Gedrag:
- `cropHtml`: de `ttcard`-tak geldt alleen als `!p.thumb`. Met een thumb gebruikt hij dezelfde `crop thumb`-tak als Instagram.
- `ghostFill`: `ttcard` en het afspeelteken alleen zonder thumb.
- `collCheckHtml`:
  - rijen met `src:'tt'` krijgen het label "TikTok meldt …" in plaats van "Instagram meldt …";
  - de links in `extra` gaan naar `https://www.tiktok.com/@/video/<vid>`;
  - de kop zegt "kloppen met Instagram en TikTok" als er tt-rijen zijn.
- `#xStatus` toont "Laatste TikTok-sync: …" als `ttSyncedAt` gezet is.

- [ ] **Step 1: Test in de browser** met de mockdata uit Task 3:
  - `#wall .tile .crop.thumb` voor `tt:222` met een `img.in`;
  - geen `.ttcard` voor TikToks mét thumb, wel voor een TikTok zonder thumb;
  - `#cStatus` bevat "TikTok" als een count afwijkt (mock Home count 3, local 1).
- [ ] **Step 2: Implementeer en draai opnieuw.** Verwacht: geslaagd. Maak ook een screenshot van de wall, op desktop en op mobiel (375 breed), en controleer daarop dat er geen lege kaarten zijn waar een thumbnail hoort.
- [ ] **Step 3: Commit** met de bericht "TikTok-tegels met echte thumbnails; collectiecontrole voor TikTok".

### Task 5: Documentatie en overdracht

**Files:**
- Modify:
  - `CLAUDE.md`: de TikTok-sectie herschrijven, met de route (pagina lezen, geen API), de selectors in `extension/tiktok.js`, `ttSyncedAt`, de samengevoegde collecties en de IG-`have()`-les;
  - `README.md`: TikTok-sectie: extensie herladen, ingelogd zijn op tiktok.com, en dat de eerste sync lang duurt.

- [ ] **Step 1: Schrijf de docs.**
- [ ] **Step 2: Commit** met de bericht "Docs: TikTok-sync". Daarna `git pull --rebase origin main`. Niet pushen; vraag Michiel om akkoord. Daarna herlaadt hij de extensie en draait hij de eerste echte sync. Lees vervolgens samen de collectiecontrole na.
