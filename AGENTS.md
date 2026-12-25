# inspo 1.1 — overdracht voor Codex

## Verder werken op de testbranch

- Controleer met `git status -sb` dat je in de werkmap van `preview/inspo-1.1-instagram-speler` zit. De spelerfix staat op GitHub in commit `82f6127`. De oorspronkelijke testversie staat op `preview/inspo-1.1` bij `cb93e13` en is het herstelpunt.
- Werk uitsluitend op de actieve testbranch. Laat `main`, de live website, `data.enc` en `thumbs/` ongemoeid. Push alleen op uitdrukkelijk verzoek van Michiel.
- Behoud de minimalistische vormgeving met zwart, Archivo en rustige grijstinten. Geef het beeld zoveel mogelijk ruimte.
- Lees [README.md](README.md) voor de functies en [CLAUDE.md](CLAUDE.md) voor de architectuur. De instructies daar voor poort 8765 en publicatie via `main` gelden voor andere omgevingen. Volg voor deze preview [TESTEN.md](TESTEN.md).

## Preview en tests

Start vanuit de projectmap met `python3 preview.py` en open [localhost:8766](http://localhost:8766/). Michiel vult zelf zijn wachtwoord in. De preview bewaart voorkeuren lokaal, blokkeert GitHub-uploads en werkt zonder sync-extensie.

Gebruik voor automatische tests de fictieve bibliotheek uit `tests/`. Installeer zo nodig de afhankelijkheden met `npm ci --prefix tests`. Draai `node tests/run.mjs ux player gif` voor de speler en interface of `node tests/run.mjs` voor alle suites.

## Stand op 19 december 2026

Michiel heeft versie 1.1 met zijn eigen bibliotheek getest. De lokale Instagram-speler ziet er na de correctie goed uit. De 26 gerichte tests voor interface, speler en GIF-export zijn geslaagd.

- **Instagram** — De vaste uitsnede van de embed kapte liggende reels af en liet soms reacties zien. Voor een geopende reel haalt `preview.py` de openbare videolink op via `/__inspo/reel/<code>`. In `app.js` gebruikt `mountPlayer` de werkelijke `videoWidth` en `videoHeight`. Bij een ontbrekende videolink blijft de Instagram-embed de terugvaloptie. De eigen speler is getest met twee liggende reels en één staande reel op drie schermformaten.
- **TikTok** — De officiële speler gaf bij één openbare voorbeeldvideo al `2005 / TOO_MANY_REQUESTS`. De wall laadde bij 103 testposts geen TikTok-spelers. De precieze aanleiding voor de limiet is onbekend. Bij een blokkade blijft de tekst met afspeelsneltoetsen zichtbaar.
- **Vervolg** — [ROADMAP.md](ROADMAP.md) zet momenten bewaren en zoeken met screenshots bovenaan. Stem de volgende wijziging af op Michiels feedback.
