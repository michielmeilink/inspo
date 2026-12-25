# inspo 1.1 lokaal testen

Gebruik de projectmap van `preview/inspo-1.1-instagram-speler` of pak de ZIP van die branch uit. Ontgrendel met je gewone inspo-wachtwoord. Gebruik geen GitHub-token. De testversie toont op het inlogscherm “Lokale preview”.

Voor de eigen Instagram-speler open je Terminal in de projectmap en voer je uit:

```sh
python3 preview.py
```

Open [de testversie](http://localhost:8766/) in Chrome. Stop de server met Ctrl+C. Gebruik voor de lokale preview specifiek poort 8766. Deze variant leest de versleutelde bestanden uit de uitgepakte map. Bij het openen van een Instagram-reel zoekt de server de videolink in de openbare embed. Je browser speelt de video rechtstreeks in inspo af. Als Instagram geen openbare video levert, zie je de gewone embed.

Je kunt ook **index.html** rechtstreeks in Chrome openen. Deze variant haalt de versleutelde database en thumbnails via internet op en gebruikt voor reels de Instagram-embed.

Beide varianten blokkeren GitHub-uploads. Gebruik de preview voor navigatie en weergave. Lokale proefwijzigingen en vastgezette collecties blijven bij die browser en dat adres. Ze gaan niet mee naar de live site. De sync-extensie is niet actief op deze testadressen. Bij openen als bestand kunnen externe videospelers beperkt zijn.

## Probeer dit

- Klik op ‘collecties’ en zet een collectie vast met de ster. Klap de lijst in en scrol naar de filters.
- Zoek met /, combineer met een kleur en kies ‘wis alles’. Controleer terug en vooruit.
- Kies een collectie zonder treffers en gebruik ‘zoek in alles’.
- Kies ‘shuffle’ bij de sortering. Gebruik ↻ voor een nieuwe volgorde.
- Open een post en druk op ? voor de sneltoetsen.
