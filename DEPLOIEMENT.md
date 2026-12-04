# Déployer le service WhatsApp

Le site sur Vercel reste le panneau. Ce service-ci tient la session WhatsApp en
continu, parce qu'une fonction Vercel est gelée dès qu'elle a répondu — elle ne
peut donc pas garder une connexion ouverte entre deux visites.

Trois voies, de la plus simple à la plus manuelle. Aucune n'est payante.

---

## Voie 1 — Fly.io (recommandée)

Palier gratuit, pas de carte bancaire, une machine qui tourne en continu, un
volume persistant pour les clés de session.

```bash
cd worker
fly launch --no-deploy                 # créer l'application (accepter fly.toml)
fly volumes create session_whatsapp --size 1 --region cdg
fly secrets set \
  WHATSAPP_SHARED_SECRET=... \
  SUPABASE_URL=https://llzrzywuxfcuehpllhbf.supabase.co \
  SUPABASE_SERVICE_ROLE_KEY=... \
  SERVICE_TOKEN=$(openssl rand -hex 24)
fly deploy
```

À la fin, Fly affiche une adresse du type `https://assistant-whatsapp-service.fly.dev`.
Ouvre-la suivie de `/sante` : tu dois voir `{"ok":true,...}`.

Le `SERVICE_TOKEN` que tu viens de générer est celui à coller dans le panneau,
page **Connexion WhatsApp → Relier le service**, avec cette adresse.

---

## Voie 2 — Koyeb, Render, Railway

Ces hébergeurs lisent le `Dockerfile` fourni. Les variables à déclarer sont les
mêmes, plus `SESSION_DIR=/data` si un disque persistant est monté.

Point de vigilance : sur le palier gratuit, certains de ces services mettent
l'application en veille après une période sans trafic. Une session WhatsApp
coupée se rétablit seule au réveil, mais les messages reçus pendant la veille
sont perdus. Fly.io ne met pas en veille : c'est pour cela qu'il est proposé en
premier.

---

## Voie 3 — un serveur à toi (VPS, Raspberry Pi, machine allumée)

```bash
cd worker
npm install
cp .env.exemple .env      # puis remplir les quatre valeurs
node index.js
```

Pour qu'il redémarre tout seul, un service systemd :

```ini
[Unit]
Description=Service WhatsApp
After=network-online.target

[Service]
WorkingDirectory=/opt/worker
ExecStart=/usr/bin/node index.js
EnvironmentFile=/opt/worker/.env
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

Puis `systemctl enable --now whatsapp`. Il faut aussi exposer le port 8080 en
HTTPS (Caddy ou Nginx font cela en trois lignes) : le site sur Vercel ne peut
appeler qu'une adresse en `https://`.

---

## Ce que fait le service, et ce qu'il ne fait pas

| Il fait | Il ne fait pas |
|---|---|
| ouvre la session WhatsApp et la garde ouverte | rédiger les réponses (c'est l'API du site) |
| publie l'état et le QR dans Supabase | décider d'un vocal ou d'un texte (idem) |
| reçoit les messages et les transmet à l'API | appliquer les quotas ou le mot d'accès |
| envoie les réponses, texte ou note vocale | écrire dans le journal (idem) |
| relève la file des messages programmés | garder des secrets métier |

Autrement dit : aucun réglage ne se fait ici. Tout se règle dans le panneau.

---

## Commandes utiles

```bash
curl https://TON-SERVICE/sante                       # vivant ?
curl -H "x-service-token: TON_JETON" https://TON-SERVICE/session
curl -H "x-service-token: TON_JETON" -o qr.png https://TON-SERVICE/qr
```

`sante` ne demande pas de jeton : il ne révèle que le statut et le numéro, ce qui
permet de vérifier le service depuis un simple navigateur.
