/**
 * Service WhatsApp — le seul composant qui doit tourner en continu.
 *
 * Pourquoi il existe : la session WhatsApp (celle qui reçoit et envoie les
 * messages) ne peut pas vivre dans une fonction Vercel, qui est gelée dès
 * qu'elle a répondu. Ce service garde donc la connexion ouverte 24 h/24, sur un
 * hébergement qui ne dort pas, et le site sur Vercel reste le panneau : il lit
 * l'état, affiche le QR, enregistre les réglages.
 *
 * Ce qu'il ne fait pas : aucune logique métier. Les quotas, l'IA, la voix, le
 * journal, l'accès — tout est dans l'API du site. Ce service reçoit un message,
 * l'envoie à l'API, renvoie la réponse. C'est tout.
 */

import http from 'node:http'
import os from 'node:os'
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  Browsers,
} from '@whiskeysockets/baileys'
import { useSessionState } from './session-state.js'
import { Boom } from '@hapi/boom'
import { mp3VersOggOpus } from './audio.js'
import QRCode from 'qrcode'
import { mkdir } from 'node:fs/promises'

// ── Configuration ─────────────────────────────────────────────────────────
const PORT = Number(process.env.PORT || 8080)
const API = (process.env.API_BASE || 'https://assistant-whatsapp-zeta.vercel.app').replace(/\/$/, '')
const SECRET = process.env.WHATSAPP_SHARED_SECRET || ''
const JETON = process.env.SERVICE_TOKEN || ''          // protège /session et /qr
const SESSION_DIR = process.env.SESSION_DIR || './.session'

// Accès REST à Supabase, sans le client temps réel : sur Node 20, celui-ci
// réclame un WebSocket natif et fait échouer le démarrage pour rien.
// On n'a besoin que de deux opérations : lire et écrire une ligne de `settings`.
const SB_URL = process.env.SUPABASE_URL || ''
const SB_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || ''

