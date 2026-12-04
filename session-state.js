/**
 * Où sont gardées les clés de la session WhatsApp.
 *
 * Pourquoi ce fichier existe : sur un hébergeur comme Render (palier gratuit),
 * le disque est effacé à chaque redémarrage et à chaque redéploiement. Si les
 * clés ne vivaient que sur disque, il faudrait rescanner un QR à chaque fois.
 *
 * On écrit donc les clés à deux endroits :
 *   · Supabase (source de vérité, survit à tout) ;
 *   · le disque (cache local, plus rapide et utilisable hors ligne).
 *
 * Baileys manipule des Buffer : tout est encodé/décodé avec son propre
 * BufferJSON, sinon les clés reviennent sous forme d'objets `{type:'Buffer',…}`
 * et la connexion échoue silencieusement.
 */

import { BufferJSON, initAuthCreds } from '@whiskeysockets/baileys'
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'

const CLE = 'session_whatsapp'

/* ── Accès Supabase en REST (pas de client : inutile d'ouvrir un WebSocket) ── */

const SB_URL = process.env.SUPABASE_URL || ''
const SB_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || ''
const supabasePret = Boolean(SB_URL && SB_KEY)

async function lireDistant() {
  if (!supabasePret) return null
  try {
    const r = await fetch(
      `${SB_URL}/rest/v1/settings?key=eq.${CLE}&select=value`,
      { headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` } }
    )
    if (!r.ok) return null
    const lignes = await r.json()
    return lignes?.[0]?.value ?? null
  } catch {
    return null
  }
}

async function ecrireDistant(valeur) {
  if (!supabasePret) return
  try {
    await fetch(`${SB_URL}/rest/v1/settings?on_conflict=key`, {
      method: 'POST',
      headers: {
        apikey: SB_KEY,
        Authorization: `Bearer ${SB_KEY}`,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify({
        key: CLE,
        value: valeur,
        is_secret: true,
        updated_at: new Date().toISOString(),
      }),
    })
  } catch (e) {
    console.error('[session] écriture distante impossible :', e.message)
  }
}

export async function oublierSessionDistanpte() {
  if (!supabasePret) return
  await fetch(`${SB_URL}/rest/v1/settings?key=eq.${CLE}`, {
    method: 'DELETE',
    headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` },
  }).catch(() => {})
}

/* ── Interface attendue par Baileys : { state, saveCreds } ────────────────── */

export async function useSessionState(dossier) {
  const fichier = join(dossier, 'cles.json')
  await mkdir(dossier, { recursive: true })

  // 1. Lecture : disque d'abord (rapide), sinon Supabase.
  let bloc = null
  try {
    bloc = JSON.parse(await readFile(fichier, 'utf8'))
  } catch {
    bloc = await lireDistant()
  }
  // Le disque est vide alors que le distant existe : on repart du distant.
  if (!bloc?.creds) bloc = await lireDistant()

  let creds = bloc?.creds ? JSON.parse(JSON.stringify(bloc.creds), BufferJSON.reviver) : initAuthCreds()
  const cles = bloc?.keys ? JSON.parse(JSON.stringify(bloc.keys), BufferJSON.reviver) : {}

  let minuteur = null

  async function ecrire() {
    const valeur = {
      creds: JSON.parse(JSON.stringify(creds, BufferJSON.replacer)),
      keys: JSON.parse(JSON.stringify(cles, BufferJSON.replacer)),
      maj: new Date().toISOString(),
    }
    await writeFile(fichier, JSON.stringify(valeur), 'utf8').catch(() => {})
    await ecrireDistant(valeur)
  }

  /** Baileys écrit par rafales : on regroupe pour ne pas marteler la base. */
  function ecrireBientot() {
    if (minuteur) return
    minuteur = setTimeout(() => {
      minuteur = null
      ecrire().catch((e) => console.error('[session] écriture :', e.message))
    }, 1000)
  }

  const keys = {
    get: async (type, ids) => {
      const sortie = {}
      for (const id of ids) {
        const cle = `${type}-${id}`
        let v = cles[cle]
        if (type === 'app-state-sync-key' && v) {
          v = JSON.parse(JSON.stringify(v), BufferJSON.reviver)
        }
        if (v !== undefined && v !== null) sortie[id] = v
      }
      return sortie
    },
    set: async (donnees) => {
      for (const [type, entrees] of Object.entries(donnees)) {
        for (const [id, valeur] of Object.entries(entrees || {})) {
          const cle = `${type}-${id}`
          if (valeur === null || valeur === undefined) delete cles[cle]
          else cles[cle] = JSON.parse(JSON.stringify(valeur, BufferJSON.replacer))
        }
      }
      ecrireBientot()
    },
  }

  return {
    state: { creds, keys },
    saveCreds: async () => {
      await ecrire()
    },
    /** Vrai si des clés d'une session précédente ont été retrouvées. */
    restauree: Boolean(bloc?.creds),
    /** Efface tout : session neuve au prochain démarrage. */
    oublier: async () => {
      await rm(fichier, { force: true }).catch(() => {})
      await oublierSessionDistanpte()
    },
  }
}
