/**
 * MP3 → OGG/Opus mono 48 kHz, le format qu'exige WhatsApp pour afficher une
 * note vocale (et non une pièce jointe). ffmpeg-static embarque le binaire.
 */
import { spawn } from 'node:child_process'
import ffmpegPath from 'ffmpeg-static'

const FFMPEG = process.env.FFMPEG_PATH || ffmpegPath || 'ffmpeg'

export async function mp3VersOggOpus(mp3) {
  return new Promise((resolve) => {
    const p = spawn(FFMPEG, [
      '-hide_banner', '-loglevel', 'error',
      '-i', 'pipe:0',
      '-c:a', 'libopus', '-b:a', '32k', '-ar', '48000', '-ac', '1',
      '-f', 'ogg', 'pipe:1',
    ])
    const morceaux = []
    let erreur = ''
    p.stdout.on('data', (d) => morceaux.push(d))
    p.stderr.on('data', (d) => (erreur += d.toString()))
    p.on('error', () => resolve({ audio: mp3, converti: false }))
    p.on('close', (code) => {
      if (code === 0 && morceaux.length) {
        resolve({ audio: Buffer.concat(morceaux), converti: true })
      } else {
        console.error('[audio] conversion impossible :', erreur.slice(-200))
        resolve({ audio: mp3, converti: false })
      }
    })
    p.stdin.end(mp3)
  })
}