async function sbLire(cle) {
  if (!SB_URL || !SB_KEY) return null
  const r = await fetch(`${SB_URL}/rest/v1/settings?key=eq.${encodeURIComponent(cle)}&select=value`, {
    headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` },
  })
  if (!r.ok) return null
  const lignes = await r.json()
  return lignes?.[0]?.value ?? null
}

async function sbEcrire(cle, valeur) {
  if (!SB_URL || !SB_KEY) return
  const r = await fetch(`${SB_URL}/rest/v1/settings?on_conflict=key`, {
    method: 'POST',
    headers: {
      apikey: SB_KEY,
      Authorization: `Bearer ${SB_KEY}`,
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates,return=minimal',
    },
    body: JSON.stringify({
      key: cle,
      value: valeur,
      updated_at: new Date().toISOString(),
    }),
  })
  if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 120)}`)
}

async function sbSupprimer(cle) {
  if (!SB_URL || !SB_KEY) return
  await fetch(`${SB_URL}/rest/v1/settings?key=eq.${encodeURIComponent(cle)}`, {
    method: 'DELETE',
    headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` },
  })
}

if (!SECRET) {
  console.error('✗ WHATSAPP_SHARED_SECRET manquant')
  process.exit(1)
}

// ── État ──────────────────────────────────────────────────────────────────
const etat = {
  statut: 'arret',        // arret | attente | connecte | erreur
  qr: null,
  qrMaj: 0,
  code: null,
  codeMaj: 0,
  numero: null,
  erreur: null,
  depuis: Date.now(),
}
let sock = null
let stockage = null
let methode = 'qr'
let numeroDemande = null
let tentative = 0
let enCours = false
let dernierBatch = 0

const CLE_ETAT = 'session_etat'

// ── Publication de l'état vers le site ────────────────────────────────────
async function publier() {
  try {
    await sbEcrire(CLE_ETAT, {
      statut: etat.statut,
      qr: etat.qr,
      qrMaj: etat.qrMaj,
      code: etat.code,
      codeMaj: etat.codeMaj,
      numero: etat.numero,
      erreur: etat.erreur,
      maj: Date.now(),
      service: true,
    })
  } catch (e) {
    console.error('[état] publication impossible :', e.message)
  }
}

// ── Démarrer / relancer la session ────────────────────────────────────────
async function demarrer(m = 'qr', numero = null) {
  if (enCours) return etat
  enCours = true
  methode = m
  numeroDemande = numero || numeroDemande

  try {
    await mkdir(SESSION_DIR, { recursive: true })
    // Clés restaurées depuis Supabase si le disque a été effacé (cas normal
    // sur un hébergeur qui redémarre) : pas besoin de rescanner.
    stockage = await useSessionState(SESSION_DIR)
    if (stockage.restauree) console.log('Clés de session restaurées : reconnexion sans QR.')
    const { state, saveCreds } = stockage
    const { version } = await fetchLatestBaileysVersion()

    sock = makeWASocket({
      version,
      auth: state,
      printQRInTerminal: false,
      browser: Browsers.macOS('Desktop'),
      syncFullHistory: false,
      markOnlineOnConnect: false,
    })

    sock.ev.on('creds.update', () => {
      saveCreds().catch((e) => console.error('[session] sauvegarde :', e.message))
    })

    // Filet de sécurité : sur certains hébergeurs, l'événement `creds.update`
    // n'arrive pas au moment attendu. On enregistre donc aussi toutes les 30 s
    // et à chaque connexion réussie. Sans cela, une session pourrait être
    // perdue au redémarrage alors qu'elle fonctionnait.
    if (!globalThis.__sauvegarde) {
      globalThis.__sauvegarde = setInterval(() => {
        saveCreds().catch(() => {})
      }, 30_000)
    }

    sock.ev.on('connection.update', async (maj) => {
      const { connection, lastDisconnect, qr } = maj

      if (qr) {
        etat.qr = qr
        etat.qrMaj = Date.now()
        // Trace : si le QR publié a plus de 20 s, l'affichage le signalera
        // comme à renouveler plutôt que de faire scanner un code mort.
        etat.statut = 'attente'
        await publier()

        // Le code d'appairage ne peut être demandé que le canal ouvert.
        if (methode === 'code' && numeroDemande && !etat.code) {
          try {
            const code = await sock.requestPairingCode(String(numeroDemande).replace(/\D/g, ''))
            etat.code = code?.match(/.{1,4}/g)?.join('-') ?? code
            etat.codeMaj = Date.now()
            await publier()
            console.log('Clé d’appairage :', etat.code)
          } catch (e) {
            etat.erreur = `Code refusé : ${e.message}`
            await publier()
          }
        }
      }

      if (connection === 'open') {
        tentative = 0
        etat.statut = 'connecte'
        etat.qr = null
        etat.code = null
        etat.erreur = null
        etat.numero = sock.user?.id?.split(':')[0]?.split('@')[0] || null
        etat.depuis = Date.now()
        await saveCreds().catch(() => {})
        await publier()
        console.log(`Connecté — +${etat.numero}`)
        releverFile()
        if (!globalThis.__file) globalThis.__file = setInterval(releverFile, 60_000)
      }

      if (connection === 'close') {
        const code = new Boom(lastDisconnect?.error)?.output?.statusCode
        if (code === DisconnectReason.loggedOut) {
          etat.statut = 'erreur'
          etat.erreur = 'Session fermée depuis le téléphone. Il faut scanner un nouveau QR.'
          await publier()
          return
        }
        tentative++
        etat.statut = 'attente'
        etat.erreur = `Connexion perdue (${code}). Nouvelle tentative.`
        await publier()
        const delai = Math.min(3000 * tentative, 30_000)
        setTimeout(() => {
          enCours = false
          demarrer().catch(() => {})
        }, delai)
        return
      }
    })

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return
      for (const m of messages) await traiter(m).catch((e) => console.error('[message]', e.message))
    })

    console.log('Session démarrée, en attente du QR…')
  } catch (e) {
    etat.statut = 'erreur'
    etat.erreur = e.message
    await publier()
    console.error('Démarrage impossible :', e.message)
  } finally {
    enCours = false
  }
  return etat
}

// ── Messages entrants → API du site ───────────────────────────────────────
async function traiter(m) {
  if (!m?.message || m.key?.fromMe) return
  const jid = m.key?.remoteJid || ''
  if (!jid || jid === 'status@broadcast') return

  const c = m.message
  const texte = c.conversation || c.extendedTextMessage?.text || c.imageMessage?.caption || c.videoMessage?.caption || ''
  const isAudio = Boolean(c.audioMessage)
  if (!texte && !isAudio) return

  const phone = jid.split('@')[0].split(':')[0]
  const isGroup = jid.endsWith('@g.us')
  console.log(`↓ ${phone}${isGroup ? ' (groupe)' : ''} : ${isAudio ? '[vocal]' : texte.slice(0, 60)}`)

  let data = null
  try {
    const r = await fetch(`${API}/api/webhook/whatsapp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-shared-secret': SECRET },
      body: JSON.stringify({ from: phone, text: texte, isGroup, isAudio, pushName: m.pushName, messageId: m.key?.id }),
      signal: AbortSignal.timeout(55_000),
    })
    if (!r.ok) {
      console.error('API', r.status, (await r.text()).slice(0, 200))
      return
    }
    data = await r.json()
  } catch (e) {
    console.error('API injoignable :', e.message)
    await sock.sendMessage(jid, { text: 'Le service est momentanément indisponible, réessaie dans un instant.' })
    return
  }

  const audios = data.audioBase64 ? [data.audioBase64, ...(data.reste || [])] : []
  if (audios.length) {
    for (const b64 of audios) {
      const { audio, converti } = await mp3VersOggOpus(Buffer.from(b64, 'base64'))
      await sock.sendMessage(jid, {
        audio,
        mimetype: converti ? 'audio/ogg; codecs=opus' : 'audio/mpeg',
        ptt: converti,
      })
    }
    console.log('↑ note vocale')
    return
  }
  if (data.reply) {
    for (const morceau of String(data.reply).match(/[\s\S]{1,4000}/g) || []) {
      await sock.sendMessage(jid, { text: morceau })
    }
    console.log('↑ texte')
  }
}

