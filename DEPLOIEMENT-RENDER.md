# Déployer le service sur Render

Render héberge le service WhatsApp, qui tourne en continu. Le site reste sur
Vercel. Deux choses à savoir avant de commencer, et le code est déjà écrit pour
les deux :

1. **Le palier gratuit met le service en veille** après 15 minutes sans trafic.
   Une veille ferme la session WhatsApp. La session est donc **enregistrée dans
   Supabase**, et le service la rétablit tout seul au réveil — sans nouveau QR.
   Seuls les messages reçus **pendant** la veille sont perdus. Un appel gratuit
   toutes les 10 minutes (cron-job.org, UptimeRobot) évite même cela.
2. **Le disque de Render est effacé à chaque redémarrage.** Sans conséquence
   ici : les clés sont dans Supabase, le disque ne sert que de cache.

---

## 1. Créer le service

Page <https://dashboard.render.com> → **New** → **Web Service**.

- **Source** : « Public Git repository » si tu as poussé le dossier `worker/`
  sur GitHub/GitLab ; sinon « Deploy an existing image » n'est pas disponible
  sans registry, donc le dépôt Git est la voie normale.
- **Runtime** : Docker (Render lit le `Dockerfile` fourni).
- **Instance type** : Free.
- **Region** : Frankfurt (la plus proche du Burkina parmi les gratuites).

Si tu préfères éviter Git : crée d'abord un dépôt vide sur GitHub, pousse
`worker/` dedans, puis branche-le.

```bash
cd bot/worker
git init && git add . && git commit -m "service whatsapp"
git branch -M main
git remote add origin https://github.com/TON_COMPTE/whatsapp-service.git
git push -u origin main
```

## 2. Renseigner les variables

Dans **Environment**, ajouter exactement ces cinq valeurs :

| Variable | Valeur |
|---|---|
| `WHATSAPP_SHARED_SECRET` | le même que sur Vercel |
| `API_BASE` | `https://assistant-whatsapp-zeta.vercel.app` |
| `SUPABASE_URL` | `https://llzrzywuxfcuehpllhbf.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | la clé de service Supabase |
| `SERVICE_TOKEN` | à inventer : `openssl rand -hex 24` |

Render fournit `PORT` automatiquement ; le service l'utilise et écoute sur
`0.0.0.0`, ce que Render exige.

## 3. Vérifier

Render affiche une adresse du type `https://assistant-whatsapp-service.onrender.com`.
Ouvre-la suivie de `/sante` :

```json
{"ok":true,"statut":"attente","numero":null,"uptime":1.2,"hote":"..."}
```

`statut` vaut `attente` au début, `connecte` après le scan.

## 4. Relier le service au site

Panneau → **Connexion WhatsApp** → **Relier le service** → colle l'adresse
Render et le `SERVICE_TOKEN`. Le site vérifie avant d'enregistrer.

## 5. Éviter la veille (recommandé)

Palier gratuit de Render : veille après 15 min sans requête. Deux façons de
l'éviter, toutes deux gratuites :

- **cron-job.org** : créer une tâche appelant
  `https://TON-SERVICE.onrender.com/sante` toutes les 10 minutes ;
- **UptimeRobot** : un moniteur HTTP gratuit sur la même adresse, intervalle 5 min.

Ce simple appel suffit : il réveille l'instance et l'empêche de s'endormir. La
session WhatsApp reste alors ouverte en permanence.

> À noter : Redéployer le service le redémarre quelques secondes. La session se
> rétablit aussitôt depuis Supabase, sans QR.

---

## Ce que le service fait, en une phrase

Il reçoit les messages WhatsApp, les envoie à l'API du site, et renvoie la
réponse — texte ou note vocale OGG/Opus. Les quotas, l'IA, la voix, le journal et
les automatisations restent sur le site : rien de métier ne vit ici.
