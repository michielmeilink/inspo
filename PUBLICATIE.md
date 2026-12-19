# inspo 1.1 publiceren

De website blijft op GitHub Pages. Neem bij publicatie alleen de wijzigingen aan `index.html`, `app.js` en `style.css` over op de dan actuele versie van `main`. Gebruik geen volledige kopie van de testmap. De bibliotheek en thumbnails worden onafhankelijk bijgewerkt.

## Speler

In Opera GX gebruikt inspo eerst de bestaande sync-extensie. De extensie hoeft voor deze versie niet te worden bijgewerkt. Bij een video bepaalt de stream de beeldverhouding, ook als de cover een ander formaat heeft. Op mobiel begint de speler gedempt. Als de browser ook dat weigert, verschijnt een afspeelknop.

Zonder extensie gebruikt de live site de officiële Instagram-embed. Op mobiel kun je in het midden tikken om af te spelen en langs de randen vegen om te navigeren. Instagram en de browser bepalen of de embed vanzelf start en hoe het geluid werkt. Alleen de lokale preview op poort 8766 gebruikt de Python-server voor openbare reels.

## Publicatie van 19 december 2026

Commit `157b1b7` op `main` bevat alleen de drie websitebestanden. De vorige versie was `c2d2991`. De website gebruikt geen Cloudflare. De lokale testbranch bevat ook de tests en de preview.

Controleer de site met `node tests/run.mjs player ux gif`. Voor Opera GX op deze Mac werkt `INSPO_BROWSER='/Applications/Opera GX.app/Contents/MacOS/Opera' node tests/run.mjs player ux gif`. De tests gebruiken fictieve data.

## Controle en herstel

Controleer op het inlogscherm “inspo · 1.1”, de sortering shuffle en het afspelen van een staande en liggende reel. Test met extensie in Opera GX en zonder extensie op een telefoon. Probeer ook wisselen, pauzeren en het geluid aanzetten. Draai bij een bredere storing alleen de websitecommit terug, zodat latere bibliotheekupdates behouden blijven.