// ── File d'envoi programmé (automatisations) ──────────────────────────────
async function releverFile() {
  if (!sock || etat.statut !== 'connecte') return
  try {
    const r = await fetch(`${API}/api/envois`, { headers: { 'x-shared-secret': SECRET }, signal: AbortSignal.timeout(15_000) })
    if (!r.ok) return
    const { envois } = await r.json()
    for (const e of envois || []) {
      const jid = `${String(e.phone).replace(/\D/g, '')}@s.whatsapp.net`
      let ok = true
      let erreur = ''
      try {
        if (e.vocal) {
          const v = await fetch(`${API}/api/webhook/whatsapp`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-shared-secret': SECRET },
            body: JSON.stringify({ from: e.phone, text: e.texte, forcerVocal: true }),
            signal: AbortSignal.timeout(55_000),
          })
          const d = await v.json()
          if (d.audioBase64) {
            const { audio, converti } = await mp3VersOggOpus(Buffer.from(d.audioBase64, 'base64'))
            await sock.sendMessage(jid, { audio, mimetype: converti ? 'audio/ogg; codecs=opus' : 'audio/mpeg', ptt: converti })
          } else {
            await sock.sendMessage(jid, { text: d.reply || e.texte })
          }
        } else {
          await sock.sendMessage(jid, { text: e.texte })
        }
      } catch (err) {
        ok = false
        erreur = err.message
      }
      await fetch(`${API}/api/envois`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'x-shared-secret': SECRET },
        body: JSON.stringify({ id: e.id, statut: ok ? 'envoye' : 'echec', erreur }),
        signal: AbortSignal.timeout(10_000),
      }).catch(() => {})
    }
  } catch {
    /* la file attendra le prochain tour */
  }
}

// ── Serveur HTTP minimal : état, QR, commandes ────────────────────────────
function autorise(req) {
  if (!JETON) return true
  const t = req.headers['x-service-token'] || new URL(req.url, 'http://x').searchParams.get('jeton')
  return t === JETON
}

const serveur = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x')

  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Headers', 'content-type, x-service-token')

  if (req.method === 'OPTIONS') {
    res.writeHead(204).end()
    return
  }

  if (url.pathname === '/sante') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true, statut: etat.statut, numero: etat.numero, uptime: process.uptime(), hote: os.hostname() }))
    return
  }

  if (!autorise(req)) {
    res.writeHead(401, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ erreur: 'jeton invalide' }))
    return
  }

  if (url.pathname === '/publier') {
    await publier()
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true, etat: { statut: etat.statut, qr: Boolean(etat.qr) } }))
    return
  }

  if (url.pathname === '/session' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify({
      statut: etat.statut,
      connecte: etat.statut === 'connecte',
      numero: etat.numero,
      erreur: etat.erreur,
      aQr: Boolean(etat.qr),
      qrAgeMs: etat.qr ? Date.now() - etat.qrMaj : null,
      code: etat.code,
      codeAgeMs: etat.code ? Date.now() - etat.codeMaj : null,
    }))
    return
  }

  if (url.pathname === '/qr') {
    if (!etat.qr) {
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ erreur: 'aucun QR' }))
      return
    }
    const png = await QRCode.toBuffer(etat.qr, { type: 'png', errorCorrectionLevel: 'M', margin: 1, scale: 8 })
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' })
    res.end(png)
    return
  }

  if (url.pathname === '/demarrer' && req.method === 'POST') {
    let corps = {}
    try {
      corps = JSON.parse(await lire(req))
    } catch {
      /* optionnel */
    }
    // Une nouvelle demande efface l'ancien code pour forcer un code neuf.
    if (corps.numero) etat.code = null
    demarrer(corps.methode === 'code' ? 'code' : 'qr', corps.numero || null).catch(() => {})
    res.writeHead(202, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true, etat: { statut: etat.statut } }))
    return
  }

  if (url.pathname === '/deconnecter' && req.method === 'POST') {
    try {
      await sock?.logout()
    } catch {
      /* on force */
    }
    // Les clés devenues inutiles sont effacées partout : un futur appairage
    // repartira d'une session vierge, sans risque de rejouer l'ancienne.
    if (stockage?.oublier) {
      try {
        await stockage.oublier()
      } catch (e) {
        console.error('[session] effacement :', e.message)
      }
    }
    etat.statut = 'arret'
    etat.qr = null
    etat.numero = null
    await publier()
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true }))
    return
  }

  res.writeHead(404, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ erreur: 'inconnu' }))
})

function lire(req) {
  return new Promise((resolve) => {
    let d = ''
    req.on('data', (c) => (d += c))
    req.on('end', () => resolve(d))
  })
}

// ── Démarrage ─────────────────────────────────────────────────────────────
serveur.listen(PORT, '0.0.0.0', () => {
  console.log(`Service WhatsApp à l'écoute sur ${PORT}`)
  console.log(`API du site : ${API}`)
  demarrer().catch((e) => console.error(e.message))
})

// Un redémarrage de l'hébergeur ne doit pas laisser l'état « connecté » figé.
process.on('SIGTERM', async () => {
  etat.statut = 'arret'
  await publier()
  process.exit(0)
})
