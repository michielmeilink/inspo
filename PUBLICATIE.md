# inspo 1.1 publiceren

De website blijft op GitHub Pages. Neem bij publicatie alleen de wijzigingen aan `index.html`, `app.js` en `style.css` over op de dan actuele versie van `main`. Gebruik geen volledige kopie van de testmap. De bibliotheek en thumbnails worden onafhankelijk bijgewerkt.

## Speler

In Opera GX gebruikt inspo eerst de bestaande sync-extensie. De extensie hoeft voor deze versie niet te worden bijgewerkt. Bij een video bepaalt de stream de beeldverhouding, ook als de cover een ander formaat heeft. Op mobiel begint de speler gedempt. Als de browser ook dat weigert, verschijnt een afspeelknop.

Zonder extensie of bij een ontbrekende videolink kan een Cloudflare Worker de openbare Instagram-embed lezen. Alleen de code van de geopende reel gaat in de aanvraag. De dienst ontvangt ook het IP-adres en de herkomst van de aanvraag. De browser haalt de video rechtstreeks bij Instagram op. De Worker ontvangt geen wachtwoord, GitHub-token, Instagram-cookies of bibliotheek. De controle op herkomst en de limiet van 60 verzoeken per minuut per IP-adres beperken gebruik, maar vormen geen authenticatie.

## Voor publicatie

1. Controleer de site met `node tests/run.mjs reels player ux gif`. Voor Opera GX op deze Mac werkt `INSPO_BROWSER='/Applications/Opera GX.app/Contents/MacOS/Opera' node tests/run.mjs reels player ux gif`. De tests gebruiken fictieve data.
2. Controleer de Worker met `npx wrangler@4 deploy --dry-run --config worker/wrangler.toml`. Na toestemming voor publicatie en aanmelding bij het gekozen Cloudflare-account publiceer je de dienst met hetzelfde commando zonder `--dry-run`.
3. Test vanaf de gepubliceerde dienst of Instagram een openbare reel teruggeeft. Gebruik een POST met als Origin `https://inspo.michielmeilink.com` en als platte tekst de code van een openbare reel. Controleer vervolgens of de teruggegeven link vanaf het apparaat zelf afspeelt. Instagram kan aanvragen vanuit een datacenter weigeren of videolinks aan een netwerk binden.
4. Vul de gecontroleerde HTTPS-URL van de Worker inclusief afsluitende slash in bij `<meta name="inspo-reels" content="">` in `index.html`. Een leeg veld schakelt de dienst uit. Zonder dienst blijft de gewone Instagram-embed beschikbaar, waarbij automatisch starten afhangt van Instagram.
5. Controleer de verschillen met de laatste versie van de drie websitebestanden en publiceer die samen na toestemming. Op 19 december kwam de inhoud op `main` bij `c2d2991` voor alle drie overeen met de basis van de testbranch bij `1eabbb0`.

## Controle en herstel

Controleer op het inlogscherm “inspo · 1.1”, de sortering shuffle en het afspelen van een staande en liggende reel. Test met extensie in Opera GX en zonder extensie op een telefoon. Probeer ook wisselen, pauzeren en het geluid aanzetten. Bij een fout in de dienst kan het meta-veld weer leeg. Draai bij een bredere storing alleen de websitecommit terug, zodat latere bibliotheekupdates behouden blijven.
