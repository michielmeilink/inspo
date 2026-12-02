# TikTok-sync: thumbnails en collecties zoals bij Instagram

Datum: 2 december 2026. Status: ontwerp, wacht op akkoord van Michiel.

## Waarom
Instagram werkt goed in inspo vanwege twee dingen: duidelijke thumbnails en collecties die automatisch overkomen zoals Michiel ze heeft opgeslagen. TikTok mist allebei. Er zijn nu alleen kaarten met een afspeelteken, uit de data-export, zonder collecties. Michiel heeft op TikTok 686 favorieten in 34 collecties. Doel: TikTok voelt in inspo hetzelfde als Instagram.

## Doelen
- Echte thumbnails voor TikTok-tegels, op elk apparaat zichtbaar, net als bij Instagram.
- TikTok-collecties automatisch overnemen, met de juiste posts erin, en nieuwe favorieten en collecties bij elke sync bijwerken.
- Sync via dezelfde knop (linksonder) en dezelfde automatische 6-uurs-sync als Instagram.

## Geen doelen
- Videoduur, muziek of de plaatsingsdatum van TikTok-video's (niet zichtbaar op de pagina).
- Verwijderen uit een collectie op TikTok overnemen. Net als bij Instagram wordt dat alleen gemeld in de collectiecontrole.
- Gelikete TikToks (alleen favorieten).

## Anti-doelen (dan is het mislukt, ook als het technisch werkt)
- TikToks interne API aanroepen of handtekeningen (X-Bogus/X-Gnarly) namaken. Eerder geblokkeerd als omzeiling.
- Code in TikToks pagina hangen om netwerkverkeer mee te lezen (aanpak B, afgewezen).
- Spelers of iframes in het grid. TikTok blokkeerde daarop eerder het IP (30 nov 2026).
- Hoog tempo of veel tegelijk, waardoor TikTok het account of IP afknijpt.

## Gekozen aanpak (A: de pagina lezen)
De inspo-extensie leest Michiels eigen favorieten- en collectiepagina's op tiktok.com in een vastgezet achtergrondtabblad, zoals ze voor hem zichtbaar zijn. Er wordt alleen gescrold en gelezen, nooit geklikt of gewijzigd.

Overwogen en afgewezen:
- **B, antwoorden meelezen**: geeft rijkere gegevens, maar hangt code in TikToks pagina en zit dichter bij de geblokkeerde route.
- **Alleen de export**: daar zitten geen collecties en geen thumbnails in, dus het doel wordt niet gehaald.

## Wat de verkenning liet zien (2 dec 2026, Michiels ingelogde Chrome)
- Favorieten: `tiktok.com/@michielesss`, tab Favorieten, subtab "Berichten 686". Tegels `[data-e2e="favorites-item"]` met een `<a href=".../@account/video/<id>">`, een `img` met `alt` (de caption) en een `picture source` met de cover-URL. Laden gaat via oneindig scrollen.
- Collecties: subtab "Collecties 34", `[data-e2e="collection-item"]`, elk met een link `/@michielesss/collection/<Naam>-<id>` en de tekst "<Naam> | N video's".
- Collectiepagina: tegels `[data-e2e="collection-item"]` met dezelfde videolinks en covers. De "Home"-collectie gaf precies 2 video's, gelijk aan het aantal dat TikTok meldt.
- Covers: JPEG van ongeveer 247×360 van `tiktokcdn`. De URL's verlopen (`x-expires`), dus ze worden direct bij de sync gedownload. Ophalen vanuit de tiktok.com-tab gaf 200.
- Video-id's zijn dezelfde als in de export. Bestaande `tt:<id>`-posts worden dus aangevuld, niet verdubbeld.

## Ontwerp
**Extensie** (versie 1.3.0, Michiel herlaadt hem eenmalig):
- `host_permissions` voor `https://www.tiktok.com/*` en de TikTok-CDN's (`*.tiktokcdn.com`, `*.tiktokcdn-eu.com`, `*.tiktokcdn-us.com`).
- Nieuwe commando's:
  - `ttCollections`: geeft `{id, name, count}` per collectie.
  - `ttList({url, want})`: opent of hergebruikt een vastgezet tiktok.com-tabblad, navigeert naar de favorieten- of collectiepagina, scrolt rustig tot er niets bijkomt of `want` bereikt is, en geeft `{vid, owner, caption, cover}` per tegel terug, in paginavolgorde.
  - `bytes` accepteert ook de TikTok-CDN-hosts.
- Lezen gebeurt met `executeScript` in de standaard geïsoleerde wereld van het content script, niet in `MAIN`. Zo komt er niets in TikToks eigen code.
- Foutcodes zoals bij Instagram: `login` als er geen ingelogde sessie is, `http`/`rate` bij een blokkade.

**Dashboard** (`app.js`):
- Een nieuwe stap `syncTikTok` in `runSync`, na Instagram, met hetzelfde patroon:
  - eerst de favorieten, dan elke collectie;
  - nieuwe posts krijgen `src:'tt'`, sleutel `tt:<vid>`, `owner` en `caption`;
  - thumbnails meteen per pagina maken, met `thumbName('tt:'+vid)`, versleuteld in `thumbs/` en elke 40 gecommit.
- **Incrementeel**: favorieten stoppen bij de eerste reeks bekende posts. Een collectie wordt alleen helemaal doorgelopen als het lokale aantal niet gelijk is aan het aantal dat TikTok meldt.
- **Collectiecontrole**: TikTok-collecties komen in `db.collCheck` met `ig` → bron-aantal, zodat de afwijkingen in instellingen zichtbaar zijn.
- **Tegels**: een TikTok met `thumb` toont de echte thumbnail. Zonder `thumb` blijft de huidige kaart.
- **Opslagdatum**: nieuwe favorieten krijgen sync-tijd min de positie, zodat de volgorde van TikTok behouden blijft. Datums uit de export blijven staan.
- Tempo: dezelfde `politePause` (1,4 tot 3 s) tussen pagina's en tussen het scrollen, en een korte pauze tussen covers.
- **Mijn keuze, graag bevestigen**: een TikTok-collectie met dezelfde naam als een Instagram-collectie (bijvoorbeeld "Food") wordt in de zijbalk **één** collectie met posts van beide bronnen. Inspiratie per thema staat dan bij elkaar, en met het bronfilter splits je ze weer. Het alternatief is een voorvoegsel, zoals "tiktok · Food".

## Aan de bouwer
- Exacte selectors en de scroll-logica (TikTok verandert opmaak; hou ze op één plek in `background.js`).
- Of covers in een achtergrondtabblad wel laden. Zo niet: het tabblad kort actief maken of de `srcset` uit de bron lezen, die ook vóór het laden al gevuld was.
- Testen met een nagebootste extensie, zoals beschreven in `CLAUDE.md`. De echte TikTok-sync test Michiel na het herladen van de extensie.
- `CLAUDE.md` en `README.md` bijwerken.
