# inspo — roadmap

Houd de vormgeving minimalistisch en geef de beelden alle ruimte. De vinkjes geven aan wat op de testbranch is gebouwd. Versie 1.1 staat nog niet live.

## Thuistest 1.1 — 19 december 2026

- [x] Versie 1.1 met de eigen bibliotheek getest.
- [x] Afgekapt beeld bij Instagram-reels in de [lokale preview](TESTEN.md) hersteld met de eigen speler. Liggende en staande video's getest.
- [ ] Vergelijk het afspelen van dezelfde Instagram-, TikTok- en YouTube-video’s in de preview en op de live site. De lokale TikTok-speler gaf foutcode `2005` (te veel verzoeken) bij een openbare voorbeeldvideo. De aanleiding is nog onbekend.

## Prioriteiten na de thuistest

| Volgorde | Functie | Verwachte impact | Geschatte bouwinspanning |
| --- | --- | --- | --- |
| 1 | Momenten bewaren | Zeer hoog | Middel |
| 2 | Zoeken met screenshots | Zeer hoog | Klein tot middel |
| 3 | Bewegende thumbnails | Hoog | Middel tot groot |
| 4 | Eigen coverframes | Hoog | Middel |
| 5 | Projectborden | Zeer hoog | Middel |

Begin na de thuistest met momenten bewaren en zoeken met screenshots. Daarmee kun je tijdens het monteren direct een specifiek fragment terugvinden.

## 1.1 — Gebruiksgemak

- [x] Zoekveld en instellingen permanent bereikbaar houden.
- [x] Collecties vastzetten en de overige collecties inklappen.
- [x] Video inspiratie en Animatie inspiratie standaard bovenaan zetten.
- [x] Zonder collectie onderaan de uitklaplijst zetten.
- [x] De actieve zoekterm als verwijderbare chip tonen.
- [x] Met ‘wis alles’ ook de zoekterm wissen.
- [x] Zoekopdrachten in de browsergeschiedenis bewaren.
- [x] Bij nul resultaten zoeken in alle collecties of de zoekopdracht wissen.
- [x] Contrast en leesbaarheid verbeteren.
- [x] De opslagstatus verduidelijken en bij fouten opnieuw proberen aanbieden.
- [x] Met `?` een overzicht van sneltoetsen openen.
- [x] Shuffle toevoegen met een knop om opnieuw te schudden.

## 1.2 — Beelden beter bekijken

- [ ] Een alternatieve wall met originele beeldverhoudingen toevoegen (masonry).
- [ ] Korte fragmenten afspelen wanneer de muis boven een thumbnail staat.
- [ ] Door een video bladeren door horizontaal over de thumbnail te bewegen.
- [ ] Een grotere preview tonen zolang je de spatiebalk ingedrukt houdt (Quick Look).
- [ ] Zelf een coverframe kiezen.
- [ ] Met `F` de interface verbergen en weer tonen.
- [ ] Zoeken met een afbeelding door die te slepen of te plakken met `Cmd + V`.
- [ ] Frame voor frame navigeren op basis van de werkelijke framerate.
- [ ] Captions in de speler inklappen en eigen notities meer ruimte geven.

## 1.3 — Van inspiratie naar productie

- [ ] Meerdere momenten per video permanent bewaren met in- en uitpunten.
- [ ] Opgeslagen fragmenten als zelfstandige referenties op een eigen wall tonen.
- [ ] Posts en momenten per opdracht verzamelen op projectborden.
- [ ] Meerdere posts tegelijk selecteren en bewerken.
- [ ] Twee tot vier video’s naast elkaar vergelijken.
- [ ] Een lokale montage naast een referentie afspelen.
- [ ] Moodboards exporteren als PDF, contact sheet of reeks GIF’s.
- [ ] Werkruimtes toevoegen voor creatief werk, privé, reizen en educatie.

## 1.4 — Organiseren en ontdekken

- [ ] Zoekopdrachten bewaren en als slimme collecties gebruiken.
- [ ] Willekeurige inspiratiesessies aanbieden met bijvoorbeeld twintig posts.
- [ ] Vergeten, onbekeken en eerder opgeslagen inspiratie opnieuw laten ontdekken.
- [ ] De index uitbreiden met duur, bron, notities en sorteerbare kolommen.
- [ ] Gevonden tekst markeren zodat duidelijk is waarom een post in de resultaten staat.
- [ ] Een opdrachtenmenu openen met `Cmd + K`.
- [ ] De volledige zijbalk inklapbaar maken.
- [ ] De mobiele navigatie compacter maken.

## 2.0 — Slimme videobibliotheek

- [ ] Met AI meerdere frames per video analyseren.
- [ ] Montagetechnieken en camerabewegingen herkennen.
- [ ] Overgangen, motion design en visuele effecten herkennen.
- [ ] Interessante momenten met tijdcodes voorstellen.
- [ ] Vergelijkbare fragmenten in verschillende video’s vinden.
- [ ] Zoeken in natuurlijke taal ondersteunen.
- [ ] Visueel zoeken vanuit een gepauzeerd videoframe.

## Technische verbeteringen

- [ ] De wall virtualiseren voor grotere bibliotheken.
- [ ] Automatische versleutelde back-ups toevoegen.
- [ ] JavaScript opsplitsen in onderhoudbare modules.
- [ ] Bij afspeelproblemen de oorzaak en mogelijke vervolgstap tonen.
- [ ] Onderzoeken of Vimeo, Behance en YouTube Later bekijken kunnen worden toegevoegd.
