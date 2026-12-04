# Assistant WhatsApp — le service (dépôt à déployer sur Render)

Ce dossier contient **uniquement** le service qui tient la session WhatsApp en
continu. Il est fait pour être poussé tel quel sur GitHub puis déployé sur
Render en **runtime Docker**, palier **gratuit**.

| Dossier | Rôle | Où le déployer |
|---|---|---|
| **ce dépôt** | session WhatsApp continue (Baileys), QR, code d'appairage, envoi des messages et des notes vocales | **Render** |
| le dépôt du site | le site public + le panneau d'administration (Next 14) | **Vercel** |

Les deux ne se parlent que par HTTPS et par la base Supabase. Aucun fichier à
installer sur un ordinateur.

## Déployer sur Render

1. Pousser ce dossier sur un dépôt GitHub (privé ou public).
2. <https://dashboard.render.com> → **New +** → **Web Service** → choisir le dépôt.
3. **Runtime : Docker** · **Instance : Free** · **Health Check Path : `/sante`**
   · **Root Directory : vide** (le `Dockerfile` est à la racine).
4. Onglet **Environment**, cinq variables :

```
WHATSAPP_SHARED_SECRET    = wsp_…   (la même que sur Vercel)
API_BASE                  = https://assistant-whatsapp-zeta.vercel.app
SUPABASE_URL              = https://llzrzywuxfcuehpllhbf.supabase.co
SUPABASE_SERVICE_ROLE_KEY = eyJ…
SERVICE_TOKEN             = le jeton fourni (voir DONNEES-RENDER.md)
```

Ces valeurs complètes sont dans `DONNEES-RENDER.md`, hors dépôt : ne mets pas
de secrets dans un dépôt public.

5. Une fois déployé, ouvrir `https://…onrender.com/sante` : il doit répondre
   `{"ok":true,"statut":"attente",…}`.
6. Dans le panneau du site : **Connexion WhatsApp → Relier le service**, coller
   l'adresse `…onrender.com` et le `SERVICE_TOKEN`. Le QR s'affiche dans la page.

Détail pas à pas, dépannage et évitement de la veille Render (15 min sans
trafic) : `DEPLOIEMENT-RENDER.md`. Alternative Fly.io / VPS : `DEPLOIEMENT.md`.

## Ce qui n'est pas dans ce dossier

- **Aucun secret.** `.gitignore` exclut `node_modules`, `.env` et `.env.*` — y
  compris le `.env.render` préparé pour toi.
- **Aucune clé de session.** La session WhatsApp est écrite dans Supabase
  (`settings.session_whatsapp`), parce que le disque de Render est effacé à
  chaque redémarrage. Le dossier `SESSION_DIR` n'est qu'un cache.

## Ce que le service sait faire

Quatre choses, pas plus : ouvrir la session WhatsApp (QR ou code), publier son
état pour le panneau, recevoir un message et le transmettre au site, renvoyer la
réponse — texte ou note vocale OGG/Opus. Tous les réglages (accès, quotas,
personnalité, voix, automatisations, journal) restent dans le panneau, sur Vercel.
