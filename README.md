# inspo

Dashboard voor opgeslagen Instagram-posts, gelikete YouTube-video's en TikTok-favorieten, op `inspo.michielmeilink.com` (GitHub Pages).

- Twee weergaven: *wall* (een naadloze wand van echte frames) en *index* (een tekstlijst met preview bij hover)
- Collecties en tags in de zijbalk, zoeken op account, caption, tag en notitie (toets `/`)
- Afspelen schermvullend op zwart, met ← → naar de vorige of volgende post en Esc om te sluiten
- Eigen tags en notities per post
- Data staat versleuteld in `data.enc` (AES-256-GCM, sleutel via PBKDF2 uit je wachtwoord). Zonder wachtwoord is de repo onleesbaar.
- Opslaan gaat via de GitHub API met een token dat alleen in je browser staat

## Eenmalige setup

1. **Repo aanmaken.** Maak op GitHub een nieuwe repo `inspo` aan, publiek, zonder README. Push daarna deze map:
   ```bash
   git remote add origin https://github.com/michielmeilink/inspo.git
   git push -u origin main
   ```
2. **Pages aanzetten.** Ga naar repo → Settings → Pages → Source: *Deploy from a branch*, branch `main`, map `/ (root)`. Het custom domain wordt uit `CNAME` gehaald. Zet *Enforce HTTPS* aan zodra dat kan.
3. **DNS bij TransIP.** Voeg een record toe: `inspo` · `CNAME` · `michielmeilink.github.io.` (met de punt aan het eind, net als bij `recepten`).
4. **Token aanmaken.** Ga naar GitHub → Settings → Developer settings → Fine-grained tokens → *Generate new token*.
   - Repository access: *Only select repositories* → `inspo`
   - Permissions → Repository → **Contents: Read and write** (de rest blijft uit)
   - Kies zelf een vervaldatum. Daarna maak je een nieuw token en plak je dat opnieuw in.
5. **Koppelen.** Open de site → *GitHub-koppeling instellen* → plak het token → *Test koppeling* → *Opslaan*.
6. **Wachtwoord kiezen.** Kies een wachtwoord (minimaal 8 tekens). Dit is de sleutel van je data. **Ben je het kwijt, dan is de data niet meer te openen.** Download af en toe een back-up via Instellingen.

## Instagram-export importeren

Instagram → Instellingen → Accountcentrum → *Je informatie en machtigingen* → *Je informatie downloaden* →
*Sommige van je gegevens* → **Opgeslagen** → formaat **JSON** → bereik *Altijd*.

Je krijgt een zip. Sleep die (of `saved_posts.json` + `saved_collections.json`) op het dashboard. Als je opnieuw importeert, worden alleen nieuwe posts toegevoegd. Je tags en notities blijven staan.

## Sync-extensie (Chrome)

De extensie in de map `extension/` doet drie dingen, in je eigen ingelogde browser:
- je opgeslagen posts en collecties ophalen, zodat nieuwe saves zonder export binnenkomen;
- echte thumbnails maken. Die gaan versleuteld naar `thumbs/` in de repo en zijn daarna op elk apparaat zichtbaar;
- video's hier afspelen in een eigen speler met tijdlijn, in plaats van de Instagram-embed.

**Installeren**
1. Open `chrome://extensions`.
2. Zet *Ontwikkelaarsmodus* aan (rechtsboven).
3. Klik op *Uitgepakte extensie laden* en kies de map `extension` uit deze repo.
4. Zorg dat je op instagram.com bent ingelogd in dezelfde Chrome.
5. Open het dashboard en klik linksonder op **sync**. De eerste sync duurt een tijdje (alle pagina's en ruim 1000 thumbnails). Daarna synct het dashboard automatisch als de vorige sync meer dan 6 uur geleden is.

De extensie wacht 1,5 tot 3 seconden tussen verzoeken aan Instagram. Krijg je een melding dat Instagram om pauze vraagt, wacht dan een uur.

**Sneltoetsen in de speler:** spatie of `k` afspelen of pauzeren, `j` en `l` 5 seconden terug of vooruit, `,` en `.` één frame terug of vooruit, `m` geluid. Met ← → ga je naar de vorige of volgende post.

**GIF maken:** zet een in- en uitpunt (`i` en `o`) en klik in de speler op **gif** (of druk op `g`). In het menu kies je 12, 15 of 24 fps en een breedte van 320, 480 of 640 px; die keuze wordt onthouden. De gif wordt gedownload en speelt vanzelf af in Google Presentaties (Invoegen → Afbeelding) en in Google Chat. Een gif is hooguit 20 seconden.
- Instagram: de extensie haalt de video op en de gif wordt frame voor frame gemaakt. Dat gaat sneller dan afspelen.
- YouTube en TikTok: Chrome vraagt of je dit tabblad wilt delen. Kies dit tabblad. De speler begint 6 seconden vóór je inpunt, zodat de titel en knoppen van YouTube weg zijn als de opname begint. Zwarte balken (en bij TikTok de naam en tellers die daarin staan) worden eraf gesneden. Dit werkt alleen in Chrome op de desktop.

**Carousels:** ↑ ↓ naar de vorige of volgende slide (zoals knippunten in Premiere en Resolve), `1` t/m `9` direct naar die slide. Je kunt ook links of rechts op het beeld klikken, of vegen op je telefoon.

## YouTube (gelikete video's)

De likes komen binnen via de officiële YouTube Data API. Daarvoor maak je eenmalig een eigen Google client-ID (ongeveer 10 minuten, gratis):

1. Ga naar [console.cloud.google.com](https://console.cloud.google.com) en maak een nieuw project, bijvoorbeeld `inspo`.
2. *APIs en services* → *Bibliotheek* → zoek **YouTube Data API v3** → *Inschakelen*.
3. *Google Auth Platform* (of *OAuth-toestemmingsscherm*) → *Aan de slag*: appnaam `inspo`, je eigen e-mail, doelgroep **Extern**.
4. Bij *Doelgroep* → *Testgebruikers* → voeg je eigen Google-account toe (het account waarmee je YouTube gebruikt).
5. *Clients* → *Client maken* → type **Webapplicatie**. Bij *Geautoriseerde JavaScript-bronnen* zet je:
   - `https://inspo.michielmeilink.com`
   - `http://localhost:8765` (voor lokaal testen)

   Een omleidings-URI is niet nodig.
6. Kopieer de client-ID (eindigt op `.apps.googleusercontent.com`) en plak hem in het dashboard: instellingen → **YouTube** → *bewaar*. De ID wordt in je versleutelde data bewaard en geldt dus op al je apparaten.
7. Klik op **sync youtube** (of linksonder op **sync**). Google opent een inlogvenster. Omdat de app niet door Google geverifieerd is, zie je een waarschuwing: kies *Doorgaan*. De app vraagt alleen leesrechten (`youtube.readonly`).

Daarna haalt elke sync alleen nieuwe likes op. De sync start niet automatisch, omdat Google voor elk inlogvenster een klik van jou nodig heeft. Thumbnails komen rechtstreeks van YouTube. Shorts worden herkend en staand getoond.

De speler is de officiële YouTube-speler met de eigen tijdlijn en dezelfde sneltoetsen als bij Instagram. Bij pauze toont YouTube altijd zijn eigen balk met titel en andere video's; dat is niet uit te zetten. Sommige video's mogen niet ingesloten worden (vaak muziekclips); die open je met *open in youtube*.

## TikTok (favorieten en collecties)

TikTok werkt net als Instagram: de **sync** (linksonder, en automatisch elke 6 uur) haalt je favorieten en al je collecties op, met echte thumbnails. Een API is er niet; de extensie leest je eigen favorieten- en collectiepagina's, zoals jij ze ziet.

**Eenmalig**
1. Herlaad de extensie in `chrome://extensions` (versie 1.3.0 of hoger). Chrome vraagt toestemming voor tiktok.com.
2. Log in op tiktok.com in dezelfde Chrome.
3. Klik op **sync**. Tijdens het TikTok-deel opent er een klein Chrome-venster met TikTok. Dat scrollt rustig door je favorieten en daarna door elke collectie. Laat het open; na de sync gaat het vanzelf dicht. De eerste keer duurt het een tijdje (honderden posts en ruim 30 collecties). Daarna komen alleen nog nieuwe posts binnen.

**Goed om te weten**
- Collecties met dezelfde naam op Instagram en TikTok (bijvoorbeeld "Food") worden in inspo één collectie. Met het filter *bron* in de zijbalk splits je ze weer.
- Nieuwe favorieten krijgen de datum van de sync als opslagdatum (TikTok toont die datum niet). Posts uit een eerdere export houden hun datum.
- In instellingen staat de collectiecontrole: per collectie wat TikTok meldt en wat inspo heeft. Video's die van TikTok zijn verwijderd, ontbreken; dat zie je daar.
- Verwijder je een video uit een collectie op TikTok, dan blijft hij in inspo staan. De collectiecontrole meldt dat.
- Ben je niet ingelogd op TikTok, dan stopt alleen het TikTok-deel met een melding. Instagram synct gewoon door.

De oude route werkt nog: een TikTok-export (Profiel → ☰ → *Instellingen en privacy* → *Account* → *Je gegevens downloaden*, formaat JSON) kun je op het dashboard slepen. Dubbele posts worden overgeslagen.

Afspelen gebeurt met de officiële TikTok-speler, met dezelfde tijdlijn en sneltoetsen. De eerste keer kan TikTok in de speler om cookies vragen; kies *Optionele cookies weigeren*. Reageert de speler niet binnen 5 seconden, dan klik je direct in de TikTok-speler.

## Zoeken en filteren

- **Zoeken** (`/`): op account, caption, notitie, tags, collectie, kleur (`blauw`, `warm`, `zwart-wit`), muziek (`bonobo`) en AI-labels (`drone`, `moody`, `golden hour`). Elk woord moet voorkomen.
- **Kleur**: je browser analyseert elke thumbnail zelf. In de zijbalk kies je een kleurvlak of toon. In de speler zie je het palet; klik op een kleur om de hexcode te kopiëren.
- **Muziek**: komt mee met de sync. Klik op een artiest in de speler of in de zijbalk om alles met die muziek te zien. (Laad de extensie eerst opnieuw, versie 1.2.0.)
- **AI-labels**: zet in instellingen je Claude API-sleutel en klik op *label posts*. Claude geeft per post labels voor soort, techniek, sfeer, licht en onderwerp. De kosten zijn ongeveer een halve cent per post; je krijgt eerst een schatting te zien. De thumbnails, accountnamen en captions gaan daarvoor naar Anthropic.
- **Bron**: zodra je meer dan één bron hebt, kun je in de zijbalk filteren op instagram, youtube of tiktok. Je kunt ook zoeken op `youtube` of `tiktok`.
- Filters stapelen: blauw + moody + drone geeft alleen posts die alle drie hebben. De actieve filters staan als chips boven de wall, en de link in je adresbalk bewaart ze.

## Op een ander apparaat

Open de site, vul bij *GitHub-koppeling instellen* hetzelfde token in en ontgrendel met je wachtwoord.
Zonder token kun je alleen kijken, niet opslaan: de site leest dan `data.enc` van Pages, dat een paar minuten achterloopt.

## Bekende beperkingen

- Zonder sync zijn de beelden de officiële Instagram-embeds, bijgesneden tot alleen het frame. De embed meldt zijn hoogte, en daaruit volgt de uitsnede. Bij staande reels met een liggende video kunnen zwarte balken zichtbaar blijven.
- Een embed die nooit zijn hoogte meldt, is een verwijderde of afgeschermde post. Die wordt getoond als "niet meer beschikbaar".
- Een post die op Instagram verwijderd is, speelt niet meer af.

## Lokaal draaien

```bash
python3 -m http.server 8765
```

## Tests

```bash
cd tests && npm install && cd ..
node tests/run.mjs
```
De tests draaien de app in een headless Chromium (Playwright) met een testdatabase, een nagebootste extensie en een nagebootste GitHub. `data.enc` en `thumbs/` worden daarbij nooit gelezen.
